import { markdown } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorSelection, EditorState } from "@codemirror/state";
import { describe, expect, test } from "vitest";
import { wholeMarks } from "./wholeMarks";

/** Selects `from`..`to` in `doc` and returns the text the selection ends up holding. */
function select(doc: string, from: number, to: number): string {
  let state = EditorState.create({ doc, extensions: [markdown(), wholeMarks] });
  ensureSyntaxTree(state, doc.length, 1000);
  state = state.update({ selection: EditorSelection.range(from, to) }).state;
  const { main } = state.selection;
  return state.sliceDoc(main.from, main.to);
}

describe("a selection over hidden marks", () => {
  const doc = "Line one.\n\n**His name is Jesus.**\n";

  test("taking the opening ** takes the closing one too", () => {
    expect(select(doc, 0, doc.indexOf("**\n"))).toBe("Line one.\n\n**His name is Jesus.**");
  });

  test("taking the closing ** takes the opening one too", () => {
    expect(select(doc, doc.indexOf("His"), doc.length)).toBe("**His name is Jesus.**\n");
  });

  test("just the bold text stays as picked", () => {
    expect(select(doc, doc.indexOf("His"), doc.indexOf("**\n"))).toBe("His name is Jesus.");
  });

  test("a link's hidden target comes along with its text", () => {
    const link = "see [the docs](https://x.org) now";
    expect(select(link, 0, link.indexOf("]"))).toBe("see [the docs](https://x.org)");
  });

  test("a selection from a heading's text into the next line takes its ## too", () => {
    const heading = "## The Greatest Man\n\nHe had no servants.";
    expect(select(heading, 3, heading.length)).toBe(heading);
  });

  test("a selection within a heading's line leaves its ## alone", () => {
    const heading = "## The Greatest Man\n";
    expect(select(heading, 3, 6)).toBe("The");
  });
});
