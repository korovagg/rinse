//! Runs console tools (`powercfg`, `takeown`, `icacls`, `vssadmin`) without flashing a window and
//! decodes their output.

use std::io;
use std::process::{Command, Stdio};

use crate::decode::decode_console_bytes;

const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Clone)]
pub struct CmdOutput {
    pub success: bool,
    pub code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
}

impl CmdOutput {
    /// Short single-line description of the failure, for `AppError::detail`.
    pub fn failure_detail(&self, program: &str) -> String {
        let stderr = self.stderr.trim();
        let stdout = self.stdout.trim();
        let text = if !stderr.is_empty() { stderr } else { stdout };
        let text: String = text.chars().take(600).collect();
        match self.code {
            Some(code) if text.is_empty() => format!("{program} exited with code {code}"),
            Some(code) => format!("{program} exited with code {code}: {text}"),
            None if text.is_empty() => format!("{program} was terminated"),
            None => format!("{program} was terminated: {text}"),
        }
    }
}

/// Runs `program` with `args`, hidden, waiting for it to finish.
pub fn run_hidden(program: &str, args: &[&str]) -> io::Result<CmdOutput> {
    let mut cmd = Command::new(program);
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let output = cmd.output()?;
    Ok(CmdOutput {
        success: output.status.success(),
        code: output.status.code(),
        stdout: decode_console_bytes(&output.stdout),
        stderr: decode_console_bytes(&output.stderr),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[cfg(windows)]
    fn captures_output_and_exit_code() {
        let out = run_hidden("cmd.exe", &["/C", "echo hello & exit /b 3"]).unwrap();
        assert!(!out.success);
        assert_eq!(out.code, Some(3));
        assert!(out.stdout.contains("hello"));
        assert!(out.failure_detail("cmd.exe").contains("code 3"));
    }
}
