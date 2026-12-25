//! System cleanup commands: scan the catalog, then clean what the user ticked.

use octo_core::ops;
use octo_core::syscleanup::{self, Dirs};
use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::tools_cmd::{ScanState, begin_scan};

const SCAN_ID: &str = "system-cleanup";
const RECYCLE_BIN: &str = "recycle-bin";
const COMPONENT_STORE: &str = "component-store";
const PROJECT_ARTIFACTS: &str = "project-artifacts";
const PROGRESS_EVENT: &str = "syscleanup:progress";

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectArtifactDto {
    project: String,
    kind: String,
    path: String,
    bytes: u64,
    files: u64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CategoryDto {
    id: String,
    label: String,
    note: String,
    /// "safe", "recycle", "browsers", "developer" or "windows".
    group: String,
    admin: bool,
    report_only: bool,
    bytes: u64,
    files: u64,
    folders: Vec<String>,
    /// An action whose size can't be measured in advance.
    action: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    projects: Vec<ProjectArtifactDto>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ScanProgressDto {
    done: usize,
    total: usize,
    category: CategoryDto,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunDto {
    freed_bytes: u64,
    freed_files: u64,
    skipped_files: u64,
    errors: Vec<String>,
}

fn dirs(app: &AppHandle) -> Dirs {
    let mut dirs = Dirs::from_env();
    dirs.app_updates = crate::cache_cmd::resolve_cache_dir(app).ok().map(|d| d.join("updates"));
    dirs
}

fn text(p: &std::path::Path) -> String {
    p.to_string_lossy().into_owned()
}

fn to_dto(r: &syscleanup::CategoryReport) -> CategoryDto {
    CategoryDto {
        id: r.id.into(),
        label: r.label.into(),
        note: r.note.into(),
        group: r.group.as_str().into(),
        admin: r.admin,
        report_only: r.report_only,
        bytes: r.bytes,
        files: r.files,
        folders: r.folders.iter().map(|p| text(p)).collect(),
        action: false,
        projects: Vec::new(),
    }
}

/// Sizes every category, plus the Recycle Bin and detected project build artifacts.
/// Emits `syscleanup:progress` once per finished category (negligible overhead). Nothing is deleted.
#[tauri::command]
pub async fn system_cleanup_scan(app: AppHandle, state: tauri::State<'_, ScanState>) -> Result<Vec<CategoryDto>, String> {
    use std::sync::atomic::{AtomicUsize, Ordering};

    let cancel = begin_scan(&state, SCAN_ID);
    crate::off_main(move || {
        let dirs = dirs(&app);
        let total = syscleanup::catalog().len() + 3; // + Recycle Bin + project artifacts + component store
        let done = AtomicUsize::new(0);

        let component_dto = CategoryDto {
            id: COMPONENT_STORE.into(),
            label: "Windows component store".into(),
            note: "Runs Windows' own cleanup of superseded update files (DISM). It can take several minutes, and the size freed isn't known in advance.".into(),
            group: "windows".into(),
            admin: true,
            report_only: false,
            bytes: 0,
            files: 0,
            folders: Vec::new(),
            action: true,
            projects: Vec::new(),
        };
        let n = done.fetch_add(1, Ordering::Relaxed) + 1;
        let _ = app.emit(PROGRESS_EVENT, ScanProgressDto { done: n, total, category: component_dto.clone() });

        let app_bin = app.clone();
        let app_proj = app.clone();
        let done_bin = &done;
        let done_proj = &done;
        let bin_cancel = &cancel;
        let proj_cancel = &cancel;
        let proj_dirs = dirs.clone();
        let (reports, bin_dto, proj_dto) = std::thread::scope(|s| {
            let bin_handle = s.spawn(move || {
                let bin = std::panic::catch_unwind(ops::list_bin).ok().and_then(Result::ok).unwrap_or_default();
                let dto = CategoryDto {
                    id: RECYCLE_BIN.into(),
                    label: "Recycle Bin".into(),
                    note: "Everything you deleted that is still waiting in the Recycle Bin, on every drive.".into(),
                    group: "recycle".into(),
                    admin: false,
                    report_only: false,
                    bytes: bin.iter().filter_map(|i| i.size).sum(),
                    files: bin.len() as u64,
                    folders: Vec::new(),
                    action: false,
                    projects: Vec::new(),
                };
                if !bin_cancel.is_cancelled() {
                    let n = done_bin.fetch_add(1, Ordering::Relaxed) + 1;
                    let _ = app_bin.emit(PROGRESS_EVENT, ScanProgressDto { done: n, total, category: dto.clone() });
                }
                dto
            });

            let proj_handle = s.spawn(move || {
                let found = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    syscleanup::scan_project_artifacts(&proj_dirs, proj_cancel)
                }))
                .unwrap_or_default();
                let projects: Vec<ProjectArtifactDto> = found
                    .into_iter()
                    .map(|p| ProjectArtifactDto {
                        project: p.project,
                        kind: p.kind.into(),
                        path: text(&p.path),
                        bytes: p.bytes,
                        files: p.files,
                    })
                    .collect();
                let dto = CategoryDto {
                    id: PROJECT_ARTIFACTS.into(),
                    label: "Project build artifacts".into(),
                    note: "Detected Rust target, Node node_modules, Next.js, .NET, Gradle, CMake and Python cache folders.".into(),
                    group: "developer".into(),
                    admin: false,
                    report_only: false,
                    bytes: projects.iter().map(|p| p.bytes).sum(),
                    files: projects.iter().map(|p| p.files).sum(),
                    folders: Vec::new(),
                    action: false,
                    projects,
                };
                if !proj_cancel.is_cancelled() {
                    let n = done_proj.fetch_add(1, Ordering::Relaxed) + 1;
                    let _ = app_proj.emit(PROGRESS_EVENT, ScanProgressDto { done: n, total, category: dto.clone() });
                }
                dto
            });

            let app_cat = &app;
            let done_cat = &done;
            let reps = syscleanup::scan_with_progress(&dirs, &cancel, |r| {
                let n = done_cat.fetch_add(1, Ordering::Relaxed) + 1;
                let _ = app_cat.emit(PROGRESS_EVENT, ScanProgressDto { done: n, total, category: to_dto(r) });
            });
            let bin_dto = bin_handle.join().unwrap_or_else(|_| CategoryDto {
                id: RECYCLE_BIN.into(),
                label: "Recycle Bin".into(),
                note: "Everything you deleted that is still waiting in the Recycle Bin, on every drive.".into(),
                group: "recycle".into(),
                admin: false,
                report_only: false,
                bytes: 0,
                files: 0,
                folders: Vec::new(),
                action: false,
                projects: Vec::new(),
            });
            let proj_dto = proj_handle.join().unwrap_or_else(|_| CategoryDto {
                id: PROJECT_ARTIFACTS.into(),
                label: "Project build artifacts".into(),
                note: "Detected Rust target, Node node_modules, Next.js, .NET, Gradle, CMake and Python cache folders.".into(),
                group: "developer".into(),
                admin: false,
                report_only: false,
                bytes: 0,
                files: 0,
                folders: Vec::new(),
                action: false,
                projects: Vec::new(),
            });
            (reps, bin_dto, proj_dto)
        });

        if cancel.is_cancelled() {
            return Err("cancelled".into());
        }
        let mut out: Vec<CategoryDto> = reports.iter().map(to_dto).collect();
        out.push(proj_dto);
        out.push(bin_dto);
        out.push(component_dto);
        Ok(out)
    })
    .await
}

