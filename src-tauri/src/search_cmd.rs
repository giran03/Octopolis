//! Recursive search over a cached index per root folder.
//!
//! The first search under a root builds its index (with progress); later
//! keystrokes reuse it. A recursive watcher marks an index stale when files
//! change; a stale index is rebuilt on the next search once it is older than
//! `REBUILD_AFTER`, or immediately when the user refreshes.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use octo_core::codec::BatchEncoder;
use octo_core::ops::CancelToken;
use octo_core::search::{self, Index, IndexMode, query, rank};
use octo_core::{EntryKind, RawEntry};
use serde::Serialize;
use tauri::Manager;
use tauri::ipc::{Channel, InvokeResponseBody};

/// Room for a folder or two plus every drive (the All Drives finder keeps one index per drive).
const MAX_CACHED_ROOTS: usize = 12;
/// Built indexes may use this much memory together; the least recently used ones are dropped beyond it.
const MAX_INDEX_BYTES: u64 = 1024 * 1024 * 1024;
/// An index (and its watcher) nobody searched in this long is dropped. Rebuilding takes seconds.
const IDLE_EVICT: Duration = Duration::from_secs(10 * 60);
const SWEEP_EVERY: Duration = Duration::from_secs(60);
const REBUILD_AFTER: Duration = Duration::from_secs(30);
const RESULT_LIMIT: usize = 100_000;
/// Sizes unknown to the NTFS journal are looked up for this many top hits.
const SIZE_LOOKUPS: usize = 2_000;
const BATCH: u32 = 8192;
const PROGRESS_EVERY: Duration = Duration::from_millis(150);

struct Built {
    index: Index,
    mode: IndexMode,
    built_at: Instant,
    /// Subfolders already looked up in this index (relative path, lower case), for searches started inside them.
    dirs: Mutex<HashMap<String, Option<u32>>>,
    /// What each of those subfolders holds, worked out once (a few are kept).
    subtrees: Mutex<HashMap<u32, Arc<Vec<u64>>>>,
}

impl Built {
    /// The entry of the folder `rel` below this index's root, looked up once.
    fn dir(&self, rel: &str) -> Option<u32> {
        let key = rel.to_lowercase();
        if let Some(hit) = self.dirs.lock().ok().and_then(|d| d.get(&key).copied()) {
            return hit;
        }
        let found = self.index.find_dir(rel);
        if let Ok(mut d) = self.dirs.lock() {
            d.insert(key, found);
        }
        found
    }

    /// Everything inside folder entry `dir`, worked out once and kept for the next keystrokes.
    fn subtree(&self, dir: u32) -> Arc<Vec<u64>> {
        if let Some(set) = self.subtrees.lock().ok().and_then(|s| s.get(&dir).cloned()) {
            return set;
        }
        let set = Arc::new(self.index.subtree(dir));
        if let Ok(mut s) = self.subtrees.lock() {
            if s.len() >= MAX_SUBTREES {
                s.clear();
            }
            s.insert(dir, set.clone());
        }
        set
    }
}

/// Subfolder sets kept per index (each is one bit per indexed item).
const MAX_SUBTREES: usize = 8;
/// The finder answers from an index this old even if files changed, and only then rebuilds it in the background:
/// a busy folder (logs, caches) would otherwise be re-read every few keystrokes.
const FINDER_REBUILD_AFTER: Duration = Duration::from_secs(120);

struct Slot {
    /// Held for the whole of a build, so searches on the same root wait for one build.
    built: Mutex<Option<Arc<Built>>>,
    /// The last finished index, readable at once even while a newer one is being built.
    current: Mutex<Option<Arc<Built>>>,
    /// A background rebuild for the finder is under way.
    rebuilding: AtomicBool,
    stale: Arc<AtomicBool>,
    watcher: Mutex<Option<RecommendedWatcher>>,
    last_used: Mutex<Instant>,
}

