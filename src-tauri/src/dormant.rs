//! Lets the WebView give memory back while nobody can see the window, and keeps the page alive.
//!
//! Hidden to the tray or minimized, the page asks WebView2 for its low memory
//! target, which trims caches and the working set of its processes. Showing the
//! window again restores the normal target and makes the page paint again.
//!
//! Window events and the summon hotkey arrive on different threads, so nothing here
//! decides from the caller's point of view: every call queues one job on the UI thread,
//! and the job looks at the window as it is by then. Jobs run in order, so the last one
//! always reflects the latest state and a stale "hide" can never be applied after a "show".
//! A WebView2 process that dies or hangs is reloaded, so the window never stays blank.

use std::sync::atomic::{AtomicBool, Ordering};

use tauri::{AppHandle, Manager};

/// Whether the WebView is on the low target. Only touched from the UI thread.
static LOW: AtomicBool = AtomicBool::new(false);

/// Matches the WebView's memory target to whether the main window can be seen.
/// Cheap to call on every window event.
pub fn sync(app: &AppHandle) {
    sync_with(app, false);
}

/// After an explicit show (second launch, tray, summon, Win+E): as [`sync`], and
/// the page is always told to draw again, even when the low-target bookkeeping
/// says it never left. A page that sat hidden must never stay blank once shown.
pub fn wake(app: &AppHandle) {
    sync_with(app, true);
}

fn sync_with(app: &AppHandle, force_repaint: bool) {
    let Some(w) = app.get_webview_window("main") else { return };
    let hwnd = w.hwnd().map_or(0, |h| h.0 as isize);
    let _ = w.with_webview(move |wv| {
        // Looked at here, on the UI thread, at the moment the change is made (straight from Windows, so Tauri's own
        // window calls aren't re-entered from inside this one).
        let unseen = !window_visible(hwnd);
        let was_low = LOW.swap(unseen, Ordering::AcqRel);
        if unseen == was_low && unseen {
            return;
        }
        // A visible window always gets the normal target again, even when nothing seems to have changed:
        // setting it is harmless, and it repairs any state that went out of step.
        set_low_memory(&wv, unseen, repaint_needed(unseen, was_low, force_repaint));
    });
}

/// Whether the page must be told to draw: it is visible now, and it was on the low
/// target or the window was just shown on purpose.
fn repaint_needed(unseen: bool, was_low: bool, force: bool) -> bool {
    !unseen && (was_low || force)
}

/// Whether the window is shown and not minimized.
#[cfg(windows)]
fn window_visible(hwnd: isize) -> bool {
    #[link(name = "user32")]
    unsafe extern "system" {
        fn IsWindowVisible(hwnd: isize) -> i32;
        fn IsIconic(hwnd: isize) -> i32;
    }
    // SAFETY: both calls only read the state of a window handle; a stale handle just reports "not visible".
    hwnd != 0 && unsafe { IsWindowVisible(hwnd) != 0 && IsIconic(hwnd) == 0 }
}

#[cfg(not(windows))]
fn window_visible(_: isize) -> bool {
    true
}

#[cfg(windows)]
fn set_low_memory(wv: &tauri::webview::PlatformWebview, low: bool, repaint: bool) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL, ICoreWebView2_19,
    };
    use windows_core::Interface;
    let level = if low { COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW } else { COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL };
    // SAFETY: plain COM calls on the live controller, made on the thread that owns it (with_webview runs there).
    // An older WebView2 runtime without ICoreWebView2_19 just keeps its normal target.
    unsafe {
        let controller = wv.controller();
        if let Ok(core) = controller.CoreWebView2()
            && let Ok(v19) = core.cast::<ICoreWebView2_19>()
        {
            let _ = v19.SetMemoryUsageTargetLevel(level);
        }
        if repaint {
            // Coming back from the low target can leave the page showing nothing until it is told to draw again.
            let _ = controller.SetIsVisible(false);
            let _ = controller.SetIsVisible(true);
            let _ = controller.NotifyParentWindowPositionChanged();
        }
    }
}

#[cfg(not(windows))]
fn set_low_memory(_: &tauri::webview::PlatformWebview, _: bool, _: bool) {}

/// Reloads the page when WebView2's renderer or browser process exits or stops responding,
/// instead of leaving a blank window until the app is restarted.
pub fn watch_failures(app: &AppHandle) {
    let Some(w) = app.get_webview_window("main") else { return };
    let app = app.clone();
    let _ = w.with_webview(move |wv| watch(wv, app));
}

