//! In-memory index of a folder: note titles, folders, and the asset files
//! notes can embed. Images resolve against it without
//! touching disk.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::Path;
use std::sync::LazyLock;

use regex::Regex;
use serde::Serialize;

use crate::folder;

struct Note {
    title: String,
}

#[derive(Serialize, Clone)]
pub struct NoteMeta {
    pub path: String,
    pub title: String,
}

/// One line that matched a search.
#[derive(Serialize)]
pub struct LineRef {
    pub path: String,
    pub title: String,
    pub line: usize,
    pub text: String,
}

#[derive(Default)]
pub struct Index {
    notes: BTreeMap<String, Note>,
    /// Every folder, including empty ones, so the file tree can show them.
    folders: BTreeSet<String>,
    assets: Vec<String>,
}

/// What the file tree shows.
#[derive(Serialize)]
pub struct Tree {
    pub notes: Vec<NoteMeta>,
    pub folders: Vec<String>,
    /// Non-note files (images and the like), for the file tree.
    pub assets: Vec<String>,
}

static INLINE_CODE_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"`[^`\n]*`").unwrap());

fn stem(path: &str) -> &str {
    let name = path.rsplit('/').next().unwrap_or(path);
    name.strip_suffix(".md").unwrap_or(name)
}

fn decode(href: &str) -> String {
    href.replace("%20", " ")
}

/// Lines outside fenced code blocks, with inline code blanked out, so a
/// `# ` inside code isn't taken for the title.
fn prose_lines(content: &str) -> impl Iterator<Item = (usize, String)> + '_ {
    let mut fence: Option<String> = None;
    content.lines().enumerate().filter_map(move |(i, line)| {
        let trimmed = line.trim_start_matches([' ', '>']).trim_start();
        let marker: String = trimmed.chars().take_while(|&c| c == '`' || c == '~').collect();
        if marker.len() >= 3 {
            match &fence {
                None => fence = Some(marker),
                Some(open) if marker.starts_with(open.as_str()) => fence = None,
                Some(_) => {}
            }
            return None;
        }
        if fence.is_some() {
            return None;
        }
        Some((i + 1, INLINE_CODE_RE.replace_all(line, "").into_owned()))
    })
}

/// The first `# ` heading outside code, or the file name.
fn title(path: &str, content: &str) -> String {
    prose_lines(content)
        .find_map(|(_, line)| line.strip_prefix("# ").map(|t| t.trim().to_string()))
        .filter(|t| !t.is_empty())
        .unwrap_or_else(|| stem(path).to_string())
}

pub fn snippet(line: &str) -> String {
    let line = line.trim();
    match line.char_indices().nth(200) {
        Some((cut, _)) => format!("{}…", &line[..cut]),
        None => line.to_string(),
    }
}

impl Index {
    /// Reads every note, folder and asset under `root` into a fresh index.
    pub fn build(root: &Path) -> Self {
        let mut index = Self::default();
        let (files, folders) = folder::scan(root);
        let (notes, assets): (Vec<String>, Vec<String>) = files.into_iter().partition(|rel| folder::is_note(rel));
        for dir in &folders {
            index.add_folder(dir);
        }
        for rel in notes {
            if let Ok(content) = fs::read_to_string(root.join(&rel)) {
                index.upsert(&rel, content);
            }
        }
        index.set_assets(assets);
        index
    }

    pub fn set_assets(&mut self, mut assets: Vec<String>) {
        assets.sort();
        self.assets = assets;
    }

    pub fn add_asset(&mut self, path: &str) {
        if let Err(at) = self.assets.binary_search_by(|a| a.as_str().cmp(path)) {
            self.assets.insert(at, path.to_string());
        }
    }

    pub fn remove_asset(&mut self, path: &str) {
        self.assets.retain(|a| a != path);
    }

