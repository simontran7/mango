//! In-memory index of a folder: each note's title, content hash and links,
//! its folders, and the asset files notes can embed. Images resolve and
//! backlinks are found against it without touching disk.

use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::fs;
use std::path::Path;

use serde::Serialize;

use crate::markdown::{decode_path, lines_with_code};
use crate::state::hash;
use crate::{folder, relink};

struct Note {
    title: String,
    /// Hash of the content as read, to tell when a file changed.
    hash: u64,
    /// Folder-relative paths its links and images point to.
    links: Box<[String]>,
}

/// A note, as listed to the frontend.
#[derive(Serialize, Clone)]
pub struct NoteMeta {
    pub path: String,
    pub title: String,
}

/// The notes, folders and assets of one folder.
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
                index.upsert(&rel, &content);
            }
        }
        index.set_assets(assets);
        index
    }

    /// Replaces the assets.
    fn set_assets(&mut self, mut assets: Vec<String>) {
        assets.sort();
        self.assets = assets;
    }

    /// Adds an asset, unless it's there already.
    pub fn add_asset(&mut self, path: &str) {
        if let Err(at) = self.assets.binary_search_by(|a| a.as_str().cmp(path)) {
            self.assets.insert(at, path.to_string());
        }
    }

    /// Removes an asset, if it's there.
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

    /// Removes a folder and everything indexed under it; returns whether it was one.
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

    /// Returns the folder-relative paths of the assets, in order.
    pub fn assets(&self) -> &[String] {
        &self.assets
    }

    /// Returns what the file tree shows.
    pub fn tree(&self) -> Tree {
        Tree { notes: self.list(), folders: self.folders.iter().cloned().collect(), assets: self.assets.clone() }
    }

    /// Indexes the note at `path`, or indexes it again.
    pub fn upsert(&mut self, path: &str, content: &str) {
        if let Some((parent, _)) = path.rsplit_once('/') {
            self.add_folder(parent);
        }
        let note = Note { title: title(path, content), hash: hash(content), links: relink::targets(content, path).into() };
        self.notes.insert(path.to_string(), note);
    }

    /// Returns the notes with a link or image pointing at any of `targets`.
    pub fn linking_to(&self, targets: &HashSet<String>) -> Vec<String> {
        self.notes.iter().filter(|(_, note)| note.links.iter().any(|link| targets.contains(link))).map(|(path, _)| path.clone()).collect()
    }

    /// Moves every entry at `from` or under it to `to`.
    pub fn rename(&mut self, from: &str, to: &str) {
        let prefix = format!("{from}/");
        let shift = |p: &str| (p == from || p.starts_with(&prefix)).then(|| format!("{to}{}", &p[from.len()..]));
        let notes = std::mem::take(&mut self.notes);
        self.notes = notes.into_iter().map(|(path, note)| (shift(&path).unwrap_or(path), note)).collect();
        let folders = std::mem::take(&mut self.folders);
        self.folders = folders.into_iter().map(|path| shift(&path).unwrap_or(path)).collect();
        let assets = std::mem::take(&mut self.assets);
        self.set_assets(assets.into_iter().map(|a| shift(&a).unwrap_or(a)).collect());
        if let Some((parent, _)) = to.rsplit_once('/') {
            self.add_folder(parent);
        }
    }

    /// Returns how `newer` differs from this index: notes changed or added,
    /// notes removed, and whether folders or assets changed.
    pub fn diff(&self, newer: &Index) -> (Vec<String>, Vec<String>, bool) {
        let changed = newer
            .notes
            .iter()
            .filter(|(path, note)| self.notes.get(*path).is_none_or(|old| old.hash != note.hash))
            .map(|(path, _)| path.clone())
            .collect();
        let removed = self.notes.keys().filter(|path| !newer.notes.contains_key(*path)).cloned().collect();
        (changed, removed, self.folders != newer.folders || self.assets != newer.assets)
    }

    /// Removes a note, if it's there.
    pub fn remove(&mut self, path: &str) {
        self.notes.remove(path);
    }

    /// Returns whether there's a note at `path`.
    pub fn contains(&self, path: &str) -> bool {
        self.notes.contains_key(path)
    }

    /// Returns every note, in path order.
    pub fn list(&self) -> Vec<NoteMeta> {
        self.notes.iter().map(|(path, note)| NoteMeta { path: path.clone(), title: note.title.clone() }).collect()
    }

    /// Finds an image or other asset named by a note: relative to the note
    /// first, then from the folder root, then by file name anywhere.
    pub fn resolve_asset(&self, name: &str, from: &str) -> Option<String> {
        let name = decode_path(name);
        for candidate in [folder::join(folder::parent_dir(from), &name), folder::join("", &name)].into_iter().flatten() {
            if self.assets.binary_search(&candidate).is_ok() {
                return Some(candidate);
            }
        }
        let file = name.rsplit('/').next()?;
        self.assets.iter().filter(|a| a.rsplit('/').next() == Some(file)).min_by_key(|a| (a.matches('/').count(), a.len())).cloned()
    }
}

