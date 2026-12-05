// Markdown tables, drawn as HTML tables with just enough inline markdown in
// cells. Outside callouts the table stays drawn while you edit it, as in
// Obsidian: each cell is typed into directly and shows its markdown while it
// has focus, and every edit rewrites the table's source, aligned.

import { redo, undo } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { api } from "../../api";
import { openMenu } from "../../ui/contextMenu";
import { MOD } from "../../util";
import { columnCount, emptyRow, format, parseRows, type Table, tableAt } from "../tableModel";
import { cssWidth, escapeHtml, htmlAttr, notePath, renderMath, SourceWidget } from "./base";

/** Just enough inline markdown for table cells. Images get their URL later (see loadImages). */
function inline(text: string): string {
  // Code spans may use double backticks to hold a backtick: `` ` ``.
  const parts = text.split(/(``.+?``|`[^`]+`|\$[^$\s][^$]*\$|<img\b[^>]*>|<br\s*\/?>)/i);
  return parts
    .map((part, i) => {
      if (i % 2 === 0) {
        return escapeHtml(part)
          .replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, '<img class="cm-cell-image" alt="$1" data-src="$2">')
          .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
          .replace(/__(.+?)__/g, "<strong>$1</strong>")
          .replace(/(^|[^*])\*([^*]+)\*/g, "$1<em>$2</em>")
          .replace(/(^|[^\w])_([^_]+)_(?!\w)/g, "$1<em>$2</em>")
          .replace(/~~(.+?)~~/g, "<s>$1</s>");
      }
      if (part.startsWith("`")) {
        const fence = part.startsWith("``") ? 2 : 1;
        // CommonMark: one space just inside the backticks is padding.
        const code = part.slice(fence, -fence).replace(/^ (.*) $/, "$1");
        return `<code>${escapeHtml(code)}</code>`;
      }
      // <br> is how Markdown tables put a line break in a cell.
      if (/^<br\b/i.test(part)) return "<br>";
      if (/^<img\b/i.test(part)) {
        // An HTML <img> in a cell: rebuilt from its attributes, never passed through raw.
        const width = htmlAttr(part, "width");
        const style = width ? ` style="width:${escapeHtml(cssWidth(width))}"` : "";
        return `<img class="cm-cell-image" alt="${escapeHtml(htmlAttr(part, "alt"))}" data-src="${escapeHtml(htmlAttr(part, "src"))}"${style}>`;
      }
      return renderMath(part.slice(1, -1), false);
    })
    .join("");
}

const ALIGN = { "": "left", l: "left", c: "center", r: "right" } as const;

/** The rows a table shows: its header and body, without the `---` row. */
function shownRows(source: string) {
  const { rows, aligns } = parseRows(source.split("\n").map((line) => line.replace(/^\s*>\s?/, "")).join("\n"));
  return { rows: rows.filter((_, i) => i !== 1), aligns };
}

/** The row in the source (where row 1 is `---`) of shown row `row`. */
const sourceRow = (row: number) => (row === 0 ? 0 : row + 1);

/** Each drawn table's cell markdown, to redraw only the cells that changed. */
const drawn = new WeakMap<HTMLElement, string[][]>();

function loadImages(root: HTMLElement, view: EditorView): void {
  const note = view.state.facet(notePath);
  for (const img of root.querySelectorAll<HTMLImageElement>("img[data-src]")) {
    img.onload = () => view.requestMeasure();
    api.assetUrl(img.dataset.src!, note).then((url) => {
      if (url) img.src = url;
    });
  }
}

