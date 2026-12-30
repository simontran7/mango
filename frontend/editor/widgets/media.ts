// Images and embedded PDFs.

import { EditorView, WidgetType } from "@codemirror/view";
import { api } from "../../api";
import { IMAGE_EXT } from "../../ui/fileIcons";
import { lineIcon } from "../../ui/icons";
import { mountPdf, type PdfHandle } from "../../ui/pdfView";
import { baseName, decodePath } from "../../util";
import { editorHooks } from "../hooks";
import { cssWidth, htmlAttr, notePath, SourceWidget } from "./base";

/** A picture frame with a slash through it: an image that isn't there. */
const BROKEN_IMAGE = lineIcon(`<path d="M14.25 10.5V4.75a2 2 0 0 0-2-2H5.5M1.75 4.5v6.75a2 2 0 0 0 2 2h8.5"/><path d="M1.5 1.5l13 13"/><path d="M2 11.5l3.2-3"/><circle cx="10.5" cy="5.75" r=".9"/>`, 18, 1.3);

export class ImageWidget extends SourceWidget {
  constructor(
    readonly target: string,
    readonly alt: string,
    /** An `<img width>`: pixels when bare ("300"), else any CSS length ("50%"). */
    readonly width = "",
    /** On its own line: a centered figure, captioned with its alt text, like the decks' art slides. */
    readonly figure = false,
  ) {
    super();
  }

  /** Returns the widget for an `<img>` tag. */
  static fromTag(html: string, figure: boolean): ImageWidget {
    return new ImageWidget(htmlAttr(html, "src"), htmlAttr(html, "alt"), htmlAttr(html, "width"), figure);
  }

  /** The figure's caption; a file's name (as Notion exports name images) says nothing, so it's left out. */
  private get caption(): string {
    return this.figure && !IMAGE_EXT.test(this.alt.trim()) ? this.alt : "";
  }

  eq(other: ImageWidget): boolean {
    return (
      other.target === this.target && other.alt === this.alt && other.width === this.width && other.figure === this.figure
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const dom = document.createElement(this.figure ? "div" : "span");
    dom.className = this.figure ? "cm-image cm-figure" : "cm-image";
    const img = document.createElement("img");
    img.alt = this.alt;
    if (this.width) img.style.width = cssWidth(this.width);
    img.onload = () => view.requestMeasure();
    img.onerror = () => {
      // A card: red broken-image icon, what's wrong, and the path the note asks for.
      dom.className = "cm-missing";
      dom.innerHTML = `<span class="cm-missing-card">${BROKEN_IMAGE}<span class="cm-missing-text"><span class="cm-missing-title">Image not found</span><span class="cm-missing-path"></span></span></span>`;
      dom.querySelector(".cm-missing-path")!.textContent = this.target;
      dom.title = "Click to edit the path";
      view.requestMeasure();
    };
    api.assetUrl(this.target, view.state.facet(notePath)).then((url) => {
      if (url) img.src = url;
      else img.onerror?.(new Event("error"));
    });
    // The image sits in a frame that carries the resize handle (bottom-right, on hover).
    const frame = document.createElement("span");
    frame.className = "cm-image-frame";
    const handle = document.createElement("span");
    handle.className = "cm-image-handle";
    handle.title = "Drag to resize";
    frame.append(img, handle);
    dom.append(frame);
    addResize(view, dom, img, handle, this.figure);
    if (this.caption) {
      const caption = document.createElement("div");
      caption.className = "cm-figcaption";
      caption.textContent = this.caption;
      dom.append(caption);
    }
    dom.addEventListener("contextmenu", (e) => {
      view.state.facet(editorHooks).imageMenu(e as MouseEvent, this.target, () => removeWidgetSource(view, dom));
    });
    return this.revealOnClick(dom, view);
  }
}

/** The source range of the image widget whose DOM is `dom`, or null. */
function widgetRange(view: EditorView, dom: HTMLElement): { from: number; to: number } | null {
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
  return range;
}

/** Deletes the source a widget stands for; a whole-line image takes its line break too. */
function removeWidgetSource(view: EditorView, dom: HTMLElement): (() => void) | undefined {
  const range = widgetRange(view, dom);
  if (!range) return undefined;
  const doc = view.state.doc;
  let { from, to } = range;
  const first = doc.lineAt(from);
  const last = doc.lineAt(to);
  if (from === first.from && to === last.to) {
    // Take the line break and one blank line after, so no gap is left.
    if (last.number < doc.lines) to = doc.line(last.number + 1).from;
    if (last.number + 1 < doc.lines && doc.line(last.number + 1).text.trim() === "") to = doc.line(last.number + 2).from;
  }
  const removed = doc.sliceString(from, to);
  view.dispatch({ changes: { from, to } });
  // Put the markup back where it was (clamped, in case the note got shorter).
  return () => view.dispatch({ changes: { from: Math.min(from, view.state.doc.length), insert: removed } });
}

/**
 * Dragging the handle resizes the image live; letting go writes the width
 * into the note. `<img>` gets its `width=` set; `![alt](src)` becomes an
 * `<img>`, since Markdown images can't carry a width.
 */
function addResize(view: EditorView, dom: HTMLElement, img: HTMLImageElement, handle: HTMLElement, centered: boolean): void {
  handle.addEventListener("mousedown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startWidth = img.getBoundingClientRect().width;
    const max = dom.closest(".cm-line, .cm-content")?.clientWidth ?? startWidth * 4;
    // A centered image grows on both sides, so it follows the pointer at twice the pace.
    const pace = centered ? 2 : 1;
    let width = Math.round(startWidth);
    dom.classList.add("resizing");
    const move = (m: MouseEvent) => {
      width = Math.round(Math.min(Math.max(startWidth + (m.clientX - startX) * pace, 40), max));
      img.style.width = `${width}px`;
    };
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      dom.classList.remove("resizing");
      const range = widgetRange(view, dom);
      if (!range || width === Math.round(startWidth)) return;
      view.dispatch({ changes: { ...range, insert: withWidth(view.state.sliceDoc(range.from, range.to), width) } });
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  });
}

/** An image's source with its width set to `width` px. */
function withWidth(source: string, width: number): string {
  if (/^\s*<img\b/i.test(source)) {
    return /\bwidth\s*=\s*("[^"]*"|'[^']*'|\S+)/i.test(source)
      ? source.replace(/\bwidth\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/i, `width="${width}"`)
      : source.replace(/\s*\/?>\s*$/, ` width="${width}">`);
  }
  const md = /^!\[([^\]]*)\]\(([^)\s]+)[^)]*\)$/.exec(source.trim());
  if (!md) return source;
  const attr = (v: string) => v.replace(/"/g, "&quot;");
  // The indentation stays: it can hold the image in a list.
  return `${/^\s*/.exec(source)![0]}<img src="${attr(md[2])}" alt="${attr(md[1])}" width="${width}">`;
}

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
    name.textContent = decodePath(baseName(file));
    const open = document.createElement("button");
    open.className = "text-button";
    open.textContent = "Open";
    open.title = "Open in the full pane";
    open.addEventListener("click", () => view.state.facet(editorHooks).openPdf(file, pdfHandles.get(dom)?.page() ?? page));
    bar.append(name, open);
    const host = document.createElement("div");
    host.className = "cm-pdf-host";
    host.textContent = "Loading PDF…";
    dom.append(bar, host);
    void (async () => {
      try {
        const path = await api.assetPath(file, view.state.facet(notePath));
        if (!path) throw new Error(`no file ${file}`);
        const handle = await mountPdf(host, await api.readFile(path), page);
        if (!dom.isConnected) return handle.destroy();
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
