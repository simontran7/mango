//! Filesystem access for a folder: a folder of markdown notes and their assets.
//!
//! Every path the frontend sends is relative to the folder root and uses `/`.
//! `resolve` rejects anything that could escape the root.

use std::fs;
use std::io;
use std::path::{Component, Path, PathBuf};

/// Folders that never hold notes, besides hidden ones.
const SKIPPED_DIRS: [&str; 3] = ["node_modules", "target", "tikz-cache"];

/// Joins a folder-relative path onto the root, refusing absolute paths and
/// any `..`, so a note can't read or write outside its folder.
pub fn resolve(root: &Path, rel: &str) -> Result<PathBuf, String> {
    let path = Path::new(rel);
    let safe = !rel.is_empty()
        && path.components().all(|c| matches!(c, Component::Normal(_)));
    if safe {
        Ok(root.join(path))
    } else {
        Err(format!("invalid path: {rel:?}"))
    }
}

/// The folder-relative form of `path`, with `/` separators on every platform.
pub fn relative(root: &Path, path: &Path) -> Option<String> {
    let rel = path.strip_prefix(root).ok()?;
    let parts: Vec<String> = rel
        .components()
        .map(|c| c.as_os_str().to_string_lossy().into_owned())
        .collect();
    (!parts.is_empty()).then(|| parts.join("/"))
}

pub fn is_note(rel: &str) -> bool {
    rel.ends_with(".md")
}

/// True when any component is hidden (`.git`, `.obsidian`) or a skipped folder.
pub fn is_ignored(rel: &str) -> bool {
    rel.split('/')
        .any(|part| part.starts_with('.') || SKIPPED_DIRS.contains(&part))
}

/// Every file and folder in the folder, relative to the root, skipping ignored folders.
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

/// Writes to a temporary sibling, then renames, so a crash or a watcher
/// never sees a half-written note.
pub fn write_atomic(path: &Path, content: &str) -> io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let tmp = path.with_file_name(format!(".{name}.{}.tmp", std::process::id()));
    fs::write(&tmp, content)?;
    fs::rename(&tmp, path)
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
        assert!(is_ignored("tikz-cache/abc.svg"));
        assert!(!is_ignored("notes/c.md"));
    }
}
