//! Shell integration: open items with their default handler and list drives.

use std::path::{Path, PathBuf};

use crate::error::{Error, Result};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DriveKind {
    Fixed,
    Removable,
    Network,
    Optical,
    Ram,
    Unknown,
}

#[derive(Debug, Clone)]
pub struct Drive {
    /// Root path such as `C:\`.
    pub root: PathBuf,
    pub label: String,
    pub file_system: String,
    pub kind: DriveKind,
    pub total_bytes: u64,
    pub free_bytes: u64,
}

/// A plugged-in Windows Portable Device (MTP/PTP smartphone, tablet, camera)
/// exposed under "This PC" without a drive letter.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PortableDevice {
    pub name: String,
    /// Shell parsing name such as `::{20D04FE0-...}\\\?\usb#...`.
    pub parsing_name: String,
}

/// Lists plugged-in portable devices (smartphones, cameras, tablets) that do
/// not have a drive letter.
pub fn list_portable_devices() -> Vec<PortableDevice> {
    imp::list_portable_devices()
}

/// Opens a portable device in File Explorer using its Shell parsing name.
pub fn open_portable_device(parsing_name: &str) -> Result<()> {
    if !is_portable_device_parsing_name(parsing_name) {
        return Err(Error::io(Path::new(parsing_name), std::io::Error::other("invalid portable device path")));
    }
    // Pause the optional Explorer catcher so the user actually gets the device window.
    crate::explorer_catch::pause(std::time::Duration::from_secs(10));
    std::process::Command::new(explorer_exe())
        .arg(parsing_name)
        .spawn()
        .map(|_| ())
        .map_err(|e| Error::io(Path::new(parsing_name), e))
}

/// Returns true when a Shell parsing name belongs to a WPD/MTP/PTP device under This PC.
pub(crate) fn is_portable_device_parsing_name(parsing_name: &str) -> bool {
    let lower = parsing_name.to_ascii_lowercase();
    lower.contains(r"\\?\") && (lower.contains("usb#") || lower.contains("wpdbusenum") || lower.contains("{6ac27878") || lower.contains("{f33fdc04"))
}

/// Opens a file with its associated app, or a folder in its default handler.
pub fn open_path(path: &Path) -> Result<()> {
    imp::open_verb(path, "open")
}

/// Runs a program or script directly (PowerShell `.ps1` scripts launch in
/// PowerShell instead of opening in an editor).
pub fn run_path(path: &Path) -> Result<()> {
    imp::run_path(path)
}

/// Opens a file in an editor: `editor` if given, else the file type's Edit
/// command, else Notepad. Never runs the file itself (scripts stay closed).
pub fn edit_path(path: &Path, editor: Option<&Path>) -> Result<()> {
    if let Some(editor) = editor {
        return std::process::Command::new(editor).arg(path).spawn().map(|_| ()).map_err(|e| Error::io(editor, e));
    }
    imp::open_verb(path, "edit").or_else(|_| std::process::Command::new(system32_exe("notepad.exe")).arg(path).spawn().map(|_| ()).map_err(|e| Error::io(path, e)))
}

/// Opens several files in an editor. A chosen `editor` is started once with every file (so editors that group
/// files into one window do), else each file goes to its type's editor. Stops at the first failure.
pub fn edit_paths(paths: &[PathBuf], editor: Option<&Path>) -> Result<()> {
    match (editor, paths) {
        (_, []) => Ok(()),
        (Some(editor), _) => std::process::Command::new(editor).args(paths).spawn().map(|_| ()).map_err(|e| Error::io(editor, e)),
        (None, _) => paths.iter().try_for_each(|p| edit_path(p, None)),
    }
}

/// Opens a terminal in `dir`: Windows Terminal when it is installed, else PowerShell in its own window.
pub fn open_terminal_at(dir: &Path) -> Result<()> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NEW_CONSOLE: u32 = 0x0000_0010;
        if std::process::Command::new("wt.exe").arg("-d").arg(dir).spawn().is_ok() {
            return Ok(());
        }
        std::process::Command::new(system32_exe(r"WindowsPowerShell\v1.0\powershell.exe")).arg("-NoExit").current_dir(dir).creation_flags(CREATE_NEW_CONSOLE).spawn().map(|_| ()).map_err(|e| Error::io(dir, e))
    }
    #[cfg(not(windows))]
    {
        Err(Error::io(dir, std::io::Error::other("terminals are only supported on Windows")))
    }
}

