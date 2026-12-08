//! A folder tree flattened into parallel arrays. Each entry stores its parent
//! entry, so relative paths are rebuilt on demand instead of stored.

use std::path::PathBuf;

use crate::entry::EntryKind;

/// Parent value for entries directly inside the root.
pub const ROOT: u32 = u32::MAX;

#[derive(Debug, Default)]
pub struct Index {
    pub root: PathBuf,
    pub names: Vec<Box<str>>,
    pub parents: Vec<u32>,
    pub kinds: Vec<EntryKind>,
    pub attrs: Vec<u32>,
    /// `u64::MAX` when unknown (the NTFS journal has no sizes).
    pub sizes: Vec<u64>,
    pub modified_ms: Vec<i64>,
    /// Folders that could not be read (permissions, vanished).
    pub unreadable: u64,
}

impl Index {
    pub fn new(root: PathBuf) -> Self {
        Self { root, ..Self::default() }
    }

    pub fn with_capacity(root: PathBuf, cap: usize) -> Self {
        Self {
            root,
            names: Vec::with_capacity(cap),
            parents: Vec::with_capacity(cap),
            kinds: Vec::with_capacity(cap),
            attrs: Vec::with_capacity(cap),
            sizes: Vec::with_capacity(cap),
            modified_ms: Vec::with_capacity(cap),
            unreadable: 0,
        }
    }

    pub fn len(&self) -> usize {
        self.names.len()
    }

    pub fn is_empty(&self) -> bool {
        self.names.is_empty()
    }

    /// Approximate heap use in bytes: the parallel arrays plus each name's text and allocator overhead.
    pub fn heap_bytes(&self) -> u64 {
        use std::mem::size_of;
        let per_entry = size_of::<Box<str>>() + size_of::<u32>() * 2 + size_of::<EntryKind>() + size_of::<u64>() + size_of::<i64>();
        let text: usize = self.names.iter().map(|n| n.len() + 16).sum();
        (self.names.len() * per_entry + text) as u64
    }

    pub fn push(&mut self, name: &str, parent: u32, kind: EntryKind, attrs: u32, size: u64, modified_ms: i64) -> u32 {
        self.push_owned(name.into(), parent, kind, attrs, size, modified_ms)
    }

    pub fn push_owned(&mut self, name: Box<str>, parent: u32, kind: EntryKind, attrs: u32, size: u64, modified_ms: i64) -> u32 {
        let id = self.names.len() as u32;
        self.names.push(name);
        self.parents.push(parent);
        self.kinds.push(kind);
        self.attrs.push(attrs);
        self.sizes.push(size);
        self.modified_ms.push(modified_ms);
        id
    }

    /// Path of entry `i` relative to the root, with `\` separators.
    pub fn rel_path(&self, i: u32) -> String {
        let mut parts = Vec::new();
        let mut cur = i;
        while cur != ROOT {
            parts.push(&*self.names[cur as usize]);
            cur = self.parents[cur as usize];
        }
        parts.reverse();
        parts.join("\\")
    }

    pub fn full_path(&self, i: u32) -> PathBuf {
        self.root.join(self.rel_path(i))
    }

    /// The folder at `rel` (relative to the root, `\` or `/` separated, any case), if the index holds it.
    pub fn find_dir(&self, rel: &str) -> Option<u32> {
        let mut cur = ROOT;
        for part in rel.split(['\\', '/']).filter(|p| !p.is_empty()) {
            cur = (0..self.len()).find(|&i| self.parents[i] == cur && self.kinds[i] == EntryKind::Dir && self.names[i].eq_ignore_ascii_case(part))? as u32;
        }
        (cur != ROOT).then_some(cur)
    }

    /// Every entry inside folder `dir` (at any depth), as a bit set indexed by entry. One pass, each entry's
    /// answer reused by everything below it, so it costs about as much as reading the parents once.
    pub fn subtree(&self, dir: u32) -> Vec<u64> {
        const UNKNOWN: u8 = 0;
        const IN: u8 = 1;
        const OUT: u8 = 2;
        let n = self.len();
        let mut state = vec![UNKNOWN; n];
        let mut path = Vec::new();
        for i in 0..n {
            if state[i] != UNKNOWN {
                continue;
            }
            let mut cur = i as u32;
            path.push(cur);
            let verdict = loop {
                let p = self.parents[cur as usize];
                if p == dir {
                    break IN;
                }
                if p == ROOT {
                    break OUT;
                }
                match state[p as usize] {
                    UNKNOWN => {
                        path.push(p);
                        cur = p;
                    }
                    known => break known,
                }
            };
            for &e in &path {
                state[e as usize] = verdict;
            }
            path.clear();
        }
        let mut bits = vec![0u64; n.div_ceil(64)];
        for (i, s) in state.iter().enumerate() {
            if *s == IN {
                bits[i / 64] |= 1 << (i % 64);
            }
        }
        bits
    }

    /// Whether entry `i` lies somewhere inside folder `dir`.
    pub fn is_under(&self, i: u32, dir: u32) -> bool {
        let mut cur = self.parents[i as usize];
        while cur != ROOT {
            if cur == dir {
                return true;
            }
            cur = self.parents[cur as usize];
        }
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rebuilds_relative_paths_from_parents() {
        let mut ix = Index::new(PathBuf::from(r"C:\r"));
        let a = ix.push("a", ROOT, EntryKind::Dir, 0, 0, 0);
        let b = ix.push("b", a, EntryKind::Dir, 0, 0, 0);
        let f = ix.push("f.txt", b, EntryKind::File, 0, 3, 0);
        assert_eq!(ix.rel_path(f), r"a\b\f.txt");
        assert_eq!(ix.rel_path(a), "a");
        assert_eq!(ix.full_path(f), PathBuf::from(r"C:\r\a\b\f.txt"));
    }

    #[test]
    fn finds_folders_and_what_lies_inside_them() {
        let mut ix = Index::new(PathBuf::from(r"C:\r"));
        let a = ix.push("Alpha", ROOT, EntryKind::Dir, 0, 0, 0);
        let b = ix.push("beta", a, EntryKind::Dir, 0, 0, 0);
        let f = ix.push("f.txt", b, EntryKind::File, 0, 3, 0);
        let g = ix.push("g.txt", ROOT, EntryKind::File, 0, 3, 0);
        assert_eq!(ix.find_dir(r"alpha\BETA"), Some(b));
        assert_eq!(ix.find_dir("alpha/beta/"), Some(b));
        assert_eq!(ix.find_dir("missing"), None);
        assert_eq!(ix.find_dir(""), None);
        assert!(ix.is_under(f, a) && ix.is_under(f, b));
        assert!(!ix.is_under(g, a) && !ix.is_under(b, b));
        let inside = |bits: &[u64], i: u32| bits[i as usize / 64] & (1 << (i % 64)) != 0;
        let under_a = ix.subtree(a);
        assert!(inside(&under_a, b) && inside(&under_a, f) && !inside(&under_a, a) && !inside(&under_a, g));
        let under_b = ix.subtree(b);
        assert!(inside(&under_b, f) && !inside(&under_b, b) && !inside(&under_b, a));
    }

    #[test]
    fn heap_bytes_grows_with_entries() {
        let mut ix = Index::new(PathBuf::from(r"C:\r"));
        assert_eq!(ix.heap_bytes(), 0);
        ix.push("a", ROOT, EntryKind::Dir, 0, 0, 0);
        let one = ix.heap_bytes();
        ix.push("longer-name.txt", ROOT, EntryKind::File, 0, 1, 0);
        assert!(one > 0 && ix.heap_bytes() > one * 2 - 1);
    }
}
