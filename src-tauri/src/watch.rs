//! Folder change notifications (ReadDirectoryChangesW through `notify`).
//!
//! Each watch is non-recursive and debounced: a burst of changes, such as an
//! unzip writing thousands of files, produces one "changed" message.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;
use std::sync::mpsc::{self, RecvTimeoutError};
use std::time::{Duration, Instant};

use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use tauri::State;
use tauri::ipc::Channel;

const DEBOUNCE: Duration = Duration::from_millis(150);
const MAX_WAIT: Duration = Duration::from_millis(1500);

#[derive(Default)]
struct WatchTable {
    next_gen: u64,
    active: HashMap<String, (u64, RecommendedWatcher)>,
}

#[derive(Default)]
pub struct WatchState {
    watchers: Mutex<WatchTable>,
}

/// Watches `path` under the caller-chosen `id` (one per tab), replacing any
/// earlier watch with the same id.
#[tauri::command]
pub async fn watch_dir(app: tauri::AppHandle, id: String, path: PathBuf, on_change: Channel<u32>) -> Result<(), String> {
    use tauri::Manager;
    let gen_id = {
        let state = app.state::<WatchState>();
        let mut table = state.watchers.lock().map_err(|e| e.to_string())?;
        table.next_gen = table.next_gen.wrapping_add(1);
        table.next_gen
    };
    // Opening a watch on a slow or dead share can block, so do it off the main thread.
    let watcher = crate::off_main(move || start_watcher(path, on_change)).await?;
    let prev = {
        let state = app.state::<WatchState>();
        let mut table = state.watchers.lock().map_err(|e| e.to_string())?;
        let stale = table.active.get(&id).is_some_and(|(g, _)| *g > gen_id);
        if stale {
            Some(watcher)
        } else {
            table.active.insert(id, (gen_id, watcher)).map(|(_, w)| w)
        }
    };
    if let Some(old) = prev {
        let _ = crate::off_main(move || {
            drop(old);
            Ok(())
        })
        .await;
    }
    Ok(())
}

fn start_watcher(path: PathBuf, on_change: Channel<u32>) -> Result<RecommendedWatcher, String> {
    let (tx, rx) = mpsc::channel::<()>();
    let mut watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
        if res.is_ok_and(|e| !e.kind.is_access()) {
            let _ = tx.send(());
        }
    })
    .map_err(|e| e.to_string())?;
    watcher.watch(&path, RecursiveMode::NonRecursive).map_err(|e| e.to_string())?;

    // The thread ends when the watcher (and with it the sender) is dropped.
    std::thread::spawn(move || {
        while rx.recv().is_ok() {
            let mut burst = 1u32;
            let started = Instant::now();
            loop {
                if started.elapsed() >= MAX_WAIT {
                    break;
                }
                match rx.recv_timeout(DEBOUNCE) {
                    Ok(()) => burst = burst.saturating_add(1),
                    Err(RecvTimeoutError::Timeout) => break,
                    Err(RecvTimeoutError::Disconnected) => return,
                }
            }
            if on_change.send(burst).is_err() {
                return;
            }
        }
    });

    Ok(watcher)
}

#[tauri::command]
pub async fn unwatch_dir(app: tauri::AppHandle, state: State<'_, WatchState>, id: String) -> Result<(), String> {
    let _ = app;
    let old = state.watchers.lock().map_err(|e| e.to_string())?.active.remove(&id).map(|(_, w)| w);
    if let Some(w) = old {
        let _ = crate::off_main(move || {
            drop(w);
            Ok(())
        })
        .await;
    }
    Ok(())
}