function draw(dom: HTMLElement, source: string, view: EditorView, editable: boolean): void {
  const { rows, aligns } = shownRows(source);
  const ncol = Math.max(1, ...rows.map((r) => r.length));
  const row = (cellsOf: string[], r: number) => {
    const tag = r === 0 ? "th" : "td";
    return `<tr>${Array.from({ length: ncol }, (_, c) => {
      const attrs = editable ? ` data-row="${r}" data-col="${c}"` : "";
      return `<${tag} style="text-align:${ALIGN[aligns[c] ?? ""]}"${attrs}>${inline(cellsOf[c] ?? "")}</${tag}>`;
    }).join("")}</tr>`;
  };
  dom.innerHTML = `<table><thead>${row(rows[0] ?? [], 0)}</thead><tbody>${rows
    .slice(1)
    .map((r, i) => row(r, i + 1))
    .join("")}</tbody></table>`;
  drawn.set(dom, rows.map((r) => Array.from({ length: ncol }, (_, c) => r[c] ?? "")));
  loadImages(dom, view);
}

const cellAt = (dom: HTMLElement, row: number, col: number) =>
  dom.querySelector<HTMLElement>(`[data-row="${row}"][data-col="${col}"]`);

/** The text box of the cell being edited, if any. */
const editorIn = (dom: HTMLElement) => dom.querySelector<HTMLInputElement>(".cm-cell-input");

const position = (cell: HTMLElement) => ({ row: Number(cell.dataset.row), col: Number(cell.dataset.col) });

/**
 * Edits a cell: its markdown goes in a text box with the caret at its start
 * or end, or all selected. A real <input>, because WebKit won't focus an
 * editable element nested inside the editor's own editable area.
 */
function focusCell(dom: HTMLElement, row: number, col: number, caret: "start" | "end" | "all"): void {
  const cell = cellAt(dom, row, col);
  if (!cell) return;
  let input = cell.querySelector<HTMLInputElement>(".cm-cell-input");
  if (!input) {
    input = document.createElement("input");
    input.className = "cm-cell-input";
    input.spellcheck = true;
    input.value = drawn.get(dom)?.[row]?.[col] ?? "";
    cell.classList.add("cm-cell-editing");
    cell.replaceChildren(input);
  }
  input.focus();
  const end = input.value.length;
  if (caret === "all") input.setSelectionRange(0, end);
  else input.setSelectionRange(caret === "start" ? 0 : end, caret === "start" ? 0 : end);
}

/** Ends editing a cell: it shows its rendered markdown again. */
function blurCell(dom: HTMLElement, cell: HTMLElement, view: EditorView): void {
  const { row, col } = position(cell);
  cell.classList.remove("cm-cell-editing");
  cell.innerHTML = inline(drawn.get(dom)?.[row]?.[col] ?? "");
  loadImages(cell, view);
  // Its height may change; the editor draws its cursor and selection from heights.
  view.requestMeasure();
}

/**
 * Leaves the table for the line above it, or for an empty line below it with
 * a blank line between: a line typed right under a table is another row.
 */
function leave(view: EditorView, t: Table, dir: -1 | 1): void {
  const doc = view.state.doc;
  if (dir < 0) {
    view.dispatch(t.from > 0 ? { selection: { anchor: t.from - 1 } } : { changes: { from: 0, insert: "\n" }, selection: { anchor: 0 } });
  } else {
    const after = doc.sliceString(t.to, t.to + 3);
    const free = after === "\n\n\n" || (after === "\n\n" && t.to + 2 === doc.length);
    if (free) view.dispatch({ selection: { anchor: t.to + 2 } });
    else if (after.startsWith("\n\n")) view.dispatch({ changes: { from: t.to + 1, insert: "\n" }, selection: { anchor: t.to + 2 } });
    else view.dispatch({ changes: { from: t.to, insert: "\n\n" }, selection: { anchor: t.to + 2 } });
  }
  view.focus();
}

