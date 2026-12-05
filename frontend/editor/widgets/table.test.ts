// @vitest-environment happy-dom
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, test } from "vitest";
import { livePreview } from "../livePreview";
import { DetailsSyntax } from "../syntax";

const DOC = "Intro\n\n| a  | b |\n| -- | - |\n| 1  | 2 |\n\nEnd";

let view: EditorView | null = null;
afterEach(() => {
  view?.destroy();
  view = null;
});

function open(doc = DOC) {
  const parent = document.createElement("div");
  document.body.append(parent);
  view = new EditorView({
    parent,
    state: EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage, extensions: [DetailsSyntax] }), livePreview] }),
  });
  return view;
}

/** Clicks into a cell and returns its text box. */
function editCell(v: EditorView, row: number, col: number): HTMLInputElement {
  const cell = v.dom.querySelector<HTMLElement>(`[data-row="${row}"][data-col="${col}"]`)!;
  cell.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
  return cell.querySelector<HTMLInputElement>(".cm-cell-input")!;
}

describe("table widget", () => {
  test("draws the table with a cell per source cell", () => {
    const v = open();
    expect([...v.dom.querySelectorAll("td, th")].map((c) => c.textContent)).toEqual(["a", "b", "1", "2"]);
  });

  test("typing stays in the cell until it's left, then changes only that cell", () => {
    const v = open();
    const input = editCell(v, 1, 0);
    input.value = "one";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(v.state.doc.toString()).toBe(DOC);
    input.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    expect(v.state.doc.toString()).toBe("Intro\n\n| a  | b |\n| -- | - |\n| one  | 2 |\n\nEnd");
  });

  test("Tab takes the cell in and moves to the next one", () => {
    const v = open();
    const input = editCell(v, 0, 0);
    input.value = "A";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    expect(v.state.doc.toString()).toBe("Intro\n\n| A  | b |\n| -- | - |\n| 1  | 2 |\n\nEnd");
    expect(v.dom.querySelector(`[data-row="0"][data-col="1"] .cm-cell-input`)).not.toBeNull();
  });
});
