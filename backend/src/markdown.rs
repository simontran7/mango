//! The little Markdown the backend reads itself: which lines are code, and
//! the paths written in links.

use std::borrow::Cow;

use percent_encoding::{AsciiSet, CONTROLS, percent_decode_str, utf8_percent_encode};

/// What JavaScript's `encodeURI` escapes, as the frontend writes links with it.
const ESCAPED: &AsciiSet = &CONTROLS
    .add(b' ')
    .add(b'"')
    .add(b'%')
    .add(b'<')
    .add(b'>')
    .add(b'[')
    .add(b'\\')
    .add(b']')
    .add(b'^')
    .add(b'`')
    .add(b'{')
    .add(b'|')
    .add(b'}');

/// Splits `content` into lines (line breaks kept), each with whether it's in
/// or fences a code block. A fence closes with at least as many of the
/// characters it opened with.
pub fn lines_with_code(content: &str) -> impl Iterator<Item = (&str, bool)> {
    let mut open: Option<&str> = None;
    content.split_inclusive('\n').map(move |line| {
        let marker = fence(line);
        match (open, marker) {
            (None, None) => return (line, false),
            (None, Some(_)) => open = marker,
            (Some(opened), Some(marker)) if marker.starts_with(opened) => open = None,
            (Some(_), _) => {}
        }
        (line, true)
    })
}

/// Returns the path that link target `href` names, its `%` escapes decoded.
/// A `%` that escapes nothing stays, and so does text that isn't UTF-8.
pub fn decode_path(href: &str) -> Cow<'_, str> {
    percent_decode_str(href).decode_utf8().unwrap_or(Cow::Borrowed(href))
}

/// Returns `path` escaped as `encodeURI` does.
pub fn encode_path(path: &str) -> String {
    utf8_percent_encode(path, ESCAPED).to_string()
}

/// Returns the backticks or tildes that fence a code block on `line`, inside a quote too.
fn fence(line: &str) -> Option<&str> {
    let text = line.trim_start_matches([' ', '\t', '>']);
    let mark = text.chars().next().filter(|c| matches!(c, '`' | '~'))?;
    let marker = &text[..text.len() - text.trim_start_matches(mark).len()];
    // Code on one line can open with three backticks too, but closes on it.
    let inline = mark == '`' && text[marker.len()..].contains('`');
    (3 <= marker.len() && !inline).then_some(marker)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn code(content: &str) -> Vec<bool> {
        lines_with_code(content).map(|(_, code)| code).collect()
    }

    #[test]
    fn a_longer_fence_holds_shorter_ones() {
        assert_eq!(code("a\n````\n```\nb\n```\n````\nc"), [false, true, true, true, true, true, false]);
        assert_eq!(code("```a``` b\nc"), [false, false]);
        assert_eq!(code("~~~\n```\n~~~\nc"), [true, true, true, false]);
    }

    #[test]
    fn quoted_fences_count() {
        assert_eq!(code("> ```\n> a\n> ```\nb"), [true, true, true, false]);
    }

    #[test]
    fn paths_decode_and_encode() {
        assert_eq!(decode_path("caf%C3%A9%20b.png"), "café b.png");
        assert_eq!(decode_path("100%.png"), "100%.png");
        assert_eq!(encode_path("d/café (1).png"), "d/caf%C3%A9%20(1).png");
    }
}
