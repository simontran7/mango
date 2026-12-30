// @vitest-environment happy-dom
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { describe, expect, test, vi } from "vitest";
import { openDetails } from "./details";
import { blockLayer, livePreview } from "./livePreview";
import { DetailsSyntax, NoIndentedCode } from "./syntax";

// Image widgets ask the backend where their file is.
vi.mock("@tauri-apps/api/core", () => ({ invoke: async () => "/a.png", convertFileSrc: (path: string) => `asset://localhost${path}` }));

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

test("a nested bullet cut off from its list by an image stays a nested bullet", () => {
  const doc = "- a\n    - b\n\ntext\n\n    - **c**\n        - d\n- e";
  const view = new EditorView({
    parent: document.body,
    state: EditorState.create({ doc, selection: { anchor: doc.length }, extensions: [markdown({ base: markdownLanguage, extensions: [NoIndentedCode] }), livePreview] }),
  });
  const indents = [...view.contentDOM.querySelectorAll<HTMLElement>(".cm-bullet")].map((b) => b.style.paddingLeft);
  expect(indents).toHaveLength(5);
  const [a, b, c, d, e] = indents;
  expect(c).toBe(b);
  expect(c).not.toBe(a);
  expect(d).not.toBe(c);
  expect(e).toBe(a);
  expect(view.contentDOM.querySelector(".cm-strong")!.textContent).toBe("c");
  view.destroy();
});

describe("an image", () => {
  const show = (doc: string) =>
    new EditorView({
      parent: document.body,
      state: EditorState.create({ doc: `${doc}\n\nend`, selection: { anchor: doc.length + 3 }, extensions: [markdown({ base: markdownLanguage }), livePreview] }),
    });

  test.each([
    ["![A cell](a.png)", "A cell"],
    ['<img src="a.png" alt="A cell">', "A cell"],
    ["![a.png](a.png)", undefined],
    ["![](a.png)", undefined],
    ['<img src="a.png" width="300">', undefined],
  ])("on its own line is a centered figure: %s", (doc, caption) => {
    const view = show(doc);
    expect(view.contentDOM.querySelectorAll(".cm-figure")).toHaveLength(1);
    expect(view.contentDOM.querySelectorAll(".cm-image")).toHaveLength(1);
    expect(view.contentDOM.querySelector(".cm-figcaption")?.textContent).toBe(caption);
    view.destroy();
  });

  test("in a line of text stays in the text", () => {
    const view = show("see ![A cell](a.png) here");
    expect(view.contentDOM.querySelector(".cm-figure")).toBe(null);
    expect(view.contentDOM.querySelector(".cm-line .cm-image")).not.toBe(null);
    view.destroy();
  });

  test("resized in a list keeps its indent, and stays a figure", () => {
    const view = show("- a\n\n  ![A cell](a.png)");
    // happy-dom lays nothing out; the resize is limited to the note's width.
    Object.defineProperty(view.contentDOM, "clientWidth", { value: 700 });
    const handle = view.contentDOM.querySelector(".cm-image-handle")!;
    handle.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, clientX: 0 }));
    window.dispatchEvent(new MouseEvent("mousemove", { clientX: 50 }));
    window.dispatchEvent(new MouseEvent("mouseup"));
    expect(view.state.doc.line(3).text).toMatch(/^  <img src="a\.png" alt="A cell" width="\d+">$/);
    expect(view.contentDOM.querySelectorAll(".cm-figure")).toHaveLength(1);
    view.destroy();
  });
});
