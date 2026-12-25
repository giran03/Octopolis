//! System cleanup: caches and leftovers that are safe to delete.
//!
//! The list of what can be cleaned is a fixed catalog. Callers refer to entries
//! by id and never pass paths, so nothing outside the catalog can be deleted.
//! Every folder is resolved from the environment (`%LOCALAPPDATA%`, `%SystemRoot%`
//! and so on) and only a folder's contents are removed, never the folder itself.
//! Links and junctions are never followed.

use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use crate::ops::CancelToken;

/// Where a category is shown, and whether it starts ticked.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Group {
    /// Always safe; ticked by default.
    Safe,
    Browsers,
    /// Re-downloaded or rebuilt on next use; slower the first time.
    Developer,
    /// Windows folders, which need administrator rights to clear.
    Windows,
}

impl Group {
    pub fn as_str(self) -> &'static str {
        match self {
            Group::Safe => "safe",
            Group::Browsers => "browsers",
            Group::Developer => "developer",
            Group::Windows => "windows",
        }
    }
}

/// The well-known folders everything is resolved from. Tests build their own.
#[derive(Debug, Clone, Default)]
pub struct Dirs {
    pub local: Option<PathBuf>,
    pub home: Option<PathBuf>,
    pub windir: Option<PathBuf>,
    pub temp: Option<PathBuf>,
    pub system_drive: Option<PathBuf>,
    /// Octopolis's own staged-update folder, supplied by the app.
    pub app_updates: Option<PathBuf>,
}

impl Dirs {
    pub fn from_env() -> Self {
        let var = |k: &str| std::env::var_os(k).map(PathBuf::from).filter(|p| p.is_absolute());
        Dirs {
            local: var("LOCALAPPDATA"),
            home: var("USERPROFILE"),
            windir: var("SystemRoot"),
            temp: Some(std::env::temp_dir()),
            system_drive: std::env::var_os("SystemDrive").map(|d| PathBuf::from(format!("{}\\", d.to_string_lossy().trim_end_matches('\\')))),
            app_updates: None,
        }
    }
}

type Resolve = fn(&Dirs) -> Vec<PathBuf>;
type NameFilter = fn(&str) -> bool;

/// One entry of the catalog.
pub struct Category {
    pub id: &'static str,
    pub label: &'static str,
    pub note: &'static str,
    pub group: Group,
    /// Needs administrator rights to clear.
    pub admin: bool,
    /// Shown with its size but never deleted by this tool.
    pub report_only: bool,
    /// Files newer than this are left alone.
    min_age: Duration,
    /// Only files whose name passes are removed (top level of each folder only).
    filter: Option<NameFilter>,
    resolve: Resolve,
}

const NO_AGE: Duration = Duration::ZERO;

fn join(base: &Option<PathBuf>, rel: &str) -> Vec<PathBuf> {
    base.as_ref().map(|b| vec![b.join(rel)]).unwrap_or_default()
}

/// `<root>\<profile>\<sub>` for every browser profile folder under `root`.
fn profile_subdirs(root: Option<PathBuf>, subs: &[&str]) -> Vec<PathBuf> {
    let Some(root) = root else { return Vec::new() };
    let Ok(read) = std::fs::read_dir(&root) else { return Vec::new() };
    let mut out = Vec::new();
    for profile in read.flatten().map(|e| e.path()) {
        let Ok(pmeta) = std::fs::symlink_metadata(&profile) else { continue };
        if !pmeta.is_dir() || is_link(&pmeta) {
            continue;
        }
        for sub in subs {
            let dir = profile.join(sub);
            if std::fs::symlink_metadata(&dir).is_ok_and(|m| m.is_dir() && !is_link(&m)) {
                out.push(dir);
            }
        }
    }
    out
}

const CHROMIUM_CACHES: &[&str] = &["Cache", "Code Cache", "GPUCache", "GrShaderCache", "ShaderCache"];

fn is_thumb_cache(name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    (n.starts_with("thumbcache_") || n.starts_with("iconcache_")) && n.ends_with(".db")
}

fn is_memory_dump(name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    n == "memory.dmp" || n.ends_with(".dmp")
}

fn is_log_or_cab(name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    n.ends_with(".log") || n.ends_with(".cab")
}

