// What the live preview draws in place of markdown source.

import { Facet, StateEffect } from "@codemirror/state";
import { EditorView, WidgetType } from "@codemirror/view";
import katex from "katex";
import { api } from "../api";
import { mountPdf, type PdfHandle } from "../ui/pdfView";
import { CALLOUT_ICONS } from "./icons";
import { enclosingSummary } from "./livePreview";

/** The open note's folder-relative path, for resolving relative images. */
export const notePath = Facet.define<string, string>({ combine: (values) => values[0] ?? "" });

const mathCache = new Map<string, string>();

export function renderMath(tex: string, display: boolean): string {
  const key = `${display ? "D" : "I"}${tex}`;
  let html = mathCache.get(key);
  if (html === undefined) {
    html = katex.renderToString(tex, { displayMode: display, throwOnError: false, output: "html" });
    mathCache.set(key, html);
  }
  return html;
}

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** Clicking a rendered widget moves the cursor into it, which reveals its source. */
abstract class SourceWidget extends WidgetType {
  protected revealOnClick(dom: HTMLElement, view: EditorView): HTMLElement {
    dom.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      view.dispatch({ selection: { anchor: view.posAtDOM(dom) } });
      view.focus();
    });
    return dom;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

export class MathWidget extends SourceWidget {
  constructor(
    readonly tex: string,
    readonly display: boolean,
    /** Box classes when the block sits inside a callout. */
    readonly cls = "",
  ) {
    super();
  }

  eq(other: MathWidget): boolean {
    return other.tex === this.tex && other.display === this.display && other.cls === this.cls;
  }

  toDOM(view: EditorView): HTMLElement {
    const dom = document.createElement(this.display ? "div" : "span");
    dom.className = this.display ? `cm-math-block ${this.cls}` : "cm-math";
    dom.innerHTML = renderMath(this.tex, this.display);
    return this.revealOnClick(dom, view);
  }
}

type TikzResult = { svg: string } | { error: string };
const tikzDone = new Map<string, TikzResult>();
const tikzPending = new Map<string, Promise<TikzResult>>();

function renderTikz(code: string): Promise<TikzResult> {
  let pending = tikzPending.get(code);
  if (!pending) {
    pending = api
      .renderTikz(code)
      .then((svg): TikzResult => ({ svg }), (error): TikzResult => ({ error: String(error) }))
      .then((result) => {
        tikzDone.set(code, result);
        return result;
      });
    tikzPending.set(code, pending);
  }
  return pending;
}

export class TikzWidget extends SourceWidget {
  constructor(
    readonly code: string,
    readonly cls = "",
  ) {
    super();
  }

  eq(other: TikzWidget): boolean {
    return other.code === this.code && other.cls === this.cls;
  }

  toDOM(view: EditorView): HTMLElement {
    const dom = document.createElement("div");
    dom.className = `cm-tikz ${this.cls}`;
    const fill = (result: TikzResult, async: boolean) => {
      if ("svg" in result) {
        dom.innerHTML = result.svg;
      } else {
        dom.classList.add("cm-tikz-error");
        dom.innerHTML = `<div class="cm-widget-error">Can't draw this TikZ block: ${escapeHtml(result.error)}</div><pre>${escapeHtml(this.code)}</pre>`;
      }
      // Only a late fill changes the height CodeMirror already measured.
      if (async) view.requestMeasure();
    };
    const done = tikzDone.get(this.code);
    if (done) {
      fill(done, false);
    } else {
      dom.textContent = "Drawing…";
      renderTikz(this.code).then((result) => fill(result, true));
    }
    return this.revealOnClick(dom, view);
  }
}

/**
 * Right-click on a rendered image. Set by the app: `remove` deletes the
 * image's markdown or `<img>` from the note.
 */
export const imageActions = {
  menu: (_e: MouseEvent, _target: string, _remove: () => void): void => {},
};

export class ImageWidget extends SourceWidget {
  constructor(
    readonly target: string,
    readonly alt: string,
    /** Shown under the image when set (a block figure, like the decks' art slides). */
    readonly caption = "",
    /** An `<img width>`: pixels when bare ("300"), else any CSS length ("50%"). */
    readonly width = "",
  ) {
    super();
  }