/// Keeps Windows from sleeping (the screen may still turn off) until called
/// with `false`. Execution state belongs to a thread, so a dedicated thread
/// holds it for as long as it is needed.
pub fn keep_awake(on: bool) {
    use std::sync::Mutex;
    use std::sync::mpsc::{Sender, channel};
    static HOLDER: Mutex<Option<Sender<()>>> = Mutex::new(None);
    let mut holder = HOLDER.lock().unwrap_or_else(|e| e.into_inner());
    match (on, holder.is_some()) {
        (true, false) => {
            let (tx, rx) = channel::<()>();
            std::thread::spawn(move || {
                imp::set_awake(true);
                // Returns when the sender is dropped.
                let _ = rx.recv();
                imp::set_awake(false);
            });
            *holder = Some(tx);
        }
        (false, true) => *holder = None,
        _ => {}
    }
}

/// Opens Windows' font installer for a font file.
pub fn install_font(path: &Path) -> Result<()> {
    imp::open_verb(path, "install")
}

/// Shows Windows' "Open with" dialog for a file. Must be called on the UI
/// thread; `hwnd` is the owning window handle.
pub fn open_with(hwnd: isize, path: &Path) -> Result<()> {
    imp::open_with(hwnd, path)
}

/// Shows Windows' native folder picker dialog. Must be called on the UI thread;
/// `hwnd` is the owning window handle. Returns `Ok(None)` when cancelled.
pub fn pick_folder(hwnd: isize, initial: Option<&Path>) -> Result<Option<PathBuf>> {
    imp::pick_folder(hwnd, initial)
}

/// File types that can be started with administrator rights.
pub fn can_run_as_admin(path: &Path) -> bool {
    let ext = path.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    matches!(ext.as_str(), "exe" | "bat" | "cmd" | "msi" | "ps1" | "com")
}

/// Starts a program or script with administrator rights (Windows asks to confirm).
/// PowerShell scripts run in Windows PowerShell under the user's execution policy.
pub fn run_as_admin(path: &Path) -> Result<()> {
    if !can_run_as_admin(path) {
        return Err(Error::io(path, std::io::Error::other("only programs and scripts can run as administrator")));
    }
    imp::run_as_admin(path)
}

/// Safely ejects a removable drive (`E:\`): flushes, locks and dismounts the
/// volume, then ejects the media. Fails with "in use" if a program holds a
/// file open on it.
pub fn eject_drive(root: &Path) -> Result<()> {
    imp::eject_drive(root)
}

/// System binary by its full path under `%SystemRoot%\System32`, so a
/// same-named binary in CWD or PATH is never hijacked.
pub fn system32_exe(rel: &str) -> std::path::PathBuf {
    let windows = std::env::var_os("SystemRoot").or_else(|| std::env::var_os("windir")).map_or_else(|| std::path::PathBuf::from("C:\\Windows"), std::path::PathBuf::from);
    windows.join("System32").join(rel)
}

/// File Explorer by its full path in the Windows folder, so a program of the same
/// name elsewhere (next to Octopolis, on PATH) is never started instead.
pub fn explorer_exe() -> std::path::PathBuf {
    let windows = std::env::var_os("SystemRoot").or_else(|| std::env::var_os("windir")).map_or_else(|| std::path::PathBuf::from("C:\\Windows"), std::path::PathBuf::from);
    windows.join("explorer.exe")
}

/// Opens Windows Explorer with `path` selected.
pub fn reveal_in_explorer(path: &Path) -> Result<()> {
    let mut arg = std::ffi::OsString::from("/select,");
    arg.push(path.as_os_str());
    // This File Explorer window is wanted: the optional catcher must not hand it back to Octopolis.
    crate::explorer_catch::pause(std::time::Duration::from_secs(10));
    std::process::Command::new(explorer_exe())
        .arg(arg)
        .spawn()
        .map(|_| ())
        .map_err(|e| Error::io(path, e))
}

pub fn list_drives() -> Vec<Drive> {
    imp::list_drives()
}

/// Shows the classic Windows context menu for `paths` (all in one folder) at
/// the mouse position, and runs what the user picks. Must be called on the UI
/// thread. `hwnd` is the owning window handle.
pub fn show_native_menu(hwnd: isize, paths: &[PathBuf]) -> Result<()> {
    imp::show_native_menu(hwnd, paths)
}