/// Everything this tool can clean, in display order.
pub fn catalog() -> &'static [Category] {
    static CATALOG: &[Category] = &[
        Category { id: "user-temp", label: "Temporary files", note: "Files programs left in your temp folder. Anything changed in the last 24 hours is kept.", group: Group::Safe, admin: false, report_only: false, min_age: Duration::from_secs(24 * 3600), filter: None, resolve: |d| d.temp.clone().into_iter().collect() },
        Category { id: "error-reports", label: "Windows error reports", note: "Crash reports Windows queued to send to Microsoft.", group: Group::Safe, admin: false, report_only: false, min_age: NO_AGE, filter: None, resolve: |d| join(&d.local, r"Microsoft\Windows\WER") },
        Category { id: "crash-dumps", label: "Crash dumps", note: "Memory dumps programs wrote when they crashed.", group: Group::Safe, admin: false, report_only: false, min_age: NO_AGE, filter: None, resolve: |d| join(&d.local, "CrashDumps") },
        Category { id: "thumbnails", label: "Thumbnail and icon caches", note: "Windows rebuilds these. Ones in use are kept until File Explorer restarts.", group: Group::Safe, admin: false, report_only: false, min_age: NO_AGE, filter: Some(is_thumb_cache), resolve: |d| join(&d.local, r"Microsoft\Windows\Explorer") },
        Category {
            id: "shader-caches",
            label: "Graphics shader caches",
            note: "Compiled shaders from DirectX, NVIDIA and AMD. Games rebuild them, so the first launch can stutter.",
            group: Group::Safe,
            admin: false,
            report_only: false,
            min_age: NO_AGE,
            filter: None,
            resolve: |d| [r"D3DSCache", r"NVIDIA\DXCache", r"NVIDIA\GLCache", r"AMD\DxCache", r"AMD\GLCache"].iter().flat_map(|rel| join(&d.local, rel)).collect(),
        },
        Category { id: "octopolis-updates", label: "Octopolis staged updates", note: "Update installers Octopolis downloaded earlier.", group: Group::Safe, admin: false, report_only: false, min_age: NO_AGE, filter: None, resolve: |d| d.app_updates.clone().into_iter().collect() },
        Category {
            id: "chromium-caches",
            label: "Chrome, Edge and Brave caches",
            note: "Page caches only. Passwords, cookies, history and bookmarks are not touched.",
            group: Group::Browsers,
            admin: false,
            report_only: false,
            min_age: NO_AGE,
            filter: None,
            resolve: |d| {
                [r"Google\Chrome\User Data", r"Microsoft\Edge\User Data", r"BraveSoftware\Brave-Browser\User Data"]
                    .iter()
                    .flat_map(|rel| profile_subdirs(d.local.as_ref().map(|l| l.join(rel)), CHROMIUM_CACHES))
                    .collect()
            },
        },
        Category {
            id: "firefox-caches",
            label: "Firefox cache",
            note: "Page cache only. Logins, cookies and history are not touched.",
            group: Group::Browsers,
            admin: false,
            report_only: false,
            min_age: NO_AGE,
            filter: None,
            resolve: |d| profile_subdirs(d.local.as_ref().map(|l| l.join(r"Mozilla\Firefox\Profiles")), &["cache2", "startupCache"]),
        },
        Category { id: "npm-cache", label: "npm cache", note: "Downloaded packages. npm fetches them again when needed.", group: Group::Developer, admin: false, report_only: false, min_age: NO_AGE, filter: None, resolve: |d| join(&d.local, "npm-cache") },
        Category { id: "yarn-cache", label: "Yarn cache", note: "Downloaded packages. Yarn fetches them again when needed.", group: Group::Developer, admin: false, report_only: false, min_age: NO_AGE, filter: None, resolve: |d| join(&d.local, r"Yarn\Cache") },
        Category { id: "pip-cache", label: "pip cache", note: "Downloaded Python packages and built wheels.", group: Group::Developer, admin: false, report_only: false, min_age: NO_AGE, filter: None, resolve: |d| join(&d.local, r"pip\Cache") },
        Category { id: "nuget-cache", label: "NuGet cache", note: "Web request cache for NuGet. Restored packages stay.", group: Group::Developer, admin: false, report_only: false, min_age: NO_AGE, filter: None, resolve: |d| [r"NuGet\v3-cache", r"Temp\NuGetScratch"].iter().flat_map(|rel| join(&d.local, rel)).collect() },
        Category { id: "cargo-cache", label: "Cargo downloaded crates", note: "Crate archives Cargo downloaded. They are fetched again on the next build.", group: Group::Developer, admin: false, report_only: false, min_age: NO_AGE, filter: None, resolve: |d| join(&d.home, r".cargo\registry\cache") },
        Category { id: "go-build-cache", label: "Go build cache", note: "Compiled Go packages. The next build is slower.", group: Group::Developer, admin: false, report_only: false, min_age: NO_AGE, filter: None, resolve: |d| join(&d.local, "go-build") },
        Category { id: "gradle-cache", label: "Gradle caches", note: "Downloaded dependencies and build caches. The next build downloads them again.", group: Group::Developer, admin: false, report_only: false, min_age: NO_AGE, filter: None, resolve: |d| join(&d.home, r".gradle\caches") },
        Category { id: "windows-update", label: "Windows Update downloads", note: "Update files Windows already installed or can download again.", group: Group::Windows, admin: true, report_only: false, min_age: NO_AGE, filter: None, resolve: |d| join(&d.windir, r"SoftwareDistribution\Download") },
        Category {
            id: "delivery-optimization",
            label: "Delivery Optimization cache",
            note: "Update pieces Windows keeps to share with other PCs.",
            group: Group::Windows,
            admin: true,
            report_only: false,
            min_age: NO_AGE,
            filter: None,
            resolve: |d| join(&d.windir, r"ServiceProfiles\NetworkService\AppData\Local\Microsoft\Windows\DeliveryOptimization\Cache"),
        },
        Category { id: "windows-temp", label: "Windows temporary files", note: "The system temp folder. Anything changed in the last 24 hours is kept.", group: Group::Windows, admin: true, report_only: false, min_age: Duration::from_secs(24 * 3600), filter: None, resolve: |d| join(&d.windir, "Temp") },
        Category {
            id: "system-dumps",
            label: "System memory dumps",
            note: "Dumps Windows wrote after a blue screen.",
            group: Group::Windows,
            admin: true,
            report_only: false,
            min_age: NO_AGE,
            filter: Some(is_memory_dump),
            resolve: |d| [vec![d.windir.clone()].into_iter().flatten().collect::<Vec<_>>(), join(&d.windir, "Minidump")].concat(),
        },
        Category { id: "windows-logs", label: "Windows servicing logs", note: "Old install and update logs.", group: Group::Windows, admin: true, report_only: false, min_age: Duration::from_secs(7 * 24 * 3600), filter: Some(is_log_or_cab), resolve: |d| join(&d.windir, r"Logs\CBS") },
        Category {
            id: "windows-old",
            label: "Previous Windows installation",
            note: "Windows.old. Remove it from Windows Settings > System > Storage > Temporary files, which handles it safely.",
            group: Group::Windows,
            admin: true,
            report_only: true,
            min_age: NO_AGE,
            filter: None,
            resolve: |d| join(&d.system_drive, "Windows.old"),
        },
    ];
    CATALOG
}

