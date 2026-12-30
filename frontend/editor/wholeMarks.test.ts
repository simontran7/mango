import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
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

  const tasks = "- [ ] one\n    - [x] two\n- [ ] three";
  const two = tasks.indexOf("    -");
  const three = tasks.indexOf("- [ ] three");

  test("a checkbox and its text take the hidden - before it too", () => {
    expect(select(tasks, 2, 9)).toBe("- [ ] one");
    expect(select(tasks, tasks.indexOf("[x]"), three - 1)).toBe("    - [x] two");
  });

  test("a checkbox alone goes with its whole prefix", () => {
    expect(select(tasks, 2, 5)).toBe("- [ ] ");
  });

  test("just an item's text stays as picked", () => {
    expect(select(tasks, 6, 9)).toBe("one");
  });

  test("ending just before a checkbox takes none of its line", () => {
    expect(select(tasks, 6, three + 2)).toBe(tasks.slice(0, three));
    expect(select(tasks, 0, tasks.indexOf("[x]"))).toBe(tasks.slice(0, two));
  });

  test("Shift+Right shrinks a selection past the hidden prefix", () => {
    let state = EditorState.create({ doc: tasks, selection: EditorSelection.range(9, 0), extensions: [markdown({ base: markdownLanguage }), wholeMarks] });
    state = state.update({ selection: EditorSelection.range(9, 1), userEvent: "select" }).state;
    expect(state.selection.main.head).toBe(6);
  });
});
