// Notion-style "/" commands: /toggle, /table and /image.

import { type Completion, type CompletionContext, type CompletionResult, snippet } from "@codemirror/autocomplete";
import type { EditorView } from "@codemirror/view";
import { toggleDetails } from "./details";
import type { EditorHooks } from "./hooks";
import { editTable } from "./widgets";

/** Inserts `<img>` for `src` at `at`, with tab stops on alt and width. */
function insertImage(view: EditorView, src: string, at: number): void {
  const safe = src.replace(/"/g, "&quot;");
  snippet(`<img src="${safe}" alt="\${}" width="\${480}">`)(view, { label: "image" }, at, at);
  view.focus();
}

/** A toggle that renders on GitHub too: the blank lines let its body parse as markdown. */
const TOGGLE = snippet("<details>\n<summary>${Toggle}</summary>\n\n${}\n\n</details>\n");

/**
 * Notion-style `/` commands, offered when `/` starts a line (after any
 * indentation). Picking one replaces the typed `/word`.
 */
export function slashCommands(hooks: EditorHooks) {
  const commands: Completion[] = [
    {
      label: "toggle",
      detail: "Collapsible section",
      apply: (view, completion, from, to) => {
        TOGGLE(view, completion, from - 1, to);
        // A new toggle starts open; its <summary> is the line after <details>.
        const doc = view.state.doc;
        const details = doc.lineAt(from - 1);
        if (details.number < doc.lines) view.dispatch({ effects: toggleDetails.of(doc.line(details.number + 1).from) });
      },
    },
    {
      label: "table",
      detail: "Two-column table",
      apply: (view, _completion, from, to) => {
        // Blank lines around it: a line right above or below a table would join it.
        const doc = view.state.doc;
        const line = doc.lineAt(from - 1);
        const before = line.number > 1 && doc.line(line.number - 1).text.trim() ? "\n" : "";
        const after = line.number < doc.lines && doc.line(line.number + 1).text.trim() ? "\n\n" : "\n";
        const table = "|     |     |\n| --- | --- |\n|     |     |";
        const start = from - 1 + before.length;
        view.dispatch({
          changes: { from: from - 1, to: Math.max(to, line.to), insert: `${before}${table}${after}` },
          selection: { anchor: start + table.length + 1 },
        });
        // Straight into the first header cell.
        editTable(view, start, "first");
      },
    },
    {
      label: "image",
      detail: "Insert an image file",
      apply: (view, _completion, from, to) => {
        view.dispatch({ changes: { from: from - 1, to } });
        const at = from - 1;
        void hooks.importImage().then((src) => {
          if (src) insertImage(view, src, at);
        });
      },
    },
  ];
  return (cx: CompletionContext): CompletionResult | null => {
    const match = cx.matchBefore(/(?:^|\s)\/\w*$/);
    if (!match) return null;
    const line = cx.state.doc.lineAt(cx.pos);
    const slash = cx.pos - (match.text.length - match.text.indexOf("/"));
    if (cx.state.sliceDoc(line.from, slash).trim() !== "") return null;
    return { from: slash + 1, options: commands, validFor: /^\w*$/ };
  };
}
