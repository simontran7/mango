//! Filesystem access for a folder of Markdown notes and their assets.
//!
//! Every path the frontend sends is relative to the folder root and uses `/`.
//! `resolve` rejects anything that could escape the root.

use std::fs;
use std::io::{self, Write};
use std::path::{Component, Path, PathBuf};

/// Folders that never hold notes, besides hidden ones.
const SKIPPED_DIRS: [&str; 2] = ["node_modules", "target"];

/// Joins a folder-relative path onto the root, refusing absolute paths and
/// any `..`, so a note can't read or write outside its folder.
pub fn resolve(root: &Path, rel: &str) -> Result<PathBuf, String> {
    let path = Path::new(rel);
    let safe = !rel.is_empty() && path.components().all(|c| matches!(c, Component::Normal(_)));
    if safe { Ok(root.join(path)) } else { Err(format!("invalid path: {rel:?}")) }
}

/// Returns the folder-relative form of `path`, with `/` separators on every platform.
pub fn relative(root: &Path, path: &Path) -> Option<String> {
    let rel = path.strip_prefix(root).ok()?;
    let parts: Vec<String> = rel.components().map(|c| c.as_os_str().to_string_lossy().into_owned()).collect();
    (!parts.is_empty()).then(|| parts.join("/"))
}

/// Returns the last part of `path`, "" if it has none.
pub fn file_name(path: &Path) -> String {
    path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
}

/// Returns the last part of `path` without its extension, "" if it has none.
pub fn file_stem(path: &Path) -> String {
    path.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default()
}

/// Returns the folder part of folder-relative `path`, "" at the root.
pub fn parent_dir(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |(dir, _)| dir)
}

/// Returns the path of `to` as seen from folder `from`, both folder-relative.
pub fn relative_from(from: &str, to: &str) -> String {
    let from: Vec<&str> = from.split('/').filter(|p| !p.is_empty()).collect();
    let to: Vec<&str> = to.split('/').filter(|p| !p.is_empty()).collect();
    let common = from.iter().zip(&to).take_while(|(a, b)| a == b).count();
    let mut parts = vec![".."; from.len() - common];
    parts.extend(&to[common..]);
    parts.join("/")
}

/// Joins `href` onto folder `base` and folds `.` and `..`; an `href` starting
/// with `/` starts at the root. None when it leaves the root.
pub fn join(base: &str, href: &str) -> Option<String> {
    let mut parts: Vec<&str> = if href.starts_with('/') { Vec::new() } else { base.split('/').filter(|p| !p.is_empty()).collect() };
    for part in href.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            p => parts.push(p),
        }
    }
    Some(parts.join("/"))
}

/// Returns whether `rel` is a note: a Markdown file.
pub fn is_note(rel: &str) -> bool {
    rel.ends_with(".md")
}

/// Returns whether any component is hidden (`.git`, `.obsidian`) or a skipped folder.
pub fn is_ignored(rel: &str) -> bool {
    rel.split('/').any(|part| part.starts_with('.') || SKIPPED_DIRS.contains(&part))
}

/// Returns every file and every folder under `root`, relative to it, skipping ignored ones.
pub fn scan(root: &Path) -> (Vec<String>, Vec<String>) {
    let mut files = Vec::new();
    let mut dirs = Vec::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = fs::read_dir(&dir) else { continue };
        for entry in entries.flatten() {
            let path = entry.path();
            let Some(rel) = relative(root, &path) else { continue };
            if is_ignored(&rel) {
                continue;
            }
            match entry.file_type() {
                Ok(t) if t.is_dir() => {
                    dirs.push(rel);
                    stack.push(path);
                }
                Ok(t) if t.is_file() => files.push(rel),
                _ => {}
            }
        }
    }
    files.sort();
    dirs.sort();
    (files, dirs)
}

/// Writes to a temporary sibling, flushes it to disk, then renames it over
/// `path`, so a crash or a watcher never sees a half-written note. The file
/// keeps the permissions it had.
pub fn write_atomic(path: &Path, content: &str) -> io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let name = file_name(path);
    let tmp = path.with_file_name(format!(".{name}.{}.tmp", std::process::id()));
    let written = (|| {
        let mut file = fs::File::create(&tmp)?;
        file.write_all(content.as_bytes())?;
        file.sync_all()?;
        if let Ok(meta) = fs::metadata(path) {
            fs::set_permissions(&tmp, meta.permissions())?;
        }
        fs::rename(&tmp, path)
    })();
    if written.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    written
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolve_rejects_escapes() {
        let root = Path::new("/notes");
        assert_eq!(resolve(root, "a/b.md").unwrap(), Path::new("/notes/a/b.md"));
        assert!(resolve(root, "../x.md").is_err());
        assert!(resolve(root, "a/../../x.md").is_err());
        assert!(resolve(root, "/etc/passwd").is_err());
        assert!(resolve(root, "").is_err());
    }

    #[test]
    fn hidden_and_build_folders_are_ignored() {
        assert!(is_ignored(".git/config"));
        assert!(is_ignored("a/.obsidian/x.md"));
        assert!(!is_ignored("notes/c.md"));
    }

    #[test]
    fn join_folds_dots_and_stays_inside() {
        assert_eq!(join("a/b", "../c.png").as_deref(), Some("a/c.png"));
        assert_eq!(join("a", "/img/x.png").as_deref(), Some("img/x.png"));
        assert_eq!(join("", "../x.png"), None);
        assert_eq!(parent_dir("a/b/c.md"), "a/b");
        assert_eq!(parent_dir("c.md"), "");
        assert_eq!(relative_from("a/b", "a/c.png"), "../c.png");
        assert_eq!(relative_from("", "a/c.png"), "a/c.png");
    }
}