/// Looks up a category by id.
pub fn category(id: &str) -> Option<&'static Category> {
    catalog().iter().find(|c| c.id == id)
}

/// What a scan found for one category.
#[derive(Debug, Clone)]
pub struct CategoryReport {
    pub id: &'static str,
    pub label: &'static str,
    pub note: &'static str,
    pub group: Group,
    pub admin: bool,
    pub report_only: bool,
    pub bytes: u64,
    pub files: u64,
    /// The folders that exist and will be cleaned.
    pub folders: Vec<PathBuf>,
}

/// Outcome of removing a category's contents.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Tally {
    pub bytes: u64,
    pub files: u64,
    /// Files that were in use, protected or too new.
    pub skipped: u64,
}

impl Tally {
    fn add(&mut self, other: Tally) {
        self.bytes += other.bytes;
        self.files += other.files;
        self.skipped += other.skipped;
    }
}

/// A folder is only cleaned when it is a real, deep path (never a drive root or a top-level folder).
pub fn is_safe_root(path: &Path) -> bool {
    path.is_absolute() && path.components().count() >= 3
}

const REPARSE_POINT: u32 = 0x400;

fn is_link(meta: &std::fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        meta.file_attributes() & REPARSE_POINT != 0
    }
    #[cfg(not(windows))]
    {
        meta.file_type().is_symlink()
    }
}

struct Pass<'a> {
    min_age: Duration,
    filter: Option<NameFilter>,
    delete: bool,
    now: SystemTime,
    cancel: &'a CancelToken,
}

fn old_enough(meta: &std::fs::Metadata, pass: &Pass<'_>) -> bool {
    if pass.min_age.is_zero() {
        return true;
    }
    meta.modified().ok().and_then(|m| pass.now.duration_since(m).ok()).is_some_and(|age| age >= pass.min_age)
}

fn remove_file(path: &Path, meta: &std::fs::Metadata) -> bool {
    if std::fs::remove_file(path).is_ok() {
        return true;
    }
    // A read-only file can't be removed until the flag is cleared.
    let mut perms = meta.permissions();
    if perms.readonly() {
        #[allow(clippy::permissions_set_readonly_false)]
        perms.set_readonly(false);
        let _ = std::fs::set_permissions(path, perms);
        return std::fs::remove_file(path).is_ok();
    }
    false
}

const MAX_WALK_DEPTH: usize = 64;

