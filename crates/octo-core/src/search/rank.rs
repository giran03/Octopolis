//! Filters an index with a query and ranks matches with the nucleo matcher
//! (the fuzzy engine used by the Helix editor), in parallel.

use nucleo_matcher::pattern::{CaseMatching, Normalization, Pattern};
use nucleo_matcher::{Config, Matcher, Utf32Str};
use rayon::prelude::*;

use super::index::Index;
use super::query::Query;
use crate::entry::EntryKind;
use crate::ops::CancelToken;

thread_local! {
    /// One matcher (and its text buffer) per worker thread, kept between searches. Making one per chunk of
    /// work allocates a large scratch matrix thousands of times a search, which after a big folder walk
    /// has fragmented the heap made searches about 14x slower (C: took 290 ms instead of 20).
    static MATCHER: std::cell::RefCell<Option<(Matcher, Vec<char>)>> = const { std::cell::RefCell::new(None) };
}

/// Scores `hay` against `pattern` with this thread's matcher.
fn score(pattern: &Pattern, hay: &str) -> Option<u32> {
    MATCHER.with(|cell| {
        let mut slot = cell.borrow_mut();
        let (matcher, buf) = slot.get_or_insert_with(|| (Matcher::new(Config::DEFAULT.match_paths()), Vec::new()));
        pattern.score(Utf32Str::new(hay, buf), matcher)
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Hit {
    pub index: u32,
    pub score: u32,
}

#[derive(Debug, Default)]
pub struct SearchResult {
    /// Best matches first (or tree order when there is no fuzzy text).
    pub hits: Vec<Hit>,
    /// Matches before `limit` was applied.
    pub matched: usize,
}

impl SearchResult {
    pub fn truncated(&self) -> bool {
        self.matched > self.hits.len()
    }
}

/// OneDrive online-only files: reading them would download them.
const ATTR_RECALL: u32 = 0x0040_0000 | 0x0004_0000 | 0x1000;

/// The content filter reads files, so it runs after every cheap filter.
fn passes_content(
    ix: &Index,
    i: usize,
    needle: &super::content::Needle,
    scratch: &mut super::content::Scratch,
    cancel: &CancelToken,
) -> bool {
    ix.kinds[i] == EntryKind::File
        && ix.attrs[i] & ATTR_RECALL == 0
        && (ix.sizes[i] == u64::MAX || ix.sizes[i] <= super::content::MAX_FILE_BYTES)
        && needle.found_in_with(&ix.full_path(i as u32), scratch, cancel)
}

fn passes_filters(ix: &Index, q: &Query, i: usize) -> bool {
    if let Some(set) = &q.within
        && set.get(i / 64).is_none_or(|w| w & (1 << (i % 64)) == 0)
    {
        return false;
    }
    if let Some(kind) = q.kind
        && ix.kinds[i] != kind
    {
        return false;
    }
    let is_file = ix.kinds[i] == EntryKind::File;
    if !q.exts.is_empty() {
        let name = &*ix.names[i];
        let ext = name.rfind('.').filter(|&p| p > 0).map(|p| &name[p + 1..]);
        if !is_file || !ext.is_some_and(|e| q.exts.iter().any(|want| e.eq_ignore_ascii_case(want))) {
            return false;
        }
    }
    if let Some((lo, hi)) = q.size {
        // Unknown sizes (u64::MAX, from the NTFS journal) never match a size filter.
        let s = ix.sizes[i];
        if !is_file || s == u64::MAX || s < lo || s >= hi {
            return false;
        }
    }
    if let Some((lo, hi)) = q.modified {
        let m = ix.modified_ms[i];
        if m < lo || m >= hi {
            return false;
        }
    }
    if let Some(re) = &q.regex
        && !re.is_match(&ix.names[i])
    {
        return false;
    }
    if q.tag.is_some() {
        let Some(set) = &q.tagged else { return false };
        if set.is_empty() || !set.contains(&ix.full_path(i as u32).to_string_lossy().to_lowercase()) {
            return false;
        }
    }
    true
}

/// Runs `q` against `ix`, returning at most `limit` hits.
pub fn run(ix: &Index, q: &Query, limit: usize, cancel: &CancelToken) -> SearchResult {
    let text = q.text.trim();
    let needle = q.content.as_deref().map(super::content::Needle::new);
    if text.is_empty() {
        // Flat view / pure filter: keep tree order.
        let all: Vec<u32> = (0..ix.len())
            .into_par_iter()
            .map_init(super::content::Scratch::default, |scratch, i| {
                if cancel.is_cancelled() || !passes_filters(ix, q, i) {
                    return None;
                }
                if let Some(n) = &needle
                    && !passes_content(ix, i, n, scratch, cancel)
                {
                    return None;
                }
                Some(i as u32)
            })
            .flatten()
            .collect();
        let matched = all.len();
        let hits = all.into_iter().take(limit).map(|index| Hit { index, score: 0 }).collect();
        return SearchResult { hits, matched };
    }

    let pattern = Pattern::parse(text, CaseMatching::Smart, Normalization::Smart);
    // A separator in the query means the user is matching on the path.
    let on_path = text.contains(['\\', '/']);
    let mut hits: Vec<Hit> = (0..ix.len())
        .into_par_iter()
        .map_init(
            super::content::Scratch::default,
            |scratch, i| {
                if cancel.is_cancelled() || !passes_filters(ix, q, i) {
                    return None;
                }
                let path;
                let hay: &str = if on_path {
                    path = ix.rel_path(i as u32);
                    &path
                } else {
                    &ix.names[i]
                };
                let score = score(&pattern, hay)?;
                // Only names that match are worth opening to look inside.
                if let Some(n) = &needle
                    && !passes_content(ix, i, n, scratch, cancel)
                {
                    return None;
                }
                Some(Hit { index: i as u32, score })
            },
        )
        .flatten()
        .collect();

    let matched = hits.len();
    // Highest score first; ties go to the shorter (more specific) name.
    let cmp = |a: &Hit, b: &Hit| {
        b.score
            .cmp(&a.score)
            .then_with(|| ix.names[a.index as usize].len().cmp(&ix.names[b.index as usize].len()))
            .then_with(|| a.index.cmp(&b.index))
    };
    if hits.len() > limit {
        hits.select_nth_unstable_by(limit, cmp);
        hits.truncate(limit);
    }
    hits.par_sort_unstable_by(cmp);
    SearchResult { hits, matched }
}

#[cfg(test)]
mod tests {
    use super::super::index::ROOT;
    use super::super::query::parse_at;
    use super::*;
    use std::path::PathBuf;

    fn sample() -> Index {
        let mut ix = Index::new(PathBuf::from(r"C:\p"));
        let src = ix.push("src", ROOT, EntryKind::Dir, 0, 0, 1_000);
        ix.push("main.rs", src, EntryKind::File, 0, 2_000, 5_000);
        ix.push("mainframe_notes.txt", ROOT, EntryKind::File, 0, 50, 9_000);
        ix.push("Cargo.toml", ROOT, EntryKind::File, 0, 700, 2_000);
        ix.push("invoice_2026.pdf", ROOT, EntryKind::File, 0, 5_000_000, 3_000);
        ix
    }

    fn names(ix: &Index, r: &SearchResult) -> Vec<String> {
        r.hits.iter().map(|h| ix.names[h.index as usize].to_string()).collect()
    }

    fn q(s: &str) -> Query {
        parse_at(s, &"2026-11-11T00:00[UTC]".parse().unwrap()).unwrap()
    }

    #[test]
    fn fuzzy_ranks_tighter_matches_first() {
        let ix = sample();
        let r = run(&ix, &q("main"), 10, &CancelToken::default());
        assert_eq!(names(&ix, &r)[..2], ["main.rs", "mainframe_notes.txt"]);
        assert_eq!(r.matched, 2);
    }

    #[test]
    fn filters_without_text_keep_tree_order() {
        let ix = sample();
        let r = run(&ix, &q("ext:rs,toml"), 10, &CancelToken::default());
        assert_eq!(names(&ix, &r), ["main.rs", "Cargo.toml"]);
        let r = run(&ix, &q("size:>1mb"), 10, &CancelToken::default());
        assert_eq!(names(&ix, &r), ["invoice_2026.pdf"]);
        let r = run(&ix, &q(r"re:^invoice_\d+"), 10, &CancelToken::default());
        assert_eq!(r.matched, 1);
        let r = run(&ix, &q("type:dir"), 10, &CancelToken::default());
        assert_eq!(names(&ix, &r), ["src"]);
    }

    #[test]
    fn path_queries_match_folders_in_the_path() {
        let ix = sample();
        let r = run(&ix, &q(r"src\main"), 10, &CancelToken::default());
        assert_eq!(names(&ix, &r), ["main.rs"]);
    }

    #[test]
    fn limit_truncates_but_reports_total() {
        let ix = sample();
        let r = run(&ix, &q(""), 2, &CancelToken::default());
        assert_eq!(r.hits.len(), 2);
        assert_eq!(r.matched, 5);
        assert!(r.truncated());
    }

    #[test]
    fn within_keeps_only_a_subfolder() {
        let ix = sample();
        let mut query = q("main");
        query.within = ix.find_dir("src").map(|d| std::sync::Arc::new(ix.subtree(d)));
        assert_eq!(names(&ix, &run(&ix, &query, 10, &CancelToken::default())), ["main.rs"]);
    }

    #[test]
    fn unknown_sizes_never_match_size_filters() {
        let mut ix = Index::new(PathBuf::from(r"C:\p"));
        ix.push("x.bin", ROOT, EntryKind::File, 0, u64::MAX, 0);
        assert_eq!(run(&ix, &q("size:>0"), 10, &CancelToken::default()).matched, 0);
    }
}
