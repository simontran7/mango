// @vitest-environment happy-dom
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { EditorSelection, EditorState } from "@codemirror/state";
import { describe, expect, test } from "vitest";
import { openDetails } from "./details";
import { blockLayer } from "./livePreview";
import { DetailsSyntax } from "./syntax";

const DOC = "# Title\n\nSome **bold** text.\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\nAfter.\n";

function state(doc = DOC) {
  return EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage, extensions: [DetailsSyntax] }), openDetails, blockLayer] });
}

/** The block layer's decorations, as the text each covers. */
function drawn(s: EditorState): string[] {
  const out: string[] = [];
  for (let it = s.field(blockLayer).decorations.iter(); it.value; it.next()) out.push(s.doc.sliceString(it.from, it.to));
  return out;
}

describe("block layer", () => {
  test("draws a table as one block widget and leaves inline marks out", () => {
    expect(drawn(state())).toEqual(["| a | b |\n| - | - |\n| 1 | 2 |"]);
  });

  test("a cursor moving through plain text keeps the layer as it was", () => {
    const s = state();
    const moved = s.update({ selection: EditorSelection.cursor(DOC.indexOf("bold")) }).state;
    expect(moved.field(blockLayer)).toBe(s.field(blockLayer));
  });

  test("a cursor entering a table rebuilds it", () => {
    const s = state();
    const inTable = s.update({ selection: EditorSelection.cursor(DOC.indexOf("| 1") + 2) }).state;
    expect(inTable.field(blockLayer)).not.toBe(s.field(blockLayer));
  });

  test("a closed toggle hides its tags and body", () => {
    const doc = "<details>\n<summary>T</summary>\n\nbody\n\n</details>\nafter";
    expect(drawn(state(doc))).toEqual(["", "<details>\n<summary>", "</summary>", "\nbody\n\n</details>"]);
  });
});