/// Stops Windows from showing "There is no disk in the drive" dialogs when
/// an empty card reader or optical drive is queried. Call once at startup.
pub fn suppress_drive_error_dialogs() {
    #[cfg(windows)]
    {
        use windows::Win32::System::Diagnostics::Debug::{SEM_FAILCRITICALERRORS, SEM_NOOPENFILEERRORBOX, SetErrorMode};
        // SAFETY: SetErrorMode only changes this process's error-mode flags.
        unsafe {
            SetErrorMode(SEM_FAILCRITICALERRORS | SEM_NOOPENFILEERRORBOX);
        }
    }
}

#[cfg(windows)]
mod imp {
    use std::path::{Path, PathBuf};

    use windows::Win32::Storage::FileSystem::{
        GetDiskFreeSpaceExW, GetDriveTypeW, GetLogicalDriveStringsW, GetVolumeInformationW,
    };
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
    use windows::core::{PCWSTR, w};

    use super::{Drive, DriveKind};
    use crate::error::{Error, Result};

    // GetDriveTypeW return values.
    const DRIVE_REMOVABLE: u32 = 2;
    const DRIVE_FIXED: u32 = 3;
    const DRIVE_REMOTE: u32 = 4;
    const DRIVE_CDROM: u32 = 5;
    const DRIVE_RAMDISK: u32 = 6;
    /// ShellExecuteW returns a value greater than 32 on success.
    const SHELL_EXECUTE_OK: isize = 32;

    fn wide(s: &std::ffi::OsStr) -> Vec<u16> {
        use std::os::windows::ffi::OsStrExt;
        s.encode_wide().chain(std::iter::once(0)).collect()
    }

    fn from_wide(buf: &[u16]) -> String {
        let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        String::from_utf16_lossy(&buf[..len])
    }

    pub fn set_awake(on: bool) {
        use windows::Win32::System::Power::{ES_CONTINUOUS, ES_SYSTEM_REQUIRED, SetThreadExecutionState};
        let flags = if on { ES_CONTINUOUS | ES_SYSTEM_REQUIRED } else { ES_CONTINUOUS };
        // SAFETY: only changes this thread's power request.
        unsafe { SetThreadExecutionState(flags) };
    }

    pub fn open_verb(path: &Path, verb: &str) -> Result<()> {
        let file = wide(path.as_os_str());
        let verb = wide(std::ffi::OsStr::new(verb));
        let dir = path.parent().map(|p| wide(p.as_os_str()));
        // SAFETY: all strings are NUL-terminated and live across the call.
        let code = unsafe {
            ShellExecuteW(
                None,
                PCWSTR(verb.as_ptr()),
                PCWSTR(file.as_ptr()),
                PCWSTR::null(),
                dir.as_ref().map_or(PCWSTR::null(), |d| PCWSTR(d.as_ptr())),
                SW_SHOWNORMAL,
            )
        };
        if code.0 as isize > SHELL_EXECUTE_OK {
            Ok(())
        } else {
            Err(Error::io(path, std::io::Error::other(format!("the shell could not open it (code {})", code.0 as isize))))
        }
    }

    pub fn open_with(hwnd: isize, path: &Path) -> Result<()> {
        use windows::Win32::Foundation::HWND;
        use windows::Win32::UI::Shell::{OAIF_ALLOW_REGISTRATION, OAIF_EXEC, OAIF_REGISTER_EXT, OPENASINFO, SHOpenWithDialog};
        let file = wide(path.as_os_str());
        let info = OPENASINFO {
            pcszFile: PCWSTR(file.as_ptr()),
            pcszClass: PCWSTR::null(),
            oaifInFlags: OAIF_ALLOW_REGISTRATION | OAIF_REGISTER_EXT | OAIF_EXEC,
        };
        // SAFETY: `file` is NUL-terminated and outlives the modal dialog.
        match unsafe { SHOpenWithDialog(Some(HWND(hwnd as *mut _)), &info) } {
            Ok(()) => Ok(()),
            // Cancelling the dialog is not an error.
            Err(e) if e.code() == windows::Win32::Foundation::ERROR_CANCELLED.to_hresult() => Ok(()),
            Err(e) => Err(Error::io(path, e.into())),
        }
    }

