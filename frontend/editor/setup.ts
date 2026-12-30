// Builds the editor state for one note: markdown with math, live preview,
// formatting keys, "/" commands, and paste/drop/link events.

import { autocompletion, closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { indentUnit } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { EditorState } from "@codemirror/state";
import { drawSelection, EditorView, keymap } from "@codemirror/view";
import { toggles } from "./details";
import { blockSelection } from "./blockSelection";
import { edgeClicks } from "./edgeClicks";
import { editorEvents } from "./events";
import { findWidget } from "./findWidget";
import { formattingKeymap } from "./formatting";
import { headings } from "./headings";
import { highlight } from "./highlight";
import { type EditorHooks, editorHooks } from "./hooks";
import { listEnter } from "./listEnter";
import { livePreview } from "./livePreview";
import { marginClicks } from "./marginClicks";
import { pasteIntoList } from "./pasteIntoList";
import { plainPunctuation } from "./plainPunctuation";
import { readingExtension, readingMode } from "./reading";
import { renumberLists } from "./renumber";
import { slashCommands } from "./slashCommands";
import { tableKeymap } from "./tables";
import { DetailsSyntax, EmptyBulletBreaks, IndentedItemBreaks, MathSyntax, NoIndentedCode, NoSetextHeadings, TapeSyntax } from "./syntax";
import { tape } from "./tape";
import { enterTables, notePath } from "./widgets";
import { wholeMarks } from "./wholeMarks";

/** Creates the editor state of the note `doc` at `path` ("" for the untitled one). */
export function createState(doc: string, path: string, hooks: EditorHooks, reading = false): EditorState {
  return EditorState.create({
    doc,
    // Past an opening heading's `# `, which would show with the cursor in it.
    selection: { anchor: /^#{1,6} /.exec(doc)?.[0].length ?? 0 },
    extensions: [
      notePath.of(path),
      editorHooks.of(hooks),
      readingMode.of(readingExtension(reading)),
      markdown({
        base: markdownLanguage,
        codeLanguages: languages,
        extensions: [DetailsSyntax, MathSyntax, NoSetextHeadings, NoIndentedCode, EmptyBulletBreaks, IndentedItemBreaks, TapeSyntax],
      }),
      highlight,
      headings,
      listEnter,
      livePreview,
      tape,
      enterTables,
      // macOS spellcheck underlines; no autocorrect or auto-capitals in a notes editor.
      EditorView.contentAttributes.of({ spellcheck: "true", autocorrect: "off", autocapitalize: "off" }),
      EditorView.lineWrapping,
      // Tab indents by four spaces, as Notion exports nest lists; two wouldn't nest under "1.".
      indentUnit.of("    "),
      drawSelection(),
      blockSelection,
      history(),
      // Typing an opener adds its closer; typing the closer steps over it. No
      // single quote (apostrophes) and no * (bullets), which would misfire in prose.
      closeBrackets(),
      EditorState.languageData.of(() => [{ closeBrackets: { brackets: ["(", "[", "{", "`", '"'] } }]),
      renumberLists,
      pasteIntoList,
      plainPunctuation,
      highlightSelectionMatches(),
      findWidget(),
      autocompletion({ override: [slashCommands(hooks)], icons: false }),
      toggles,
      wholeMarks,
      edgeClicks,
      marginClicks,
      keymap.of(closeBracketsKeymap),
      formattingKeymap,
      tableKeymap,
      keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap, indentWithTab]),
      EditorView.updateListener.of((update) => {
        if (update.docChanged) hooks.onChange();
      }),
      editorEvents(hooks),
    ],
  });
}