/// Returns the note's first `# ` heading outside code, or else its file name.
fn title(path: &str, content: &str) -> String {
    lines_with_code(content)
        .filter(|(_, code)| !code)
        .find_map(|(line, _)| line.strip_prefix("# "))
        .map(|heading| heading.replace('`', "").trim().to_string())
        .filter(|heading| !heading.is_empty())
        .unwrap_or_else(|| folder::file_stem(Path::new(path)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn index(notes: &[(&str, &str)]) -> Index {
        let mut index = Index::default();
        for (path, content) in notes {
            index.upsert(path, content);
        }
        index
    }

    #[test]
    fn titles_come_from_the_first_heading_or_the_file_name() {
        let idx = index(&[("a/c.md", "intro\n# The C language\n## More"), ("b.md", "```\n# comment\n```"), ("c.md", "# Using `sed`")]);
        let titles: Vec<_> = idx.list().into_iter().map(|n| n.title).collect();
        assert_eq!(titles, ["The C language", "b", "Using sed"]);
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
    fn renames_rekey_entries_and_backlinks_are_found() {
        let mut idx = index(&[("a/b.md", "[c](../c.md)"), ("c.md", ""), ("d.md", "[b](a/b.md)")]);
        idx.set_assets(vec!["a/i.png".into()]);
        let linking = idx.linking_to(&HashSet::from(["a/b.md".to_string()]));
        assert_eq!(linking, ["d.md"]);
        idx.rename("a", "x/a");
        assert!(idx.contains("x/a/b.md") && !idx.contains("a/b.md"));
        assert_eq!(idx.assets(), ["x/a/i.png"]);
        assert_eq!(idx.tree().folders, ["x", "x/a"]);
    }

    #[test]
    fn diff_finds_changed_removed_and_structure() {
        let old = index(&[("a.md", "one"), ("b.md", "two")]);
        let new = index(&[("a.md", "one!"), ("c.md", "")]);
        assert_eq!(old.diff(&new), (vec!["a.md".to_string(), "c.md".to_string()], vec!["b.md".to_string()], false));
    }

    #[test]
    fn assets_resolve_relative_then_by_name() {
        let mut idx = Index::default();
        idx.set_assets(vec!["img/x.png".into(), "notes/img/x.png".into(), "notes/y.svg".into(), "café.png".into()]);
        assert_eq!(idx.resolve_asset("img/x.png", "notes/a.md").as_deref(), Some("notes/img/x.png"));
        assert_eq!(idx.resolve_asset("img/x.png", "a.md").as_deref(), Some("img/x.png"));
        assert_eq!(idx.resolve_asset("y.svg", "a.md").as_deref(), Some("notes/y.svg"));
        assert_eq!(idx.resolve_asset("caf%C3%A9.png", "a.md").as_deref(), Some("café.png"));
        assert_eq!(idx.resolve_asset("../../z.png", "a.md"), None);
    }
}
