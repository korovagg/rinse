//! Privileged helper: the UI process runs non-elevated and starts the same executable with
//! `--helper --pipe <name>` through UAC (`runas`). The helper executes privileged operations
//! (measuring and cleaning system/advanced categories, changing machine-wide startup entries) and
//! streams NDJSON messages over a named pipe. It only accepts category ids and startup entry
//! identifiers — never filesystem paths to delete.

use std::time::Duration;

use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::windows::named_pipe::{ClientOptions, ServerOptions};
use tokio::sync::mpsc::UnboundedSender;

use rinse_core::clean::{self, CleanEvents};
use rinse_core::errors::{AppError, AppResult, ErrorCode};
use rinse_core::helper::{self, HelperMessage, HelperRequest};
use rinse_core::model::{CategoryScan, CleanProgress, CleanSummary, StartupSource};
use rinse_core::{scan, startup};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(120);
/// HRESULT_FROM_WIN32(ERROR_CANCELLED): the user declined the UAC prompt.
const HRESULT_CANCELLED: i32 = 0x8007_04C7u32 as i32;
const PIPE_PREFIX: &str = r"\\.\pipe\rinse-helper-";

fn unexpected_response() -> AppError {
    AppError::with_detail(ErrorCode::HelperUnavailable, "unexpected helper response")
}

/// Starts the elevated helper with `runas` and returns its process id.
fn launch_elevated_helper(pipe_name: &str) -> AppResult<u32> {
    use std::os::windows::ffi::OsStrExt;

    use windows::core::PCWSTR;
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Threading::GetProcessId;
    use windows::Win32::UI::Shell::{ShellExecuteExW, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW};
    use windows::Win32::UI::WindowsAndMessaging::SW_HIDE;

    let exe = std::env::current_exe().map_err(|err| {
        AppError::with_detail(
            ErrorCode::HelperUnavailable,
            format!("cannot resolve the application path: {err}"),
        )
    })?;
    let params = format!("--helper --pipe {pipe_name}");
    let verb: Vec<u16> = "runas\0".encode_utf16().collect();
    let file: Vec<u16> = exe
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let parameters: Vec<u16> = params.encode_utf16().chain(std::iter::once(0)).collect();
    let mut info = SHELLEXECUTEINFOW {
        cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_NOCLOSEPROCESS,
        lpVerb: PCWSTR(verb.as_ptr()),
        lpFile: PCWSTR(file.as_ptr()),
        lpParameters: PCWSTR(parameters.as_ptr()),
        nShow: SW_HIDE.0,
        ..Default::default()
    };
    if let Err(err) = unsafe { ShellExecuteExW(&mut info) } {
        if err.code().0 == HRESULT_CANCELLED {
            return Err(AppError::new(ErrorCode::ElevationCancelled));
        }
        return Err(AppError::with_detail(
            ErrorCode::HelperUnavailable,
            format!("ShellExecuteExW failed: {err}"),
        ));
    }
    let helper_pid = if info.hProcess.is_invalid() {
        0
    } else {
        let pid = unsafe { GetProcessId(info.hProcess) };
        let _ = unsafe { CloseHandle(info.hProcess) };
        pid
    };
    if helper_pid == 0 {
        return Err(AppError::with_detail(
            ErrorCode::HelperUnavailable,
            "the elevated helper process was not created",
        ));
    }
    Ok(helper_pid)
}

/// Process id of the client connected to our helper pipe.
fn pipe_client_pid(server: &tokio::net::windows::named_pipe::NamedPipeServer) -> AppResult<u32> {
    use std::os::windows::io::AsRawHandle;

    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::System::Pipes::GetNamedPipeClientProcessId;

    let mut pid = 0u32;
    unsafe { GetNamedPipeClientProcessId(HANDLE(server.as_raw_handle()), &mut pid) }.map_err(
        |err| {
            AppError::with_detail(
                ErrorCode::HelperUnavailable,
                format!("cannot identify the helper process: {err}"),
            )
        },
    )?;
    Ok(pid)
}

