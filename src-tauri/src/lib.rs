//! Tauri shell: exposes the octo-core engine to the UI as commands.

mod diag;
mod dialog_cmd;
mod dormant;
mod failsafe;
mod icon_cmd;
mod launch;
mod listing;
mod ops_cmd;
mod preview_proto;
mod search_cmd;
mod shellwin_cmd;
mod system;
mod term_cmd;
mod tools_cmd;
mod size_cmd;
mod startup;
mod cache_cmd;
mod catch_cmd;
mod dragout_cmd;
mod fonts_cmd;
mod guide_cmd;
mod webdrop_cmd;
mod imgtools_cmd;
mod rules_cmd;
mod syscleanup_cmd;
mod update_cmd;
mod watch;
mod win_e_cmd;

use tauri::Manager;

/// Runs file-system work on the blocking pool. Sync Tauri commands run on the
/// main thread, so a slow disk or a dead network share would freeze the UI.
pub(crate) async fn off_main<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())?
}

/// Builds the `"main"` WebView2 window from `tauri.conf.json`, isolating dev profile data
/// from release builds so they do not share a WebView2 cache.
pub fn create_main_window(app: &tauri::AppHandle, show: bool) -> tauri::Result<tauri::WebviewWindow> {
    let cfg = &app.config().app.windows[0];
    let mut builder = tauri::WebviewWindowBuilder::from_config(app, cfg)?;
    #[cfg(debug_assertions)]
    if let Ok(dir) = app.path().app_local_data_dir() {
        builder = builder.data_directory(dir.join("EBWebView-dev"));
    }
    builder.visible(show).build()
}

