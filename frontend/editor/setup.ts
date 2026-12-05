// Builds the editor state for one note: markdown with math, live preview,
// formatting keys, "/" commands, and paste/drop/link events.

import { autocompletion, closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { languages } from "@codemirror/language-data";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { EditorState } from "@codemirror/state";
import { drawSelection, EditorView, keymap } from "@codemirror/view";
import { cursorOutOfTags, detailsKeymap, repairToggles, wholeToggleSelection } from "./details";
import { editorEvents } from "./events";
import { findWidget } from "./findWidget";
import { formattingKeymap } from "./formatting";
import { highlight } from "./highlight";
import type { EditorHooks } from "./hooks";
import { livePreview } from "./livePreview";
import { plainPunctuation } from "./plainPunctuation";
import { readingExtension, readingMode } from "./reading";
import { renumberLists } from "./renumber";
import { slashCommands } from "./slashCommands";
import { tableKeymap } from "./tables";
import { DetailsSyntax, EmptyBulletBreaks, MathSyntax, NoSetextHeadings } from "./syntax";
import { enterTables, notePath } from "./widgets";

export type { EditorHooks };

export function createState(doc: string, path: string, hooks: EditorHooks, reading = false): EditorState {
  return EditorState.create({
    doc,
    extensions: [
      notePath.of(path),
      readingMode.of(readingExtension(reading)),
      markdown({ base: markdownLanguage, codeLanguages: languages, extensions: [DetailsSyntax, MathSyntax, NoSetextHeadings, EmptyBulletBreaks] }),
      highlight,
      livePreview,
      enterTables,
      // macOS spellcheck underlines; no autocorrect or auto-capitals in a notes editor.
      EditorView.contentAttributes.of({ spellcheck: "true", autocorrect: "off", autocapitalize: "off" }),
      EditorView.lineWrapping,
      drawSelection(),
      history(),
      // Typing an opener adds its closer; typing the closer steps over it. No
      // single quote (apostrophes) and no * (bullets), which would misfire in prose.
      closeBrackets(),
      EditorState.languageData.of(() => [{ closeBrackets: { brackets: ["(", "[", "{", "`", '"'] } }]),
      renumberLists,
      plainPunctuation,
      highlightSelectionMatches(),
      findWidget(),
      autocompletion({ override: [slashCommands(hooks)], icons: false }),
      detailsKeymap,
      wholeToggleSelection,
      cursorOutOfTags,
      repairToggles,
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
