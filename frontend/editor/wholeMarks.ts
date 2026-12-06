// A selection never splits a pair of hidden markdown marks. Live preview hides
// `**`, `_`, `~~`, backticks and a link's `](url)`, so a drag that ends at the
// end of bold text can stop before the hidden closing `**` while it holds the
// opening one, and cutting it leaves a stray `**` behind. The same goes for a
// line's hidden prefix (`## `, a bullet, `> `): a selection that starts where
// the line's text starts and runs on past the line takes the prefix too, as
// Notion takes the whole block.

import { syntaxTree } from "@codemirror/language";
import { EditorSelection, EditorState, type SelectionRange } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";

/** A line's markdown prefix: heading marks, list markers and checkboxes, quote marks. */
const PREFIX = /^(?:\s*(?:#{1,6}\s+|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+|>\s?))+/;

const PAIRED = new Set(["Emphasis", "StrongEmphasis", "Strikethrough", "InlineCode"]);

/** The visible text of an inline node whose marks hide, or null for other nodes. */
function visibleText(node: SyntaxNode): { from: number; to: number } | null {
  const open = node.firstChild;
  if (!open?.name.endsWith("Mark")) return null;
  if (PAIRED.has(node.name)) {
    const close = node.lastChild;
    return close && close !== open && close.name.endsWith("Mark") ? { from: open.to, to: close.from } : null;
  }
  if (node.name === "Link" && open.name === "LinkMark") {
    // The text runs to the `]`; the `(url)` after it hides.
    let mark = open.nextSibling;
    while (mark && mark.name !== "LinkMark") mark = mark.nextSibling;
    return mark ? { from: open.to, to: mark.from } : null;
  }
  return null;
}

/**
 * Widens `range` over the hidden marks of each inline node whose text it
 * covers whole while it takes in a mark on one side; else returns it as is.
 * A selection of just the text (bold text picked to copy plainly) stays.
 */
export function widenOverMarks(state: EditorState, range: SelectionRange): SelectionRange {
  if (range.empty) return range;
  let { from, to } = range;
  syntaxTree(state).iterate({
    from,
    to,
    enter(ref) {
      const text = visibleText(ref.node);
      if (!text) return;
      if (from <= text.from && to >= text.to && (from <= ref.from || to >= ref.to)) {
        from = Math.min(from, ref.from);
        to = Math.max(to, ref.to);
      }
    },
  });
  const line = state.doc.lineAt(from);
  const prefix = PREFIX.exec(line.text)?.[0].length ?? 0;
  if (from > line.from && from <= line.from + prefix && to > line.to) from = line.from;
  if (from === range.from && to === range.to) return range;
  return range.head < range.anchor ? EditorSelection.range(to, from) : EditorSelection.range(from, to);
}

export const wholeMarks = EditorState.transactionFilter.of((tr) => {
  if (!tr.selection) return tr;
  const state = tr.state;
  const ranges = state.selection.ranges.map((r) => widenOverMarks(state, r));
  if (ranges.every((r, i) => r === state.selection.ranges[i])) return tr;
  return [tr, { selection: EditorSelection.create(ranges, state.selection.mainIndex), sequential: true }];
});