pub fn run() {
    // `Octopolis.exe --restore-explorer` gives folders back to File Explorer
    // without opening a window (also usable if the app can't start, and run
    // by the uninstaller). Exit code 0: restored; 1: something was left.
    if std::env::args().any(|a| a.eq_ignore_ascii_case("--restore-explorer")) {
        diag::init_early();
        let exe = std::env::current_exe().unwrap_or_default();
        // This copy's helper stops first; another copy's is left alone (WE-10, WE-15).
        if octo_core::explorer_mode::status_for(&exe).catches_here {
            system::stop_helper();
        }
        let (mut code, line) = octo_core::explorer_mode::restore_cli(&exe);
        diag::write(if code == 0 { "info" } else { "warn" }, &line);
        octo_core::winkey::log::write(octo_core::winkey::log::Stage::Restore, &format!("--restore-explorer exited {code}"), None);
        // The right-click entry goes too, unless it opens another copy that still exists:
        // uninstalling one copy never removes another existing copy's entries (WE-10).
        let menu_elsewhere = octo_core::explorer_mode::menu_belongs_elsewhere(octo_core::explorer_mode::menu_status().as_deref(), &exe);
        if !menu_elsewhere
            && let Err(e) = octo_core::explorer_mode::disable_menu()
        {
            diag::write("warn", &format!("restore: the Open in Octopolis menu entry was left: {e}"));
            code = 1;
        }
        std::process::exit(code);
    }
    diag::init_early();
    system::load_win_e_switch();
    failsafe::check();
    diag::mark_start();
    octo_core::shell::suppress_drive_error_dialogs();
    // Grammar setup takes a moment; do it now so the first preview is instant.
    std::thread::spawn(octo_core::preview::highlight::warm_up);
    tauri::Builder::default()
        // Must come first: a second launch hands its paths to this window and exits.
        .plugin(tauri_plugin_single_instance::init(launch::on_second_instance))
        .plugin(tauri_plugin_notification::init())
        .manage(launch::LaunchState::default())
        .manage(shellwin_cmd::ShellWinState::default())
        .manage(dialog_cmd::DialogState::default())
        .manage(tools_cmd::ScanState::default())
        .manage(tools_cmd::TagsState::default())
        .manage(ops_cmd::OpsState::default())
        .manage(preview_proto::PreviewProtoState::default())
        .manage(watch::WatchState::default())
        .register_asynchronous_uri_scheme_protocol("octopreview", |ctx, request, responder| {
            let state = ctx.app_handle().state::<preview_proto::PreviewProtoState>();
            preview_proto::handle_request(&state, request.uri().path(), responder);
        })
        .manage(search_cmd::SearchState::default())
        .manage(cache_cmd::CacheState::default())
        .manage(fonts_cmd::FontsState::default())
        .manage(size_cmd::SizesState::default())
        .manage(term_cmd::TermState::default())
        .on_window_event(|window, event| match event {
            tauri::WindowEvent::CloseRequested { api, .. } => {
                launch::on_close_requested(window, api);
                dormant::sync(window.app_handle());
            }
            // Minimize and restore arrive as resizes; focus covers any other way back.
            tauri::WindowEvent::Resized(_) | tauri::WindowEvent::Focused(_) => dormant::sync(window.app_handle()),
            _ => {}
        })
        .setup(|app| {
            diag::init(app.handle());
            // Started at sign-in (--background): stay hidden until a hotkey, the tray or a second launch asks for the window.
            // The window is not auto-created in tauri.conf.json (`create: false`) so nothing flashes and dev uses its own WebView2 profile.
            let show = !startup::is_background_start();
            create_main_window(app.handle(), show)?;
            launch::init(app.handle());
            win_e_cmd::init(app.handle());
            icon_cmd::restore(app.handle());
            dormant::watch_failures(app.handle());
            if !show {
                dormant::sync(app.handle());
            }
            std::thread::spawn(system::repair_explorer_mode);
            size_cmd::warm_cache(app.handle());
            cache_cmd::startup_cleanup(app.handle());
            search_cmd::start_idle_sweeper(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            launch::startup_paths,
            diag::diag_log,
            diag::startup_mark,
            diag::open_log_folder,
            launch::set_keep_in_tray,
            launch::quit_app,
            launch::set_summon,
            icon_cmd::set_app_icon,
            search_cmd::search,
            search_cmd::cancel_search,
            search_cmd::quick_search,
            search_cmd::quick_search_drives,
            listing::list_dir,
            listing::resolve_path,
            ops_cmd::start_op,
            ops_cmd::cancel_op,
            ops_cmd::pause_op,
            ops_cmd::batch_rename,
            ops_cmd::restore_recycled,
            ops_cmd::remove_empty_dir,
            tools_cmd::preview_file,
            preview_proto::preview_url,
            tools_cmd::read_bytes,
            tools_cmd::extract_and_open,
            tools_cmd::thumbnail,
            tools_cmd::who_locks,
            tools_cmd::kill_process,
            tools_cmd::file_tags,
            tools_cmd::file_properties,
            tools_cmd::file_properties_many,
            tools_cmd::file_details,
            tools_cmd::set_file_details,
            tools_cmd::folder_stats,
            tools_cmd::set_file_attributes,
            tools_cmd::set_file_times,
            tools_cmd::file_checksum,
            tools_cmd::set_cloud_pin,
            tools_cmd::content_matches,
            tools_cmd::cancel_scan,
            tools_cmd::find_duplicates,
            tools_cmd::scan_cleanup,
            fonts_cmd::google_font_faces,
            fonts_cmd::google_font_bytes,
            fonts_cmd::google_font_save,
            fonts_cmd::google_font_remove,
            fonts_cmd::google_fonts_saved,
            fonts_cmd::open_fonts_folder,
            imgtools_cmd::find_similar_images,
            imgtools_cmd::convert_images,
            rules_cmd::rule_matches,
            syscleanup_cmd::system_cleanup_scan,
            syscleanup_cmd::system_cleanup_cancel,
            syscleanup_cmd::system_cleanup_run,
            tools_cmd::tags_in_dir,
            tools_cmd::set_tag,
            tools_cmd::all_tags,
            tools_cmd::tagged_paths,
            tools_cmd::git_change,
            tools_cmd::git_diff,
            size_cmd::cached_folder_sizes,
            size_cmd::folder_sizes,
            size_cmd::disk_space_tree,
            size_cmd::scan_disk_space,
            size_cmd::cancel_disk_space,
            tools_cmd::git_status,
            tools_cmd::git_last_commits,
            tools_cmd::native_menu,
            term_cmd::term_start,
            term_cmd::term_write,
            term_cmd::term_resize,
            term_cmd::term_close,
            ops_cmd::rename_item,
            ops_cmd::create_folder,
            ops_cmd::create_file,
            ops_cmd::transfer_conflicts,
            ops_cmd::create_links,
            ops_cmd::recycle_bin_list,
            ops_cmd::recycle_bin_restore,
            ops_cmd::recycle_bin_purge,
            ops_cmd::recycle_bin_empty,
            ops_cmd::list_templates,
            ops_cmd::templates_folder,
            guide_cmd::open_guide,
            guide_cmd::update_guide_theme,
            system::open_path,
            system::open_in_editor,
            system::open_in_editor_many,
            system::set_window_corners,
            system::set_disable_rtss,
            system::open_paths,
            system::detect_editors,
            system::open_terminal_here,
            system::paths_are_dirs,
            system::pick_folder_dialog,
            system::install_font,
            system::set_keep_awake,
            system::notify,
            system::reveal_in_explorer,
            system::open_with,
            system::run_path,
            system::run_as_admin,
            system::eject_drive,
            system::open_in_explorer,
            dragout_cmd::start_native_drag,
            webdrop_cmd::save_dropped_file,
            webdrop_cmd::download_dropped_url,
            system::run_custom_action,
            system::write_temp_list,
            system::program_exists,
            system::map_network_drive,
            system::disconnect_network_drive,
            system::wsl_distros,
            system::explorer_mode_status,
            system::explorer_mode_set,
            system::explorer_mode_repair,
            system::explorer_use_this_copy,
            win_e_cmd::win_e_ready,
            win_e_cmd::win_e_claim,
            win_e_cmd::win_e_shown,
            system::win_e_catch_set,
            system::explorer_menu_set,
            failsafe::explorer_failsafe_tripped,
            shellwin_cmd::shell_windows_sync,
            catch_cmd::explorer_catch_set,
            dialog_cmd::dialog_assist_set,
            dialog_cmd::dialog_assist_folder,
            dialog_cmd::dialog_assist_send,
            dialog_cmd::dialog_assist_cancel,
            system::clipboard_write_files,
            system::clipboard_read_files,
            system::clipboard_clear,
            system::paste_clipboard_as_file,
            system::list_drives,
            system::list_portable_devices,
            system::open_portable_device,
            system::known_folders,
            system::folder_icon_styles,
            system::system_icon_catalog,
            system::inside_repository,
            system::open_data_folder,
            system::debug_info,
            cache_cmd::cache_info,
            cache_cmd::open_cache_folder,
            cache_cmd::pick_cache_folder,
            cache_cmd::set_cache_dir,
            cache_cmd::clear_cache,
            update_cmd::update_check,
            update_cmd::update_download,
            update_cmd::update_install,
            watch::watch_dir,
            watch::unwatch_dir,
            dormant::conflicting_hook,
        ])
        .build(tauri::generate_context!())
        .expect("error while running Octopolis")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                // Leave nothing behind in File Explorer's shell windows table.
                shellwin_cmd::shutdown(app);
                octo_core::explorer_catch::set(false, |_| {});
            }
        });
}

