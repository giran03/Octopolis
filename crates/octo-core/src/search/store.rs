//! Saving a search index to disk and reading it back, so a big index (a whole drive) answers
//! at once after a restart while a fresh one is built in the background. The file is a small
//! header followed by the index's columns, compressed with zstd.

use std::io::{self, BufReader, BufWriter, Read, Write};
use std::path::{Path, PathBuf};

use super::IndexMode;
use super::index::Index;
use crate::entry::EntryKind;

const MAGIC: &[u8; 8] = b"OCTOIX01";
/// More items than this can't be real: a damaged file must not make us allocate wildly.
const MAX_ITEMS: u64 = 200_000_000;

fn put_u64(w: &mut impl Write, v: u64) -> io::Result<()> {
    w.write_all(&v.to_le_bytes())
}

fn get_u64(r: &mut impl Read) -> io::Result<u64> {
    let mut b = [0u8; 8];
    r.read_exact(&mut b)?;
    Ok(u64::from_le_bytes(b))
}

fn bad(what: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, format!("saved index is damaged ({what})"))
}

/// Writes `ix` (built in `mode`) to `w`.
pub fn save(ix: &Index, mode: IndexMode, w: impl Write) -> io::Result<()> {
    let mut z = zstd::Encoder::new(BufWriter::with_capacity(1 << 20, w), 1)?;
    z.write_all(MAGIC)?;
    z.write_all(&[matches!(mode, IndexMode::Usn) as u8])?;
    let root = ix.root.to_string_lossy();
    put_u64(&mut z, root.len() as u64)?;
    z.write_all(root.as_bytes())?;
    put_u64(&mut z, ix.len() as u64)?;
    put_u64(&mut z, ix.unreadable)?;
    for name in &ix.names {
        z.write_all(&(name.len() as u32).to_le_bytes())?;
        z.write_all(name.as_bytes())?;
    }
    for &p in &ix.parents {
        z.write_all(&p.to_le_bytes())?;
    }
    let kinds: Vec<u8> = ix.kinds.iter().map(|k| *k as u8).collect();
    z.write_all(&kinds)?;
    for &a in &ix.attrs {
        z.write_all(&a.to_le_bytes())?;
    }
    for &s in &ix.sizes {
        z.write_all(&s.to_le_bytes())?;
    }
    for &m in &ix.modified_ms {
        z.write_all(&m.to_le_bytes())?;
    }
    z.finish()?.flush()
}

/// Reads an index saved by [`save`]; fails on anything damaged or from another version.
pub fn load(r: impl Read) -> io::Result<(Index, IndexMode)> {
    let mut z = zstd::Decoder::new(BufReader::with_capacity(1 << 20, r))?;
    let mut magic = [0u8; 8];
    z.read_exact(&mut magic)?;
    if &magic != MAGIC {
        return Err(bad("unknown format"));
    }
    let mut mode = [0u8; 1];
    z.read_exact(&mut mode)?;
    let root_len = get_u64(&mut z)?;
    if root_len > 32 * 1024 {
        return Err(bad("root"));
    }
    let mut root = vec![0u8; root_len as usize];
    z.read_exact(&mut root)?;
    let root = PathBuf::from(String::from_utf8(root).map_err(|_| bad("root"))?);
    let n = get_u64(&mut z)?;
    if n > MAX_ITEMS {
        return Err(bad("size"));
    }
    let n = n as usize;
    let mut ix = Index::with_capacity(root, n);
    ix.unreadable = get_u64(&mut z)?;
    let mut len = [0u8; 4];
    let mut buf = Vec::new();
    for _ in 0..n {
        z.read_exact(&mut len)?;
        buf.resize(u32::from_le_bytes(len) as usize, 0);
        z.read_exact(&mut buf)?;
        ix.names.push(std::str::from_utf8(&buf).map_err(|_| bad("name"))?.into());
    }
    let mut column = |width: usize| -> io::Result<Vec<u8>> {
        let mut v = vec![0u8; n * width];
        z.read_exact(&mut v)?;
        Ok(v)
    };
    ix.parents = column(4)?.chunks_exact(4).map(|c| u32::from_le_bytes(c.try_into().unwrap())).collect();
    ix.kinds = column(1)?.into_iter().map(|k| if k == 1 { EntryKind::Dir } else { EntryKind::File }).collect();
    ix.attrs = column(4)?.chunks_exact(4).map(|c| u32::from_le_bytes(c.try_into().unwrap())).collect();
    ix.sizes = column(8)?.chunks_exact(8).map(|c| u64::from_le_bytes(c.try_into().unwrap())).collect();
    ix.modified_ms = column(8)?.chunks_exact(8).map(|c| i64::from_le_bytes(c.try_into().unwrap())).collect();
    if ix.parents.iter().any(|&p| p as usize >= n && p != u32::MAX) {
        return Err(bad("parents"));
    }
    Ok((ix, if mode[0] == 1 { IndexMode::Usn } else { IndexMode::Walk }))
}

/// Where the index of `root` is kept inside `dir`: one file per root, named by a hash of its path.
pub fn file_for(dir: &Path, root: &Path) -> PathBuf {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    root.to_string_lossy().to_lowercase().hash(&mut h);
    dir.join(format!("{:016x}.octoix", h.finish()))
}

/// Saves to `path` through a temporary file, so a crash mid-write never leaves a half file.
pub fn save_to(ix: &Index, mode: IndexMode, path: &Path) -> io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension("tmp");
    save(ix, mode, std::fs::File::create(&tmp)?)?;
    std::fs::rename(&tmp, path)
}

pub fn load_from(path: &Path) -> io::Result<(Index, IndexMode)> {
    load(std::fs::File::open(path)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> Index {
        let mut ix = Index::new(PathBuf::from(r"C:\data"));
        for (name, parent, kind, size) in [("docs", u32::MAX, EntryKind::Dir, 0u64), ("a.txt", 0, EntryKind::File, 5), ("ünï.md", 0, EntryKind::File, u64::MAX)] {
            ix.names.push(name.into());
            ix.parents.push(parent);
            ix.kinds.push(kind);
            ix.attrs.push(0x20);
            ix.sizes.push(size);
            ix.modified_ms.push(1_700_000_000_000);
        }
        ix.unreadable = 2;
        ix
    }

    #[test]
    fn round_trips() {
        let ix = sample();
        let mut bytes = Vec::new();
        save(&ix, IndexMode::Usn, &mut bytes).unwrap();
        let (back, mode) = load(&bytes[..]).unwrap();
        assert!(matches!(mode, IndexMode::Usn));
        assert_eq!(back.root, ix.root);
        assert_eq!(back.names, ix.names);
        assert_eq!(back.parents, ix.parents);
        assert_eq!(back.kinds, ix.kinds);
        assert_eq!(back.sizes, ix.sizes);
        assert_eq!(back.modified_ms, ix.modified_ms);
        assert_eq!(back.unreadable, 2);
    }

    #[test]
    fn damaged_files_are_refused() {
        let mut bytes = Vec::new();
        save(&sample(), IndexMode::Walk, &mut bytes).unwrap();
        assert!(load(&bytes[..bytes.len() / 2]).is_err());
        assert!(load(&b"not an index at all"[..]).is_err());
    }

    #[test]
    fn saves_through_a_temporary_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = file_for(dir.path(), Path::new(r"C:\data"));
        assert_eq!(path, file_for(dir.path(), Path::new(r"c:\DATA")));
        save_to(&sample(), IndexMode::Walk, &path).unwrap();
        assert!(!path.with_extension("tmp").exists());
        assert_eq!(load_from(&path).unwrap().0.len(), 3);
    }
}
