// Formatting keys: ⌘K link, ⌘B bold, ⌘I italic.

import { EditorSelection } from "@codemirror/state";
import { type EditorView, keymap } from "@codemirror/view";
import { visibleRange } from "./details";

const URL_TEXT = /^(https?:\/\/|www\.)\S+$/i;
const LINK_TEXT = /^\[([^\]]*)\]\(([^)]*)\)$/;

/**
 * Mod-k: makes the selection a link. Text becomes `[text](|)` with the cursor
 * in the parentheses; a selected URL becomes `[|](url)`; nothing selected gives
 * `[|]()`. A selected link is unwrapped back to its text.
 */
function insertLink(view: EditorView): boolean {
  view.dispatch(
    view.state.changeByRange((sel) => {
      const range = visibleRange(view.state, sel.from, sel.to);
      const text = view.state.sliceDoc(range.from, range.to);
      const link = LINK_TEXT.exec(text);
      if (link) {
        return {
          changes: { from: range.from, to: range.to, insert: link[1] },
          range: EditorSelection.range(range.from, range.from + link[1].length),
        };
      }
      const url = URL_TEXT.test(text.trim());
      const insert = url ? `[](${text.trim()})` : `[${text}]()`;
      const cursor = url || !text ? range.from + 1 : range.from + text.length + 3;
      return { changes: { from: range.from, to: range.to, insert }, range: EditorSelection.cursor(cursor) };
    }),
  );
  return true;
}

/**
 * Mod-b / Mod-i: wraps the selection in `marker` (`**` bold, `_` italic), or
 * unwraps it when it's already wrapped, inside or just outside the selection.
 * With nothing selected it inserts a pair and puts the cursor between.
 */
function toggleWrap(marker: string) {
  return (view: EditorView): boolean => {
    const m = marker.length;
    view.dispatch(
      view.state.changeByRange((range) => {
        const { from, to } = visibleRange(view.state, range.from, range.to);
        const doc = view.state.doc;
        const text = doc.sliceString(from, to);
        const before = doc.sliceString(Math.max(0, from - m), from);
        const after = doc.sliceString(to, Math.min(doc.length, to + m));
        // `**bold**` must not count as wrapped in `*` (and `__` as `_`).
        const single = (outer: string) => !outer.startsWith(marker[0].repeat(2)) || m === 2;
        if (before === marker && after === marker && single(doc.sliceString(Math.max(0, from - m - 1), from))) {
          return {
            changes: [{ from: from - m, to: from }, { from: to, to: to + m }],
            range: EditorSelection.range(from - m, to - m),
          };
        }
        if (text.length >= 2 * m && text.startsWith(marker) && text.endsWith(marker)) {
          return {
            changes: { from, to, insert: text.slice(m, -m) },
            range: EditorSelection.range(from, to - 2 * m),
          };
        }
        return {
          changes: [{ from, insert: marker }, { from: to, insert: marker }],
          range: EditorSelection.range(from + m, to + m),
        };
      }),
    );
    return true;
  };
}

export const formattingKeymap = keymap.of([
  { key: "Mod-k", run: insertLink },
  { key: "Mod-b", run: toggleWrap("**") },
  { key: "Mod-i", run: toggleWrap("_") },
]);