/// Formats the `cmd.exe /C` command line for [`relaunch`], keeping quotes intact for paths with spaces.
#[cfg(any(windows, test))]
fn relaunch_cmd_arg(exe: &std::path::Path, background: bool) -> String {
    let extra = if background { " --background" } else { "" };
    format!(r#"/C "ping -n 3 127.0.0.1 >NUL & start "" "{}"{extra}""#, exe.display())
}

/// WebView2 can't reload once its browser process is gone (the window stays blank), so start a fresh copy
/// of the app and exit this one. The copy carries a marker so a crash loop can't relaunch forever.
#[cfg(windows)]
fn relaunch(app: &AppHandle) -> bool {
    use std::os::windows::process::CommandExt;
    const MARK: &str = "OCTOPOLIS_RELAUNCHED";
    if std::env::var_os(MARK).is_some() {
        return false;
    }
    let Ok(exe) = std::env::current_exe() else { return false };
    let background = app
        .get_webview_window("main")
        .and_then(|w| w.hwnd().ok())
        .is_some_and(|h| !window_visible(h.0 as isize));
    // Waits a moment so this process has released the single-instance lock before the copy starts.
    // `raw_arg` is required because Rust's `.args()` escapes `"` as `\"`, which breaks `cmd.exe /C` on paths with spaces.
    let ok = std::process::Command::new("cmd.exe")
        .raw_arg(relaunch_cmd_arg(&exe, background))
        .env(MARK, "1")
        .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
        .spawn()
        .is_ok();
    if ok {
        app.exit(0);
    }
    ok
}

/// Checks if a known conflicting global hook DLL is loaded in this process.
#[cfg(windows)]
fn detect_hook_cause() -> Option<&'static str> {
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetModuleHandleW(lpModuleName: *const u16) -> isize;
    }
    const RTSS: &[u16] = &[
        b'R' as u16, b'T' as u16, b'S' as u16, b'S' as u16,
        b'H' as u16, b'o' as u16, b'o' as u16, b'k' as u16, b's' as u16,
        b'6' as u16, b'4' as u16, b'.' as u16, b'd' as u16, b'l' as u16, b'l' as u16, 0,
    ];
    // SAFETY: GetModuleHandleW only queries whether the DLL is already mapped into this process.
    if unsafe { GetModuleHandleW(RTSS.as_ptr()) } != 0 {
        return Some("RivaTuner Statistics Server (RTSSHooks64.dll)");
    }
    None
}

#[cfg(not(windows))]
fn detect_hook_cause() -> Option<&'static str> {
    None
}

/// Returns the name of a known conflicting global hook DLL loaded in this process, if any.
#[tauri::command]
pub fn conflicting_hook() -> Option<String> {
    detect_hook_cause().map(str::to_string)
}

/// Records an attempt in `history` if fewer than `max_in_window` attempts occurred within `window`.
fn take_retry_slot(history: &std::sync::Mutex<Vec<std::time::Instant>>, max_in_window: usize, window: std::time::Duration) -> bool {
    let mut recent = history.lock().unwrap_or_else(|e| e.into_inner());
    recent.retain(|t| t.elapsed() < window);
    if recent.len() >= max_in_window {
        return false;
    }
    recent.push(std::time::Instant::now());
    true
}

/// Logs an unrecoverable WebView2 failure, notifies the user if the window is visible, and exits
/// instead of leaving the window stuck on a blank screen.
#[cfg(windows)]
fn show_crash_and_exit(app: &AppHandle, kind: i32) {
    let hook = detect_hook_cause();
    if let Some(name) = hook {
        crate::diag::write("error", &format!("WebView2 process failed repeatedly (kind {kind}); {name} is hooked into the process"));
    } else {
        crate::diag::write("error", &format!("WebView2 process failed repeatedly (kind {kind}) and could not recover"));
    }
    let visible = app
        .get_webview_window("main")
        .and_then(|w| w.hwnd().ok())
        .is_some_and(|h| window_visible(h.0 as isize));
    if visible {
        #[link(name = "user32")]
        unsafe extern "system" {
            fn MessageBoxW(hwnd: isize, text: *const u16, caption: *const u16, utype: u32) -> i32;
        }
        let body = if let Some(name) = hook {
            format!(
                "Octopolis's WebView2 browser process crashed repeatedly and could not recover.\n\n                 {name} is hooked into Octopolis and is known to crash WebView2.\n                 Add octopolis.exe and msedgewebview2.exe to RTSS exclusions (or set Application detection level to None), then reopen Octopolis."
            )
        } else {
            "Octopolis's WebView2 browser process crashed repeatedly and could not recover.\n\n             Check the diagnostics log in %LOCALAPPDATA%\\app.octopolis.explorer\\logs for details."
                .to_string()
        };
        let mut text: Vec<u16> = body.encode_utf16().chain(std::iter::once(0)).collect();
        let caption: Vec<u16> = "Octopolis".encode_utf16().chain(std::iter::once(0)).collect();
        // MB_OK (0) | MB_ICONERROR (0x10) | MB_SETFOREGROUND (0x10000)
        // SAFETY: `text` and `caption` are null-terminated UTF-16 buffers valid for the duration of the call.
        unsafe {
            MessageBoxW(0, text.as_mut_ptr(), caption.as_ptr(), 0x0001_0010);
        }
    }
    app.exit(1);
}

#[cfg(windows)]
fn recreate_main_window(app: &AppHandle, kind: i32) {
    let was_visible = app
        .get_webview_window("main")
        .and_then(|w| w.hwnd().ok())
        .is_some_and(|h| window_visible(h.0 as isize));
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.destroy();
    }
    match crate::create_main_window(app, was_visible) {
        Ok(_) => {
            LOW.store(false, Ordering::Release);
            watch_failures(app);
            if !was_visible {
                sync(app);
            }
        }
        Err(e) => {
            crate::diag::write("error", &format!("failed to recreate main window after WebView2 failure (kind {kind}): {e}"));
            if !relaunch(app) {
                show_crash_and_exit(app, kind);
            }
        }
    }
}

