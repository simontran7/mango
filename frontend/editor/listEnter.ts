// Enter before a list item's text adds an empty item above it. The editor alone
// drops the space after the marker it leaves behind, and a `-` on its own is
// plain text under a paragraph, or one more row under a table.

import { syntaxTree } from "@codemirror/language";
import { Prec, type Extension } from "@codemirror/state";
import { type EditorView, keymap } from "@codemirror/view";

/** The start of a list item, up to its text: what is before the marker, the marker, and its checkbox. */
const ITEM = /^([\s>]*)([-*+]|\d{1,9}[.)])[ \t]+(\[[ xX]\][ \t]+)?/;

function insertItemAbove(view: EditorView): boolean {
  const { main, ranges } = view.state.selection;
  if (view.state.readOnly || ranges.length > 1 || !main.empty) return false;
  const line = view.state.doc.lineAt(main.head);
  const item = ITEM.exec(line.text);
  if (!item || main.head !== line.from + item[0].length || line.text.slice(item[0].length).trim() === "") return false;
  const [, before, marker, checkbox] = item;
  // Not in a code block, say.
  if (syntaxTree(view.state).resolveInner(line.from + before.length, 1).name !== "ListMark") return false;
  const insert = `${before}${marker} ${checkbox ? "[ ] " : ""}${view.state.lineBreak}`;
  view.dispatch({ changes: { from: line.from, insert }, scrollIntoView: true, userEvent: "input" });
  return true;
}

/** Runs before the Markdown language's own Enter. */
export const listEnter: Extension = Prec.highest(keymap.of([{ key: "Enter", run: insertItemAbove }]));
