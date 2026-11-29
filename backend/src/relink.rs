//! Rewrites relative links after files move, so `[Precepts](precepts.md)`,
//! `![x](images/x.png)` and `<img src="images/x.png">` keep pointing at the
//! same files. Links in fenced code blocks, URLs, anchors and links to files
//! the folder doesn't have are left alone.

use std::sync::LazyLock;

use regex::{Captures, Regex};

/// `](target` of a markdown link or image; the target stops at space or `)`.
static MD_TARGET: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(\]\()([^)\s<>]+)").unwrap());
/// `src="target"` of an `<img>` tag.
static IMG_SRC: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"(<img\b[^>]*?\bsrc\s*=\s*")([^"]+)(")"#).unwrap());
static SCHEME: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[a-zA-Z][a-zA-Z0-9+.-]*:").unwrap());

fn dir(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |(d, _)| d)
}

/// Joins `href` onto folder `base`, folding `.` and `..`. None if it leaves the root.
fn join(base: &str, href: &str) -> Option<String> {
    let mut parts: Vec<&str> = base.split('/').filter(|p| !p.is_empty()).collect();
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

/// The path from folder `from` to file `to`, both root-relative.
fn relative(from: &str, to: &str) -> String {
    let from: Vec<&str> = from.split('/').filter(|p| !p.is_empty()).collect();
    let to: Vec<&str> = to.split('/').filter(|p| !p.is_empty()).collect();
    let common = from.iter().zip(&to).take_while(|(a, b)| a == b).count();
    let mut parts = vec![".."; from.len() - common];
    parts.extend(&to[common..]);
    parts.join("/")
}

/// The new text for one link target, or None to leave it.
fn retarget(
    target: &str,
    old_note: &str,
    new_note: &str,
    moved: &dyn Fn(&str) -> Option<String>,
    exists: &dyn Fn(&str) -> bool,
) -> Option<String> {
    if target.starts_with('#') || target.starts_with('/') || SCHEME.is_match(target) {
        return None;
    }
    let (path, fragment) = match target.split_once('#') {
        Some((p, f)) => (p, Some(f)),
        None => (target, None),
    };
    let encoded = path.contains("%20");
    let decoded = path.replace("%20", " ");
    let old_abs = join(dir(old_note), &decoded)?;
    let new_abs = match moved(&old_abs) {
        Some(to) => to,
        None if exists(&old_abs) => old_abs,
        None => return None,
    };
    let mut rel = relative(dir(new_note), &new_abs);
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
    let mut fence: Option<&str> = None;
    let mut changed = false;
    for line in content.split_inclusive('\n') {
        let trimmed = line.trim_start();
        let marker = ["```", "~~~"].into_iter().find(|m| trimmed.starts_with(m));
        match (fence, marker) {
            (None, Some(m)) => {
                fence = Some(m);
                out.push_str(line);
                continue;
            }
            (Some(open), Some(m)) if open == m => {
                fence = None;
                out.push_str(line);
                continue;
            }
            (Some(_), _) => {
                out.push_str(line);
                continue;
            }
            _ => {}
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
    fn encoded_spaces_stay_encoded() {
        let out = run("[n](my%20note.md)\n", "a.md", "a.md", &[("my note.md", "d/my note.md")], &[]);
        assert_eq!(out.as_deref(), Some("[n](d/my%20note.md)\n"));
    }
}