/// Walks the contents of `dir` iteratively, counting (and, when `delete`, removing) eligible files.
/// Iterative traversal avoids Windows thread stack overflows on deep cache trees.
fn walk(root: &Path, pass: &Pass<'_>) -> Tally {
    let mut tally = Tally::default();
    let mut stack: Vec<(PathBuf, usize, bool)> = vec![(root.to_path_buf(), 0, true)];
    let mut dirs_to_remove: Vec<PathBuf> = Vec::new();

    while let Some((dir, depth, top)) = stack.pop() {
        if pass.cancel.is_cancelled() {
            break;
        }
        let Ok(read) = std::fs::read_dir(&dir) else { continue };
        for entry in read.flatten() {
            if pass.cancel.is_cancelled() {
                break;
            }
            // On Windows, `DirEntry::metadata()` reuses WIN32_FIND_DATA from
            // `FindNextFileW` with zero extra syscalls (no CreateFileW per file).
            let Ok(meta) = entry.metadata() else { continue };
            if is_link(&meta) {
                continue;
            }
            if meta.is_dir() {
                // A name filter applies to files directly inside the top folder only.
                if pass.filter.is_some() || depth >= MAX_WALK_DEPTH {
                    continue;
                }
                let path = entry.path();
                if pass.delete {
                    dirs_to_remove.push(path.clone());
                }
                stack.push((path, depth + 1, false));
                continue;
            }
            if let Some(filter) = pass.filter
                && (!top || !filter(&entry.file_name().to_string_lossy()))
            {
                continue;
            }
            if !old_enough(&meta, pass) {
                tally.skipped += 1;
                continue;
            }
            if pass.delete {
                let path = entry.path();
                if remove_file(&path, &meta) {
                    tally.bytes += meta.len();
                    tally.files += 1;
                } else {
                    tally.skipped += 1;
                }
            } else {
                tally.bytes += meta.len();
                tally.files += 1;
            }
        }
    }

    if pass.delete {
        // Remove deepest directories first; succeeds only when empty.
        for dir in dirs_to_remove.into_iter().rev() {
            if pass.cancel.is_cancelled() {
                break;
            }
            let _ = std::fs::remove_dir(&dir);
        }
    }
    tally
}

fn run_pass(cat: &Category, dirs: &Dirs, delete: bool, cancel: &CancelToken) -> (Tally, Vec<PathBuf>) {
    let pass = Pass { min_age: cat.min_age, filter: cat.filter, delete, now: SystemTime::now(), cancel };
    let mut tally = Tally::default();
    let mut folders = Vec::new();
    for root in (cat.resolve)(dirs) {
        if !is_safe_root(&root) || !std::fs::symlink_metadata(&root).is_ok_and(|m| m.is_dir() && !is_link(&m)) {
            continue;
        }
        tally.add(walk(&root, &pass));
        folders.push(root);
    }
    (tally, folders)
}

/// Measures every category using a bounded worker pool and calls `on_report`
/// once per finished category. Nothing is changed.
pub fn scan_with_progress<F>(dirs: &Dirs, cancel: &CancelToken, on_report: F) -> Vec<CategoryReport>
where
    F: Fn(&CategoryReport) + Sync,
{
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Mutex;

    let cats = catalog();
    let next = AtomicUsize::new(0);
    let results: Mutex<Vec<(usize, CategoryReport)>> = Mutex::new(Vec::with_capacity(cats.len()));
    let workers = std::thread::available_parallelism()
        .map(|n| n.get().clamp(2, 6))
        .unwrap_or(4)
        .min(cats.len().max(1));

    std::thread::scope(|s| {
        for _ in 0..workers {
            let next_ref = &next;
            let results_ref = &results;
            let on_ref = &on_report;
            s.spawn(move || {
                loop {
                    if cancel.is_cancelled() {
                        break;
                    }
                    let idx = next_ref.fetch_add(1, Ordering::Relaxed);
                    let Some(cat) = cats.get(idx) else { break };
                    let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                        let (t, folders) = run_pass(cat, dirs, false, cancel);
                        CategoryReport {
                            id: cat.id,
                            label: cat.label,
                            note: cat.note,
                            group: cat.group,
                            admin: cat.admin,
                            report_only: cat.report_only,
                            bytes: t.bytes,
                            files: t.files,
                            folders,
                        }
                    }));
                    let report = outcome.unwrap_or_else(|_| CategoryReport {
                        id: cat.id,
                        label: cat.label,
                        note: cat.note,
                        group: cat.group,
                        admin: cat.admin,
                        report_only: cat.report_only,
                        bytes: 0,
                        files: 0,
                        folders: Vec::new(),
                    });
                    if !cancel.is_cancelled() {
                        on_ref(&report);
                    }
                    results_ref.lock().unwrap_or_else(|e| e.into_inner()).push((idx, report));
                }
            });
        }
    });

    let mut collected = results.into_inner().unwrap_or_else(|e| e.into_inner());
    collected.sort_by_key(|(idx, _)| *idx);
    collected.into_iter().map(|(_, r)| r).collect()
}

/// Measures every category (in parallel). Nothing is changed.
pub fn scan(dirs: &Dirs, cancel: &CancelToken) -> Vec<CategoryReport> {
    scan_with_progress(dirs, cancel, |_| {})
}

/// A detected rebuildable project artifact folder (e.g. Rust `target/`, Node `node_modules/`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProjectArtifact {
    pub project: String,
    pub kind: &'static str,
    pub path: PathBuf,
    pub bytes: u64,
    pub files: u64,
}

const MAX_PROJECT_DEPTH: usize = 6;
const SKIP_TOP_DIRS: &[&str] = &[
    "windows",
    "program files",
    "program files (x86)",
    "programdata",
    "$recycle.bin",
    "system volume information",
    "perflogs",
    "recovery",
    "msocache",
    "config.msi",
];
const SKIP_HOME_DIRS: &[&str] = &[
    "appdata",
    "onedrive",
    "videos",
    "music",
    "pictures",
    "downloads",
    ".cargo",
    ".rustup",
    ".gradle",
    ".npm",
    ".nuget",
    ".cache",
    "links",
    "saved games",
    "contacts",
    "favorites",
    "searches",
];