impl Slot {
    fn bytes(&self) -> u64 {
        self.current.lock().ok().and_then(|b| b.as_ref().map(|b| b.index.heap_bytes())).unwrap_or(0)
    }
}

/// Starts the background sweeper that frees idle search indexes.
pub fn start_idle_sweeper(app: &tauri::AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || loop {
        std::thread::sleep(SWEEP_EVERY);
        app.state::<SearchState>().sweep_idle();
    });
}

#[derive(Default)]
pub struct SearchState {
    slots: Mutex<HashMap<String, Arc<Slot>>>,
    /// The running search per tab, cancelled when the tab starts another.
    running: Mutex<HashMap<String, CancelToken>>,
}

impl SearchState {
    pub fn cached_count(&self) -> usize {
        self.slots.lock().map(|s| s.len()).unwrap_or(0)
    }

    /// Approximate memory held by the built indexes.
    pub fn cached_bytes(&self) -> u64 {
        let Ok(slots) = self.slots.lock() else { return 0 };
        slots.values().map(|s| s.bytes()).sum()
    }

    /// Drops indexes nobody searched in for a while, along with their folder watchers.
    pub fn sweep_idle(&self) {
        if let Ok(mut slots) = self.slots.lock() {
            slots.retain(|_, s| s.last_used.lock().map(|t| t.elapsed() < IDLE_EVICT).unwrap_or(false));
        }
    }

    /// Drops least recently used indexes (never one in `keep`) until the total fits the memory budget.
    fn enforce_budget(&self, keep: &[String]) {
        let Ok(mut slots) = self.slots.lock() else { return };
        while slots.values().map(|s| s.bytes()).sum::<u64>() > MAX_INDEX_BYTES {
            let victim = slots
                .iter()
                .filter(|(k, _)| !keep.contains(k))
                .min_by_key(|(_, s)| s.last_used.lock().map(|t| *t).unwrap_or_else(|_| Instant::now()))
                .map(|(k, _)| k.clone());
            match victim {
                Some(k) => slots.remove(&k),
                None => break,
            };
        }
    }