#[tauri::command]
pub fn system_cleanup_cancel(state: tauri::State<'_, ScanState>) {
    crate::tools_cmd::cancel_scan(state, SCAN_ID.into());
}

/// Runs the script elevated and waits. Fails if the user declines the prompt.
fn run_elevated(script: &str) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let encoded = syscleanup::encode_powershell(script);
    let ps = octo_core::shell::system32_exe(r"WindowsPowerShell\v1.0\powershell.exe");
    let ps_quoted = ps.to_string_lossy().replace('\'', "''");
    let command = format!("try {{ Start-Process -FilePath '{ps_quoted}' -Verb RunAs -Wait -WindowStyle Hidden -ErrorAction Stop -ArgumentList '-NoProfile','-NonInteractive','-EncodedCommand','{encoded}' }} catch {{ exit 1 }}");
    let status = std::process::Command::new(&ps).args(["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", &command]).creation_flags(CREATE_NO_WINDOW).status().map_err(|e| e.to_string())?;
    if status.success() { Ok(()) } else { Err("Administrator rights were not granted, so the Windows items were left alone".into()) }
}

/// Cleans the given categories by id (and specific verified project artifact paths).
#[tauri::command]
pub async fn system_cleanup_run(
    app: AppHandle,
    state: tauri::State<'_, ScanState>,
    ids: Vec<String>,
    project_paths: Option<Vec<String>>,
) -> Result<RunDto, String> {
    let cancel = begin_scan(&state, SCAN_ID);
    crate::off_main(move || {
        let dirs = dirs(&app);
        let mut run = RunDto { freed_bytes: 0, freed_files: 0, skipped_files: 0, errors: Vec::new() };

        let tally = syscleanup::clean(&ids, &dirs, &cancel);
        run.freed_bytes += tally.bytes;
        run.freed_files += tally.files;
        run.skipped_files += tally.skipped;

        if let Some(paths) = project_paths.filter(|p| !p.is_empty()) {
            let (pt, perrs) = syscleanup::clean_project_artifacts(&paths, &cancel);
            run.freed_bytes += pt.bytes;
            run.freed_files += pt.files;
            run.skipped_files += pt.skipped;
            run.errors.extend(perrs);
        }

        if ids.iter().any(|i| i == RECYCLE_BIN) {
            let bytes: u64 = ops::list_bin().map(|b| b.iter().filter_map(|i| i.size).sum()).unwrap_or(0);
            match ops::empty_bin() {
                Ok(count) => {
                    run.freed_bytes += bytes;
                    run.freed_files += count as u64;
                }
                Err(e) => run.errors.push(format!("Recycle Bin: {e}")),
            }
        }

        let admin: Vec<String> = ids.iter().filter(|i| i.as_str() == COMPONENT_STORE || syscleanup::category(i).is_some_and(|c| c.admin && !c.report_only)).cloned().collect();
        if !admin.is_empty() {
            let before = syscleanup::measure(&admin, &dirs, &cancel);
            match run_elevated(&syscleanup::admin_script(&admin, &dirs)) {
                Ok(()) => run.freed_bytes += before.saturating_sub(syscleanup::measure(&admin, &dirs, &cancel)),
                Err(e) => run.errors.push(e),
            }
        }
        Ok(run)
    })
    .await
}
