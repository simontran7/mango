// Keeps ordered lists numbered 1, 2, 3… after any edit. CodeMirror's Enter
// renumbers the items below, but deleting, cutting or pasting doesn't, which
// leaves "1. 3." in the source. This filter adds the renumbering to the same
// transaction, so one undo takes back both.

import { EditorState, type Text, type TransactionSpec } from "@codemirror/state";

const ITEM = /^(\s*)(\d{1,9})([.)])(?=\s|$)/;
const BULLET = /^(\s*)[-*+](?=\s|$)/;
const FENCE = /^\s*(```|~~~)/;
/** How far to look for a list's start and end around an edit. */
const SCAN = 400;

const indentOf = (text: string) => /^\s*/.exec(text)![0].replace(/\t/g, "    ").length;

/** True for a line that can't belong to a list above it: unindented, non-blank, not an item. */
const isBoundary = (text: string) => text.trim() !== "" && indentOf(text) === 0 && !ITEM.test(text) && !BULLET.test(text);

/** The renumbering changes for the lists in lines `first`..`last` (1-based), or none. */
function renumber(doc: Text, first: number, last: number): { from: number; to: number; insert: string }[] {
  // Widen to whole lists: back to a line no list continues past, and forward the same.
  let start = first;
  for (let n = first - 1; n >= 1 && n > first - SCAN; n--) {
    if (isBoundary(doc.line(n).text)) break;
    start = n;
  }
  let end = last;
  for (let n = last + 1; n <= doc.lines && n < last + SCAN; n++) {
    if (isBoundary(doc.line(n).text)) break;
    end = n;
  }

  const changes: { from: number; to: number; insert: string }[] = [];
  /** Open ordered lists by indent: the number the next item should get. */
  const open = new Map<number, number>();
  let fence = false;
  for (let n = start; n <= end; n++) {
    const line = doc.line(n);
    if (FENCE.test(line.text)) fence = !fence;
    if (fence || line.text.trim() === "") continue;
    const indent = indentOf(line.text);
    // A line at some indent ends every list nested deeper than it.
    for (const level of [...open.keys()]) if (level > indent) open.delete(level);
    const item = ITEM.exec(line.text);
    if (!item) {
      // Bullets and plain lines at a list's own indent end that list.
      open.delete(indent);
      continue;
    }
    const written = Number(item[2]);
    const want = open.get(indent);
    if (want === undefined) {
      // A list's first item keeps its number, so a list may start at 3.
      open.set(indent, written + 1);
      continue;
    }
    if (written !== want) {
      const from = line.from + item[1].length;
      changes.push({ from, to: from + item[2].length, insert: String(want) });
    }
    open.set(indent, want + 1);
  }
  return changes;
}

export const renumberLists = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || tr.isUserEvent("undo") || tr.isUserEvent("redo")) return tr;
  const doc = tr.newDoc;
  let first = Infinity;
  let last = -Infinity;
  tr.changes.iterChangedRanges((_fromA, _toA, fromB, toB) => {
    first = Math.min(first, doc.lineAt(fromB).number - 1);
    last = Math.max(last, doc.lineAt(toB).number + 1);
  });
  first = Math.max(1, first);
  last = Math.min(doc.lines, last);
  // Only when the edit touches a numbered line; everything else is free.
  let touches = false;
  for (let n = first; n <= last && !touches; n++) touches = ITEM.test(doc.line(n).text);
  if (!touches) return tr;
  const changes = renumber(doc, first, last);
  if (!changes.length) return tr;
  const extra: TransactionSpec = { changes, sequential: true };
  return [tr, extra];
});
