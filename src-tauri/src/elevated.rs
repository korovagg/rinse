//! Privileged helper: the UI process runs non-elevated and starts the same executable with
//! `--helper --pipe <name>` through UAC (`runas`). The helper executes privileged operations
//! (measuring and cleaning system/advanced categories, changing machine-wide startup entries) and
//! streams NDJSON messages over a named pipe. It only accepts category ids and startup entry
//! identifiers — never filesystem paths to delete. While a scan or clean job runs, the UI can send
//! a `cancel` control message over the same pipe.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, WriteHalf};
use tokio::net::windows::named_pipe::{ClientOptions, NamedPipeServer, ServerOptions};
use tokio::sync::mpsc::UnboundedSender;

use rinse_core::clean::{self, CleanEvents};
use rinse_core::errors::{AppError, AppResult, ErrorCode};
use rinse_core::helper::{self, HelperControl, HelperMessage, HelperRequest};
use rinse_core::model::{CleanProgress, CleanSummary, ScanOutcome, StartupSource};
use rinse_core::state::ControlFlags;
use rinse_core::{scan, startup};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(120);
/// HRESULT_FROM_WIN32(ERROR_CANCELLED): the user declined the UAC prompt.
const HRESULT_CANCELLED: i32 = 0x8007_04C7u32 as i32;
const PIPE_PREFIX: &str = r"\\.\pipe\rinse-helper-";

/// Holds the control channel to the currently running elevated helper, so cancel commands can
/// reach it while it executes a scan or clean job. A cancel requested before the helper has
/// connected (for example while the UAC prompt is still open) is kept as a pending flag and
/// delivered as soon as the control channel is installed.
#[derive(Default)]
pub struct HelperControlState {
    sender: Mutex<Option<UnboundedSender<HelperControl>>>,
    pending_cancel: AtomicBool,
}

impl HelperControlState {
    pub fn send(&self, control: HelperControl) {
        let sender = lock(&self.sender);
        match sender.as_ref() {
            Some(sender) => {
                let _ = sender.send(control);
            }
            None => {
                if matches!(control, HelperControl::Cancel) {
                    self.pending_cancel.store(true, Ordering::SeqCst);
                }
            }
        }
    }

    /// Clears a pending cancel left over from an earlier operation when a new helper-backed
    /// command starts (or a startup toggle is requested).
    pub fn reset_pending_cancel(&self) {
        self.pending_cancel.store(false, Ordering::SeqCst);
    }

    /// Installs the control channel for one helper call. Returns the guard and whether a cancel
    /// was already requested before the helper connected; in that case the control message is
    /// queued immediately after the request (and the request itself is marked cancelled so the
    /// helper starts with its flags set and does no work).
    fn install(&self, sender: UnboundedSender<HelperControl>) -> (ControlSenderGuard<'_>, bool) {
        let mut slot = lock(&self.sender);
        *slot = Some(sender.clone());
        let pending = self.pending_cancel.swap(false, Ordering::SeqCst);
        if pending {
            let _ = sender.send(HelperControl::Cancel);
        }
        (ControlSenderGuard { state: self }, pending)
    }
}

struct ControlSenderGuard<'a> {
    state: &'a HelperControlState,
}