/// Launches the helper, sends one request and forwards non-terminal messages until the helper
/// replies with a terminal message (or an error).
async fn call_helper<F>(request: HelperRequest, mut on_message: F) -> AppResult<HelperMessage>
where
    F: FnMut(HelperMessage),
{
    let pipe_name = format!("{PIPE_PREFIX}{}", uuid::Uuid::new_v4());
    let server = ServerOptions::new()
        .first_pipe_instance(true)
        .create(&pipe_name)
        .map_err(|err| {
            AppError::with_detail(
                ErrorCode::HelperUnavailable,
                format!("cannot create the helper pipe: {err}"),
            )
        })?;
    let launch_name = pipe_name.clone();
    let helper_pid = tokio::task::spawn_blocking(move || launch_elevated_helper(&launch_name))
        .await
        .map_err(|err| {
            AppError::with_detail(
                ErrorCode::HelperUnavailable,
                format!("helper launch task failed: {err}"),
            )
        })??;
    match tokio::time::timeout(CONNECT_TIMEOUT, server.connect()).await {
        Ok(Ok(())) => {}
        Ok(Err(err)) => {
            return Err(AppError::with_detail(
                ErrorCode::HelperUnavailable,
                format!("helper connection failed: {err}"),
            ));
        }
        Err(_) => {
            return Err(AppError::with_detail(
                ErrorCode::HelperUnavailable,
                "helper did not connect in time",
            ));
        }
    }
    // Only the helper process we started may answer on this pipe.
    let client_pid = pipe_client_pid(&server)?;
    if client_pid != helper_pid {
        return Err(AppError::with_detail(
            ErrorCode::HelperUnavailable,
            format!(
                "unexpected client on the helper pipe (pid {client_pid}, expected {helper_pid})"
            ),
        ));
    }

    let (read_half, mut write_half) = tokio::io::split(server);
    let mut line = serde_json::to_string(&request).map_err(|err| {
        AppError::with_detail(
            ErrorCode::Internal,
            format!("cannot encode the helper request: {err}"),
        )
    })?;
    line.push('\n');
    write_half.write_all(line.as_bytes()).await.map_err(|err| {
        AppError::with_detail(
            ErrorCode::HelperUnavailable,
            format!("cannot send the request to the helper: {err}"),
        )
    })?;
    let _ = write_half.flush().await;

    let mut reader = BufReader::new(read_half);
    let mut buffer = String::new();
    loop {
        buffer.clear();
        let read = reader.read_line(&mut buffer).await.map_err(|err| {
            AppError::with_detail(
                ErrorCode::HelperUnavailable,
                format!("helper connection failed: {err}"),
            )
        })?;
        if read == 0 {
            return Err(AppError::with_detail(
                ErrorCode::HelperUnavailable,
                "helper closed the connection unexpectedly",
            ));
        }
        let Some(message) = helper::parse_message(buffer.trim_end()) else {
            continue;
        };
        if message.is_terminal() {
            return match message {
                HelperMessage::Error { error } => Err(error),
                other => Ok(other),
            };
        }
        on_message(message);
    }
}

/// Measures system and advanced categories in the elevated helper. `on_message` receives
/// progress and log messages while the scan runs.
pub async fn scan_system(
    exclusions: Vec<String>,
    on_message: impl FnMut(HelperMessage),
) -> AppResult<Vec<CategoryScan>> {
    let reply = call_helper(HelperRequest::ScanSystem { exclusions }, on_message).await?;
    match reply {
        HelperMessage::ScanFinished { categories } => Ok(categories),
        _ => Err(unexpected_response()),
    }
}

/// Cleans system and advanced categories in the elevated helper.
pub async fn clean_system(
    ids: Vec<String>,
    exclusions: Vec<String>,
    on_message: impl FnMut(HelperMessage),
) -> AppResult<CleanSummary> {
    let reply = call_helper(HelperRequest::CleanSystem { ids, exclusions }, on_message).await?;
    match reply {
        HelperMessage::CleanFinished { summary } => Ok(summary),
        _ => Err(unexpected_response()),
    }
}

/// Enables or disables a machine-wide startup entry in the elevated helper.
pub async fn set_startup_enabled(
    source: StartupSource,
    name: String,
    enabled: bool,
) -> AppResult<()> {
    let reply = call_helper(
        HelperRequest::SetStartupEnabled {
            source,
            name,
            enabled,
        },
        |_| {},
    )
    .await?;
    match reply {
        HelperMessage::StartupToggled => Ok(()),
        _ => Err(unexpected_response()),
    }
}

fn send_message(tx: &UnboundedSender<String>, message: HelperMessage) {
    if let Some(line) = helper::encode_line(&message) {
        let _ = tx.send(line);
    }
}

struct PipeEvents {
    tx: UnboundedSender<String>,
}

impl PipeEvents {
    fn send(&self, message: HelperMessage) {
        send_message(&self.tx, message);
    }
}

impl CleanEvents for PipeEvents {
    fn progress(&self, progress: CleanProgress) {
        self.send(HelperMessage::CleanProgress { progress });
    }

    fn log(&self, line: &str) {
        self.send(HelperMessage::Log {
            line: line.to_string(),
        });
    }
}

/// Entry point of the elevated helper mode (`rinse.exe --helper --pipe <name>`).
pub fn run_helper(pipe_name: &str) -> ! {
    let code = match tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
    {
        Ok(runtime) => match runtime.block_on(helper_session(pipe_name)) {
            Ok(()) => 0,
            Err(err) => {
                eprintln!("rinse helper: {err}");
                1
            }
        },
        Err(err) => {
            eprintln!("rinse helper: cannot start the runtime: {err}");
            1
        }
    };
    std::process::exit(code);
}

