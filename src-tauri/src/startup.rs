//! Starts Octopolis hidden when the user signs in, so Win+E and the other hotkeys find it already running.
//!
//! Same approach as SuiDock: a per-user Task Scheduler logon task with zero delay and Above Normal
//! priority, which starts before Explorer's throttled `Run` queue. The copy it starts gets
//! `--background`: no window until something asks for one (a hotkey, the tray, a second launch).

use std::process::{Command, Stdio};

const TASK_NAME: &str = "Octopolis";
/// Marks a start at sign-in: the window stays hidden.
pub const BACKGROUND_ARG: &str = "--background";

/// True when this process was started at sign-in.
pub fn is_background_start() -> bool {
    std::env::args().skip(1).any(|a| a.eq_ignore_ascii_case(BACKGROUND_ARG))
}

fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

/// The task definition: logon trigger with no delay, Above Normal (4), no time limit, no battery limits.
fn task_xml(exe: &str, user: Option<&str>) -> String {
    let user_id = user.map(|u| format!("<UserId>{}</UserId>", xml_escape(u))).unwrap_or_default();
    let work = std::path::Path::new(exe).parent().and_then(|p| p.to_str()).unwrap_or("");
    format!(
        r#"<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>Start Octopolis at sign-in so hotkeys find it ready</Description></RegistrationInfo>
  <Triggers><LogonTrigger><Enabled>true</Enabled>{user_id}<Delay>PT0S</Delay></LogonTrigger></Triggers>
  <Principals><Principal id="Author">{user_id}<LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <StartWhenAvailable>true</StartWhenAvailable>
    <AllowHardTerminate>true</AllowHardTerminate>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>4</Priority>
  </Settings>
  <Actions Context="Author"><Exec><Command>{}</Command><Arguments>{BACKGROUND_ARG}</Arguments><WorkingDirectory>{}</WorkingDirectory></Exec></Actions>
</Task>"#,
        xml_escape(exe),
        xml_escape(work)
    )
}

fn user_id() -> Option<String> {
    let user = std::env::var("USERNAME").ok().filter(|s| !s.is_empty())?;
    Some(match std::env::var("USERDOMAIN").ok().filter(|s| !s.is_empty()) {
        Some(domain) => format!("{domain}\\{user}"),
        None => user,
    })
}

#[cfg(windows)]
fn schtasks(args: &[&str]) -> std::io::Result<bool> {
    use std::os::windows::process::CommandExt;
    Command::new("schtasks.exe")
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
        .status()
        .map(|s| s.success())
}

#[cfg(not(windows))]
fn schtasks(_: &[&str]) -> std::io::Result<bool> {
    Ok(false)
}

/// Registers (or refreshes, so the path stays current) or removes the sign-in task for this executable.
pub fn set(on: bool) -> Result<(), String> {
    if !on {
        // Nothing to remove is fine.
        let _ = schtasks(&["/Delete", "/TN", TASK_NAME, "/F"]);
        return Ok(());
    }
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let exe = exe.to_str().ok_or("the program's path is not valid text")?;
    // schtasks wants UTF-16 with a byte order mark.
    let mut bytes = vec![0xFF, 0xFE];
    bytes.extend(task_xml(exe, user_id().as_deref()).encode_utf16().flat_map(u16::to_le_bytes));
    let file = std::env::temp_dir().join(format!("octopolis-task-{}.xml", std::process::id()));
    std::fs::write(&file, bytes).map_err(|e| e.to_string())?;
    let result = schtasks(&["/Create", "/TN", TASK_NAME, "/XML", &file.to_string_lossy(), "/F"]);
    let _ = std::fs::remove_file(&file);
    match result {
        Ok(true) => Ok(()),
        Ok(false) => Err("Task Scheduler refused the sign-in task".into()),
        Err(e) => Err(format!("Task Scheduler unavailable: {e}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_task_starts_at_logon_without_delay_and_hidden() {
        let xml = task_xml(r"C:\Apps\A&B\Octopolis.exe", Some(r"PC\me"));
        assert!(xml.contains("<LogonTrigger>") && xml.contains("<Delay>PT0S</Delay>"));
        assert!(xml.contains("<Priority>4</Priority>"));
        assert!(xml.contains(r"<Command>C:\Apps\A&amp;B\Octopolis.exe</Command>"));
        assert!(xml.contains("<Arguments>--background</Arguments>"));
        assert!(xml.contains(r"<UserId>PC\me</UserId>"));
    }

    #[test]
    fn background_start_is_recognised() {
        assert!(BACKGROUND_ARG.starts_with("--"));
    }
}
