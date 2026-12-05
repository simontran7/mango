// Shared pieces for the live preview's widgets.

import { Facet } from "@codemirror/state";
import { EditorView, WidgetType } from "@codemirror/view";
import katex from "katex";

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

/** An attribute's value in an HTML tag (`<img src="…">`), entities left as written. */
export const htmlAttr = (tag: string, name: string) =>
  new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(tag)?.slice(1).find((v) => v !== undefined) ?? "";

/** An `<img width>` as CSS: pixels when bare ("300"), else as written ("50%"). */
export const cssWidth = (width: string) => (/^\d+(\.\d+)?$/.test(width) ? `${width}px` : width);

/** Clicking a rendered widget moves the cursor into it, which reveals its source. */
export abstract class SourceWidget extends WidgetType {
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
