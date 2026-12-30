//! Full-text search over the folder's notes with ripgrep's engine: its regex
//! matcher and line searcher, linked as libraries rather than run as an `rg`
//! process. Only the notes the index lists are read, never PDFs or images.
//!
//! A plain query matches literally; `/pattern/` is a regex. Matching is
//! smart case, like `rg -S`: case-insensitive unless the query has an
//! uppercase letter.

use std::path::Path;

use grep_regex::RegexMatcherBuilder;
use grep_searcher::sinks::UTF8;
use grep_searcher::{BinaryDetection, SearcherBuilder};

/// The most characters of a matching line to show.
const SNIPPET_CHARS: usize = 200;

/// A line that matched.
pub struct Hit {
    pub path: String,
    /// 1-based.
    pub line: u64,
    pub text: String,
}

/// Returns matching lines of the notes at `paths` (folder-relative, in the
/// order given), stopping after `limit`, or early once `stale` says a newer
/// search replaced this one.
pub fn search(root: &Path, paths: &[String], query: &str, limit: usize, stale: impl Fn() -> bool) -> Result<Vec<Hit>, String> {
    let query = query.trim();
    if query.is_empty() {
        return Ok(Vec::new());
    }
    let matcher = RegexMatcherBuilder::new()
        .case_smart(true)
        .line_terminator(Some(b'\n'))
        .build(&pattern(query))
        .map_err(|e| format!("invalid pattern: {e}"))?;
    let mut searcher = SearcherBuilder::new().binary_detection(BinaryDetection::quit(0)).line_number(true).build();
    let mut hits = Vec::new();
    for rel in paths {
        if limit <= hits.len() || stale() {
            break;
        }
        let sink = UTF8(|line, text| {
            hits.push(Hit { path: rel.clone(), line, text: snippet(text) });
            Ok(hits.len() < limit)
        });
        if let Err(e) = searcher.search_path(&matcher, root.join(rel), sink) {
            eprintln!("warning: can't search {rel}: {e}");
        }
    }
    Ok(hits)
}

/// Returns the regex for `query`: what's between its slashes, or the query itself, literally.
fn pattern(query: &str) -> String {
    match query.strip_prefix('/').and_then(|q| q.strip_suffix('/')) {
        Some(re) if !re.is_empty() => re.to_string(),
        _ => regex::escape(query),
    }
}

/// Returns `line` trimmed, and cut short if it's long.
fn snippet(line: &str) -> String {
    let line = line.trim();
    match line.char_indices().nth(SNIPPET_CHARS) {
        Some((cut, _)) => format!("{}…", &line[..cut]),
        None => line.to_string(),
    }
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

    fn found(hits: &[Hit]) -> Vec<(&str, u64)> {
        hits.iter().map(|h| (h.path.as_str(), h.line)).collect()
    }

    #[test]
    fn literal_smart_case_and_regex_over_the_given_notes() {
        let root = folder(&[("a.md", "Float bits\nfloat.bits\nnothing"), ("sub/b.md", "FLOAT"), ("c.md", "float")]);
        let notes = ["a.md".to_string(), "sub/b.md".to_string()];
        let find = |query: &str, limit| search(&root, &notes, query, limit, || false);
        // Lowercase query: case-insensitive, and `.` is literal.
        assert_eq!(found(&find("float.bits", 10).unwrap()), [("a.md", 2)]);
        assert_eq!(found(&find("float", 10).unwrap()), [("a.md", 1), ("a.md", 2), ("sub/b.md", 1)]);
        // An uppercase letter makes it case-sensitive.
        assert_eq!(found(&find("Float", 10).unwrap()), [("a.md", 1)]);
        assert_eq!(found(&find("/^f.*s$/", 10).unwrap()), [("a.md", 1), ("a.md", 2)]);
        assert_eq!(find("float", 2).unwrap().len(), 2);
        assert_eq!(find("/(/", 10).err().map(|e| e.starts_with("invalid pattern")), Some(true));
        assert_eq!(find("float bits", 10).unwrap()[0].text, "Float bits");
        assert!(search(&root, &notes, "float", 10, || true).unwrap().is_empty());
        fs::remove_dir_all(root).unwrap();
    }
}