  eq(other: ImageWidget): boolean {
    return (
      other.target === this.target && other.alt === this.alt && other.caption === this.caption && other.width === this.width
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const dom = document.createElement(this.caption ? "div" : "span");
    dom.className = this.caption ? "cm-image cm-figure" : "cm-image";
    const img = document.createElement("img");
    img.alt = this.alt;
    if (this.width) img.style.width = /^\d+(\.\d+)?$/.test(this.width) ? `${this.width}px` : this.width;
    img.onload = () => view.requestMeasure();
    img.onerror = () => {
      dom.className = "cm-widget-error";
      dom.textContent = `Missing image: ${this.target}`;
    };
    api.assetUrl(this.target, view.state.facet(notePath)).then((url) => {
      if (url) img.src = url;
      else img.onerror?.(new Event("error"));
    });
    dom.append(img);
    if (this.caption) {
      const caption = document.createElement("div");
      caption.className = "cm-figcaption";
      caption.textContent = this.caption;
      dom.append(caption);
    }
    dom.addEventListener("contextmenu", (e) => {
      imageActions.menu(e as MouseEvent, this.target, () => removeWidgetSource(view, dom));
    });
    return this.revealOnClick(dom, view);
  }
}

/** Deletes the source a widget stands for; a whole-line image takes its line break too. */
function removeWidgetSource(view: EditorView, dom: HTMLElement): void {
  const doc = view.state.doc;
  const pos = view.posAtDOM(dom);
  let range: { from: number; to: number } | null = null;
  for (const deco of view.state.facet(EditorView.decorations)) {
    const set = typeof deco === "function" ? deco(view) : deco;
    set.between(pos, pos, (from, to, d) => {
      if (from === pos && d.spec.widget instanceof ImageWidget) {
        range = { from, to };
        return false;
      }
    });
    if (range) break;
  }
  if (!range) return;
  let { from, to } = range as { from: number; to: number };
  const first = doc.lineAt(from);
  const last = doc.lineAt(to);
  if (from === first.from && to === last.to) {
    // Take the line break and one blank line after, so no gap is left.
    if (last.number < doc.lines) to = doc.line(last.number + 1).from;
    if (last.number + 1 < doc.lines && doc.line(last.number + 1).text.trim() === "") to = doc.line(last.number + 2).from;
  }
  view.dispatch({ changes: { from, to } });
}

/** Set by the app: opens an embedded PDF (`target` as written in the note) in the full pane. */
export const pdfActions = {
  open: (_target: string, _page: number): void => {},
};

const pdfHandles = new WeakMap<HTMLElement, PdfHandle>();

/**
 * `![](file.pdf)` on its own line: a scrollable PDF.js viewer inside the note,
 * as Obsidian embeds PDFs. `#page=3` opens at that page. The viewer takes
 * its own clicks and scrolling; reach the source with the arrow keys.
 */
export class PdfEmbedWidget extends WidgetType {
  constructor(readonly target: string) {
    super();
  }

  eq(other: PdfEmbedWidget): boolean {
    return other.target === this.target;
  }

  get estimatedHeight(): number {
    return 560;
  }

  toDOM(view: EditorView): HTMLElement {
    const [file, hash] = this.target.split("#");
    const page = Number(/page=(\d+)/.exec(hash ?? "")?.[1] ?? 1);
    const dom = document.createElement("div");
    dom.className = "cm-pdf-embed";
    const bar = document.createElement("div");
    bar.className = "cm-pdf-bar";
    const name = document.createElement("span");
    name.textContent = decodeURI(file.slice(file.lastIndexOf("/") + 1));
    const open = document.createElement("button");
    open.className = "text-button";
    open.textContent = "Open";
    open.title = "Open in the full pane";
    open.addEventListener("click", () => pdfActions.open(file, pdfHandles.get(dom)?.page() ?? page));
    bar.append(name, open);
    const host = document.createElement("div");
    host.className = "cm-pdf-host";
    host.textContent = "Loading PDF…";
    dom.append(bar, host);
    void (async () => {
      try {
        const path = await api.assetPath(decodeURI(file), view.state.facet(notePath));
        if (!path) throw new Error(`no file ${file}`);
        const handle = await mountPdf(host, await api.readFile(path), page);
        if (!dom.isConnected && !host.isConnected) return handle.destroy();
        pdfHandles.set(dom, handle);
      } catch (error) {
        dom.className = "cm-widget-error";
        dom.textContent = `Can't show PDF: ${error instanceof Error ? error.message : error}`;
      }
    })();
    return dom;
  }