    /// Adds a folder and its ancestors.
    pub fn add_folder(&mut self, path: &str) {
        let mut end = 0;
        while let Some(i) = path[end..].find('/') {
            self.folders.insert(path[..end + i].to_string());
            end += i + 1;
        }
        if !path.is_empty() {
            self.folders.insert(path.to_string());
        }
    }

    /// Removes a folder and everything indexed under it. False if it wasn't a folder.
    pub fn remove_folder(&mut self, path: &str) -> bool {
        if !self.folders.remove(path) {
            return false;
        }
        let prefix = format!("{path}/");
        self.folders.retain(|f| !f.starts_with(&prefix));
        self.notes.retain(|n, _| !n.starts_with(&prefix));
        self.assets.retain(|a| !a.starts_with(&prefix));
        true
    }

    pub fn assets(&self) -> &[String] {
        &self.assets
    }

    pub fn tree(&self) -> Tree {
        Tree { notes: self.list(), folders: self.folders.iter().cloned().collect(), assets: self.assets.clone() }
    }

    pub fn upsert(&mut self, path: &str, content: String) {
        if let Some((parent, _)) = path.rsplit_once('/') {
            self.add_folder(parent);
        }
        self.notes.insert(path.to_string(), Note { title: title(path, &content) });
    }

    pub fn remove(&mut self, path: &str) {
        self.notes.remove(path);
    }

    pub fn contains(&self, path: &str) -> bool {
        self.notes.contains_key(path)
    }

    pub fn list(&self) -> Vec<NoteMeta> {
        self.notes
            .iter()
            .map(|(path, note)| NoteMeta { path: path.clone(), title: note.title.clone() })
            .collect()
    }

    /// Finds an image or other asset named by a note: relative to the note
    /// first, then from the folder root, then by file name anywhere.
    pub fn resolve_asset(&self, name: &str, from: &str) -> Option<String> {
        let name = decode(name);
        for candidate in [folder::join(folder::parent_dir(from), &name), folder::join("", &name)].into_iter().flatten() {
            if self.assets.binary_search(&candidate).is_ok() {
                return Some(candidate);
            }
        }
        let file = name.rsplit('/').next()?;
        self.assets
            .iter()
            .filter(|a| a.rsplit('/').next() == Some(file))
            .min_by_key(|a| (a.matches('/').count(), a.len()))
            .cloned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn index(notes: &[(&str, &str)]) -> Index {
        let mut index = Index::default();
        for (path, content) in notes {
            index.upsert(path, content.to_string());
        }
        index
    }

    #[test]
    fn titles_come_from_the_first_heading_or_the_file_name() {
        let idx = index(&[("a/c.md", "intro\n# The C language\n## More"), ("b.md", "no heading")]);
        let titles: Vec<_> = idx.list().into_iter().map(|n| n.title).collect();
        assert_eq!(titles, ["The C language", "b"]);
    }

    #[test]
    fn folders_track_ancestors_and_removal() {
        let mut idx = index(&[("a/b/c.md", ""), ("a/d.md", "")]);
        idx.add_folder("x/y");
        assert_eq!(idx.tree().folders, ["a", "a/b", "x", "x/y"]);
        assert!(idx.remove_folder("a"));
        assert!(!idx.remove_folder("a"));
        assert_eq!(idx.tree().folders, ["x", "x/y"]);
        assert!(idx.list().is_empty());
    }

    #[test]
    fn assets_resolve_relative_then_by_name() {
        let mut idx = Index::default();
        idx.set_assets(vec!["img/x.png".into(), "notes/img/x.png".into(), "notes/y.svg".into()]);
        assert_eq!(idx.resolve_asset("img/x.png", "notes/a.md").as_deref(), Some("notes/img/x.png"));
        assert_eq!(idx.resolve_asset("img/x.png", "a.md").as_deref(), Some("img/x.png"));
        assert_eq!(idx.resolve_asset("y.svg", "a.md").as_deref(), Some("notes/y.svg"));
        assert_eq!(idx.resolve_asset("../../z.png", "a.md"), None);
    }
}
