//! Delete to the Recycle Bin or permanently.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use super::Ctx;

pub fn delete(ctx: &mut Ctx<'_>, paths: &[PathBuf], permanent: bool) {
    ctx.progress.total_items = paths.len() as u64;
    ctx.emit(true);
    if permanent {
        for p in paths {
            if ctx.cancelled() {
                return;
            }
            if is_protected_root(p) {
                ctx.fail(p, crate::Error::io(p, io::Error::new(io::ErrorKind::PermissionDenied, "refusing to permanently delete a drive or system root")));
                ctx.progress.done_items += 1;
                ctx.emit(false);
                continue;
            }
            remove_permanently(ctx, p);
            ctx.progress.done_items += 1;
            ctx.emit(false);
        }
        return;
    }
    // The shell recycles a folder by visiting every entry inside it, so a big
    // tree takes seconds however it is called (measured: 50k small files ~12 s,
    // a single 5 GB file ~0.15 s). Batch in chunks: one shell call per chunk
    // keeps small items fast, while progress, the current name and cancel stay
    // live between chunks instead of the whole delete looking frozen.
    for chunk in paths.chunks(RECYCLE_CHUNK) {
        if ctx.cancelled() {
            return;
        }
        ctx.progress.current = chunk.first().map(|p| p.as_path().into());
        ctx.emit(false);
        if trash::delete_all(chunk).is_ok() {
            ctx.progress.done_items += chunk.len() as u64;
            ctx.emit(false);
            continue;
        }
        // Something failed: retry this chunk item by item to find out which.
        for p in chunk {
            if ctx.cancelled() {
                return;
            }
            ctx.progress.current = Some(p.as_path().into());
            if p.symlink_metadata().is_ok()
                && let Err(e) = trash::delete(p)
            {
                ctx.fail(p, crate::Error::Trash(e.to_string()));
            }
            ctx.progress.done_items += 1;
            ctx.emit(false);
        }
    }
}

/// Items per shell call when recycling.
const RECYCLE_CHUNK: usize = 16;

fn is_protected_root(path: &Path) -> bool {
    let norm = |p: &Path| {
        let s = p.to_string_lossy().replace('/', "\\");
        s.trim_end_matches('\\').to_ascii_lowercase()
    };
    let candidate = norm(path);
    if candidate.is_empty() || path.parent().is_none() {
        return true;
    }
    // Bare drive root like `C:` or `C:\`
    if candidate.len() == 2 && candidate.as_bytes()[1] == b':' && candidate.as_bytes()[0].is_ascii_alphabetic() {
        return true;
    }
    for var in ["SystemRoot", "WINDIR", "ProgramFiles", "ProgramFiles(x86)", "ProgramData"] {
        if let Ok(val) = std::env::var(var) {
            let v = norm(Path::new(&val));
            if !v.is_empty() && candidate == v {
                return true;
            }
        }
    }
    false
}

/// Deletes a file or folder tree. Entries that fail are reported one by one
/// and the rest of the tree is still removed. Links (symlinks, junctions) are
/// removed as links; their targets are never touched.
pub fn remove_permanently(ctx: &mut Ctx<'_>, path: &Path) {
    ctx.progress.current = Some(path.into());
    remove_tree(ctx, path);
}

fn remove_tree(ctx: &mut Ctx<'_>, path: &Path) {
    if ctx.cancelled() {
        return;
    }
    let meta = match path.symlink_metadata() {
        Ok(m) => m,
        Err(e) => return ctx.fail(path, crate::Error::io(path, e)),
    };
    let is_dir = super::links::is_dir_entry(&meta);
    if is_dir && !super::links::is_symlink_or_junction(path, &meta) {
        match fs::read_dir(path) {
            Ok(children) => {
                for child in children {
                    if ctx.cancelled() {
                        return;
                    }
                    match child {
                        Ok(c) => remove_tree(ctx, &c.path()),
                        Err(e) => ctx.fail(path, crate::Error::io(path, e)),
                    }
                }
            }
            Err(e) => return ctx.fail(path, crate::Error::io(path, e)),
        }
    }
    let remove = || if is_dir { fs::remove_dir(path) } else { fs::remove_file(path) };
    if let Err(e) = remove_clearing_readonly(path, &meta, remove) {
        // A folder whose children failed is already reported through them.
        if !(is_dir && e.kind() == io::ErrorKind::DirectoryNotEmpty) {
            ctx.fail(path, crate::Error::io(path, e));
        }
    }
}

/// Runs `remove`; if it was refused because this one entry is read-only,
/// clears the flag and retries, restoring the flag if the retry also fails.
fn remove_clearing_readonly(path: &Path, meta: &fs::Metadata, remove: impl Fn() -> io::Result<()>) -> io::Result<()> {
    let err = match remove() {
        Ok(()) => return Ok(()),
        Err(e) => e,
    };
    // set_permissions follows links, so never use it on one.
    if err.kind() != io::ErrorKind::PermissionDenied || !meta.permissions().readonly() || super::links::is_symlink_or_junction(path, meta) {
        return Err(err);
    }
    let original = meta.permissions();
    let mut writable = original.clone();
    #[allow(clippy::permissions_set_readonly_false)]
    writable.set_readonly(false);
    fs::set_permissions(path, writable)?;
    remove().inspect_err(|_| {
        let _ = fs::set_permissions(path, original);
    })
}

/// Puts recently recycled items back. Returns how many were restored.
#[cfg(windows)]
pub fn restore_recycled(paths: &[PathBuf]) -> crate::Result<usize> {
    let mut items = trash::os_limited::list().map_err(|e| crate::Error::Trash(e.to_string()))?;
    // Newest first, so the most recent deletion of a path is the one restored.
    items.sort_by_key(|i| std::cmp::Reverse(i.time_deleted));
    let mut picked = Vec::new();
    for p in paths {
        let want = p.to_string_lossy().to_lowercase();
        if let Some(at) = items.iter().position(|i| i.original_path().to_string_lossy().to_lowercase() == want) {
            picked.push(items.remove(at));
        }
    }
    let n = picked.len();
    trash::os_limited::restore_all(picked).map_err(|e| crate::Error::Trash(e.to_string()))?;
    Ok(n)
}

#[cfg(not(windows))]
pub fn restore_recycled(_: &[PathBuf]) -> crate::Result<usize> {
    Ok(0)
}