  destroy(dom: HTMLElement): void {
    pdfHandles.get(dom)?.destroy();
    pdfHandles.delete(dom);
  }

  ignoreEvent(): boolean {
    return true;
  }
}

/** Opens or closes the `<details>` block whose first line starts at this position. */
export const toggleDetails = StateEffect.define<number>();

/**
 * Stands in for `<summary>`: the chevron of a Notion-style toggle. Clicking it
 * opens or closes the block; the title after it is ordinary text.
 */
export class ToggleWidget extends WidgetType {
  constructor(readonly open: boolean) {
    super();
  }

  eq(other: ToggleWidget): boolean {
    return other.open === this.open;
  }

  toDOM(view: EditorView): HTMLElement {
    const dom = document.createElement("span");
    dom.className = `cm-summary-chevron${this.open ? " open" : ""}`;
    dom.innerHTML = `<svg viewBox="0 0 16 16" width="16" height="16"><path fill="currentColor" d="M4.5 2.5l8 5.5-8 5.5z"/></svg>`;
    dom.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const line = view.state.doc.lineAt(view.posAtDOM(dom));
      // Closing with the cursor inside: lift it to the title, or it would land
      // in hidden text and the next move would reopen the toggle.
      const head = view.state.selection.main.head;
      const lift = this.open && head > line.to && enclosingSummary(view.state, head) === line.from;
      view.dispatch({ effects: toggleDetails.of(line.from), ...(lift ? { selection: { anchor: line.to } } : {}) });
    });
    return dom;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

const capitalize = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

/**
 * Replaces `[!kind]` on a callout's first line. GitHub kinds get the alert
 * icon, plus the kind's name when no title follows. Definition-style boxes
 * read "Definition", "Definition (Term)" from the first bold term, or wrap
 * a written title in parentheses (see `.cm-env-name`).
 */
export class CalloutLabelWidget extends SourceWidget {
  constructor(
    readonly kind: string,
    readonly env: boolean,
    readonly hasTitle: boolean,
    readonly term: string,
  ) {
    super();
  }

  eq(other: CalloutLabelWidget): boolean {
    return (
      other.kind === this.kind && other.env === this.env && other.hasTitle === this.hasTitle && other.term === this.term
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const dom = document.createElement("span");
    dom.className = "cm-callout-label";
    if (this.env) {
      dom.textContent = this.term ? `${capitalize(this.kind)} (${this.term})` : capitalize(this.kind);
    } else {
      dom.innerHTML = CALLOUT_ICONS[this.kind] ?? CALLOUT_ICONS.note;
      if (!this.hasTitle) dom.append(capitalize(this.kind));
    }
    return this.revealOnClick(dom, view);
  }
}

/** Replaces a code block's opening fence with its language. */
export class CodeLangWidget extends SourceWidget {
  constructor(readonly lang: string) {
    super();
  }

  eq(other: CodeLangWidget): boolean {
    return other.lang === this.lang;
  }

  toDOM(view: EditorView): HTMLElement {
    const dom = document.createElement("span");
    dom.className = "cm-code-lang";
    dom.textContent = this.lang;
    return this.revealOnClick(dom, view);
  }
}

/** Width of a bullet's prefix (indent + bullet + gap) at nesting `level`, in em. */
export const bulletPrefixEm = (level: number) => (level - 1) * 1.5 + 1;

/**
 * A list bullet as beamer's [circle] item draws it
 * (beamerbaseauxtemplates.sty): the math `$\bullet$` glyph, raised 1.25pt,
 * in the structure color. Nested items use the same glyph, smaller. The
 * widget replaces the whole prefix (indent, `-` and space), so text starts
 * exactly `bulletPrefixEm` in, about where beamer starts it.
 */
export class BulletWidget extends WidgetType {
  constructor(readonly level: number) {
    super();
  }