fn has_file_ext(dir: &Path, exts: &[&str]) -> bool {
    let Ok(read) = std::fs::read_dir(dir) else { return false };
    for entry in read.flatten() {
        let name = entry.file_name();
        let lower = name.to_string_lossy().to_ascii_lowercase();
        if exts.iter().any(|ext| lower.ends_with(ext)) {
            return true;
        }
    }
    false
}

/// Returns the stack label when `dir` is a verified rebuildable project artifact
/// (guarded by sibling marker files so unrelated folders are never matched).
pub fn detect_artifact_kind(dir: &Path) -> Option<&'static str> {
    let name = dir.file_name()?.to_string_lossy().to_ascii_lowercase();
    let parent = dir.parent()?;
    match name.as_str() {
        "target" if parent.join("Cargo.toml").is_file() => Some("Rust"),
        "node_modules" if parent.join("package.json").is_file() => Some("Node"),
        ".next" if parent.join("package.json").is_file() => Some("Next.js"),
        ".nuxt" if parent.join("package.json").is_file() => Some("Nuxt"),
        ".svelte-kit" if parent.join("package.json").is_file() => Some("SvelteKit"),
        ".turbo" if parent.join("package.json").is_file() => Some("Turbo"),
        "obj" | "bin" if has_file_ext(parent, &[".csproj", ".fsproj", ".vbproj"]) => Some(".NET"),
        "build" if parent.join("build.gradle").is_file() || parent.join("build.gradle.kts").is_file() => Some("Gradle"),
        "build" if dir.join("CMakeCache.txt").is_file() => Some("CMake"),
        "__pycache__" if has_file_ext(parent, &[".py"]) => Some("Python"),
        _ => None,
    }
}

fn project_display_name(artifact_dir: &Path) -> String {
    artifact_dir
        .parent()
        .and_then(|p| p.file_name())
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| artifact_dir.to_string_lossy().into_owned())
}

fn is_skip_dir(name: &str, list: &[&str]) -> bool {
    let lower = name.to_ascii_lowercase();
    list.iter().any(|&s| s == lower)
}