    pub fn clear_cache(&self) {
        if let Ok(mut running) = self.running.lock() {
            for (_, tok) in running.drain() {
                tok.cancel();
            }
        }
        if let Ok(mut slots) = self.slots.lock() {
            slots.clear();
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchSummary {
    matched: usize,
    shown: usize,
    indexed: usize,
    mode: &'static str,
    /// Set when this search had to (re)build the index.
    index_ms: Option<f64>,
    elapsed_ms: f64,
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn search(
    app: tauri::AppHandle,
    tab_id: String,
    root: PathBuf,
    query: String,
    rebuild: bool,
    on_batch: Channel<InvokeResponseBody>,
    on_progress: Channel<u64>,
) -> Result<SearchSummary, String> {
    let mut q = query::parse(&query).map_err(|e| e.to_string())?;
    // Tags live in their own index, outside the folder index.
    if let Some(tag) = q.tag.clone() {
        q.tagged = Some(std::sync::Arc::new(crate::tools_cmd::with_tags(&app, |t| (t.keys_with_tag(&tag), false))?));
    }
    let cancel = CancelToken::default();
    let tab_id_cleanup = tab_id.clone();
    {
        let state = app.state::<SearchState>();
        let mut running = state.running.lock().map_err(|e| e.to_string())?;
        if let Some(prev) = running.insert(tab_id, cancel.clone()) {
            prev.cancel();
        }
    }
    crate::off_main(move || {
        let started = Instant::now();
        let slot = slot_for(&app, &root)?;
        let (built, index_ms) = ensure_index(&slot, &root, rebuild, &|n| {
            let _ = on_progress.send(n);
        })?;
        if index_ms.is_some() {
            app.state::<SearchState>().enforce_budget(&[root.to_string_lossy().to_lowercase()]);
        }
        let result = rank::run(&built.index, &q, RESULT_LIMIT, &cancel);
        let res = if cancel.is_cancelled() {
            Err("cancelled".into())
        } else {
            stream_hits(&built.index, &result.hits, &on_batch, &cancel)?;
            Ok(SearchSummary {
                matched: result.matched,
                shown: result.hits.len(),
                indexed: built.index.len(),
                mode: match built.mode {
                    IndexMode::Usn => "usn",
                    IndexMode::Walk => "walk",
                },
                index_ms,
                elapsed_ms: started.elapsed().as_secs_f64() * 1000.0,
            })
        };
        if let Ok(mut running) = app.state::<SearchState>().running.lock()
            && running.get(&tab_id_cleanup).is_some_and(|t| t.is_cancelled() == cancel.is_cancelled())
        {
            running.remove(&tab_id_cleanup);
        }
        res
    })
    .await
}

/// Hits the search-bar finder asks for at most per keystroke.
const QUICK_LIMIT: usize = 500;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickHit {
    /// Full path.
    path: String,
    dir: bool,
    size: u64,
    modified: i64,
    attrs: u32,
    /// Fuzzy score (higher is better); 0 when the query has no text.
    score: u32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickResult {
    hits: Vec<QuickHit>,
    matched: usize,
    indexed: usize,
    /// Set when this call had to (re)build the index.
    index_ms: Option<f64>,
    elapsed_ms: f64,
}

/// The best few matches for the search-bar finder, from the same cached index as `search`, returned in one go.
/// Each `finder_id` runs one query at a time: a newer keystroke cancels the older one. A `limit` of 0 only
/// makes sure the index is built (warming it while the user starts typing).
#[tauri::command]
pub async fn quick_search(app: tauri::AppHandle, finder_id: String, root: PathBuf, query: String, limit: usize) -> Result<QuickResult, String> {
    let mut q = query::parse(&query).map_err(|e| e.to_string())?;
    if let Some(tag) = q.tag.clone() {
        q.tagged = Some(std::sync::Arc::new(crate::tools_cmd::with_tags(&app, |t| (t.keys_with_tag(&tag), false))?));
    }
    let limit = limit.min(QUICK_LIMIT);
    remember_index_dir(&app);
    let key = format!("finder:{finder_id}");
    let cancel = CancelToken::default();
    {
        let state = app.state::<SearchState>();
        let mut running = state.running.lock().map_err(|e| e.to_string())?;
        if let Some(prev) = running.insert(key.clone(), cancel.clone()) {
            prev.cancel();
        }
    }
    crate::off_main(move || {
        let started = Instant::now();
        // A folder whose parent was already indexed is searched in that index: no second build, no wait.
        let (slot, index_root, within) = match parent_index(&app, &root) {
            Some((slot, index_root, rel)) => (slot, index_root, Some(rel)),
            None => (slot_for(&app, &root)?, root.clone(), None),
        };
        let (built, index_ms) = finder_index(&slot, &index_root, FINDER_REBUILD_AFTER)?;
        if index_ms.is_some() {
            app.state::<SearchState>().enforce_budget(&[index_root.to_string_lossy().to_lowercase()]);
        }
        if let Some(rel) = &within {
            let dir = built.dir(rel).ok_or("That folder is not in the search index yet")?;
            q.within = Some(built.subtree(dir));
        }
        let res = if limit == 0 {
            Ok(QuickResult { hits: Vec::new(), matched: 0, indexed: built.index.len(), index_ms, elapsed_ms: started.elapsed().as_secs_f64() * 1000.0 })
        } else {
            let result = rank::run(&built.index, &q, limit, &cancel);
            if cancel.is_cancelled() {
                Err("cancelled".to_string())
            } else {
                let ix = &built.index;
                let hits = result.hits.iter().map(|h| quick_hit(ix, h)).collect();
                let elapsed_ms = started.elapsed().as_secs_f64() * 1000.0;
                note_slow("folder", ix.len(), 1, elapsed_ms);
                Ok(QuickResult { hits, matched: result.matched, indexed: ix.len(), index_ms, elapsed_ms })
            }
        };
        if let Ok(mut running) = app.state::<SearchState>().running.lock()
            && running.get(&key).is_some_and(|t| t.is_cancelled() == cancel.is_cancelled())
        {
            running.remove(&key);
        }
        res
    })
    .await
}

#[tauri::command]
pub fn cancel_search(state: tauri::State<'_, SearchState>, tab_id: String) -> Result<(), String> {
    if let Some(token) = state.running.lock().map_err(|e| e.to_string())?.remove(&tab_id) {
        token.cancel();
    }
    Ok(())
}

/// An index already built for a folder above `root`: its slot, its root, and `root` relative to it.
/// None when `root` has its own built index, or no folder above it has one.
fn parent_index(app: &tauri::AppHandle, root: &Path) -> Option<(Arc<Slot>, PathBuf, String)> {
    let state = app.state::<SearchState>();
    let slots = state.slots.lock().ok()?;
    let built_root = |s: &Slot| s.current.lock().ok().and_then(|b| b.as_ref().map(|b| b.index.root.clone()));
    let own = root.to_string_lossy().to_lowercase();
    if slots.get(&own).is_some_and(|s| built_root(s).is_some()) {
        return None;
    }
    let depth = root.components().count();
    let mut best: Option<(Arc<Slot>, PathBuf, usize)> = None;
    for slot in slots.values() {
        let Some(base) = built_root(slot) else { continue };
        let n = base.components().count();
        let above = n < depth && root.components().zip(base.components()).all(|(a, b)| a.as_os_str().eq_ignore_ascii_case(b.as_os_str()));
        if above && best.as_ref().is_none_or(|b| n > b.2) {
            best = Some((slot.clone(), base, n));
        }
    }
    let (slot, base, n) = best?;
    let rel: Vec<String> = root.components().skip(n).map(|c| c.as_os_str().to_string_lossy().into_owned()).collect();
    if let Ok(mut t) = slot.last_used.lock() {
        *t = Instant::now();
    }
    Some((slot, base, rel.join("\\")))
}

fn slot_for(app: &tauri::AppHandle, root: &Path) -> Result<Arc<Slot>, String> {
    let state = app.state::<SearchState>();
    let mut slots = state.slots.lock().map_err(|e| e.to_string())?;
    let key = root.to_string_lossy().to_lowercase();
    if let Some(slot) = slots.get(&key) {
        *slot.last_used.lock().map_err(|e| e.to_string())? = Instant::now();
        return Ok(slot.clone());
    }
    if slots.len() >= MAX_CACHED_ROOTS {
        // Drop the least recently used index to bound memory.
        let oldest = slots
            .iter()
            .min_by_key(|(_, s)| s.last_used.lock().map(|t| *t).unwrap_or_else(|_| Instant::now()))
            .map(|(k, _)| k.clone());
        if let Some(k) = oldest {
            slots.remove(&k);
        }
    }
    let slot = Arc::new(Slot {
        built: Mutex::new(None),
        current: Mutex::new(None),
        rebuilding: AtomicBool::new(false),
        stale: Arc::new(AtomicBool::new(false)),
        watcher: Mutex::new(None),
        last_used: Mutex::new(Instant::now()),
    });
    slots.insert(key, slot.clone());
    Ok(slot)
}

/// The index for the finder. Typing must never wait for a rebuild: an index that changed on disk is answered
/// from as it is while a fresh one is built in the background (the next keystrokes after that use it).
/// Only the very first search under a root waits for its build.
fn finder_index(slot: &Arc<Slot>, root: &Path, rebuild_after: Duration) -> Result<(Arc<Built>, Option<f64>), String> {
    let current = slot.current.lock().ok().and_then(|c| c.clone());
    let Some(b) = current else {
        if let Some(saved) = load_saved(slot, root) {
            build_in_background(slot, root, None);
            return Ok((saved, None));
        }
        return ensure_index(slot, root, false, &|_| {});
    };
    if slot.stale.load(Ordering::Relaxed) && b.built_at.elapsed() > rebuild_after {
        build_in_background(slot, root, None);
    }
    Ok((b, None))
}

/// Builds (or refreshes) `slot`'s index on its own thread, once at a time per slot. With `app`, the memory
/// budget is enforced afterwards, never dropping the indexes named in `keep`.
fn build_in_background(slot: &Arc<Slot>, root: &Path, budget: Option<(tauri::AppHandle, Vec<String>)>) {
    if slot.rebuilding.swap(true, Ordering::SeqCst) {
        return;
    }
    let (slot, root) = (slot.clone(), root.to_path_buf());
    std::thread::spawn(move || {
        let built = ensure_index(&slot, &root, false, &|_| {});
        slot.rebuilding.store(false, Ordering::SeqCst);
        if let (Ok((_, Some(_))), Some((app, keep))) = (built, budget) {
            app.state::<SearchState>().enforce_budget(&keep);
        }
    });
}

/// One index entry as the finder shows it.
fn quick_hit(ix: &Index, h: &rank::Hit) -> QuickHit {
    let i = h.index as usize;
    let dir = ix.kinds[i] == EntryKind::Dir;
    // The NTFS journal knows no sizes; a few hundred lookups are cheap.
    let size = match ix.sizes[i] {
        _ if dir => 0,
        u64::MAX => std::fs::metadata(ix.full_path(h.index)).map_or(0, |m| m.len()),
        s => s,
    };
    QuickHit { path: ix.full_path(h.index).to_string_lossy().into_owned(), dir, size, modified: ix.modified_ms[i], attrs: ix.attrs[i], score: h.score }
}

/// A whole drive changes all the time (logs, caches, temp files) and takes long to re-read: refresh it rarely.
const DRIVE_REBUILD_AFTER: Duration = Duration::from_secs(10 * 60);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DrivesResult {
    hits: Vec<QuickHit>,
    matched: usize,
    indexed: usize,
    /// Drives searched.
    searched: Vec<String>,
    /// Drives whose index is still being built (searched once it is ready: ask again).
    pending: Vec<String>,
    elapsed_ms: f64,
}

/// The finder on the All Drives page: the best `limit` matches across every local drive, each from its own
/// index. A drive with no index yet is indexed in the background and left out until it is ready, so typing never
/// waits; `pending` names those drives, and the caller asks again to pick them up.
#[tauri::command]
pub async fn quick_search_drives(app: tauri::AppHandle, finder_id: String, query: String, limit: usize) -> Result<DrivesResult, String> {
    let mut q = query::parse(&query).map_err(|e| e.to_string())?;
    if let Some(tag) = q.tag.clone() {
        q.tagged = Some(std::sync::Arc::new(crate::tools_cmd::with_tags(&app, |t| (t.keys_with_tag(&tag), false))?));
    }
    let limit = limit.min(QUICK_LIMIT);
    remember_index_dir(&app);
    let key = format!("finder:{finder_id}");
    let cancel = CancelToken::default();
    {
        let state = app.state::<SearchState>();
        let mut running = state.running.lock().map_err(|e| e.to_string())?;
        if let Some(prev) = running.insert(key.clone(), cancel.clone()) {
            prev.cancel();
        }
    }
    crate::off_main(move || {
        use octo_core::shell::DriveKind;
        let started = Instant::now();
        let roots: Vec<PathBuf> = octo_core::shell::list_drives()
            .into_iter()
            .filter(|d| matches!(d.kind, DriveKind::Fixed | DriveKind::Removable) && d.total_bytes > 0)
            .map(|d| d.root)
            .collect();
        let keep: Vec<String> = roots.iter().map(|r| r.to_string_lossy().to_lowercase()).collect();
        let (mut hits, mut matched, mut indexed) = (Vec::new(), 0, 0);
        let (mut searched, mut pending) = (Vec::new(), Vec::new());
        for root in &roots {
            if cancel.is_cancelled() {
                break;
            }
            let label = root.to_string_lossy().into_owned();
            let slot = slot_for(&app, root)?;
            let current = slot.current.lock().ok().and_then(|c| c.clone());
            // After a restart, a drive's saved index answers at once while a fresh one is built.
            let current = current.or_else(|| {
                let saved = load_saved(&slot, root)?;
                build_in_background(&slot, root, Some((app.clone(), keep.clone())));
                Some(saved)
            });
            let Some(built) = current else {
                build_in_background(&slot, root, Some((app.clone(), keep.clone())));
                pending.push(label);
                continue;
            };
            if slot.stale.load(Ordering::Relaxed) && built.built_at.elapsed() > DRIVE_REBUILD_AFTER {
                build_in_background(&slot, root, Some((app.clone(), keep.clone())));
            }
            let result = rank::run(&built.index, &q, limit, &cancel);
            matched += result.matched;
            indexed += built.index.len();
            hits.extend(result.hits.iter().map(|h| (h.score, built.clone(), *h)));
            searched.push(label);
        }
        let res = if cancel.is_cancelled() {
            Err("cancelled".to_string())
        } else {
            // Best first across drives; the text-less (filters only) case keeps drive order.
            hits.sort_by_key(|h| std::cmp::Reverse(h.0));
            hits.truncate(limit);
            let hits = hits.iter().map(|(_, b, h)| quick_hit(&b.index, h)).collect();
            let elapsed_ms = started.elapsed().as_secs_f64() * 1000.0;
            note_slow("all drives", indexed, searched.len().max(1), elapsed_ms);
            Ok(DrivesResult { hits, matched, indexed, searched, pending, elapsed_ms })
        };
        if let Ok(mut running) = app.state::<SearchState>().running.lock()
            && running.get(&key).is_some_and(|t| t.is_cancelled() == cancel.is_cancelled())
        {
            running.remove(&key);
        }
        res
    })
    .await
}

fn ensure_index(
    slot: &Slot,
    root: &Path,
    rebuild: bool,
    on_progress: &(dyn Fn(u64) + Sync),
) -> Result<(Arc<Built>, Option<f64>), String> {
    // Holding the lock while building makes concurrent searches on the same
    // root wait for one build instead of starting their own.
    let mut built = slot.built.lock().map_err(|e| e.to_string())?;
    if let Some(b) = built.as_ref() {
        let expired = slot.stale.load(Ordering::Relaxed) && b.built_at.elapsed() > REBUILD_AFTER;
        if !rebuild && !expired {
            return Ok((b.clone(), None));
        }
    }
    // Watch first and clear the flag first, so changes during the build count.
    start_watcher(slot, root);
    slot.stale.store(false, Ordering::Relaxed);
    let started = Instant::now();
    // The build serves every search on this root, so a newer keystroke
    // cancelling an older search must not abort it.
    let build_token = CancelToken::default();
    let scanned = AtomicU64::new(0);
    let done = (Mutex::new(false), std::sync::Condvar::new());
    let result = std::thread::scope(|s| {
        s.spawn(|| {
            let mut guard = done.0.lock().unwrap_or_else(|e| e.into_inner());
            while !*guard {
                on_progress(scanned.load(Ordering::Relaxed));
                let (g, _) = done.1.wait_timeout(guard, PROGRESS_EVERY).unwrap_or_else(|e| e.into_inner());
                guard = g;
            }
        });
        let r = search::build_index(root, &build_token, &scanned);
        *done.0.lock().unwrap_or_else(|e| e.into_inner()) = true;
        done.1.notify_all();
        r
    });
    let (index, mode) = result.map_err(|e| e.to_string())?;
    let fresh = Arc::new(Built { index, mode, built_at: Instant::now(), dirs: Mutex::new(HashMap::new()), subtrees: Mutex::new(HashMap::new()) });
    *built = Some(fresh.clone());
    save_in_background(&fresh);
    if let Ok(mut cur) = slot.current.lock() {
        *cur = Some(fresh.clone());
    }
    Ok((fresh, Some(started.elapsed().as_secs_f64() * 1000.0)))
}

fn start_watcher(slot: &Slot, root: &Path) {
    let Ok(mut guard) = slot.watcher.lock() else { return };
    if guard.is_some() {
        return;
    }
    let stale = slot.stale.clone();
    let base = root.to_path_buf();
    let watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
        let Ok(e) = res else { return };
        // Changes only in folders that churn all the time (temp files, caches, Windows' own) don't make the
        // index stale; otherwise a whole drive would be rebuilt every few minutes for nothing.
        if !e.kind.is_access() && !e.paths.iter().all(|p| p.strip_prefix(&base).is_ok_and(|rel| is_churn(&rel.to_string_lossy()))) {
            stale.store(true, Ordering::Relaxed);
        }
    });
    if let Ok(mut w) = watcher
        && w.watch(root, RecursiveMode::Recursive).is_ok()
    {
        *guard = Some(w);
    }
}

/// Where big indexes are saved between runs (the app's cache folder), once a search has told us.
static INDEX_DIR: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();
/// Indexes smaller than this rebuild in a moment, so they aren't worth a file.
const SAVE_MIN_ITEMS: usize = 100_000;
/// Saved indexes kept at most; the least recently written go first.
const MAX_SAVED: usize = 16;

fn remember_index_dir(app: &tauri::AppHandle) {
    if INDEX_DIR.get().is_none()
        && let Ok(dir) = app.path().app_cache_dir()
    {
        let _ = INDEX_DIR.set(dir.join("search-index"));
    }
}

/// Saves a freshly built big index on its own thread, then trims old saved ones.
fn save_in_background(built: &Arc<Built>) {
    let Some(dir) = INDEX_DIR.get().cloned() else { return };
    if built.index.len() < SAVE_MIN_ITEMS {
        return;
    }
    let built = built.clone();
    std::thread::spawn(move || {
        let path = search::store::file_for(&dir, &built.index.root);
        if let Err(e) = search::store::save_to(&built.index, built.mode, &path) {
            crate::diag::write("warn", &format!("couldn't save a search index: {e}"));
            return;
        }
        let mut saved: Vec<_> = std::fs::read_dir(&dir)
            .into_iter()
            .flatten()
            .flatten()
            .filter(|e| e.path().extension().is_some_and(|x| x == "octoix"))
            .filter_map(|e| Some((e.metadata().ok()?.modified().ok()?, e.path())))
            .collect();
        saved.sort_by(|a, b| b.0.cmp(&a.0));
        for (_, old) in saved.into_iter().skip(MAX_SAVED) {
            let _ = std::fs::remove_file(old);
        }
    });
}

/// The saved index of `root`, made the slot's current one (marked stale, so it gets rebuilt).
fn load_saved(slot: &Slot, root: &Path) -> Option<Arc<Built>> {
    let path = search::store::file_for(INDEX_DIR.get()?, root);
    let (index, mode) = search::store::load_from(&path).ok()?;
    if index.root.to_string_lossy().to_lowercase() != root.to_string_lossy().to_lowercase() {
        return None;
    }
    let b = Arc::new(Built { index, mode, built_at: Instant::now(), dirs: Mutex::new(HashMap::new()), subtrees: Mutex::new(HashMap::new()) });
    slot.stale.store(true, Ordering::Relaxed);
    *slot.current.lock().ok()? = Some(b.clone());
    Some(b)
}

/// How long one index may take to answer a keystroke in a release build before it is logged.
const SEARCH_BUDGET_MS: f64 = 150.0;

/// Logs a search that went over budget (counts and timings only, never the query or paths),
/// so slowdowns like a fragmented-heap one show up in the log instead of going unnoticed.
fn note_slow(kind: &str, items: usize, indexes: usize, elapsed_ms: f64) {
    if cfg!(debug_assertions) || elapsed_ms <= SEARCH_BUDGET_MS * indexes as f64 {
        return;
    }
    crate::diag::write("warn", &format!("slow {kind} search: {items} items in {indexes} index(es) took {elapsed_ms:.0} ms"));
}

/// Folders (relative to the indexed root, lower case) whose changes are noise for search.
const CHURN: &[&str] = &[
    "$recycle.bin",
    "system volume information",
    "windows",
    r"programdata\microsoft",
    "pagefile.sys",
    "swapfile.sys",
    "hiberfil.sys",
];
/// Folder names that hold throwaway files wherever they are.
const CHURN_NAMES: &[&str] = &["temp", "tmp", "cache", "caches", "code cache", "gpucache", "inetcache", "crashpad", "logs", "node_modules", ".git"];

/// True for a change (path relative to the indexed root) that shouldn't make a search index stale.
fn is_churn(rel: &str) -> bool {
    let rel = rel.to_lowercase();
    CHURN.iter().any(|c| rel == *c || rel.starts_with(&format!("{c}\\")))
        || rel.split('\\').rev().skip(1).any(|seg| CHURN_NAMES.contains(&seg))
}

#[cfg(test)]
mod churn_tests {
    use super::is_churn;

    #[test]
    fn noise_folders_are_ignored_and_real_changes_are_not() {
        assert!(is_churn(r"Windows\Temp\x.etl"));
        assert!(is_churn(r"$Recycle.Bin\S-1\x"));
        assert!(is_churn(r"Users\me\AppData\Local\Temp\a.tmp"));
        assert!(is_churn(r"Users\me\AppData\Local\Zen\Cache\x"));
        assert!(is_churn(r"code\proj\node_modules\left-pad\index.js"));
        assert!(!is_churn(r"Users\me\Documents\report.docx"));
        assert!(!is_churn(r"Users\me\Documents\Cache.txt"));
        // An index rooted inside a churning folder still sees its own changes.
        assert!(!is_churn("a.tmp"));
        assert!(!is_churn(r"WindowsApps\x"));
    }
}

/// Sends hits as listing batches whose names are paths relative to the root.
fn stream_hits(index: &Index, hits: &[rank::Hit], channel: &Channel<InvokeResponseBody>, cancel: &CancelToken) -> Result<(), String> {
    let mut enc = BatchEncoder::with_capacity(256 * 1024);
    let mut units: Vec<u16> = Vec::with_capacity(260);
    for (n, hit) in hits.iter().enumerate() {
        if cancel.is_cancelled() {
            return Err("cancelled".into());
        }
        let i = hit.index as usize;
        let mut size = index.sizes[i];
        if size == u64::MAX {
            size = if n < SIZE_LOOKUPS { std::fs::metadata(index.full_path(hit.index)).map_or(0, |m| m.len()) } else { 0 };
        }
        units.clear();
        units.extend(index.rel_path(hit.index).encode_utf16());
        enc.push(&RawEntry {
            name: &units,
            kind: index.kinds[i],
            attrs: index.attrs[i],
            size: if index.kinds[i] == EntryKind::Dir { 0 } else { size },
            modified_ms: index.modified_ms[i],
        });
        if enc.len() >= BATCH {
            channel.send(InvokeResponseBody::Raw(enc.finish(false))).map_err(|e| e.to_string())?;
        }
    }
    channel.send(InvokeResponseBody::Raw(enc.finish(true))).map_err(|e| e.to_string())
}