  eq(other: BulletWidget): boolean {
    return other.level === this.level;
  }

  toDOM(): HTMLElement {
    const dom = document.createElement("span");
    dom.className = "cm-bullet";
    dom.style.width = `${bulletPrefixEm(this.level)}em`;
    dom.style.paddingLeft = `${(this.level - 1) * 1.5}em`;
    const glyph = document.createElement("span");
    glyph.className = this.level > 1 ? "cm-bullet-glyph cm-bullet-nested" : "cm-bullet-glyph";
    glyph.innerHTML = renderMath("\\bullet", false);
    dom.append(glyph);
    return dom;
  }
}

export class HrWidget extends SourceWidget {
  eq(): boolean {
    return true;
  }

  toDOM(view: EditorView): HTMLElement {
    const dom = document.createElement("span");
    dom.className = "cm-hr";
    return this.revealOnClick(dom, view);
  }
}

/** A task's `[ ]`. Clicking toggles it in the source. */
export class CheckboxWidget extends WidgetType {
  constructor(readonly checked: boolean) {
    super();
  }

  eq(other: CheckboxWidget): boolean {
    return other.checked === this.checked;
  }

  toDOM(view: EditorView): HTMLElement {
    const box = document.createElement("input");
    box.type = "checkbox";
    box.className = "cm-task";
    box.checked = this.checked;
    box.addEventListener("mousedown", (e) => e.preventDefault());
    box.addEventListener("click", (e) => {
      e.preventDefault();
      const at = view.posAtDOM(box);
      view.dispatch({ changes: { from: at + 1, to: at + 2, insert: this.checked ? " " : "x" } });
    });
    return box;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

/** Splits a table row on `|`, keeping escaped `\|` and pipes inside code. */
function cells(row: string): string[] {
  const out: string[] = [];
  let cell = "";
  let code = false;
  const text = row.trim().replace(/^\|/, "").replace(/\|$/, "");
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "\\" && text[i + 1] === "|") {
      cell += "|";
      i++;
    } else if (c === "`") {
      code = !code;
      cell += c;
    } else if (c === "|" && !code) {
      out.push(cell.trim());
      cell = "";
    } else {
      cell += c;
    }
  }
  out.push(cell.trim());
  return out;
}

/** Just enough inline markdown for table cells. Images get their URL later (see TableWidget). */
function inline(text: string): string {
  const parts = text.split(/(`[^`]+`|\$[^$\s][^$]*\$)/);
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
      if (part.startsWith("`")) return `<code>${escapeHtml(part.slice(1, -1))}</code>`;
      return renderMath(part.slice(1, -1), false);
    })
    .join("");
}

export class TableWidget extends SourceWidget {
  constructor(
    readonly source: string,
    readonly cls = "",
  ) {
    super();
  }

  eq(other: TableWidget): boolean {
    return other.source === this.source && other.cls === this.cls;
  }

  toDOM(view: EditorView): HTMLElement {
    const rows = this.source.split("\n").map((line) => line.replace(/^\s*>\s?/, ""));
    const align = cells(rows[1] ?? "").map((spec) =>
      spec.startsWith(":") && spec.endsWith(":") ? "center" : spec.endsWith(":") ? "right" : "left",
    );
    const row = (line: string, tag: "th" | "td") =>
      `<tr>${cells(line)
        .map((cell, i) => `<${tag} style="text-align:${align[i] ?? "left"}">${inline(cell)}</${tag}>`)
        .join("")}</tr>`;
    const dom = document.createElement("div");
    dom.className = `cm-table ${this.cls}`;
    dom.innerHTML = `<table><thead>${row(rows[0], "th")}</thead><tbody>${rows
      .slice(2)
      .filter((r) => r.trim())
      .map((r) => row(r, "td"))
      .join("")}</tbody></table>`;
    const from = view.state.facet(notePath);
    for (const img of dom.querySelectorAll<HTMLImageElement>("img[data-src]")) {
      img.onload = () => view.requestMeasure();
      api.assetUrl(img.dataset.src!, from).then((url) => {
        if (url) img.src = url;
      });
    }
    return this.revealOnClick(dom, view);
  }
}
