//! Rewrites relative links after files move, so `[Precepts](precepts.md)`,
//! `![x](images/x.png)` and `<img src="images/x.png">` keep pointing at the
//! same files. Links in fenced code blocks, URLs, anchors and links to files
//! the folder doesn't have are left alone.

use std::sync::LazyLock;

use regex::{Captures, Regex};

use crate::folder::{join, parent_dir, relative_from};
use crate::markdown::{decode_path, encode_path, lines_with_code};

/// `](target` of a markdown link or image; the target stops at space or `)`.
static MD_TARGET: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?<before>\]\()(?<target>[^)\s<>]+)(?<after>)").unwrap());
/// `src="target"` of an `<img>` tag.
static IMG_SRC: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"(?<before><img\b[^>]*?\bsrc\s*=\s*")(?<target>[^"]+)(?<after>")"#).unwrap());
static SCHEME: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[a-zA-Z][a-zA-Z0-9+.-]*:").unwrap());

/// Files that moved, as the links to them see it.
pub struct Moves<'a> {
    /// Returns the new path of a file that moved.
    pub moved: &'a dyn Fn(&str) -> Option<String>,
    /// Returns whether a file existed before the move.
    pub exists: &'a dyn Fn(&str) -> bool,
}

/// A relative link target, taken apart.
struct Target<'a> {
    /// The path as written, its `%` escapes decoded.
    written: String,
    /// The folder-relative path it points to.
    path: String,
    /// What follows the `#`, if anything.
    fragment: Option<&'a str>,
    /// Whether the path was written with `%` escapes.
    encoded: bool,
}

/// Returns the folder-relative paths that the links and images of note `note` point to.
pub fn targets(content: &str, note: &str) -> Vec<String> {
    let mut out = Vec::new();
    for (line, code) in lines_with_code(content) {
        if code {
            continue;
        }
        for caps in MD_TARGET.captures_iter(line).chain(IMG_SRC.captures_iter(line)) {
            out.extend(Target::parse(&caps["target"], note).map(|target| target.path));
        }
    }
    out.sort();
    out.dedup();
    out
}

/// Returns `content`, a note that was at `old_note` and is now at `new_note`
/// (the same path when only its targets moved), with its links fixed. None
/// when nothing changed.
pub fn rewrite(content: &str, old_note: &str, new_note: &str, moves: &Moves) -> Option<String> {
    let fix = |caps: &Captures| match retarget(&caps["target"], old_note, new_note, moves) {
        Some(target) => format!("{}{target}{}", &caps["before"], &caps["after"]),
        None => caps[0].to_string(),
    };
    let mut out = String::with_capacity(content.len());
    for (line, code) in lines_with_code(content) {
        if code {
            out.push_str(line);
        } else {
            out.push_str(&IMG_SRC.replace_all(&MD_TARGET.replace_all(line, fix), fix));
        }
    }
    (out != content).then_some(out)
}

/// Returns the new text for one link target, or None to leave it.
fn retarget(target: &str, old_note: &str, new_note: &str, moves: &Moves) -> Option<String> {
    let target = Target::parse(target, old_note)?;
    let path = match (moves.moved)(&target.path) {
        Some(to) => to,
        None if (moves.exists)(&target.path) => target.path,
        None => return None,
    };
    let mut link = relative_from(parent_dir(new_note), &path);
    if link == target.written {
        return None;
    }
    if target.encoded {
        link = encode_path(&link);
    }
    Some(match target.fragment {
        Some(fragment) => format!("{link}#{fragment}"),
        None => link,
    })
}

