// A bullet copied whole and pasted into an item that already has its marker
// would leave two, `- - text`, drawn as two dots. This filter drops the pasted
// one, in the same transaction, so one undo takes back both.

import { EditorState } from "@codemirror/state";

/** The start of a list item, up to its text; group 1 is its checkbox. */
const ITEM = /^\s*(?:[-*+]|\d{1,9}[.)])[ \t]+(\[[ xX]\][ \t]+)?/;

export const pasteIntoList = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || !tr.isUserEvent("input.paste")) return tr;
  const doc = tr.startState.doc;
  const extra: { from: number; to: number }[] = [];
  tr.changes.iterChanges((fromA, _toA, fromB, _toB, inserted) => {
    const before = doc.sliceString(doc.lineAt(fromA).from, fromA);
    const item = ITEM.exec(before);
    const pasted = ITEM.exec(inserted.line(1).text);
    if (!item || !pasted || item[0] !== before) return;
    // A pasted checkbox stays, unless the item has one of its own.
    const kept = item[1] ? 0 : (pasted[1]?.length ?? 0);
    extra.push({ from: fromB, to: fromB + pasted[0].length - kept });
  });
  return extra.length ? [tr, { changes: extra, sequential: true }] : tr;
});
