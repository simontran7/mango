// Builds the editor state for one note: markdown with math, live preview,
// "/" commands, and link clicks.

import { autocompletion, closeBrackets, closeBracketsKeymap, type Completion, type CompletionContext, type CompletionResult, snippet } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { findWidget } from "./findWidget";
import { EditorSelection, EditorState } from "@codemirror/state";
import { drawSelection, EditorView, keymap } from "@codemirror/view";
import { tags as t } from "@lezer/highlight";
import { livePreview, readingExtension, readingMode, toggleDetails } from "./livePreview";
import { plainPunctuation } from "./plainPunctuation";
import { renumberLists } from "./renumber";
import { DetailsSyntax, MathSyntax } from "./syntax";
import { notePath } from "./widgets";

const URL_TEXT = /^(https?:\/\/|www\.)\S+$/i;
const LINK_TEXT = /^\[([^\]]*)\]\(([^)]*)\)$/;

/**
 * Mod-k: makes the selection a link. Text becomes `[text](|)` with the cursor
 * in the parentheses; a selected URL becomes `[|](url)`; nothing selected gives
 * `[|]()`. A selected link is unwrapped back to its text.
 */
function insertLink(view: EditorView): boolean {
  view.dispatch(
    view.state.changeByRange((range) => {
      const text = view.state.sliceDoc(range.from, range.to);
      const link = LINK_TEXT.exec(text);
      if (link) {
        return {
          changes: { from: range.from, to: range.to, insert: link[1] },
          range: EditorSelection.range(range.from, range.from + link[1].length),
        };
      }
      const url = URL_TEXT.test(text.trim());
      const insert = url ? `[](${text.trim()})` : `[${text}]()`;
      const cursor = url || !text ? range.from + 1 : range.from + text.length + 3;
      return { changes: { from: range.from, to: range.to, insert }, range: EditorSelection.cursor(cursor) };
    }),
  );
  return true;
}

export interface EditorHooks {
  onChange(): void;
  openHref(href: string): void;
  /** Picks an image and copies it beside the note; its note-relative path, or null. */
  importImage(): Promise<string | null>;
  /** Saves a pasted or dropped image beside the note; its note-relative path, or null. */
  saveImage(file: File): Promise<string | null>;
  /** Saves a file dropped from Finder beside the note; the markup to insert for it, or null. */
  saveDropped(file: File): Promise<string | null>;
}

const highlight = HighlightStyle.define([
  { tag: t.processingInstruction, color: "var(--muted)" },
  { tag: [t.link, t.url], color: "var(--accent)" },
  { tag: t.monospace, fontFamily: "var(--font-mono)" },
  { tag: t.keyword, color: "var(--hl-keyword)" },
  { tag: [t.string, t.special(t.string), t.regexp], color: "var(--hl-string)" },
  { tag: t.number, color: "var(--hl-number)" },
  { tag: [t.bool, t.atom, t.constant(t.variableName), t.special(t.variableName)], color: "var(--hl-constant)", fontStyle: "italic" },
  { tag: t.comment, color: "var(--hl-comment)", fontStyle: "italic" },
  { tag: [t.meta, t.annotation], color: "var(--hl-meta)" },
  { tag: t.propertyName, color: "var(--hl-constant)" },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: "var(--hl-function)" },
  { tag: [t.typeName, t.className, t.namespace], color: "var(--hl-type)" },
  { tag: [t.operator, t.punctuation], color: "var(--hl-punct)" },
  { tag: t.macroName, color: "var(--hl-keyword)" },
]);