/** Wires a drawn table's cells to the document. */
function makeEditable(dom: HTMLElement, view: EditorView): void {
  const table = () => tableAt(view.state, view.posAtDOM(dom));
  const write = (t: Table) => view.dispatch({ changes: { from: t.from, to: t.to, insert: format(t).text }, userEvent: "input" });
  const inputOf = (e: Event) => (e.target as HTMLElement).closest<HTMLInputElement>(".cm-cell-input");
  const cellOf = (el: HTMLElement) => el.closest<HTMLElement>("[data-row]")!;

  dom.addEventListener("mousedown", (e) => {
    if (e.button !== 0 || inputOf(e)) return;
    e.preventDefault();
    const cell = (e.target as HTMLElement).closest<HTMLElement>("[data-row]");
    if (cell) {
      const { row, col } = position(cell);
      focusCell(dom, row, col, "end");
      return;
    }
    // Beside the table (the widget spans the line): the end of the row
    // level with the click, as clicking past a line's text ends up at its end.
    const rows = [...dom.querySelectorAll("tr")];
    const index = rows.findIndex((tr) => e.clientY < tr.getBoundingClientRect().bottom);
    const row = index < 0 ? rows.length - 1 : index;
    focusCell(dom, row, (drawn.get(dom)?.[row]?.length ?? 1) - 1, "end");
  });
  // Right-click a cell to add or remove rows and columns around it.
  dom.addEventListener("contextmenu", (e) => {
    const cell = (e.target as HTMLElement).closest<HTMLElement>("[data-row]");
    const t = cell && table();
    if (!cell || !t) return;
    const { row, col } = position(cell);
    const ncol = columnCount(t);
    const edit = (change: () => void, focusRow: number, focusCol: number) => () => {
      change();
      write(t);
      focusCell(dom, focusRow, focusCol, "start");
    };
    const addColumn = (at: number) => {
      t.rows.forEach((r, i) => {
        while (r.length < ncol) r.push(i === 1 ? "---" : "");
        r.splice(at, 0, i === 1 ? "---" : "");
      });
      t.aligns.splice(at, 0, "");
    };
    const items = [
      // The header row stays first, so nothing goes above it.
      ...(row > 0 ? [{ label: "Add row above", run: edit(() => t.rows.splice(sourceRow(row), 0, emptyRow(t)), row, col) }] : []),
      { label: "Add row below", run: edit(() => t.rows.splice(sourceRow(row + 1), 0, emptyRow(t)), row + 1, col) },
      { label: "Add column left", run: edit(() => addColumn(col), row, col) },
      { label: "Add column right", run: edit(() => addColumn(col + 1), row, col + 1) },
      ...(row > 0
        ? [{ label: "Delete row", danger: true, run: edit(() => t.rows.splice(sourceRow(row), 1), Math.max(0, Math.min(row, t.rows.length - 3)), col) }]
        : []),
      ...(ncol > 1
        ? [
            {
              label: "Delete column",
              danger: true,
              run: edit(() => {
                for (const r of t.rows) r.splice(col, 1);
                t.aligns.splice(col, 1);
              }, row, Math.min(col, ncol - 2)),
            },
          ]
        : []),
    ];
    items.push({
      label: "Delete table",
      danger: true,
      run: () => {
        // Takes one blank line after it too, so no gap is left behind.
        const doc = view.state.doc;
        const end = doc.sliceString(t.to, t.to + 2) === "\n\n" ? t.to + 2 : t.to;
        const from = end === t.to && t.from > 0 ? t.from - 1 : t.from;
        view.dispatch({ changes: { from, to: end }, selection: { anchor: from }, userEvent: "delete" });
        view.focus();
      },
    });
    openMenu(e, items);
  });
  dom.addEventListener("focusout", (e) => {
    const input = inputOf(e);
    if (input?.isConnected) blurCell(dom, cellOf(input), view);
  });
  dom.addEventListener("input", (e) => {
    const input = inputOf(e);
    const t = table();
    if (!input || !t) return;
    const { row, col } = position(cellOf(input));
    const cells = t.rows[sourceRow(row)];
    while (cells.length <= col) cells.push("");
    cells[col] = input.value;
    write(t);
  });
  dom.addEventListener("keydown", (e) => {
    const input = inputOf(e);
    const t = input && table();
    if (!input || !t) return;
    const { row, col } = position(cellOf(input));
    const rows = drawn.get(dom) ?? [];
    const lastRow = rows.length - 1;
    const ncol = rows[0]?.length ?? 1;
    const mod = MOD === "⌘" ? e.metaKey : e.ctrlKey;
    const collapsed = input.selectionStart === input.selectionEnd;
    const atStart = collapsed && input.selectionStart === 0;
    const atEnd = collapsed && input.selectionEnd === input.value.length;
    /** Adds an empty row below shown row `after` and edits its cell in `focusCol`. */
    const addRow = (after: number, focusCol: number) => {
      t.rows.splice(sourceRow(after + 1), 0, emptyRow(t)); // below the `---` row when after the header
      write(t);
      focusCell(dom, after + 1, focusCol, "start");
    };
    const go = (r: number, c: number, caret: "start" | "end" | "all") => {
      e.preventDefault();
      focusCell(dom, r, c, caret);
    };

    if (e.key === "Tab" && !e.shiftKey) {
      if (col + 1 < ncol) go(row, col + 1, "all");
      else if (row < lastRow) go(row + 1, 0, "all");
      else {
        e.preventDefault();
        addRow(row, 0);
      }
    } else if (e.key === "Tab") {
      if (col > 0) go(row, col - 1, "all");
      else if (row > 0) go(row - 1, ncol - 1, "all");
      else e.preventDefault();
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (row === lastRow && row > 0 && rows[row].every((c) => !c.trim())) {
        // Enter on an empty last row drops it and leaves the table.
        t.rows.pop();
        write(t);
        const after = tableAt(view.state, t.from);
        if (after) leave(view, after, 1);
      } else if (row === lastRow) addRow(row, col);
      else focusCell(dom, row + 1, col, "end");
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (row === 0) leave(view, t, -1);
      else focusCell(dom, row - 1, col, "end");
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      if (row === lastRow) leave(view, t, 1);
      else focusCell(dom, row + 1, col, "end");
    } else if (e.key === "ArrowLeft" && atStart && !e.shiftKey) {
      if (col > 0) go(row, col - 1, "end");
      else if (row > 0) go(row - 1, ncol - 1, "end");
      else {
        e.preventDefault();
        leave(view, t, -1);
      }
    } else if (e.key === "ArrowRight" && atEnd && !e.shiftKey) {
      if (col + 1 < ncol) go(row, col + 1, "start");
      else if (row < lastRow) go(row + 1, 0, "start");
      else {
        e.preventDefault();
        leave(view, t, 1);
      }
    } else if (e.key === "Escape") {
      e.preventDefault();
      leave(view, t, 1);
    } else if (mod && e.key.toLowerCase() === "z") {
      // The editor's undo, not the text box's own.
      e.preventDefault();
      (e.shiftKey ? redo : undo)(view);
    } else if (mod && (e.key === "b" || e.key === "i")) {
      // Bold and italic as markdown, like the editor's own keys.
      e.preventDefault();
      const wrap = e.key === "b" ? "**" : "_";
      const [from, to] = [input.selectionStart ?? 0, input.selectionEnd ?? 0];
      input.setRangeText(`${wrap}${input.value.slice(from, to)}${wrap}`, from, to, "end");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
  });
}

export class TableWidget extends SourceWidget {
  constructor(
    readonly source: string,
    readonly cls = "",
    /** Typed into in place; otherwise a click shows the source (callouts, reading mode). */
    readonly editable = false,
  ) {
    super();
  }

  eq(other: TableWidget): boolean {
    return other.source === this.source && other.cls === this.cls && other.editable === this.editable;
  }

  toDOM(view: EditorView): HTMLElement {
    const dom = document.createElement("div");
    dom.className = `cm-table ${this.cls}`;
    draw(dom, this.source, view, this.editable);
    if (!this.editable) return this.revealOnClick(dom, view);
    dom.classList.add("cm-table-edit");
    makeEditable(dom, view);
    return dom;
  }

  /**
   * After an edit, updates the table in place so the cell being typed in
   * keeps its focus and caret: only changed cells redraw, and the focused
   * one only when its text no longer matches (an undo, say).
   */
  updateDOM(dom: HTMLElement, view: EditorView): boolean {
    if (!this.editable || !dom.classList.contains("cm-table-edit")) return false;
    dom.className = `cm-table cm-table-edit ${this.cls}`;
    const { rows } = shownRows(this.source);
    const old = drawn.get(dom) ?? [];
    const input = editorIn(dom);
    const focused = input?.closest<HTMLElement>("[data-row]") ?? null;
    const ncol = Math.max(1, ...rows.map((r) => r.length));
    if (rows.length !== old.length || ncol !== (old[0]?.length ?? 0)) {
      // Rows or columns came or went: draw it again, keeping the focused cell.
      const at = focused && { row: Number(focused.dataset.row), col: Number(focused.dataset.col) };
      draw(dom, this.source, view, true);
      if (at) focusCell(dom, Math.min(at.row, rows.length - 1), Math.min(at.col, ncol - 1), "end");
    } else {
      const next = rows.map((r) => Array.from({ length: ncol }, (_, c) => r[c] ?? ""));
      drawn.set(dom, next);
      next.forEach((cellsOf, row) =>
        cellsOf.forEach((text, col) => {
          const cell = cellAt(dom, row, col);
          if (!cell) return;
          if (cell === focused) {
            if (input!.value.trim() !== text) {
              input!.value = text;
              focusCell(dom, row, col, "end");
            }
          } else if (old[row][col] !== text) {
            cell.innerHTML = inline(text);
            loadImages(cell, view);
          }
        }),
      );
    }
    view.requestMeasure();
    return true;
  }
}

/** Edits a cell of the drawn table starting at `from`, once it's on screen. */
export function editTable(view: EditorView, from: number, row: "first" | "last", caret: "start" | "all" = "start"): void {
  requestAnimationFrame(() => {
    for (const dom of view.contentDOM.querySelectorAll<HTMLElement>(".cm-table-edit")) {
      if (view.posAtDOM(dom) !== from) continue;
      focusCell(dom, row === "first" ? 0 : (drawn.get(dom)?.length ?? 1) - 1, 0, caret);
    }
  });
}

/**
 * A cursor left at a drawn table's edge, however it got there (arrow keys, a
 * click beside it, an undo, a new table, focus coming back), goes into the table, as in
 * Obsidian, instead of standing beside it as a line the table's full height.
 * From above or its start edge: the first row; otherwise the last.
 */
export const enterTables = EditorView.updateListener.of((update) => {
  // Focus too: clicking a widget can hand focus back with the cursor left at the edge.
  if (!update.selectionSet && !update.docChanged && !update.focusChanged) return;
  const view = update.view;
  const { head, empty } = update.state.selection.main;
  if (!empty || !view.hasFocus) return;
  const t = tableAt(update.state, head);
  if (!t || (head !== t.from && head !== t.to)) return;
  if (!update.transactions.some((tr) => tr.isUserEvent("select.pointer"))) {
    const before = update.startState.selection.main.head;
    editTable(view, t.from, head === t.from || before < t.from ? "first" : "last");
    return;
  }
  // A click: wait for the button to come up, so a drag selecting text past
  // the table isn't cut short; then only if the cursor is still at the edge.
  window.addEventListener(
    "mouseup",
    () => {
      const sel = view.state.selection.main;
      if (sel.empty && sel.head === head) editTable(view, t.from, head === t.from ? "first" : "last");
    },
    { once: true },
  );
});
