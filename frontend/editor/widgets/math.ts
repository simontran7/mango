// Math rendered with KaTeX: `$inline$` and `$$display$$`.

import type { EditorView } from "@codemirror/view";
import { renderMath, SourceWidget } from "./base";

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
