// What the live preview draws in place of markdown source.

import { syntaxTree } from "@codemirror/language";
import { Facet, StateEffect } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";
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

type Mermaid = typeof import("mermaid").default;
let mermaidLib: Promise<Mermaid> | null = null;
let mermaidId = 0;

/** Loads Mermaid on first use, themed from the app's CSS colors (light or dark). */
function loadMermaid(): Promise<Mermaid> {
  mermaidLib ??= import("mermaid").then(({ default: mermaid }) => {
    const css = getComputedStyle(document.documentElement);
    const v = (name: string) => css.getPropertyValue(name).trim();
    const dark = matchMedia("(prefers-color-scheme: dark)").matches;
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      theme: "base",
      fontFamily: v("--font-ui"),
      themeVariables: {
        darkMode: dark,
        background: v("--bg"),
        primaryColor: v("--accent-soft") || "#eef0e3",
        primaryBorderColor: v("--accent"),
        primaryTextColor: v("--text"),
        lineColor: v("--muted"),
        secondaryColor: v("--bg-pane"),
        tertiaryColor: v("--bg-raised"),
        fontSize: "14px",
      },
    });
    return mermaid;
  });
  return mermaidLib;
}

/** A ```mermaid block drawn as its diagram (flowcharts, sequence, timelines…). */
export class MermaidWidget extends SourceWidget {
  constructor(
    readonly code: string,
    readonly cls = "",
  ) {
    super();
  }

  eq(other: MermaidWidget): boolean {
    return other.code === this.code && other.cls === this.cls;
  }

  get estimatedHeight(): number {
    return 240;
  }

  toDOM(view: EditorView): HTMLElement {
    const dom = document.createElement("div");
    dom.className = `cm-mermaid ${this.cls}`;
    const stage = document.createElement("div");
    stage.className = "cm-mermaid-stage";
    stage.textContent = "Drawing diagram…";
    dom.append(stage);
    void loadMermaid()
      .then((mermaid) => mermaid.render(`mermaid-${++mermaidId}`, this.code))
      .then(({ svg }) => {
        stage.innerHTML = svg;
        addPanZoom(dom, stage, view);
        view.requestMeasure();
      })
      .catch((error: unknown) => {
        stage.innerHTML = `<div class="cm-widget-error">Can't draw this diagram: ${escapeHtml(error instanceof Error ? error.message : String(error))}</div>`;
        view.requestMeasure();
      });
    // A click (not a drag) opens the source, as other widgets do.
    dom.addEventListener("mouseup", (e) => {
      if (e.button !== 0 || dom.dataset.dragged === "1" || (e.target as HTMLElement).closest(".cm-mermaid-controls")) return;
      view.dispatch({ selection: { anchor: view.posAtDOM(dom) } });
      view.focus();
    });
    return dom;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

const ZOOM_ICONS = {
  in: `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M3.5 8h9M8 3.5v9"/></svg>`,
  out: `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M3.5 8h9"/></svg>`,
  reset: `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M2.75 8a5.25 5.25 0 1 0 1.6-3.78"/><path d="M2.5 2.75v2.5H5"/></svg>`,
};

/**
 * Pan and zoom for a diagram, as GitHub and VS Code's Mermaid preview offer:
 * hover for +, − and reset; pinch or ⌘-scroll to zoom toward the pointer;
 * drag to move it around. The view never shrinks below the diagram's size.
 */
function addPanZoom(dom: HTMLElement, stage: HTMLElement, view: EditorView): void {
  let scale = 1;
  let x = 0;
  let y = 0;
  const apply = () => {
    stage.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
    dom.classList.toggle("zoomed", scale !== 1 || x !== 0 || y !== 0);
  };
  /** Zooms by `factor`, keeping the point (cx, cy) in the box under the pointer. */
  const zoom = (factor: number, cx = dom.clientWidth / 2, cy = dom.clientHeight / 2) => {
    const next = Math.min(Math.max(scale * factor, 0.5), 6);
    const k = next / scale;
    x = cx - (cx - x) * k;
    y = cy - (cy - y) * k;
    scale = next;
    apply();
  };
  // Fix the box's height to the diagram's, so zooming happens inside it.
  dom.style.height = `${stage.getBoundingClientRect().height + 2}px`;
  stage.style.transformOrigin = "0 0";

  const controls = document.createElement("div");
  controls.className = "cm-mermaid-controls";
  const button = (icon: string, title: string, run: () => void) => {
    const b = document.createElement("button");
    b.innerHTML = icon;
    b.title = title;
    b.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      run();
    });
    controls.append(b);
  };
  button(ZOOM_ICONS.out, "Zoom out", () => zoom(1 / 1.25));
  button(ZOOM_ICONS.in, "Zoom in", () => zoom(1.25));
  button(ZOOM_ICONS.reset, "Reset", () => {
    scale = 1;
    x = 0;
    y = 0;
    apply();
  });
  dom.append(controls);