    pub fn pick_folder(hwnd: isize, initial: Option<&Path>) -> Result<Option<PathBuf>> {
        use windows::Win32::Foundation::{ERROR_CANCELLED, HWND};
        use windows::Win32::System::Com::{CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize};
        use windows::Win32::UI::Shell::{
            FOS_FORCEFILESYSTEM, FOS_PATHMUSTEXIST, FOS_PICKFOLDERS, FileOpenDialog, IFileOpenDialog, IShellItem, SHCreateItemFromParsingName,
            SIGDN_FILESYSPATH,
        };
        struct Com(bool);
        impl Drop for Com {
            fn drop(&mut self) {
                if self.0 {
                    // SAFETY: balanced against CoInitializeEx below.
                    unsafe { CoUninitialize() };
                }
            }
        }
        let fallback = initial.unwrap_or_else(|| Path::new(""));
        let fail = |e: windows::core::Error| Error::io(fallback, e.into());
        // SAFETY: STA COM init on UI thread.
        let _com = Com(unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }.is_ok());
        // SAFETY: standard FileOpenDialog CLSID.
        let dialog: IFileOpenDialog = unsafe { CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER) }.map_err(fail)?;
        // SAFETY: setting folder-picker options on the newly created dialog.
        unsafe {
            let opts = dialog.GetOptions().map_err(fail)?;
            dialog.SetOptions(opts | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST).map_err(fail)?;
            if let Some(dir) = initial.filter(|p| p.is_dir()) {
                let w = wide(dir.as_os_str());
                if let Ok(item) = SHCreateItemFromParsingName::<_, _, IShellItem>(PCWSTR(w.as_ptr()), None) {
                    let _ = dialog.SetFolder(&item);
                }
            }
            match dialog.Show(Some(HWND(hwnd as *mut _))) {
                Ok(()) => {}
                Err(e) if e.code() == ERROR_CANCELLED.to_hresult() => return Ok(None),
                Err(e) => return Err(fail(e)),
            }
            let item = dialog.GetResult().map_err(fail)?;
            let ptr = item.GetDisplayName(SIGDN_FILESYSPATH).map_err(fail)?;
            let text = ptr.to_string().unwrap_or_default();
            CoTaskMemFree(Some(ptr.0 as _));
            Ok((!text.is_empty()).then(|| PathBuf::from(text)))
        }
    }

    fn launch_with_verb(path: &Path, verb: PCWSTR, access_denied_msg: Option<&str>) -> Result<()> {
        let is_ps1 = path.extension().is_some_and(|e| e.eq_ignore_ascii_case("ps1"));
        let dir = path.parent().map(|p| wide(p.as_os_str()));
        // A .ps1 opens in an editor by default, so start PowerShell with the script instead.
        let (file, params) = if is_ps1 {
            if !path.is_file() {
                return Err(Error::io(path, std::io::Error::new(std::io::ErrorKind::NotFound, "script file does not exist")));
            }
            let raw = path.to_string_lossy();
            if raw.chars().any(|c| c == '"' || c == '\r' || c == '\n' || c == '\0') {
                return Err(Error::InvalidName("script path contains unsafe characters".into()));
            }
            let mut args = std::ffi::OsString::from("-NoProfile -NoExit -File \"");
            args.push(path.as_os_str());
            args.push("\"");
            let ps = super::system32_exe(r"WindowsPowerShell\v1.0\powershell.exe");
            (wide(ps.as_os_str()), Some(wide(&args)))
        } else {
            (wide(path.as_os_str()), None)
        };
        // SAFETY: all strings are NUL-terminated and live across the call.
        let code = unsafe {
            ShellExecuteW(
                None,
                verb,
                PCWSTR(file.as_ptr()),
                params.as_ref().map_or(PCWSTR::null(), |p| PCWSTR(p.as_ptr())),
                dir.as_ref().map_or(PCWSTR::null(), |d| PCWSTR(d.as_ptr())),
                SW_SHOWNORMAL,
            )
        };
        const SE_ERR_ACCESSDENIED: isize = 5; // also returned when the user says No
        match code.0 as isize {
            c if c > SHELL_EXECUTE_OK => Ok(()),
            SE_ERR_ACCESSDENIED if access_denied_msg.is_some() => Err(Error::io(path, std::io::Error::other(access_denied_msg.unwrap()))),
            c => Err(Error::io(path, std::io::Error::other(format!("Windows could not start it (code {c})")))),
        }
    }

    pub fn run_path(path: &Path) -> Result<()> {
        launch_with_verb(path, w!("open"), None)
    }

    pub fn run_as_admin(path: &Path) -> Result<()> {
        launch_with_verb(path, w!("runas"), Some("administrator rights were not granted"))
    }

    pub fn eject_drive(root: &Path) -> Result<()> {
        use windows::Win32::Foundation::{CloseHandle, GENERIC_READ, GENERIC_WRITE};
        use windows::Win32::Storage::FileSystem::{
            CreateFileW, FILE_FLAGS_AND_ATTRIBUTES, FILE_SHARE_READ, FILE_SHARE_WRITE, FlushFileBuffers, OPEN_EXISTING,
        };
        use windows::Win32::System::IO::DeviceIoControl;
        use windows::Win32::System::Ioctl::{
            FSCTL_DISMOUNT_VOLUME, FSCTL_LOCK_VOLUME, IOCTL_STORAGE_EJECT_MEDIA, IOCTL_STORAGE_MEDIA_REMOVAL, PREVENT_MEDIA_REMOVAL,
        };

        let text = root.to_string_lossy();
        let letter = text.chars().next().filter(|c| c.is_ascii_alphabetic() && text.get(1..2) == Some(":"));
        let Some(letter) = letter else {
            return Err(Error::io(root, std::io::Error::other("only lettered drives can be ejected")));
        };
        let root_w = wide(std::ffi::OsStr::new(&format!("{letter}:\\")));
        // SAFETY: `root_w` is NUL-terminated.
        let kind = unsafe { GetDriveTypeW(PCWSTR(root_w.as_ptr())) };
        if kind != DRIVE_REMOVABLE && kind != DRIVE_CDROM {
            return Err(Error::io(root, std::io::Error::other("only removable drives (USB sticks, memory cards, discs) can be ejected")));
        }
        let volume = wide(std::ffi::OsStr::new(&format!("\\\\.\\{letter}:")));
        let fail = |what: &str, e: windows::core::Error| Error::io(root, std::io::Error::other(format!("{what} ({})", e.message())));
        struct HandleGuard(windows::Win32::Foundation::HANDLE);
        impl Drop for HandleGuard {
            fn drop(&mut self) {
                // SAFETY: `self.0` was opened by CreateFileW.
                let _ = unsafe { CloseHandle(self.0) };
            }
        }
        // SAFETY: `volume` is NUL-terminated; the handle is closed by HandleGuard.
        let handle_guard = HandleGuard(unsafe {
            CreateFileW(PCWSTR(volume.as_ptr()), (GENERIC_READ | GENERIC_WRITE).0, FILE_SHARE_READ | FILE_SHARE_WRITE, None, OPEN_EXISTING, FILE_FLAGS_AND_ATTRIBUTES(0), None)
        }
        .map_err(|e| fail("the drive could not be opened", e))?);
        let handle = handle_guard.0;
        let ioctl = |code: u32, input: Option<(*const std::ffi::c_void, u32)>| -> windows::core::Result<()> {
            let mut returned = 0u32;
            let (ptr, len) = input.map_or((None, 0), |(p, l)| (Some(p), l));
            // SAFETY: `handle` is an open volume handle; `input` points at a live value of `len` bytes.
            unsafe { DeviceIoControl(handle, code, ptr, len, None, 0, Some(&mut returned), None) }
        };
        let result = (|| {
            // SAFETY: flushing an open handle.
            let _ = unsafe { FlushFileBuffers(handle) };
            // Locking fails while a program has a file open; retry briefly for short-lived handles.
            let mut locked = ioctl(FSCTL_LOCK_VOLUME, None);
            for _ in 0..10 {
                if locked.is_ok() {
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(100));
                locked = ioctl(FSCTL_LOCK_VOLUME, None);
            }
            locked.map_err(|e| fail("the drive is in use — close files and programs using it, then try again", e))?;
            ioctl(FSCTL_DISMOUNT_VOLUME, None).map_err(|e| fail("the drive could not be dismounted", e))?;
            let allow = PREVENT_MEDIA_REMOVAL { PreventMediaRemoval: false };
            let _ = ioctl(IOCTL_STORAGE_MEDIA_REMOVAL, Some((&allow as *const _ as *const _, size_of::<PREVENT_MEDIA_REMOVAL>() as u32)));
            ioctl(IOCTL_STORAGE_EJECT_MEDIA, None).map_err(|e| fail("the drive could not be ejected", e))
        })();
        result
    }

    pub fn show_native_menu(hwnd: isize, paths: &[PathBuf]) -> Result<()> {
        use windows::Win32::Foundation::{HWND, POINT};
        use windows::Win32::System::Com::CoTaskMemFree;
        use windows::Win32::UI::Shell::Common::ITEMIDLIST;
        use windows::Win32::UI::Shell::{CMF_NORMAL, CMINVOKECOMMANDINFO, IContextMenu, IShellFolder, SHBindToParent, SHParseDisplayName};
        use windows::Win32::UI::WindowsAndMessaging::{
            CreatePopupMenu, DestroyMenu, GetCursorPos, SetForegroundWindow, TPM_RETURNCMD, TPM_RIGHTBUTTON, TrackPopupMenuEx,
        };
        use windows::core::PCSTR;

        let first = paths.first().ok_or_else(|| Error::NotFound(PathBuf::new()))?;
        let fail = |e: windows::core::Error| Error::io(first, e.into());
        let owner = HWND(hwnd as *mut _);
        let mut absolute: Vec<*mut ITEMIDLIST> = Vec::new();
        let result = (|| -> Result<()> {
            for p in paths {
                let wide = wide(p.as_os_str());
                let mut pidl: *mut ITEMIDLIST = std::ptr::null_mut();
                // SAFETY: `wide` is NUL-terminated; `pidl` receives memory we free below.
                unsafe { SHParseDisplayName(PCWSTR(wide.as_ptr()), None, &mut pidl, 0, None) }.map_err(fail)?;
                absolute.push(pidl);
            }
            let mut children: Vec<*const ITEMIDLIST> = Vec::new();
            let mut folder: Option<IShellFolder> = None;
            for pidl in &absolute {
                let mut child: *mut ITEMIDLIST = std::ptr::null_mut();
                // SAFETY: `pidl` is a valid absolute PIDL; `child` points inside it.
                let parent: IShellFolder = unsafe { SHBindToParent(*pidl, Some(&mut child)) }.map_err(fail)?;
                children.push(child);
                folder.get_or_insert(parent);
            }
            let folder = folder.ok_or_else(|| Error::NotFound(first.clone()))?;
            // SAFETY: the child PIDLs stay valid while `absolute` is alive.
            let menu: IContextMenu = unsafe { folder.GetUIObjectOf(owner, &children, None) }.map_err(fail)?;
            // SAFETY: plain Win32 menu calls on a menu we create and destroy.
            unsafe {
                let popup = CreatePopupMenu().map_err(fail)?;
                let picked = (|| -> Result<i32> {
                    menu.QueryContextMenu(popup, 0, 1, 0x7FFF, CMF_NORMAL).ok().map_err(fail)?;
                    let mut at = POINT::default();
                    GetCursorPos(&mut at).map_err(fail)?;
                    let _ = SetForegroundWindow(owner);
                    Ok(TrackPopupMenuEx(popup, (TPM_RETURNCMD | TPM_RIGHTBUTTON).0, at.x, at.y, owner, None).0)
                })();
                let result = match picked {
                    Ok(cmd) if cmd > 0 => {
                        let info = CMINVOKECOMMANDINFO {
                            cbSize: size_of::<CMINVOKECOMMANDINFO>() as u32,
                            hwnd: owner,
                            // MAKEINTRESOURCE: the verb is the command offset.
                            lpVerb: PCSTR((cmd - 1) as usize as *const u8),
                            nShow: SW_SHOWNORMAL.0,
                            ..Default::default()
                        };
                        menu.InvokeCommand(&info).map_err(fail)
                    }
                    Ok(_) => Ok(()),
                    Err(e) => Err(e),
                };
                let _ = DestroyMenu(popup);
                result
            }
        })();
        for pidl in absolute {
            // SAFETY: allocated by SHParseDisplayName above.
            unsafe { CoTaskMemFree(Some(pidl as *const _)) };
        }
        result
    }

    pub fn list_drives() -> Vec<Drive> {
        let mut buf = [0u16; 512];
        // SAFETY: the buffer is valid for its full length.
        let len = unsafe { GetLogicalDriveStringsW(Some(&mut buf)) } as usize;
        let roots: Vec<String> = buf[..len.min(buf.len())]
            .split(|&c| c == 0)
            .filter(|s| !s.is_empty())
            .map(String::from_utf16_lossy)
            .collect();
        std::thread::scope(|s| {
            let handles: Vec<_> = roots.into_iter().map(|r| s.spawn(move || describe(r))).collect();
            handles.into_iter().filter_map(|h| h.join().ok()).collect()
        })
    }

    pub fn list_portable_devices() -> Vec<super::PortableDevice> {
        use windows::Win32::Foundation::HWND;
        use windows::Win32::System::Com::{COINIT_APARTMENTTHREADED, CoInitializeEx, CoTaskMemFree, CoUninitialize};
        use windows::Win32::UI::Shell::Common::{ITEMIDLIST, STRRET};
        use windows::Win32::UI::Shell::{
            FOLDERID_ComputerFolder, IShellFolder, SHCONTF_FOLDERS,
            SHGDN_FORPARSING, SHGDN_NORMAL, SHGetDesktopFolder, SHGetKnownFolderIDList, StrRetToStrW,
        };
        use windows::core::PWSTR;

        const SFGAO_FOLDER: u32 = 0x2000_0000;
        const SFGAO_FILESYSTEM: u32 = 0x4000_0000;

        struct Com(bool);
        impl Drop for Com {
            fn drop(&mut self) {
                if self.0 {
                    // SAFETY: balanced against CoInitializeEx below.
                    unsafe { CoUninitialize() };
                }
            }
        }

        fn strret_to_string(sr: &mut STRRET) -> String {
            let mut ptr = PWSTR::null();
            // SAFETY: StrRetToStrW allocates a CoTaskMem buffer which we free below.
            if unsafe { StrRetToStrW(sr, None, &mut ptr) }.is_ok() && !ptr.is_null() {
                let s = unsafe { ptr.to_string() }.unwrap_or_default();
                unsafe { CoTaskMemFree(Some(ptr.0 as *const _)) };
                s
            } else {
                String::new()
            }
        }

        let mut out = Vec::new();
        // SAFETY: STA COM initialization for Shell namespace enumeration.
        let _com = Com(unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }.is_ok());

        let Ok(computer_pidl) = (unsafe { SHGetKnownFolderIDList(&FOLDERID_ComputerFolder, Default::default(), None) }) else {
            return out;
        };

        let enumerate = (|| {
            let desktop: IShellFolder = unsafe { SHGetDesktopFolder() }.ok()?;
            let computer: IShellFolder = unsafe { desktop.BindToObject(computer_pidl, None) }.ok()?;
            let mut enum_id = None;
            if unsafe { computer.EnumObjects(HWND::default(), SHCONTF_FOLDERS.0 as u32, &mut enum_id) }.is_err() {
                return None;
            }
            let enum_id = enum_id?;

            loop {
                let mut child: [*mut ITEMIDLIST; 1] = [std::ptr::null_mut()];
                let mut fetched = 0u32;
                let hr = unsafe { enum_id.Next(&mut child, Some(&mut fetched)) };
                if hr.is_err() || fetched == 0 || child[0].is_null() {
                    break;
                }
                let item_pidl = child[0];
                let mut attrs: u32 = SFGAO_FILESYSTEM | SFGAO_FOLDER;
                let items = [item_pidl as *const ITEMIDLIST];
                let _ = unsafe { computer.GetAttributesOf(&items, &mut attrs) };

                // Skip normal drive letters (already listed by `list_drives`).
                if (attrs & SFGAO_FOLDER) != 0 && (attrs & SFGAO_FILESYSTEM) == 0 {
                    let mut parsing_sr = STRRET::default();
                    if unsafe { computer.GetDisplayNameOf(item_pidl, SHGDN_FORPARSING, &mut parsing_sr) }.is_ok() {
                        let parsing_name = strret_to_string(&mut parsing_sr);
                        if super::is_portable_device_parsing_name(&parsing_name) {
                            let mut name_sr = STRRET::default();
                            if unsafe { computer.GetDisplayNameOf(item_pidl, SHGDN_NORMAL, &mut name_sr) }.is_ok() {
                                let name = strret_to_string(&mut name_sr);
                                if !name.is_empty() {
                                    out.push(super::PortableDevice { name, parsing_name });
                                }
                            }
                        }
                    }
                }
                // SAFETY: PIDL was allocated by IEnumIDList::Next.
                unsafe { CoTaskMemFree(Some(item_pidl as *const _)) };
            }
            Some(())
        })();
        let _ = enumerate;
        // SAFETY: PIDL was allocated by SHGetKnownFolderIDList.
        unsafe { CoTaskMemFree(Some(computer_pidl as *const _)) };
        out
    }

    fn describe(root: String) -> Drive {
        let root_w: Vec<u16> = root.encode_utf16().chain(std::iter::once(0)).collect();
        let root_p = PCWSTR(root_w.as_ptr());
        // SAFETY: `root_w` is NUL-terminated for every call below.
        let kind = match unsafe { GetDriveTypeW(root_p) } {
            DRIVE_FIXED => DriveKind::Fixed,
            DRIVE_REMOVABLE => DriveKind::Removable,
            DRIVE_REMOTE => DriveKind::Network,
            DRIVE_CDROM => DriveKind::Optical,
            DRIVE_RAMDISK => DriveKind::Ram,
            _ => DriveKind::Unknown,
        };
        let mut label = [0u16; 261];
        let mut fs_name = [0u16; 261];
        // Empty optical drives fail here; that just leaves the label blank.
        let _ = unsafe { GetVolumeInformationW(root_p, Some(&mut label), None, None, None, Some(&mut fs_name)) };
        let (mut free, mut total) = (0u64, 0u64);
        let _ = unsafe { GetDiskFreeSpaceExW(root_p, Some(&mut free), Some(&mut total), None) };
        Drive {
            root: PathBuf::from(&root),
            label: from_wide(&label),
            file_system: from_wide(&fs_name),
            kind,
            total_bytes: total,
            free_bytes: free,
        }
    }
}