impl<'a> Target<'a> {
    /// Takes apart the link target `href` in note `note`; None for URLs,
    /// anchors, absolute paths and links leaving the root.
    fn parse(href: &'a str, note: &str) -> Option<Self> {
        if href.starts_with(['#', '/']) || SCHEME.is_match(href) {
            return None;
        }
        let (raw, fragment) = match href.split_once('#') {
            Some((path, fragment)) => (path, Some(fragment)),
            None => (href, None),
        };
        let written = decode_path(raw).into_owned();
        let path = join(parent_dir(note), &written)?;
        let encoded = written != raw;
        Some(Self { written, path, fragment, encoded })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(content: &str, old: &str, new: &str, moves: &[(&str, &str)], files: &[&str]) -> Option<String> {
        let moved = |p: &str| moves.iter().find(|(a, _)| *a == p).map(|(_, b)| b.to_string());
        let exists = |p: &str| files.contains(&p);
        rewrite(content, old, new, &Moves { moved: &moved, exists: &exists })
    }

    #[test]
    fn links_follow_a_moved_target() {
        let out = run("See [P](precepts.md).\n", "index.md", "index.md", &[("precepts.md", "life/precepts.md")], &["precepts.md"]);
        assert_eq!(out.as_deref(), Some("See [P](life/precepts.md).\n"));
    }

    #[test]
    fn a_moved_note_keeps_its_own_links_and_images() {
        let text = "![a](images/a.png) [b](b.md#top) <img src=\"images/a.png\" width=\"300\">\n";
        let out = run(text, "x.md", "sub/x.md", &[("x.md", "sub/x.md")], &["images/a.png", "b.md"]);
        assert_eq!(out.as_deref(), Some("![a](../images/a.png) [b](../b.md#top) <img src=\"../images/a.png\" width=\"300\">\n"));
    }

    #[test]
    fn urls_anchors_code_and_unknown_files_stay() {
        let text = "[w](https://x.org) [h](#top) [m](missing.md)\n```\n[c](b.md)\n```\n";
        assert_eq!(run(text, "x.md", "sub/x.md", &[("x.md", "sub/x.md")], &["b.md"]), None);
    }

    #[test]
    fn targets_resolve_links_and_images_outside_code() {
        let text = "[a](../b.md#x) ![i](img/i.png) <img src=\"c.png\"> [u](https://x.org)\n```\n[c](code.md)\n```\n";
        assert_eq!(targets(text, "notes/n.md"), ["b.md", "notes/c.png", "notes/img/i.png"]);
    }

    #[test]
    fn encoded_paths_stay_encoded() {
        let out = run("[n](my%20note.md)\n", "a.md", "a.md", &[("my note.md", "d/my note.md")], &[]);
        assert_eq!(out.as_deref(), Some("[n](d/my%20note.md)\n"));
        // As the app itself links a pasted image.
        let out = run("<img src=\"caf%C3%A9.png\">\n", "a.md", "a.md", &[("café.png", "images/café.png")], &[]);
        assert_eq!(out.as_deref(), Some("<img src=\"images/caf%C3%A9.png\">\n"));
    }

    /// Runs each case under `fixtures/relink`: `case.txt` names the note
    /// (`note old => new`), the files that moved (`move old => new`) and the
    /// files that existed (`exists path`); `input.md` rewritten must equal `expected.md`.
    #[test]
    fn golden_fixtures() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("fixtures/relink");
        let mut cases: Vec<_> = std::fs::read_dir(&dir).unwrap().map(|e| e.unwrap().path()).collect();
        cases.sort();
        assert!(!cases.is_empty());
        for case in cases {
            let read = |name: &str| std::fs::read_to_string(case.join(name)).unwrap();
            let (mut note, mut moved, mut exists) = (None, std::collections::HashMap::new(), std::collections::HashSet::new());
            for line in read("case.txt").lines() {
                let (kind, rest) = line.split_once(' ').unwrap();
                match (kind, rest.split_once(" => ")) {
                    ("note", Some((old, new))) => note = Some((old.to_string(), new.to_string())),
                    ("move", Some((old, new))) => drop(moved.insert(old.to_string(), new.to_string())),
                    ("exists", None) => drop(exists.insert(rest.to_string())),
                    _ => panic!("bad line in {case:?}: {line}"),
                }
            }
            let (old, new) = note.unwrap();
            let input = read("input.md");
            let moves = Moves { moved: &|p| moved.get(p).cloned(), exists: &|p| exists.contains(p) };
            let output = rewrite(&input, &old, &new, &moves).unwrap_or(input);
            assert_eq!(output, read("expected.md"), "case {case:?}");
        }
    }
}
