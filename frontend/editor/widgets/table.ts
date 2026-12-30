// Markdown tables, drawn as HTML tables with just enough inline markdown in
// cells. Outside callouts the table stays drawn while you edit it, as in
// Obsidian: each cell is typed into directly and shows its markdown while it
// has focus. A cell's text goes into the document when you leave the cell,
// as one change to that cell alone; the rest of the table keeps its spacing.

import { redo, undo } from "@codemirror/commands";
import type { ChangeSpec } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { api } from "../../api";
import { openMenu } from "../../ui/contextMenu";
import { IS_MAC, unquote } from "../../util";
import { columnCount, deleteRow, editColumn, format, insertRow, parseRows, setCell, type Table, tableAt } from "../tableModel";
import { cssWidth, escapeHtml, htmlAttr, notePath, renderMath, SourceWidget } from "./base";

/** Just enough inline markdown for table cells. Images get their URL later (see loadImages). */
function inline(text: string): string {
  // Code spans may use double backticks to hold a backtick: `` ` ``.
  const parts = text.split(/(``.+?``|`[^`]+`|\$[^$\s][^$]*\$|<img\b[^>]*>|<br\s*\/?>|<\/?(?:details|summary)>)/i);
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
      // A toggle in a cell: <details><summary>Label</summary>…</details>, folded until clicked.
      if (/^<\/?(details|summary)>$/i.test(part)) return part.toLowerCase();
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
  const { rows, aligns } = parseRows(unquote(source));
  return { rows: rows.filter((_, i) => i !== 1), aligns };
}

/** The row in the source (where row 1 is `---`) of shown row `row`. */
const sourceRow = (row: number) => (row === 0 ? 0 : row + 1);

/** The drawn table behind each table widget's element. */
const tables = new WeakMap<HTMLElement, DrawnTable>();

/** Where the caret goes in a cell being edited. */
type Caret = "start" | "end" | "all";

function loadImages(root: HTMLElement, view: EditorView): void {
  const note = view.state.facet(notePath);
  for (const img of root.querySelectorAll<HTMLImageElement>("img[data-src]")) {
    img.onload = () => view.requestMeasure();
    api.assetUrl(img.dataset.src!, note).then((url) => {
      if (url) img.src = url;
    });
  }
}

/**
 * Makes a cell's text box wide enough for its text and the caret. WebKit's
 * `field-sizing` leaves out the caret, so with it at the end the text scrolled
 * a pixel or two and lost its left edge.
 */
function fitInput(input: HTMLInputElement): void {
  input.style.width = "";
  input.style.width = `${input.scrollWidth + 1}px`;
  // It may have scrolled already, before it grew.
  if (input.scrollWidth <= input.clientWidth) input.scrollLeft = 0;
}

const position = (cell: HTMLElement) => ({ row: Number(cell.dataset.row), col: Number(cell.dataset.col) });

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

/** A table drawn as HTML in the editor, and, when editable, typed into cell by cell. */
class DrawnTable {
  /** The markdown of each shown cell, to redraw only the cells that change. */
  private cells: string[][] = [];

  constructor(
    readonly dom: HTMLElement,
    private readonly view: EditorView,
    private readonly editable: boolean,
  ) {
    tables.set(dom, this);
    if (editable) this.listen();
  }

  /** Returns the table under a widget element, if it is one. */
  static of(dom: HTMLElement): DrawnTable | undefined {
    return tables.get(dom);
  }

  get rowCount(): number {
    return this.cells.length;
  }

  /** Draws the table from its markdown `source`. */
  draw(source: string): void {
    const { rows, aligns } = shownRows(source);
    const ncol = Math.max(1, ...rows.map((r) => r.length));
    const row = (cellsOf: string[], r: number) => {
      const tag = r === 0 ? "th" : "td";
      return `<tr>${Array.from({ length: ncol }, (_, c) => {
        const attrs = this.editable ? ` data-row="${r}" data-col="${c}"` : "";
        return `<${tag} style="text-align:${ALIGN[aligns[c] ?? ""]}"${attrs}>${inline(cellsOf[c] ?? "")}</${tag}>`;
      }).join("")}</tr>`;
    };
    this.dom.innerHTML = `<table><thead>${row(rows[0] ?? [], 0)}</thead><tbody>${rows
      .slice(1)
      .map((r, i) => row(r, i + 1))
      .join("")}</tbody></table>`;
    this.cells = rows.map((r) => Array.from({ length: ncol }, (_, c) => r[c] ?? ""));
    loadImages(this.dom, this.view);
  }

  /**
   * After an edit, updates the table in place so the cell being typed in
   * keeps its focus and caret: only changed cells redraw, and the focused
   * one only when its text no longer matches (an undo, say).
   */
  update(source: string): void {
    const { rows } = shownRows(source);
    const old = this.cells;
    const input = this.dom.querySelector<HTMLInputElement>(".cm-cell-input");
    const focused = input?.closest<HTMLElement>("[data-row]") ?? null;
    const ncol = Math.max(1, ...rows.map((r) => r.length));
    if (rows.length !== old.length || ncol !== (old[0]?.length ?? 0)) {
      // Rows or columns came or went: draw it again, keeping the focused cell.
      const at = focused && position(focused);
      this.draw(source);
      if (at) this.focusCell(Math.min(at.row, rows.length - 1), Math.min(at.col, ncol - 1), "end");
    } else {
      this.cells = rows.map((r) => Array.from({ length: ncol }, (_, c) => r[c] ?? ""));
      this.cells.forEach((cellsOf, row) =>
        cellsOf.forEach((text, col) => {
          const cell = this.cellAt(row, col);
          if (!cell) return;
          if (cell === focused) {
            // Typing not yet committed stays, unless the cell's source itself changed (an undo, say).
            if (old[row][col] !== text) {
              input!.value = text;
              this.focusCell(row, col, "end");
            }
          } else if (old[row][col] !== text) {
            cell.innerHTML = inline(text);
            loadImages(cell, this.view);
          }
        }),
      );
    }
    this.view.requestMeasure();
  }

  /**
   * Edits a cell: its markdown goes in a text box with the caret at its start
   * or end, or all selected. A real <input>, because WebKit won't focus an
   * editable element nested inside the editor's own editable area.
   */
  focusCell(row: number, col: number, caret: Caret): void {
    const cell = this.cellAt(row, col);
    if (!cell) return;
    let input = cell.querySelector<HTMLInputElement>(".cm-cell-input");
    if (!input) {
      input = document.createElement("input");
      input.className = "cm-cell-input";
      input.spellcheck = true;
      input.value = this.cells[row]?.[col] ?? "";
      cell.classList.add("cm-cell-editing");
      cell.replaceChildren(input);
    }
    fitInput(input);
    input.focus();
    const end = input.value.length;
    if (caret === "all") input.setSelectionRange(0, end);
    else input.setSelectionRange(caret === "start" ? 0 : end, caret === "start" ? 0 : end);
  }

  private cellAt(row: number, col: number): HTMLElement | null {
    return this.dom.querySelector<HTMLElement>(`[data-row="${row}"][data-col="${col}"]`);
  }

  /** Ends editing a cell: it shows its rendered markdown again. */
  private blurCell(cell: HTMLElement): void {
    const { row, col } = position(cell);
    cell.classList.remove("cm-cell-editing");
    cell.innerHTML = inline(this.cells[row]?.[col] ?? "");
    loadImages(cell, this.view);
    // Its height may change; the editor draws its cursor and selection from heights.
    this.view.requestMeasure();
  }

  /** Returns the table's source as it is in the document now. */
  private table(): Table | null {
    return tableAt(this.view.state, this.view.posAtDOM(this.dom));
  }

  private edit(changes: ChangeSpec): void {
    this.view.dispatch({ changes, userEvent: "input" });
  }

  /** Puts the text typed into a cell's box into the document, if it changed. */
  commit(input: HTMLInputElement): void {
    const cell = input.closest<HTMLElement>("[data-row]");
    const t = this.table();
    if (!cell || !t) return;
    const { row, col } = position(cell);
    if (input.value === (this.cells[row]?.[col] ?? "")) return;
    this.cells[row][col] = input.value;
    this.edit(setCell(this.view.state, t, sourceRow(row), col, input.value));
  }

  private listen(): void {
    const inputOf = (e: Event) => (e.target as HTMLElement).closest<HTMLInputElement>(".cm-cell-input");
    this.dom.addEventListener("input", (e) => {
      const input = inputOf(e);
      if (input) fitInput(input);
    });
    const cellOf = (el: HTMLElement) => el.closest<HTMLElement>("[data-row]")!;
    // A toggle's label in a cell opens or closes it, without editing the cell.
    const summaryOf = (e: Event) => (e.target as HTMLElement).closest("summary");
    this.dom.addEventListener("click", (e) => {
      const summary = summaryOf(e);
      if (!summary) return;
      e.preventDefault();
      const details = summary.parentElement as HTMLDetailsElement;
      details.open = !details.open;
      this.view.requestMeasure();
    });
    this.dom.addEventListener("mousedown", (e) => {
      if (summaryOf(e)) return e.preventDefault();
      if (e.button !== 0 || inputOf(e)) return;
      e.preventDefault();
      this.onMouseDown(e);
      // Text selected before would stay shaded. After the cell has focus, or enterTables would pick a cell itself.
      const { main } = this.view.state.selection;
      if (!main.empty) this.view.dispatch({ selection: { anchor: main.head } });
    });
    this.dom.addEventListener("contextmenu", (e) => {
      const cell = (e.target as HTMLElement).closest<HTMLElement>("[data-row]");
      const t = cell && this.table();
      if (cell && t) this.showMenu(e, t, position(cell));
    });
    this.dom.addEventListener("focusout", (e) => {
      const input = inputOf(e);
      if (!input?.isConnected) return;
      this.commit(input);
      this.blurCell(cellOf(input));
    });
    this.dom.addEventListener("keydown", (e) => {
      const input = inputOf(e);
      if (!input) return;
      // Keys that leave the cell, or change the table, take its text in first.
      const collapsed = input.selectionStart === input.selectionEnd;
      const leaving =
        ["Tab", "Enter", "Escape", "ArrowUp", "ArrowDown"].includes(e.key) ||
        (collapsed && e.key === "ArrowLeft" && input.selectionStart === 0) ||
        (collapsed && e.key === "ArrowRight" && input.selectionEnd === input.value.length);
      if (leaving) this.commit(input);
      const t = this.table();
      if (t) this.onKey(e, input, t, position(cellOf(input)));
    });
  }

  /**
   * Edits the clicked cell. Beside the table (the widget spans the line): the
   * end of the row level with the click, as clicking past a line's text ends up at its end.
   */
  private onMouseDown(e: MouseEvent): void {
    const cell = (e.target as HTMLElement).closest<HTMLElement>("[data-row]");
    if (cell) {
      const { row, col } = position(cell);
      return this.focusCell(row, col, "end");
    }
    const rows = [...this.dom.querySelectorAll("tr")];
    const index = rows.findIndex((tr) => e.clientY < tr.getBoundingClientRect().bottom);
    const row = index < 0 ? rows.length - 1 : index;
    this.focusCell(row, (this.cells[row]?.length ?? 1) - 1, "end");
  }

  /** A right-click menu to add or remove rows and columns around a cell, or the table. */
  private showMenu(e: MouseEvent, t: Table, { row, col }: { row: number; col: number }): void {
    const ncol = columnCount(t);
    const edit = (changes: () => ChangeSpec, focusRow: number, focusCol: number) => () => {
      this.edit(changes());
      this.focusCell(focusRow, focusCol, "start");
    };
    const state = this.view.state;
    /** Adds or deletes a column line by line, or rewrites the table when its rows aren't wrapped in pipes. */
    const column = (at: number, kind: "insert" | "delete") => () => {
      const lines = editColumn(state, t, at, kind);
      if (lines) return lines;
      for (const [i, r] of t.rows.entries()) {
        while (r.length < ncol) r.push(i === 1 ? "---" : "");
        if (kind === "insert") r.splice(at, 0, i === 1 ? "---" : "");
        else r.splice(at, 1);
      }
      if (kind === "insert") t.aligns.splice(at, 0, "");
      else t.aligns.splice(at, 1);
      return { from: t.from, to: t.to, insert: format(t).text };
    };
    const items = [
      // The header row stays first, so nothing goes above it.
      ...(row > 0 ? [{ label: "Add row above", run: edit(() => insertRow(state, t, sourceRow(row) - 1 === 1 ? 1 : sourceRow(row) - 1), row, col) }] : []),
      { label: "Add row below", run: edit(() => insertRow(state, t, row === 0 ? 1 : sourceRow(row)), row + 1, col) },
      { label: "Add column left", run: edit(column(col, "insert"), row, col) },
      { label: "Add column right", run: edit(column(col + 1, "insert"), row, col + 1) },
      ...(row > 0
        ? [{ label: "Delete row", danger: true, run: edit(() => deleteRow(state, t, sourceRow(row)), Math.max(0, Math.min(row, t.rows.length - 3)), col) }]
        : []),
      ...(ncol > 1 ? [{ label: "Delete column", danger: true, run: edit(column(col, "delete"), row, Math.min(col, ncol - 2)) }] : []),
      { label: "Delete table", danger: true, run: () => this.deleteTable(t) },
    ];
    openMenu(e, items);
  }

  /** Deletes the table, with one blank line after it too, so no gap is left behind. */
  private deleteTable(t: Table): void {
    const doc = this.view.state.doc;
    const end = doc.sliceString(t.to, t.to + 2) === "\n\n" ? t.to + 2 : t.to;
    const from = end === t.to && t.from > 0 ? t.from - 1 : t.from;
    this.view.dispatch({ changes: { from, to: end }, selection: { anchor: from }, userEvent: "delete" });
    this.view.focus();
  }

  /** Keys in a cell: moving between cells, rows and out of the table, undo, bold and italic. */
  private onKey(e: KeyboardEvent, input: HTMLInputElement, t: Table, { row, col }: { row: number; col: number }): void {
    const view = this.view;
    const lastRow = this.cells.length - 1;
    const ncol = this.cells[0]?.length ?? 1;
    const mod = IS_MAC ? e.metaKey : e.ctrlKey;
    const collapsed = input.selectionStart === input.selectionEnd;
    const atStart = collapsed && input.selectionStart === 0;
    const atEnd = collapsed && input.selectionEnd === input.value.length;
    /** Adds an empty row below shown row `after` and edits its cell in `focusCol`. */
    const addRow = (after: number, focusCol: number) => {
      this.edit(insertRow(view.state, t, after === 0 ? 1 : sourceRow(after))); // below the `---` row when after the header
      this.focusCell(after + 1, focusCol, "start");
    };
    const go = (r: number, c: number, caret: Caret) => {
      e.preventDefault();
      this.focusCell(r, c, caret);
    };
    const stop = (then: () => void) => {
      e.preventDefault();
      then();
    };

    if (e.key === "Tab" && !e.shiftKey) {
      if (col + 1 < ncol) go(row, col + 1, "all");
      else if (row < lastRow) go(row + 1, 0, "all");
      else stop(() => addRow(row, 0));
    } else if (e.key === "Tab") {
      if (col > 0) go(row, col - 1, "all");
      else if (row > 0) go(row - 1, ncol - 1, "all");
      else e.preventDefault();
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (row === lastRow && row > 0 && this.cells[row].every((c) => !c.trim())) {
        // Enter on an empty last row drops it and leaves the table.
        this.edit(deleteRow(view.state, t, sourceRow(row)));
        const after = tableAt(view.state, t.from);
        if (after) leave(view, after, 1);
      } else if (row === lastRow) addRow(row, col);
      else this.focusCell(row + 1, col, "end");
    } else if (e.key === "ArrowUp") {
      if (row === 0) stop(() => leave(view, t, -1));
      else go(row - 1, col, "end");
    } else if (e.key === "ArrowDown") {
      if (row === lastRow) stop(() => leave(view, t, 1));
      else go(row + 1, col, "end");
    } else if (e.key === "ArrowLeft" && atStart && !e.shiftKey) {
      if (col > 0) go(row, col - 1, "end");
      else if (row > 0) go(row - 1, ncol - 1, "end");
      else stop(() => leave(view, t, -1));
    } else if (e.key === "ArrowRight" && atEnd && !e.shiftKey) {
      if (col + 1 < ncol) go(row, col + 1, "start");
      else if (row < lastRow) go(row + 1, 0, "start");
      else stop(() => leave(view, t, 1));
    } else if (e.key === "Escape") {
      stop(() => leave(view, t, 1));
    } else if (mod && e.key.toLowerCase() === "z") {
      // Typing not yet in the document is dropped first; then the editor's undo, not the text box's own.
      const committed = this.cells[row]?.[col] ?? "";
      if (!e.shiftKey && input.value !== committed) {
        stop(() => {
          input.value = committed;
          fitInput(input);
        });
      } else stop(() => (e.shiftKey ? redo : undo)(view));
    } else if (mod && (e.key === "b" || e.key === "i")) {
      // Bold and italic as markdown, like the editor's own keys.
      e.preventDefault();
      const wrap = e.key === "b" ? "**" : "_";
      const [from, to] = [input.selectionStart ?? 0, input.selectionEnd ?? 0];
      input.setRangeText(`${wrap}${input.value.slice(from, to)}${wrap}`, from, to, "end");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
  }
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

  /** About a row's height per line, so the editor can lay out the table before it's drawn. */
  get estimatedHeight(): number {
    return 8 + 32 * (this.source.split("\n").length - 1);
  }

  toDOM(view: EditorView): HTMLElement {
    const dom = document.createElement("div");
    dom.className = `cm-table ${this.cls}`;
    new DrawnTable(dom, view, this.editable).draw(this.source);
    if (!this.editable) return this.revealOnClick(dom, view);
    dom.classList.add("cm-table-edit");
    return dom;
  }

  /** Updates an editable table in place, so the cell being typed in keeps its focus and caret. */
  updateDOM(dom: HTMLElement): boolean {
    const table = DrawnTable.of(dom);
    if (!this.editable || !table || !dom.classList.contains("cm-table-edit")) return false;
    dom.className = `cm-table cm-table-edit ${this.cls}`;
    table.update(this.source);
    return true;
  }
}

/** Edits a cell of the drawn table starting at `from`, once it's on screen. */
export function editTable(view: EditorView, from: number, row: "first" | "last", caret: "start" | "all" = "start"): void {
  requestAnimationFrame(() => {
    for (const dom of view.contentDOM.querySelectorAll<HTMLElement>(".cm-table-edit")) {
      const table = DrawnTable.of(dom);
      if (!table || view.posAtDOM(dom) !== from) continue;
      table.focusCell(row === "first" ? 0 : table.rowCount - 1, 0, caret);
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

/** Puts what's typed into a table cell of `view` into the document, so a save includes it. */
export function commitTableEdits(view: EditorView): void {
  const input = view.dom.querySelector<HTMLInputElement>(".cm-cell-input");
  const dom = input?.closest<HTMLElement>(".cm-table");
  if (input && dom) DrawnTable.of(dom)?.commit(input);
}