  // Pinch (reported as ctrl+wheel) or ⌘+scroll zooms; plain scrolling still scrolls the note.
  dom.addEventListener(
    "wheel",
    (e) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const box = dom.getBoundingClientRect();
      zoom(Math.exp(-e.deltaY * 0.01), e.clientX - box.left, e.clientY - box.top);
    },
    { passive: false },
  );

  dom.addEventListener("mousedown", (e) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest(".cm-mermaid-controls")) return;
    e.preventDefault();
    dom.dataset.dragged = "";
    const start = { mx: e.clientX, my: e.clientY, x, y };
    const move = (m: MouseEvent) => {
      const dx = m.clientX - start.mx;
      const dy = m.clientY - start.my;
      if (Math.abs(dx) + Math.abs(dy) > 3) {
        dom.dataset.dragged = "1";
        dom.classList.add("dragging");
      }
      x = start.x + dx;
      y = start.y + dy;
      apply();
    };
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      dom.classList.remove("dragging");
      // Let this mouseup's click handler see the drag, then forget it.
      window.setTimeout(() => (dom.dataset.dragged = ""), 0);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  });
  view.requestMeasure();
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

/** A picture frame with a slash through it: an image that isn't there. */
const BROKEN_IMAGE = `<svg viewBox="0 0 16 16" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M14.25 10.5V4.75a2 2 0 0 0-2-2H5.5M1.75 4.5v6.75a2 2 0 0 0 2 2h8.5"/><path d="M1.5 1.5l13 13"/><path d="M2 11.5l3.2-3"/><circle cx="10.5" cy="5.75" r=".9"/></svg>`;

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
      // A card: red broken-image icon, what's wrong, and the path the note asks for.
      dom.className = "cm-missing";
      dom.innerHTML = `${BROKEN_IMAGE}<span class="cm-missing-text"><span class="cm-missing-title">Image not found</span><span class="cm-missing-path"></span></span>`;
      dom.querySelector(".cm-missing-path")!.textContent = this.target;
      dom.title = "Click to edit the path";
      view.requestMeasure();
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
    const head = document.createElement("span");
    head.className = "cm-code-head";
    const dom = document.createElement("span");
    dom.className = "cm-code-lang";
    dom.textContent = this.lang;
    const copy = document.createElement("span");
    copy.className = "cm-code-copy";
    copy.innerHTML = COPY_ICON;
    copy.title = "Copy code";
    copy.setAttribute("aria-label", "Copy code");
    copy.addEventListener("mousedown", (e) => {
      // Copying mustn't open the block's source, as a click on the pill does.
      e.preventDefault();
      e.stopPropagation();
      if (e.button !== 0) return;
      const code = codeAt(view, view.posAtDOM(head));
      if (code === null) return;
      // As on the old field-notes site: the icon turns into a checkmark for 2s.
      void navigator.clipboard.writeText(code).then(() => {
        copy.innerHTML = CHECK_ICON;
        window.setTimeout(() => (copy.innerHTML = COPY_ICON), 2000);
      });
    });
    head.append(this.revealOnClick(dom, view), copy);
    return head;
  }
}

// The old field-notes site's icons (Feather's clipboard and check).
const COPY_ICON = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="8" y="2" width="8" height="4" rx="1" ry="1"></rect><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"></path></svg>`;
const CHECK_ICON = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>`;

/** The code inside the fenced block that starts at `pos`, quote markers stripped. */
function codeAt(view: EditorView, pos: number): string | null {
  for (let node: SyntaxNode | null = syntaxTree(view.state).resolveInner(pos, 1); node; node = node.parent) {
    if (node.name !== "FencedCode") continue;
    const text = node.getChild("CodeText");
    if (!text) return "";
    return view.state.sliceDoc(text.from, text.to).replace(/^\s*>\s?/gm, (m) => (node!.parent?.name === "Blockquote" ? "" : m));
  }
  return null;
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
        const get = (name: string) => new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(part)?.slice(1).find((v) => v !== undefined) ?? "";
        const width = get("width");
        const style = /^\d+(\.\d+)?$/.test(width) ? ` style="width:${width}px"` : "";
        return `<img class="cm-cell-image" alt="${escapeHtml(get("alt"))}" data-src="${escapeHtml(get("src"))}"${style}>`;
      }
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