/** Inserts `<img>` for `src` at `at`, with tab stops on alt and width. */
function insertImage(view: EditorView, src: string, at: number): void {
  const safe = src.replace(/"/g, "&quot;");
  snippet(`<img src="${safe}" alt="\${}" width="\${480}">`)(view, { label: "image" }, at, at);
  view.focus();
}

/**
 * Mod-b / Mod-i: wraps the selection in `marker` (`**` bold, `_` italic), or
 * unwraps it when it's already wrapped, inside or just outside the selection.
 * With nothing selected it inserts a pair and puts the cursor between.
 */
function toggleWrap(marker: string) {
  return (view: EditorView): boolean => {
    const m = marker.length;
    view.dispatch(
      view.state.changeByRange((range) => {
        const { from, to } = range;
        const doc = view.state.doc;
        const text = doc.sliceString(from, to);
        const before = doc.sliceString(Math.max(0, from - m), from);
        const after = doc.sliceString(to, Math.min(doc.length, to + m));
        // `**bold**` must not count as wrapped in `*` (and `__` as `_`).
        const single = (outer: string) => !outer.startsWith(marker[0].repeat(2)) || m === 2;
        if (before === marker && after === marker && single(doc.sliceString(Math.max(0, from - m - 1), from))) {
          return {
            changes: [{ from: from - m, to: from }, { from: to, to: to + m }],
            range: EditorSelection.range(from - m, to - m),
          };
        }
        if (text.length >= 2 * m && text.startsWith(marker) && text.endsWith(marker)) {
          return {
            changes: { from, to, insert: text.slice(m, -m) },
            range: EditorSelection.range(from, to - 2 * m),
          };
        }
        return {
          changes: [{ from, insert: marker }, { from: to, insert: marker }],
          range: EditorSelection.range(from + m, to + m),
        };
      }),
    );
    return true;
  };
}

/** A toggle that renders on GitHub too: the blank lines let its body parse as markdown. */
const TOGGLE = snippet("<details>\n<summary>${Toggle}</summary>\n\n${}\n\n</details>\n");

/**
 * Notion-style `/` commands, offered when `/` starts a line (after any
 * indentation). Picking one replaces the typed `/word`.
 */
function slashCommands(hooks: EditorHooks) {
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

export function createState(doc: string, path: string, hooks: EditorHooks, reading = false): EditorState {
  return EditorState.create({
    doc,
    extensions: [
      readingMode.of(readingExtension(reading)),
      // macOS spellcheck underlines; no autocorrect or auto-capitals in a notes editor.
      EditorView.contentAttributes.of({ spellcheck: "true", autocorrect: "off", autocapitalize: "off" }),
      // Typing an opener adds its closer; typing the closer steps over it. No
      // single quote (apostrophes) and no * (bullets), which would misfire in prose.
      closeBrackets(),
      EditorState.languageData.of(() => [{ closeBrackets: { brackets: ["(", "[", "{", "`", '"'] } }]),
      renumberLists,
      plainPunctuation,
      notePath.of(path),
      history(),
      drawSelection(),
      EditorView.lineWrapping,
      markdown({ base: markdownLanguage, codeLanguages: languages, extensions: [DetailsSyntax, MathSyntax] }),
      syntaxHighlighting(highlight),
      highlightSelectionMatches(),
      findWidget(),
      livePreview,
      autocompletion({ override: [slashCommands(hooks)], icons: false }),
      keymap.of([...closeBracketsKeymap, { key: "Mod-k", run: insertLink }, { key: "Mod-b", run: toggleWrap("**") }, { key: "Mod-i", run: toggleWrap("_") }, ...defaultKeymap, ...historyKeymap, ...searchKeymap, indentWithTab]),
      EditorView.updateListener.of((update) => {
        if (update.docChanged) hooks.onChange();
      }),
      EditorView.domEventHandlers({
        // A pasted image (a screenshot, an image copied from a browser or Finder)
        // is saved under images/ beside the note and inserted as <img>.
        paste(event, view) {
          // A URL pasted over selected text makes that text a link to it.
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
          const { from, to } = view.state.selection.main;
          view.dispatch({ changes: { from, to } });
          void hooks.saveImage(file).then((src) => {
            if (!src) return;
            // Image on its own line, cursor below it, so it renders right away.
            const at = Math.min(from, view.state.doc.length);
            const line = view.state.doc.lineAt(at);
            const before = at > line.from ? "\n" : "";
            const tag = `<img src="${src.replace(/"/g, "&quot;")}" alt="" width="480">`;
            const insert = `${before}${tag}\n`;
            view.dispatch({ changes: { from: at, insert }, selection: { anchor: at + insert.length } });
            view.focus();
          });
          return true;
        },
        // Files dropped from Finder: copied beside the note and inserted where
        // they land (images and PDFs show; other files become links).
        drop(event, view) {
          const files = [...(event.dataTransfer?.files ?? [])];
          if (!files.length) return false;
          event.preventDefault();
          const at = view.posAtCoords({ x: event.clientX, y: event.clientY }) ?? view.state.selection.main.head;
          void (async () => {
            const parts: string[] = [];
            for (const file of files) {
              const markup = await hooks.saveDropped(file);
              if (markup) parts.push(markup);
            }
            if (!parts.length) return;
            const pos = Math.min(at, view.state.doc.length);
            const line = view.state.doc.lineAt(pos);
            // Each on its own line, so images and PDFs render as blocks.
            const before = pos > line.from ? "\n" : "";
            const insert = `${before}${parts.join("\n")}\n`;
            view.dispatch({ changes: { from: pos, insert }, selection: { anchor: pos + insert.length } });
            view.focus();
          })();
          return true;
        },
        mousedown(event) {
          const el = (event.target as HTMLElement).closest<HTMLElement>("[data-href]");
          if (!el || event.button !== 0) return false;
          event.preventDefault();
          if (el.dataset.href) hooks.openHref(el.dataset.href);
          return true;
        },
      }),
    ],
  });
}
