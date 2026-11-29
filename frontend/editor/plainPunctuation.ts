// macOS "smart quotes and dashes" rewrite what you type in the webview: " to
// “ or ”, ' to ‘ or ’, and -- to —. In Markdown that breaks code, `---`
// rules and table fences, and clashes with auto-closed pairs (“hello").
// This filter puts back what was actually typed. Pasted text is untouched.

import { EditorState, type TransactionSpec } from "@codemirror/state";

const QUOTES: Record<string, string> = { "“": '"', "”": '"', "„": '"', "‘": "'", "’": "'" };

export const plainPunctuation = EditorState.transactionFilter.of((tr) => {
  // Typing only; the substitution may arrive as plain "input" or "input.type"
  // depending on how WebKit applies it. Pastes and drops keep what they bring.
  if (!tr.docChanged || !tr.isUserEvent("input") || tr.isUserEvent("input.paste") || tr.isUserEvent("input.drop")) return tr;
  let changed = false;
  const changes: { from: number; to: number; insert: string }[] = [];
  tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
    const removed = tr.startState.sliceDoc(fromA, toA);
    let text = inserted.toString();
    // A substitution replaces the character just typed with its "smart" form.
    if (/[“”„‘’]/.test(text)) text = text.replace(/[“”„‘’]/g, (q) => QUOTES[q]);
    // "--" became an em dash: the dash before it was replaced along with it.
    if (text === "—" && removed === "-") text = "--";
    if (text !== inserted.toString()) changed = true;
    changes.push({ from: fromA, to: toA, insert: text });
  });
  if (!changed) return tr;
  const spec: TransactionSpec = { changes, selection: tr.selection, scrollIntoView: tr.scrollIntoView, userEvent: "input.type" };
  return spec;
});