/// Verifies that the pipe server belongs to the Rinse executable (the non-elevated UI), so a
/// helper started for another process cannot be driven by it.
fn verify_pipe_server(client: &tokio::net::windows::named_pipe::NamedPipeClient) -> AppResult<()> {
    use std::os::windows::io::AsRawHandle;

    use windows::core::PWSTR;
    use windows::Win32::Foundation::{CloseHandle, HANDLE};
    use windows::Win32::System::Pipes::GetNamedPipeServerProcessId;
    use windows::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_FORMAT,
        PROCESS_QUERY_LIMITED_INFORMATION,
    };

    let mut server_pid = 0u32;
    unsafe { GetNamedPipeServerProcessId(HANDLE(client.as_raw_handle()), &mut server_pid) }
        .map_err(|err| {
            AppError::with_detail(
                ErrorCode::HelperUnavailable,
                format!("cannot identify the UI pipe: {err}"),
            )
        })?;
    let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, server_pid) }
        .map_err(|err| {
            AppError::with_detail(
                ErrorCode::HelperUnavailable,
                format!("cannot open the UI process: {err}"),
            )
        })?;
    let mut buffer = vec![0u16; 1024];
    let mut length = buffer.len() as u32;
    let query = unsafe {
        QueryFullProcessImageNameW(
            process,
            PROCESS_NAME_FORMAT(0),
            PWSTR(buffer.as_mut_ptr()),
            &mut length,
        )
    };
    let _ = unsafe { CloseHandle(process) };
    query.map_err(|err| {
        AppError::with_detail(
            ErrorCode::HelperUnavailable,
            format!("cannot read the UI image path: {err}"),
        )
    })?;
    let server_path = String::from_utf16_lossy(&buffer[..length as usize]);
    let own_path = std::env::current_exe().map_err(|err| {
        AppError::with_detail(
            ErrorCode::HelperUnavailable,
            format!("cannot resolve the helper path: {err}"),
        )
    })?;
    if !server_path.eq_ignore_ascii_case(&own_path.to_string_lossy()) {
        return Err(AppError::with_detail(
            ErrorCode::HelperUnavailable,
            format!("helper pipe belongs to an unexpected process: {server_path}"),
        ));
    }
    Ok(())
}

async fn helper_session(pipe_name: &str) -> AppResult<()> {
    if !pipe_name.starts_with(PIPE_PREFIX) {
        return Err(AppError::with_detail(
            ErrorCode::InvalidRequest,
            "invalid helper pipe name",
        ));
    }
    let mut client = None;
    for _ in 0..50 {
        match ClientOptions::new().open(pipe_name) {
            Ok(connected) => {
                client = Some(connected);
                break;
            }
            Err(_) => tokio::time::sleep(Duration::from_millis(100)).await,
        }
    }
    let client = client.ok_or_else(|| {
        AppError::with_detail(
            ErrorCode::HelperUnavailable,
            "cannot connect to the UI pipe",
        )
    })?;
    verify_pipe_server(&client)?;

    let (read_half, write_half) = tokio::io::split(client);
    let mut reader = BufReader::new(read_half);
    let mut line = String::new();
    reader.read_line(&mut line).await.map_err(|err| {
        AppError::with_detail(
            ErrorCode::HelperUnavailable,
            format!("cannot read the helper request: {err}"),
        )
    })?;
    let request = helper::parse_request(line.trim_end()).ok_or_else(|| {
        AppError::with_detail(ErrorCode::InvalidRequest, "invalid helper request")
    })?;

    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<String>();
    let writer = tokio::spawn(async move {
        let mut out = write_half;
        while let Some(line) = rx.recv().await {
            if out.write_all(line.as_bytes()).await.is_err() {
                return;
            }
            if out.write_all(b"\n").await.is_err() {
                return;
            }
        }
        let _ = out.flush().await;
    });

    match request {
        HelperRequest::ScanSystem { exclusions } => {
            let events = PipeEvents { tx: tx.clone() };
            let categories =
                scan::scan_system_categories(&exclusions, &scan::real_env, &|progress| {
                    events.send(HelperMessage::ScanProgress { progress });
                });
            send_message(&tx, HelperMessage::ScanFinished { categories });
        }
        HelperRequest::CleanSystem { ids, exclusions } => {
            let events = PipeEvents { tx: tx.clone() };
            match clean::clean_system_categories(&ids, &exclusions, &events) {
                Ok(summary) => send_message(&tx, HelperMessage::CleanFinished { summary }),
                Err(error) => send_message(&tx, HelperMessage::Error { error }),
            }
        }
        HelperRequest::SetStartupEnabled {
            source,
            name,
            enabled,
        } => {
            if !source.is_machine() {
                send_message(
                    &tx,
                    HelperMessage::Error {
                        error: AppError::with_detail(
                            ErrorCode::InvalidRequest,
                            "only machine-wide startup entries can be changed by the helper",
                        ),
                    },
                );
            } else {
                let result = tokio::task::spawn_blocking(move || {
                    startup::set_enabled(source, &name, enabled, &scan::real_env)
                })
                .await
                .unwrap_or_else(|err| {
                    Err(AppError::with_detail(
                        ErrorCode::Internal,
                        format!("startup task failed: {err}"),
                    ))
                });
                match result {
                    Ok(()) => send_message(&tx, HelperMessage::StartupToggled),
                    Err(error) => send_message(&tx, HelperMessage::Error { error }),
                }
            }
        }
    }

    drop(tx);
    let _ = writer.await;
    Ok(())
}