fn discover_in_root(root: &Path, is_home: bool, cancel: &CancelToken) -> Vec<(&'static str, PathBuf)> {
    let mut found: Vec<(&'static str, PathBuf)> = Vec::new();
    let mut stack: Vec<(PathBuf, usize, bool)> = vec![(root.to_path_buf(), 0, is_home)];

    while let Some((dir, depth, home_root)) = stack.pop() {
        if cancel.is_cancelled() {
            return Vec::new();
        }
        let Ok(read) = std::fs::read_dir(&dir) else { continue };
        for entry in read.flatten() {
            if cancel.is_cancelled() {
                return Vec::new();
            }
            let Ok(meta) = entry.metadata() else { continue };
            if !meta.is_dir() || is_link(&meta) {
                continue;
            }
            let fname = entry.file_name();
            let fname_str = fname.to_string_lossy();
            let lower = fname_str.to_ascii_lowercase();
            if lower == ".git" || lower == ".hg" || lower == ".svn" || lower == "$recycle.bin" {
                continue;
            }
            if depth == 0 && is_skip_dir(&lower, SKIP_TOP_DIRS) {
                continue;
            }
            if home_root && depth == 0 && is_skip_dir(&lower, SKIP_HOME_DIRS) {
                continue;
            }
            let path = entry.path();
            if let Some(kind) = detect_artifact_kind(&path) {
                found.push((kind, path));
                continue;
            }
            if depth < MAX_PROJECT_DEPTH {
                stack.push((path, depth + 1, false));
            }
        }
    }
    found
}

/// Scans `roots` iteratively (in parallel across roots) for marker-verified project build artifacts.
/// Stops recursing once an artifact folder is matched so nested deps are skipped.
pub fn scan_project_artifacts_in(roots: &[PathBuf], cancel: &CancelToken, home: Option<&Path>) -> Vec<ProjectArtifact> {
    let valid_roots: Vec<(&PathBuf, bool)> = roots
        .iter()
        .filter(|p| p.is_dir())
        .map(|p| (p, home.is_some_and(|h| h.eq(p.as_path()))))
        .collect();

    let found: Vec<(&'static str, PathBuf)> = if valid_roots.len() <= 1 {
        valid_roots
            .into_iter()
            .flat_map(|(root, is_home)| discover_in_root(root, is_home, cancel))
            .collect()
    } else {
        std::thread::scope(|s| {
            let handles: Vec<_> = valid_roots
                .into_iter()
                .map(|(root, is_home)| s.spawn(move || discover_in_root(root, is_home, cancel)))
                .collect();
            handles
                .into_iter()
                .filter_map(|h| h.join().ok())
                .flatten()
                .collect()
        })
    };

    if cancel.is_cancelled() || found.is_empty() {
        return Vec::new();
    }

    // Measure matched artifact folders with the same bounded worker pool.
    use std::sync::Mutex;
    use std::sync::atomic::{AtomicUsize, Ordering};
    let next = AtomicUsize::new(0);
    let results: Mutex<Vec<ProjectArtifact>> = Mutex::new(Vec::with_capacity(found.len()));
    let workers = std::thread::available_parallelism()
        .map(|n| n.get().clamp(2, 6))
        .unwrap_or(4)
        .min(found.len().max(1));

    let pass = Pass { min_age: NO_AGE, filter: None, delete: false, now: SystemTime::now(), cancel };
    std::thread::scope(|s| {
        for _ in 0..workers {
            let found_ref = &found;
            let next_ref = &next;
            let results_ref = &results;
            let pass_ref = &pass;
            s.spawn(move || {
                loop {
                    if cancel.is_cancelled() {
                        break;
                    }
                    let idx = next_ref.fetch_add(1, Ordering::Relaxed);
                    let Some((kind, path)) = found_ref.get(idx) else { break };
                    let t = walk(path, pass_ref);
                    if t.bytes > 0 {
                        let art = ProjectArtifact {
                            project: project_display_name(path),
                            kind,
                            path: path.clone(),
                            bytes: t.bytes,
                            files: t.files,
                        };
                        results_ref.lock().unwrap_or_else(|e| e.into_inner()).push(art);
                    }
                }
            });
        }
    });

    let mut out = results.into_inner().unwrap_or_else(|e| e.into_inner());
    out.sort_by_key(|a| std::cmp::Reverse(a.bytes));
    out
}

/// Scans the user's home folder and non-system fixed drives for rebuildable project artifacts.
pub fn scan_project_artifacts(dirs: &Dirs, cancel: &CancelToken) -> Vec<ProjectArtifact> {
    let mut roots: Vec<PathBuf> = Vec::new();
    if let Some(home) = &dirs.home {
        roots.push(home.clone());
    }
    let sys_drive = dirs
        .system_drive
        .as_ref()
        .map(|p| p.to_string_lossy().to_ascii_lowercase());
    for drive in crate::shell::list_drives() {
        if drive.kind != crate::shell::DriveKind::Fixed {
            continue;
        }
        let d_lower = drive.root.to_string_lossy().to_ascii_lowercase();
        if sys_drive.as_ref().is_some_and(|s| s == &d_lower) {
            continue;
        }
        roots.push(drive.root);
    }
    scan_project_artifacts_in(&roots, cancel, dirs.home.as_deref())
}

/// Safely deletes only the given paths after re-verifying each one is a real,
/// non-symlink, marker-verified project artifact directory.
pub fn clean_project_artifacts(paths: &[String], cancel: &CancelToken) -> (Tally, Vec<String>) {
    let mut total = Tally::default();
    let mut errors = Vec::new();
    let pass = Pass { min_age: NO_AGE, filter: None, delete: true, now: SystemTime::now(), cancel };
    for raw in paths {
        if cancel.is_cancelled() {
            break;
        }
        let path = PathBuf::from(raw);
        if !is_safe_root(&path)
            || !std::fs::symlink_metadata(&path).is_ok_and(|m| m.is_dir() && !is_link(&m))
            || detect_artifact_kind(&path).is_none()
        {
            errors.push(format!("Skipped unrecognized folder: {raw}"));
            continue;
        }
        total.add(walk(&path, &pass));
        let _ = std::fs::remove_dir(&path);
    }
    (total, errors)
}

/// Removes the contents of the given non-admin categories. Unknown, admin-only and report-only ids are ignored.
pub fn clean(ids: &[String], dirs: &Dirs, cancel: &CancelToken) -> Tally {
    let mut total = Tally::default();
    for id in ids {
        let Some(cat) = category(id).filter(|c| !c.admin && !c.report_only) else { continue };
        total.add(run_pass(cat, dirs, true, cancel).0);
    }
    total
}

/// Bytes the given categories hold right now (what a clean could free).
pub fn measure(ids: &[String], dirs: &Dirs, cancel: &CancelToken) -> u64 {
    ids.iter().filter_map(|id| category(id)).map(|c| run_pass(c, dirs, false, cancel).0.bytes).sum()
}

/// PowerShell for the given admin categories, to run elevated. Built only from the catalog.
pub fn admin_script(ids: &[String], dirs: &Dirs) -> String {
    let quote = |p: &Path| format!("'{}'", p.to_string_lossy().replace('\'', "''"));
    let mut lines = vec![
        "$ErrorActionPreference = 'SilentlyContinue'".to_string(),
        "function Remove-SafeTree([string]$p, [datetime]$cutoff) {".to_string(),
        "  $item = Get-Item -LiteralPath $p -Force".to_string(),
        "  if (-not $item -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { return }".to_string(),
        "  if ($item.PSIsContainer) {".to_string(),
        "    foreach ($c in Get-ChildItem -LiteralPath $p -Force) { Remove-SafeTree $c.FullName $cutoff }".to_string(),
        "    if ($cutoff -eq [datetime]::MinValue -or $item.LastWriteTime -lt $cutoff) {".to_string(),
        "      if (-not (Get-ChildItem -LiteralPath $p -Force | Select-Object -First 1)) { Remove-Item -LiteralPath $p -Force }".to_string(),
        "    }".to_string(),
        "  } elseif ($cutoff -eq [datetime]::MinValue -or $item.LastWriteTime -lt $cutoff) {".to_string(),
        "    Remove-Item -LiteralPath $p -Force".to_string(),
        "  }".to_string(),
        "}".to_string(),
    ];
    for id in ids {
        if id == "component-store" {
            lines.push("Dism.exe /Online /Cleanup-Image /StartComponentCleanup | Out-Null".into());
            continue;
        }
        let Some(cat) = category(id).filter(|c| c.admin && !c.report_only) else { continue };
        if id.as_str() == "windows-update" {
            lines.push("Stop-Service -Name wuauserv, bits -Force".into());
        }
        for root in (cat.resolve)(dirs).into_iter().filter(|r| is_safe_root(r) && std::fs::symlink_metadata(r).is_ok_and(|m| m.is_dir() && !is_link(&m))) {
            let target = quote(&root);
            let line = match cat.filter {
                None if cat.min_age.is_zero() => format!("foreach ($c in Get-ChildItem -LiteralPath {target} -Force) {{ Remove-SafeTree $c.FullName ([datetime]::MinValue) }}"),
                None => format!("$cut = (Get-Date).AddSeconds(-{}); foreach ($c in Get-ChildItem -LiteralPath {target} -Force) {{ Remove-SafeTree $c.FullName $cut }}", cat.min_age.as_secs()),
                Some(_) => {
                    // Name filters are rechecked here from the same fixed patterns.
                    let pattern = match id.as_str() {
                        "system-dumps" => "*.dmp",
                        _ => "*.log','*.cab",
                    };
                    let age = cat.min_age.as_secs();
                    format!("Get-ChildItem -LiteralPath {target} -File -Force -Include '{pattern}' | Where-Object {{ -not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -and $_.LastWriteTime -lt (Get-Date).AddSeconds(-{age}) }} | Remove-Item -Force")
                }
            };
            lines.push(line);
        }
        if id.as_str() == "windows-update" {
            lines.push("Start-Service -Name bits, wuauserv".into());
        }
    }
    lines.join("\n")
}

/// Standard base64 (what `powershell -EncodedCommand` expects, over UTF-16LE text).
pub fn encode_powershell(script: &str) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let bytes: Vec<u8> = script.encode_utf16().flat_map(u16::to_le_bytes).collect();
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let n = (u32::from(chunk[0]) << 16) | (u32::from(*chunk.get(1).unwrap_or(&0)) << 8) | u32::from(*chunk.get(2).unwrap_or(&0));
        out.push(ALPHABET[(n >> 18) as usize & 63] as char);
        out.push(ALPHABET[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 { ALPHABET[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if chunk.len() > 2 { ALPHABET[n as usize & 63] as char } else { '=' });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("octopolis-syscleanup-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn dirs_in(base: &Path) -> Dirs {
        Dirs { local: Some(base.join("Local")), home: Some(base.join("Home")), windir: Some(base.join("Windows")), temp: Some(base.join("Temp")), system_drive: Some(base.to_path_buf()), app_updates: None }
    }

    /// Run with `cargo test -p octo-core -- --ignored --nocapture` to see what could be freed on this PC (read-only).
    #[test]
    #[ignore]
    fn lists_reclaimable_space() {
        for r in scan(&Dirs::from_env(), &CancelToken::default()) {
            println!("{:<26} {:>10} bytes  {:>6} files  {:?}", r.id, r.bytes, r.files, r.folders.len());
        }
    }

    #[test]
    fn catalog_ids_are_unique() {
        let mut ids: Vec<_> = catalog().iter().map(|c| c.id).collect();
        ids.sort_unstable();
        ids.dedup();
        assert_eq!(ids.len(), catalog().len());
    }

    #[test]
    fn every_resolved_root_is_deep_and_inside_a_known_folder() {
        let base = std::env::temp_dir().join("octopolis-roots");
        let dirs = dirs_in(&base);
        for cat in catalog() {
            for root in (cat.resolve)(&dirs) {
                assert!(is_safe_root(&root), "{} resolves to {}", cat.id, root.display());
                assert!(root.starts_with(&base), "{} escapes: {}", cat.id, root.display());
            }
        }
    }

    #[test]
    fn refuses_drive_roots_and_top_level_folders() {
        assert!(!is_safe_root(Path::new("C:\\")));
        assert!(!is_safe_root(Path::new("relative\\path\\here")));
        assert!(is_safe_root(Path::new("C:\\Windows\\Temp")));
    }

    #[test]
    fn scan_and_clean_remove_contents_but_keep_the_folder() {
        let base = scratch("clean");
        let dirs = dirs_in(&base);
        let crash = base.join(r"Local\CrashDumps");
        fs::create_dir_all(crash.join("nested")).unwrap();
        fs::write(crash.join("a.dmp"), vec![0u8; 100]).unwrap();
        fs::write(crash.join("nested").join("b.dmp"), vec![0u8; 50]).unwrap();
        let cancel = CancelToken::default();

        let report = scan(&dirs, &cancel);
        let r = report.iter().find(|r| r.id == "crash-dumps").unwrap();
        assert_eq!((r.bytes, r.files), (150, 2));

        let t = clean(&["crash-dumps".into()], &dirs, &cancel);
        assert_eq!((t.bytes, t.files, t.skipped), (150, 2, 0));
        assert!(crash.is_dir());
        assert_eq!(fs::read_dir(&crash).unwrap().count(), 0);
        let _ = fs::remove_dir_all(base);
    }

    #[test]
    fn recent_files_are_kept_and_filters_only_match_their_names() {
        let base = scratch("age");
        let dirs = dirs_in(&base);
        fs::create_dir_all(base.join("Temp")).unwrap();
        fs::write(base.join("Temp").join("fresh.tmp"), b"x").unwrap();
        let explorer = base.join(r"Local\Microsoft\Windows\Explorer");
        fs::create_dir_all(&explorer).unwrap();
        fs::write(explorer.join("thumbcache_256.db"), vec![0u8; 10]).unwrap();
        fs::write(explorer.join("settings.dat"), vec![0u8; 10]).unwrap();
        let cancel = CancelToken::default();

        let t = clean(&["user-temp".into(), "thumbnails".into()], &dirs, &cancel);
        assert_eq!(t.files, 1, "only the thumbnail cache goes");
        assert_eq!(t.skipped, 1, "the fresh temp file is kept");
        assert!(base.join("Temp").join("fresh.tmp").exists() && explorer.join("settings.dat").exists());
        let _ = fs::remove_dir_all(base);
    }

    #[test]
    fn admin_and_report_only_categories_are_not_cleaned_here() {
        let base = scratch("admin");
        let dirs = dirs_in(&base);
        let temp = base.join(r"Windows\Temp");
        fs::create_dir_all(&temp).unwrap();
        fs::write(temp.join("x.tmp"), b"x").unwrap();
        let t = clean(&["windows-temp".into(), "windows-old".into(), "nope".into()], &dirs, &CancelToken::default());
        assert_eq!(t, Tally::default());
        assert!(temp.join("x.tmp").exists());
        let _ = fs::remove_dir_all(base);
    }

    #[test]
    fn admin_script_only_names_catalog_folders() {
        let base = std::env::temp_dir().join("octopolis-script");
        let _ = fs::create_dir_all(base.join(r"Windows\SoftwareDistribution\Download"));
        let script = admin_script(&["windows-update".into(), "evil'; Remove-Item C:\\ -Recurse".into(), "user-temp".into()], &dirs_in(&base));
        assert!(script.contains("wuauserv") && script.contains("SoftwareDistribution"));
        assert!(!script.contains("evil") && !script.contains("Remove-Item C:"));
        let _ = fs::remove_dir_all(base);
    }

    #[test]
    fn detects_and_cleans_verified_project_artifacts_only() {
        let base = scratch("projects");
        let rust_proj = base.join("my-rust-app");
        let rust_target = rust_proj.join("target");
        fs::create_dir_all(rust_target.join("debug")).unwrap();
        fs::write(rust_proj.join("Cargo.toml"), "[package]\nname = \"demo\"").unwrap();
        fs::write(rust_target.join("debug").join("bin"), vec![1u8; 120]).unwrap();

        let fake_target = base.join("not-a-project").join("target");
        fs::create_dir_all(&fake_target).unwrap();
        fs::write(fake_target.join("keep.txt"), b"keep").unwrap();

        let cancel = CancelToken::default();
        let found = scan_project_artifacts_in(std::slice::from_ref(&base), &cancel, None);
        assert_eq!(found.len(), 1, "{found:?}");
        assert_eq!(found[0].kind, "Rust");
        assert_eq!(found[0].project, "my-rust-app");
        assert_eq!(found[0].bytes, 120);

        let (t, errs) = clean_project_artifacts(&[rust_target.to_string_lossy().into_owned(), fake_target.to_string_lossy().into_owned()], &cancel);
        assert_eq!(t.bytes, 120);
        assert_eq!(t.files, 1);
        assert_eq!(errs.len(), 1);
        assert!(!rust_target.exists());
        assert!(fake_target.join("keep.txt").exists());
        let _ = fs::remove_dir_all(base);
    }

    #[test]
    fn powershell_encoding_matches_a_known_value() {
        // "A" in UTF-16LE is 41 00, which is base64 "QQA=".
        assert_eq!(encode_powershell("A"), "QQA=");
        assert_eq!(encode_powershell("hi"), "aABpAA==");
    }
}
