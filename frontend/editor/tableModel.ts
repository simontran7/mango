// Markdown tables as data: rows split into cells, and written back aligned.
// Shared by the rendered, editable table (widgets/table.ts) and the keys for
// editing a table's source (tables.ts).

import { syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";

export type Align = "" | "l" | "c" | "r";

export interface Table {
  /** Start of the table's first line and end of its last, in the document. */
  from: number;
  to: number;
  /** Cell text by row; row 1 is the `---` delimiter row. */
  rows: string[][];
  aligns: Align[];
}

/**
 * Splits a table row on every unescaped `|`, as GFM does before it parses
 * code spans: a pipe inside backticks still ends the cell unless escaped.
 */
export function cells(row: string): string[] {
  const text = row.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "");
  const out: string[] = [];
  let cell = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "\\" && text[i + 1] === "|") {
      cell += "|";
      i++;
    } else if (c === "|") {
      out.push(cell.trim());
      cell = "";
    } else {
      cell += c;
    }
  }
  out.push(cell.trim());
  return out;
}

/** The column at `offset` in a row's text: unescaped pipes before it. */
export function columnAt(text: string, offset: number): number {
  let pipes = 0;
  for (let i = 0; i < offset; i++) {
    if (text[i] === "\\") i++;
    else if (text[i] === "|") pipes++;
  }
  return Math.max(0, text.trimStart().startsWith("|") ? pipes - 1 : pipes);
}

/** Escapes every pipe, code spans included, undoing what `cells` unescaped. */
const escapePipes = (cell: string) => cell.replaceAll("|", "\\|");

export const columnCount = (t: Table) => Math.max(1, ...t.rows.map((r) => r.length));

/** A row of empty cells, as wide as the table. */
export const emptyRow = (t: Table) => Array.from({ length: columnCount(t) }, () => "");

function parseAligns(rule: string[]): Align[] {
  return rule.map((spec) => {
    const s = spec.trim();
    return s.startsWith(":") && s.endsWith(":") ? "c" : s.endsWith(":") ? "r" : s.startsWith(":") ? "l" : "";
  });
}

/** A table's rows and alignment from its source lines (no callout `>` prefixes). */
export function parseRows(source: string): { rows: string[][]; aligns: Align[] } {
  const rows = source.split("\n").map(cells);
  return { rows, aligns: parseAligns(rows[1] ?? []) };
}

/** The table at `pos`, parsed; null outside tables and for tables in callouts. */
export function tableAt(state: EditorState, pos: number): Table | null {
  for (const side of [1, -1] as const) {
    let node = syntaxTree(state).resolveInner(pos, side);
    while (node.name !== "Table" && node.parent) node = node.parent;
    if (node.name !== "Table") continue;
    const doc = state.doc;
    const from = doc.lineAt(node.from).from;
    const to = doc.lineAt(node.to).to;
    const source = doc.sliceString(from, to);
    if (/^\s*>/m.test(source)) return null;
    return { from, to, ...parseRows(source) };
  }
  return null;
}

/** The table as aligned text, and where each cell's content starts in it. */
export function format(t: Table): { text: string; cellStart: (row: number, col: number) => number } {
  const ncol = columnCount(t);
  const body = t.rows.map((r, i) => (i === 1 ? [] : Array.from({ length: ncol }, (_, c) => escapePipes(r[c] ?? ""))));
  const width = Array.from({ length: ncol }, (_, c) => Math.max(3, ...body.map((r) => r[c]?.length ?? 0)));
  const rule = (c: number) => {
    const w = width[c];
    switch (t.aligns[c]) {
      case "c": return `:${"-".repeat(w - 2)}:`;
      case "l": return `:${"-".repeat(w - 1)}`;
      case "r": return `${"-".repeat(w - 1)}:`;
      default: return "-".repeat(w);
    }
  };
  const lines = body.map((r, i) =>
    `| ${(i === 1 ? width.map((_, c) => rule(c)) : r.map((cell, c) => cell.padEnd(width[c]))).join(" | ")} |`,
  );
  const lineStart = (row: number) => lines.slice(0, row).reduce((n, l) => n + l.length + 1, 0);
  const cellStart = (row: number, col: number) => lineStart(row) + 2 + width.slice(0, col).reduce((n, w) => n + w + 3, 0);
  return { text: lines.join("\n"), cellStart };
}