#[cfg(windows)]
fn watch(wv: tauri::webview::PlatformWebview, app: AppHandle) {
    use std::sync::Mutex;
    use std::time::Duration;

    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PROCESS_FAILED_KIND, COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED, COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE, ICoreWebView2Settings3, ICoreWebView2Settings6,
    };
    use webview2_com::ProcessFailedEventHandler;
    use windows_core::Interface;

    // A page or browser process that keeps failing is left alone after a few tries, so this can't loop.
    static RELOADS: Mutex<Vec<std::time::Instant>> = Mutex::new(Vec::new());
    static BROWSER_RECREATES: Mutex<Vec<std::time::Instant>> = Mutex::new(Vec::new());

    // SAFETY: COM calls on the live controller, on the thread that owns it.
    unsafe {
        let Ok(core) = wv.controller().CoreWebView2() else { return };
        if let Ok(settings) = core.Settings() {
            // Keep native browser shortcuts (Ctrl+P print, Ctrl+F find, Ctrl+S save, etc.) and browser controls off.
            if let Ok(s3) = settings.cast::<ICoreWebView2Settings3>() {
                let _ = s3.SetAreBrowserAcceleratorKeysEnabled(false);
            }
            if let Ok(s6) = settings.cast::<ICoreWebView2Settings6>() {
                let _ = s6.SetIsSwipeNavigationEnabled(false);
            }
            let _ = settings.SetIsZoomControlEnabled(false);
            let _ = settings.SetAreDefaultContextMenusEnabled(false);
            let _ = settings.SetIsBuiltInErrorPageEnabled(false);
        }
        let handler = ProcessFailedEventHandler::create(Box::new(move |sender, args| {
            let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
            if let Some(a) = args {
                let _ = a.ProcessFailedKind(&mut kind);
            }
            let recoverable = kind == COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED
                || kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED
                || kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE;
            if !recoverable {
                return Ok(());
            }
            if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED {
                if take_retry_slot(&BROWSER_RECREATES, 2, Duration::from_secs(60)) {
                    crate::diag::write("warn", "WebView2 browser process exited; recreating main window in-place");
                    let app_handle = app.clone();
                    if app
                        .run_on_main_thread(move || {
                            recreate_main_window(&app_handle, kind.0);
                        })
                        .is_err()
                        && !relaunch(&app)
                    {
                        show_crash_and_exit(&app, kind.0);
                    }
                } else {
                    crate::diag::write("warn", "WebView2 browser process exited repeatedly; relaunching the app");
                    if !relaunch(&app) {
                        show_crash_and_exit(&app, kind.0);
                    }
                }
                return Ok(());
            }
            let reload = take_retry_slot(&RELOADS, 3, Duration::from_secs(60));
            crate::diag::write("warn", &format!("WebView2 process failed (kind {}); {}", kind.0, if reload { "reloading the page" } else { "relaunching the app" }));
            if reload {
                if let Some(core) = sender {
                    let _ = core.Reload();
                }
            } else if !relaunch(&app) {
                show_crash_and_exit(&app, kind.0);
            }
            Ok(())
        }));
        let mut token = Default::default();
        let _ = core.add_ProcessFailed(&handler, &mut token);
    }
}

#[cfg(not(windows))]
fn watch(_: tauri::webview::PlatformWebview, _: AppHandle) {}

#[cfg(test)]
mod tests {
    use super::repaint_needed;

    #[test]
    fn a_shown_window_always_repaints_when_shown_on_purpose() {
        assert!(repaint_needed(false, true, false), "back from the low target");
        assert!(repaint_needed(false, false, true), "an explicit show repaints even if the bookkeeping missed the hide");
        assert!(!repaint_needed(false, false, false), "ordinary focus changes don't flicker the page");
        assert!(!repaint_needed(true, true, true), "nothing to draw while it can't be seen");
    }

    #[test]
    fn relaunch_command_quotes_paths_with_spaces() {
        let exe = std::path::Path::new(r"C:\Program Files\Octopolis\octopolis.exe");
        assert_eq!(
            super::relaunch_cmd_arg(exe, false),
            r#"/C "ping -n 3 127.0.0.1 >NUL & start "" "C:\Program Files\Octopolis\octopolis.exe"""#
        );
        assert_eq!(
            super::relaunch_cmd_arg(exe, true),
            r#"/C "ping -n 3 127.0.0.1 >NUL & start "" "C:\Program Files\Octopolis\octopolis.exe" --background""#
        );
    }

    #[test]
    fn retry_slot_enforces_budget_within_window() {
        let history = std::sync::Mutex::new(Vec::new());
        let window = std::time::Duration::from_secs(60);
        assert!(super::take_retry_slot(&history, 2, window));
        assert!(super::take_retry_slot(&history, 2, window));
        assert!(!super::take_retry_slot(&history, 2, window));
    }
}