impl Drop for ControlSenderGuard<'_> {
    fn drop(&mut self) {
        *lock(&self.state.sender) = None;
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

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

async fn write_loop(
    mut write_half: WriteHalf<NamedPipeServer>,
    request_line: String,
    mut controls: tokio::sync::mpsc::UnboundedReceiver<HelperControl>,
) {
    if write_half.write_all(request_line.as_bytes()).await.is_err() {
        return;
    }
    let _ = write_half.flush().await;
    while let Some(control) = controls.recv().await {
        let Some(line) = helper::encode_line(&control) else {
            continue;
        };
        if write_half.write_all(line.as_bytes()).await.is_err() {
            return;
        }
        if write_half.write_all(b"\n").await.is_err() {
            return;
        }
        let _ = write_half.flush().await;
    }
}

/// Launches the helper, sends one request and forwards non-terminal messages until the helper
/// replies with a terminal message (or an error). While the helper runs, control messages can be
/// sent over the same pipe through `control`.
async fn call_helper<F>(
    mut request: HelperRequest,
    control: Option<&HelperControlState>,
    mut on_message: F,
) -> AppResult<HelperMessage>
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

    let (read_half, write_half) = tokio::io::split(server);
    let (control_tx, control_rx) = tokio::sync::mpsc::unbounded_channel();
    let (control_guard, pending_cancel) = if let Some(state) = control {
        let (guard, pending) = state.install(control_tx);
        (Some(guard), pending)
    } else {
        drop(control_tx);
        (None, false)
    };
    if pending_cancel {
        // Cancellation arrived before the helper connected: include it in the request so the
        // helper starts with its cancel flags already set and does no work.
        request.mark_cancelled();
    }
    let mut line = serde_json::to_string(&request).map_err(|err| {
        AppError::with_detail(
            ErrorCode::Internal,
            format!("cannot encode the helper request: {err}"),
        )
    })?;
    line.push('\n');
    let writer = tokio::spawn(write_loop(write_half, line, control_rx));

    let result = async {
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
    .await;

    drop(control_guard);
    writer.abort();
    result
}

/// Measures system and advanced categories in the elevated helper. `on_message` receives
/// progress and log messages while the scan runs.
pub async fn scan_system(
    exclusions: Vec<String>,
    control: &HelperControlState,
    on_message: impl FnMut(HelperMessage),
) -> AppResult<ScanOutcome> {
    let reply = call_helper(
        HelperRequest::ScanSystem {
            exclusions,
            cancelled: false,
        },
        Some(control),
        on_message,
    )
    .await?;
    match reply {
        HelperMessage::ScanFinished {
            categories,
            cancelled,
        } => Ok(ScanOutcome {
            categories,
            cancelled,
        }),
        _ => Err(unexpected_response()),
    }
}

/// Cleans system and advanced categories in the elevated helper.
pub async fn clean_system(
    ids: Vec<String>,
    exclusions: Vec<String>,
    control: &HelperControlState,
    on_message: impl FnMut(HelperMessage),
) -> AppResult<CleanSummary> {
    let reply = call_helper(
        HelperRequest::CleanSystem {
            ids,
            exclusions,
            cancelled: false,
        },
        Some(control),
        on_message,
    )
    .await?;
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
        None,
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

    // Control messages (`cancel`) can arrive on the same pipe while the job runs. A request
    // marked cancelled means cancel was requested before the helper connected: start with the
    // flags already set so no category is measured or cleaned.
    let flags = ControlFlags::default();
    if request.is_cancelled() {
        flags.cancel_all();
    }
    let reader_flags = flags.clone();
    let control_reader = tokio::spawn(async move {
        let mut buffer = String::new();
        loop {
            buffer.clear();
            match reader.read_line(&mut buffer).await {
                Ok(0) | Err(_) => break,
                Ok(_) => {
                    if let Some(control) = helper::parse_control(buffer.trim_end()) {
                        match control {
                            HelperControl::Cancel => reader_flags.cancel_all(),
                        }
                    }
                }
            }
        }
    });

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
        HelperRequest::ScanSystem { exclusions, .. } => {
            let events = PipeEvents { tx: tx.clone() };
            let outcome =
                scan::scan_system_categories(&exclusions, &scan::real_env, &flags, &|progress| {
                    events.send(HelperMessage::ScanProgress { progress });
                });
            send_message(
                &tx,
                HelperMessage::ScanFinished {
                    categories: outcome.categories,
                    cancelled: outcome.cancelled,
                },
            );
        }
        HelperRequest::CleanSystem {
            ids, exclusions, ..
        } => {
            let events = PipeEvents { tx: tx.clone() };
            match clean::clean_system_categories(&ids, &exclusions, &flags, &events) {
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

    control_reader.abort();
    drop(tx);
    let _ = writer.await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cancel_before_the_helper_connects_is_delivered_when_the_control_channel_installs() {
        let state = HelperControlState::default();
        state.reset_pending_cancel();
        // No helper is connected yet (UAC prompt still open).
        state.send(HelperControl::Cancel);

        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let (guard, pending) = state.install(tx);
        assert!(pending);
        assert_eq!(rx.try_recv().ok(), Some(HelperControl::Cancel));
        drop(guard);
    }

    #[test]
    fn resetting_at_the_start_of_a_new_operation_discards_a_stale_pending_cancel() {
        let state = HelperControlState::default();
        state.send(HelperControl::Cancel);
        state.reset_pending_cancel();

        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let (guard, pending) = state.install(tx);
        assert!(!pending);
        assert!(rx.try_recv().is_err());
        drop(guard);
    }

    #[test]
    fn cancel_after_install_is_sent_immediately() {
        let state = HelperControlState::default();
        state.reset_pending_cancel();
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let (guard, pending) = state.install(tx);
        assert!(!pending);
        state.send(HelperControl::Cancel);
        assert_eq!(rx.try_recv().ok(), Some(HelperControl::Cancel));
        drop(guard);
    }
}
