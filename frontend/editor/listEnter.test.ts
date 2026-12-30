// @vitest-environment happy-dom
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorView, runScopeHandlers } from "@codemirror/view";
import { afterEach, describe, expect, test, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: async () => null, convertFileSrc: (path: string) => path }));

import { NO_HOOKS } from "./hooks";
import { createState } from "./setup";

const TABLE = "| a | b |\n| --- | --- |\n| c | d |\n";

let view: EditorView;
afterEach(() => view.destroy());

/** Opens `doc` with the cursor at its `|>`. */
function open(doc: string): void {
  const anchor = doc.indexOf("|>");
  view = new EditorView({ parent: document.body, state: createState(doc.replace("|>", ""), "n.md", NO_HOOKS) });
  view.dispatch({ selection: { anchor } });
}
/** Presses Enter and returns the text, with `|>` at the cursor. */
function enter(): string {
  runScopeHandlers(view, new KeyboardEvent("keydown", { key: "Enter" }), "editor");
  const { doc, selection } = view.state;
  return `${doc.sliceString(0, selection.main.head)}|>${doc.sliceString(selection.main.head)}`;
}
function count(name: string): number {
  let found = 0;
  ensureSyntaxTree(view.state, view.state.doc.length, 1000)!.iterate({ enter: (n) => void (n.name === name && found++) });
  return found;
}

describe("Enter before an item's text adds an item above", () => {
  test.each([
    ["- |>a\n- b", "- \n- |>a\n- b"],
    ["- a\n    - |>b", "- a\n    - \n    - |>b"],
    ["1. |>a\n2. b", "1. \n2. |>a\n3. b"],
    ["- [x] |>a", "- [ ] \n- [x] |>a"],
    ["> - |>a", "> - \n> - |>a"],
  ])("%j", (doc, after) => {
    open(doc);
    expect(enter()).toBe(after);
  });

  test.each(["- ", "1. "])("right under a table, which keeps its rows: %j", (marker) => {
    open(`${TABLE}${marker}|>a`);
    enter();
    expect(count("TableRow")).toBe(1);
    expect(count("ListItem")).toBe(2);
  });
});

test("Enter elsewhere in an item splits it, and on an empty one ends the list", () => {
  open("- a|>b");
  expect(enter()).toBe("- a\n- |>b");
  view.destroy();
  open("- a\n\n- |>");
  expect(enter()).toBe("- a\n\n|>");
});

test("a marker with no space after it is an item under a table or text", () => {
  open(`${TABLE}-\n- a|>`);
  expect(count("TableRow")).toBe(1);
  expect(count("ListItem")).toBe(2);
  view.destroy();
  open("text\n-\n- a|>");
  expect(count("ListItem")).toBe(2);
});

describe("an indented list right under a table is not part of it", () => {
  test.each(["    - ", "\t- ", "        * ", "    1. "])("%j", (marker) => {
    open(`- x\n${TABLE}${marker}**e:** f\n        - g\n- h|>`);
    expect(count("Table")).toBe(1);
    expect(count("TableRow")).toBe(1);
    expect(count("ListItem")).toBe(4);
  });

  test.each([["-", "-"], ["1.", "2."]])("nor is the next item part of the one before: %j, %j", (one, two) => {
    open(`${TABLE}    ${one} [a](b)\n    ${two} c\n        - d\n    ${two} e|>`);
    expect(count("TableRow")).toBe(1);
    expect(count("ListItem")).toBe(4);
    expect(count("Link")).toBe(1);
  });

  test("Enter in the table's source leaves the list alone", () => {
    const list = "    - a long item, longer than any cell\n        - g";
    open(`${TABLE.replace("c", "c|>")}${list}`);
    expect(enter()).toBe(`| a   | b   |\n| --- | --- |\n| c   | d   |\n| |>    |     |\n${list}`);
  });

  test("an indented row stays a row", () => {
    open(`${TABLE}    | e | f |\n    -5 | g|>`);
    expect(count("TableRow")).toBe(3);
  });
});
