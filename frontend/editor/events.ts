// Editor events: links open on click; a URL pasted over text makes a link;
// pasted images and files dropped from Finder are saved beside the note.

import { EditorView } from "@codemirror/view";
import { blockPosition } from "./details";
import type { EditorHooks } from "./hooks";

/** Inserts each piece of `markup` on its own line at `at` (so images render as blocks), cursor after. */
function insertBlocks(view: EditorView, at: number, markup: string[]): void {
  const pos = blockPosition(view.state, Math.min(at, view.state.doc.length));
  const before = pos > view.state.doc.lineAt(pos).from ? "\n" : "";
  const insert = `${before}${markup.join("\n")}\n`;
  view.dispatch({ changes: { from: pos, insert }, selection: { anchor: pos + insert.length } });
  view.focus();
}

export const editorEvents = (hooks: EditorHooks) =>
  EditorView.domEventHandlers({
    paste(event, view) {
      const pasted = event.clipboardData?.getData("text/plain").trim() ?? "";
      const sel = view.state.selection.main;
      if (!sel.empty && /^https?:\/\/\S+$/i.test(pasted)) {
        const text = view.state.sliceDoc(sel.from, sel.to);
        if (!text.includes("\n") && !/^https?:\/\//i.test(text)) {
          event.preventDefault();
          const insert = `[${text}](${pasted})`;
          view.dispatch({ changes: { from: sel.from, to: sel.to, insert }, selection: { anchor: sel.from + insert.length } });
          return true;
        }
      }
      const file = [...(event.clipboardData?.files ?? [])].find((f) => f.type.startsWith("image/"));
      if (!file) return false;
      event.preventDefault();
      view.dispatch({ changes: { from: sel.from, to: sel.to }, userEvent: "delete" });
      void hooks.savePasted(file).then((markup) => markup && insertBlocks(view, sel.from, [markup]));
      return true;
    },

    drop(event, view) {
      const files = [...(event.dataTransfer?.files ?? [])];
      if (!files.length) return false;
      event.preventDefault();
      const at = view.posAtCoords({ x: event.clientX, y: event.clientY }) ?? view.state.selection.main.head;
      void (async () => {
        const markup: string[] = [];
        for (const file of files) {
          const piece = await hooks.saveDropped(file);
          if (piece) markup.push(piece);
        }
        if (markup.length) insertBlocks(view, at, markup);
      })();
      return true;
    },

    mousedown(event) {
      const el = (event.target as HTMLElement).closest<HTMLElement>("[data-href]");
      if (!el?.dataset.href || event.button !== 0) return false;
      event.preventDefault();
      hooks.openHref(el.dataset.href);
      return true;
    },
  });
