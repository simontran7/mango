// A click or drag that starts in the page's margins works as one on the text
// beside it. The margins are outside the editor's text area (see .cm-content in
// editor.css), so on its own it would do nothing.

import { type Extension } from "@codemirror/state";
import { type EditorView, ViewPlugin } from "@codemirror/view";

class MarginClicks {
  constructor(private readonly view: EditorView) {
    view.scrollDOM.addEventListener("mousedown", this.onMouseDown);
  }

  destroy(): void {
    this.view.scrollDOM.removeEventListener("mousedown", this.onMouseDown);
  }

  private readonly onMouseDown = (event: MouseEvent): void => {
    const { scrollDOM, contentDOM } = this.view;
    if (event.target !== scrollDOM || event.button !== 0) return;
    // Not on the scroll bar.
    if (scrollDOM.getBoundingClientRect().left + scrollDOM.clientWidth <= event.clientX) return;
    event.preventDefault();
    contentDOM.dispatchEvent(new MouseEvent("mousedown", event));
  };
}

export const marginClicks: Extension = ViewPlugin.fromClass(MarginClicks);
