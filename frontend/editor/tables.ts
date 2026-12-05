// Keys for a table's source, when it shows as text (in a callout, or with the
// cursor inside it). With the cursor in a table: Tab moves to the next cell
// (adding a row past the last), Shift+Tab to the previous, Enter adds a row
// below (Enter on an empty last row leaves the table). Each of these also
// lines up the columns. Rendered tables are edited in their cells instead
// (see widgets/table.ts).

import { EditorSelection } from "@codemirror/state";
import { type EditorView, keymap } from "@codemirror/view";
import { columnAt, columnCount, emptyRow, format, type Table, tableAt } from "./tableModel";

/** The table holding the cursor, and the cursor's row and column in it. */
function cursorTable(view: EditorView): { t: Table; row: number; col: number } | null {
  const head = view.state.selection.main.head;
  const t = tableAt(view.state, head);
  if (!t) return null;
  const line = view.state.doc.lineAt(head);
  const row = line.number - view.state.doc.lineAt(t.from).number;
  return { t, row, col: columnAt(line.text, head - line.from) };
}

/** Rewrites the table aligned and selects the content of cell (row, col). */
function apply(view: EditorView, t: Table, row: number, col: number): void {
  const { text, cellStart } = format(t);
  const start = t.from + cellStart(row, col);
  const content = (t.rows[row]?.[col] ?? "").trim().length;
  view.dispatch({
    changes: { from: t.from, to: t.to, insert: text },
    selection: EditorSelection.range(start, start + content),
    scrollIntoView: true,
    userEvent: "input",
  });
}

/** Tab and Shift+Tab: the next or previous cell, skipping the delimiter row. */
function moveCell(dir: 1 | -1) {
  return (view: EditorView): boolean => {
    const at = cursorTable(view);
    if (!at) return false;
    const { t } = at;
    const ncol = columnCount(t);
    let row = at.row === 1 ? 2 : at.row;
    let col = at.col + dir;
    if (col >= ncol) {
      col = 0;
      row = row === 0 ? 2 : row + 1;
    } else if (col < 0) {
      col = ncol - 1;
      row = row === 2 ? 0 : row - 1;
    }
    if (row < 0) return true; // already in the first cell
    if (row >= t.rows.length) t.rows.push(emptyRow(t)); // past the last cell: a new row
    apply(view, t, row, col);
    return true;
  };
}

/** Enter: a new row below; on an empty last row, leave the table instead. */
function newRow(view: EditorView): boolean {
  const at = cursorTable(view);
  if (!at) return false;
  const { t, row } = at;
  const last = row === t.rows.length - 1 && row > 1;
  if (last && t.rows[row].every((c) => !c.trim())) {
    // Drop the empty row and put the cursor on a fresh line after the table.
    const line = view.state.doc.lineAt(view.state.selection.main.head);
    const from = Math.max(t.from, line.from - 1);
    view.dispatch({ changes: { from, to: line.to, insert: "\n" }, selection: { anchor: from + 1 }, userEvent: "input" });
    return true;
  }
  const below = row <= 1 ? 2 : row + 1;
  t.rows.splice(below, 0, emptyRow(t));
  apply(view, t, below, 0);
  return true;
}

export const tableKeymap = keymap.of([
  { key: "Tab", run: moveCell(1) },
  { key: "Shift-Tab", run: moveCell(-1) },
  { key: "Enter", run: newRow },
]);