#[cfg(not(windows))]
mod imp {
    use std::path::{Path, PathBuf};

    use super::{Drive, DriveKind};
    use crate::error::{Error, Result};

    pub fn show_native_menu(_: isize, _: &[PathBuf]) -> Result<()> {
        Ok(())
    }

    pub fn open_with(_: isize, path: &Path) -> Result<()> {
        open_path(path)
    }

    pub fn pick_folder(_: isize, _: Option<&Path>) -> Result<Option<PathBuf>> {
        Ok(None)
    }

    pub fn run_path(path: &Path) -> Result<()> {
        open_path(path)
    }

    pub fn run_as_admin(path: &Path) -> Result<()> {
        Err(Error::io(path, std::io::Error::other("not supported on this system")))
    }

    pub fn eject_drive(root: &Path) -> Result<()> {
        Err(Error::io(root, std::io::Error::other("not supported on this system")))
    }

    pub fn set_awake(_: bool) {}

    pub fn open_verb(path: &Path, _: &str) -> Result<()> {
        std::process::Command::new("xdg-open").arg(path).spawn().map(|_| ()).map_err(|e| Error::io(path, e))
    }

    pub fn list_drives() -> Vec<Drive> {
        vec![Drive {
            root: PathBuf::from("/"),
            label: String::new(),
            file_system: String::new(),
            kind: DriveKind::Fixed,
            total_bytes: 0,
            free_bytes: 0,
        }]
    }

