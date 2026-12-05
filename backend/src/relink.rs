//! Rewrites relative links after files move, so `[Precepts](precepts.md)`,
//! `![x](images/x.png)` and `<img src="images/x.png">` keep pointing at the
//! same files. Links in fenced code blocks, URLs, anchors and links to files
//! the folder doesn't have are left alone.

use std::sync::LazyLock;

use regex::{Captures, Regex};

use crate::folder::{join, parent_dir};

/// `](target` of a markdown link or image; the target stops at space or `)`.
static MD_TARGET: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(\]\()([^)\s<>]+)").unwrap());
/// `src="target"` of an `<img>` tag.
static IMG_SRC: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"(<img\b[^>]*?\bsrc\s*=\s*")([^"]+)(")"#).unwrap());
static SCHEME: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[a-zA-Z][a-zA-Z0-9+.-]*:").unwrap());

/// The path from folder `from` to file `to`, both root-relative.
fn relative(from: &str, to: &str) -> String {
    let from: Vec<&str> = from.split('/').filter(|p| !p.is_empty()).collect();
    let to: Vec<&str> = to.split('/').filter(|p| !p.is_empty()).collect();
    let common = from.iter().zip(&to).take_while(|(a, b)| a == b).count();
    let mut parts = vec![".."; from.len() - common];
    parts.extend(&to[common..]);
    parts.join("/")
}

/// Returns the folder-relative path a link target in note `note` points to,
/// or None for URLs, anchors, absolute paths and links leaving the root.
fn resolve(target: &str, note: &str) -> Option<(String, Option<String>, bool)> {
    if target.starts_with('#') || target.starts_with('/') || SCHEME.is_match(target) {
        return None;
    }
    let (path, fragment) = match target.split_once('#') {
        Some((p, f)) => (p, Some(f.to_string())),
        None => (target, None),
    };
    let encoded = path.contains("%20");
    Some((join(parent_dir(note), &path.replace("%20", " "))?, fragment, encoded))
}

/// Splits `content` into lines, each with whether it's in (or fences) a code block.
fn lines_with_code(content: &str) -> impl Iterator<Item = (&str, bool)> {
    let mut fence: Option<&str> = None;
    content.split_inclusive('\n').map(move |line| {
        let trimmed = line.trim_start();
        let marker = ["```", "~~~"].into_iter().find(|m| trimmed.starts_with(m));
        match (fence, marker) {
            (None, Some(m)) => fence = Some(m),
            (Some(open), Some(m)) if open == m => fence = None,
            (Some(_), _) => {}
            (None, None) => return (line, false),
        }
        (line, true)
    })
}

/// Returns the folder-relative paths that the links and images of note `note` point to.
pub fn targets(content: &str, note: &str) -> Vec<String> {
    let mut out = Vec::new();
    for (line, code) in lines_with_code(content) {
        if code {
            continue;
        }
        for caps in MD_TARGET.captures_iter(line).chain(IMG_SRC.captures_iter(line)) {
            if let Some((path, _, _)) = resolve(&caps[2], note) {
                out.push(path);
            }
        }
    }
    out.sort();
    out.dedup();
    out
}

/// The new text for one link target, or None to leave it.
fn retarget(
    target: &str,
    old_note: &str,
    new_note: &str,
    moved: &dyn Fn(&str) -> Option<String>,
    exists: &dyn Fn(&str) -> bool,
) -> Option<String> {
    let (old_abs, fragment, encoded) = resolve(target, old_note)?;
    let decoded = target.split('#').next().unwrap_or_default().replace("%20", " ");
    let new_abs = match moved(&old_abs) {
        Some(to) => to,
        None if exists(&old_abs) => old_abs,
        None => return None,
    };
    let mut rel = relative(parent_dir(new_note), &new_abs);
    if rel == decoded {
        return None;
    }
    if encoded {
        rel = rel.replace(' ', "%20");
    }
    Some(match fragment {
        Some(f) => format!("{rel}#{f}"),
        None => rel,
    })
}

/// `content` of a note that was at `old_note` and is now at `new_note`
/// (the same path when only its targets moved), with links fixed. None when
/// nothing changed.
pub fn rewrite(
    content: &str,
    old_note: &str,
    new_note: &str,
    moved: &dyn Fn(&str) -> Option<String>,
    exists: &dyn Fn(&str) -> bool,
) -> Option<String> {
    let mut out = String::with_capacity(content.len());
    let mut changed = false;
    for (line, code) in lines_with_code(content) {
        if code {
            out.push_str(line);
            continue;
        }
        let fix = |caps: &Captures, target: usize| -> String {
            let t = &caps[target];
            match retarget(t, old_note, new_note, moved, exists) {
                Some(new) => {
                    let whole = &caps[0];
                    let start = caps.get(target).unwrap().start() - caps.get(0).unwrap().start();
                    format!("{}{}{}", &whole[..start], new, &whole[start + t.len()..])
                }
                None => caps[0].to_string(),
            }
        };
        let step = MD_TARGET.replace_all(line, |c: &Captures| fix(c, 2));
        let step = IMG_SRC.replace_all(&step, |c: &Captures| fix(c, 2));
        if step != line {
            changed = true;
        }
        out.push_str(&step);
    }
    changed.then_some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(content: &str, old: &str, new: &str, moves: &[(&str, &str)], files: &[&str]) -> Option<String> {
        let moved = |p: &str| moves.iter().find(|(a, _)| *a == p).map(|(_, b)| b.to_string());
        let exists = |p: &str| files.contains(&p);
        rewrite(content, old, new, &moved, &exists)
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
        assert_eq!(
            out.as_deref(),
            Some("![a](../images/a.png) [b](../b.md#top) <img src=\"../images/a.png\" width=\"300\">\n")
        );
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
    fn encoded_spaces_stay_encoded() {
        let out = run("[n](my%20note.md)\n", "a.md", "a.md", &[("my note.md", "d/my note.md")], &[]);
        assert_eq!(out.as_deref(), Some("[n](d/my%20note.md)\n"));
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
            let output = rewrite(&input, &old, &new, &|p| moved.get(p).cloned(), &|p| exists.contains(p)).unwrap_or(input);
            assert_eq!(output, read("expected.md"), "case {case:?}");
        }
    }
}
