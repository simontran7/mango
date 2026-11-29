//! Full-text search over the folder's notes with ripgrep's engine: its regex
//! matcher, line searcher and gitignore-aware directory walker, linked as
//! libraries rather than run as an `rg` process.
//!
//! A plain query matches literally; `/pattern/` is a regex. Matching is
//! smart case, like `rg -S`: case-insensitive unless the query has an
//! uppercase letter.

use std::path::Path;

use grep_regex::RegexMatcherBuilder;
use grep_searcher::sinks::UTF8;
use grep_searcher::{BinaryDetection, SearcherBuilder};
use ignore::WalkBuilder;

use crate::index::snippet;
use crate::folder;

pub struct Hit {
    pub path: String,
    /// 1-based.
    pub line: usize,
    pub text: String,
}

fn pattern(query: &str) -> String {
    match query.strip_prefix('/').and_then(|q| q.strip_suffix('/')) {
        Some(re) if !re.is_empty() => re.to_string(),
        _ => regex::escape(query),
    }
}

/// Matching lines, in path order, stopping after `limit`.
pub fn search(root: &Path, query: &str, limit: usize) -> Result<Vec<Hit>, String> {
    let query = query.trim();
    if query.is_empty() {
        return Ok(Vec::new());
    }
    let matcher = RegexMatcherBuilder::new()
        .case_smart(true)
        .line_terminator(Some(b'\n'))
        .build(&pattern(query))
        .map_err(|e| format!("invalid pattern: {e}"))?;
    let mut searcher = SearcherBuilder::new()
        .binary_detection(BinaryDetection::quit(0))
        .line_number(true)
        .build();
    let walker = WalkBuilder::new(root)
        .require_git(false)
        .sort_by_file_path(|a, b| a.cmp(b))
        .build();

    let mut hits = Vec::new();
    for entry in walker.flatten() {
        if hits.len() >= limit {
            break;
        }
        if !entry.file_type().is_some_and(|t| t.is_file()) {
            continue;
        }
        let Some(rel) = folder::relative(root, entry.path()) else { continue };
        if !folder::is_note(&rel) || folder::is_ignored(&rel) {
            continue;
        }
        let sink = UTF8(|line, text| {
            hits.push(Hit { path: rel.clone(), line: line as usize, text: snippet(text) });
            Ok(hits.len() < limit)
        });
        if let Err(e) = searcher.search_path(&matcher, entry.path(), sink) {
            eprintln!("warning: can't search {rel}: {e}");
        }
    }
    Ok(hits)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn folder(files: &[(&str, &str)]) -> std::path::PathBuf {
        let root = std::env::temp_dir().join(format!("notes-search-{}-{}", std::process::id(), files.len()));
        let _ = fs::remove_dir_all(&root);
        for (path, content) in files {
            let file = root.join(path);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, content).unwrap();
        }
        root
    }

    fn found(hits: &[Hit]) -> Vec<(&str, usize)> {
        hits.iter().map(|h| (h.path.as_str(), h.line)).collect()
    }

    #[test]
    fn literal_smart_case_regex_and_ignores() {
        let root = folder(&[
            ("a.md", "Float bits\nfloat.bits\nnothing"),
            ("sub/b.md", "FLOAT"),
            ("c.txt", "float"),
            (".hidden/d.md", "float"),
            ("ignored/e.md", "float"),
            (".gitignore", "ignored/\n"),
        ]);
        // Lowercase query: case-insensitive, and `.` is literal.
        assert_eq!(found(&search(&root, "float.bits", 10).unwrap()), [("a.md", 2)]);
        assert_eq!(found(&search(&root, "float", 10).unwrap()), [("a.md", 1), ("a.md", 2), ("sub/b.md", 1)]);
        // An uppercase letter makes it case-sensitive.
        assert_eq!(found(&search(&root, "Float", 10).unwrap()), [("a.md", 1)]);
        assert_eq!(found(&search(&root, "/^f.*s$/", 10).unwrap()), [("a.md", 1), ("a.md", 2)]);
        assert_eq!(search(&root, "float", 2).unwrap().len(), 2);
        assert_eq!(search(&root, "/(/", 10).err().map(|e| e.starts_with("invalid pattern")), Some(true));
        assert_eq!(search(&root, "float bits", 10).unwrap()[0].text, "Float bits");
        fs::remove_dir_all(root).unwrap();
    }
}