    pub fn list_portable_devices() -> Vec<super::PortableDevice> {
        Vec::new()
    }
}

#[cfg(all(test, windows))]
mod tests {
    #[test]
    fn recognizes_portable_device_parsing_names() {
        assert!(super::is_portable_device_parsing_name(
            r"::{20D04FE0-3AEA-1069-A2D8-08002B30309D}\\\?\usb#vid_18d1&pid_4ee1#abc#{6ac27878-a6fa-4155-ba85-f98f491d4f33}"
        ));
        assert!(super::is_portable_device_parsing_name(
            r"::{20D04FE0-3AEA-1069-A2D8-08002B30309D}\\\?\swd#wpdbusenum#_??_usb#vid_04e8#{f33fdc04-d1ac-4e8e-9a30-19bbd4b108ae}"
        ));
        assert!(!super::is_portable_device_parsing_name(r"C:\"));
        assert!(!super::is_portable_device_parsing_name(r"::{26EE0668-A00A-44D7-9371-BEB064C98683}"));
    }

    #[test]
    fn lists_at_least_the_system_drive() {
        let drives = super::list_drives();
        let sys = std::env::var("SystemDrive").unwrap_or_else(|_| "C:".into());
        assert!(
            drives.iter().any(|d| d.root.to_string_lossy().eq_ignore_ascii_case(&format!("{sys}\\"))),
            "{drives:?}"
        );
        assert!(drives.iter().any(|d| d.total_bytes > 0));
    }

    #[test]
    fn only_programs_and_scripts_run_as_admin() {
        use std::path::Path;
        assert!(super::can_run_as_admin(Path::new("C:\\x\\setup.EXE")));
        assert!(super::can_run_as_admin(Path::new("C:\\x\\fix.ps1")));
        assert!(!super::can_run_as_admin(Path::new("C:\\x\\notes.txt")));
        assert!(super::run_as_admin(Path::new("C:\\x\\notes.txt")).is_err());
    }

    #[test]
    fn eject_refuses_non_drive_paths() {
        assert!(super::eject_drive(std::path::Path::new("\\\\server\\share")).is_err());
        // The system drive is fixed, so it is refused before anything touches it.
        let sys = std::env::var("SystemDrive").unwrap_or_else(|_| "C:".into());
        let err = super::eject_drive(std::path::Path::new(&format!("{sys}\\"))).unwrap_err();
        assert!(err.to_string().contains("removable"), "{err}");
    }
}