#[cfg(test)]
mod startup_tests {
    /// Start-up never waits on the Win+E machinery (hook, probe, helper, pipe):
    /// before the window exists nothing touches it, and the setup hands it to a
    /// thread of its own, so the window and the page come up whatever it does.
    #[test]
    fn start_up_never_waits_on_win_e() {
        let src = include_str!("lib.rs");
        let run = &src[src.find("pub fn run()").unwrap()..];
        let before_window = &run[..run.find("tauri::Builder::default()").unwrap()];
        let setup_start = run.find(".setup(|app| {").unwrap();
        let setup = &run[setup_start..setup_start + run[setup_start..].find("Ok(())").unwrap()];
        let win_e = ["apply_win_e", "winkey::set", "winkey::apply", "self_test", "probe(", "set_helper", "start_helper", "win_e_cmd::serve"];
        // The `--restore-explorer` branch exits before any window; everything after it is start-up.
        let normal_start = &before_window[before_window.find("std::process::exit(code);").unwrap()..];
        for call in win_e {
            assert!(!normal_start.contains(call), "start-up calls {call} before the window exists");
            assert!(!setup.contains(call), "the setup calls {call} on the UI thread");
        }
        assert!(setup.contains("std::thread::spawn(system::repair_explorer_mode)"), "the Win+E start runs on its own thread");
    }
}
