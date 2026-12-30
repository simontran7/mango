// @vitest-environment happy-dom
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { EditorState } from "@codemirror/state";
import { EditorView, runScopeHandlers } from "@codemirror/view";
import { afterEach, describe, expect, test } from "vitest";
import { Heading, headings } from "./headings";
import { livePreview } from "./livePreview";

let view: EditorView;
afterEach(() => view.destroy());

/** Opens `doc` with the cursor at `anchor` and returns the text drawn. */
function shown(doc: string, anchor: number): string {
  view = new EditorView({
    parent: document.body,
    state: EditorState.create({ doc, selection: { anchor }, extensions: [markdown({ base: markdownLanguage }), headings, livePreview] }),
  });
  return view.contentDOM.querySelector(".cm-line")!.textContent!;
}
const backspace = () => runScopeHandlers(view, new KeyboardEvent("keydown", { key: "Backspace" }), "editor");

describe("a heading's #", () => {
  test("stays hidden with the cursor in the heading's text", () => {
    expect(shown("# Title", 7)).toBe("Title");
  });
  test("stays hidden with the cursor at the start of the text", () => {
    expect(shown("## Title", 3)).toBe("Title");
  });
  test("shows in its own style with the cursor in it", () => {
    expect(shown("## Title", 1)).toBe("## Title");
    expect(view.contentDOM.querySelector(".cm-heading-mark")!.textContent).toBe("##");
  });
  test("shows until its space is typed", () => {
    expect(shown("##", 2)).toBe("##");
  });
  test("goes whole with Backspace at the start of the text", () => {
    shown("## Title", 3);
    expect(backspace()).toBe(true);
    expect(view.state.doc.toString()).toBe("Title");
  });
  test("goes with Backspace in a callout too", () => {
    shown("> [!NOTE]\n> ## Title", 15);
    expect(backspace()).toBe(true);
    expect(view.state.doc.toString()).toBe("> [!NOTE]\n> Title");
  });
  test("Backspace elsewhere is left to the editor", () => {
    shown("## Title", 5);
    expect(backspace()).toBe(false);
  });
});

describe("the level in the margin", () => {
  const label = () => view.contentDOM.querySelector<HTMLElement>(".cm-heading-label");

  test("shows only on the heading with the cursor", () => {
    shown("## Title\n\ntext", 5);
    expect(label()!.dataset.level).toBe("2");
    view.dispatch({ selection: { anchor: 11 } });
    expect(label()).toBe(null);
  });

  test("changes the level, or makes plain text", () => {
    shown("## Title", 5);
    Heading.at(view.state, 0)!.setLevel(view, 4);
    expect(view.state.doc.toString()).toBe("#### Title");
    expect(label()!.dataset.level).toBe("4");
    Heading.at(view.state, 0)!.setLevel(view, 0);
    expect(view.state.doc.toString()).toBe("Title");
  });

  test("a click on it opens a menu that sets the level", () => {
    shown("## Title", 5);
    label()!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, clientX: -5 }));
    const items = [...document.querySelectorAll<HTMLElement>(".context-item")];
    expect(items.map((i) => i.textContent)).toEqual(["Heading 1", "Heading 2", "Heading 3", "Heading 4", "Heading 5", "Heading 6", "Plain text"]);
    items[0].click();
    expect(view.state.doc.toString()).toBe("# Title");
  });
});

describe("the cursor around a heading's hidden #", () => {
  const DOC = "above\n## Title\nbelow";
  const press = (key: string) => runScopeHandlers(view, new KeyboardEvent("keydown", { key }), "editor");
  const head = () => view.state.selection.main.head;

  test("lands at the start of the text, and the # stays hidden", () => {
    shown(DOC, 0);
    for (const anchor of [6, 7, 8]) {
      view.dispatch({ selection: { anchor } });
      expect(head()).toBe(9);
      expect(view.contentDOM.textContent).toBe("aboveTitlebelow");
    }
  });

  test("goes left to the line above, and stays put on the first line", () => {
    shown(DOC, 9);
    expect(press("ArrowLeft")).toBe(true);
    expect(head()).toBe(5);
    view.destroy();
    shown("# Title", 2);
    expect(press("ArrowLeft")).toBe(true);
    expect(head()).toBe(2);
  });

  test("Enter at the start of the text adds a line above", () => {
    shown(DOC, 9);
    expect(press("Enter")).toBe(true);
    expect(view.state.doc.toString()).toBe("above\n\n## Title\nbelow");
    expect(head()).toBe(10);
  });

  test("Enter in an empty heading, or inside the text, is left to the editor", () => {
    shown("## ", 3);
    expect(press("Enter")).toBe(false);
    view.destroy();
    shown("## Title", 5);
    expect(press("Enter")).toBe(false);
  });

  test("selecting the whole line keeps its #, and code isn't a heading", () => {
    shown(DOC, 0);
    view.dispatch({ selection: { anchor: 6, head: 14 } });
    expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe("## Title");
    view.destroy();
    shown("```\n# comment\n```", 0);
    view.dispatch({ selection: { anchor: 4 } });
    expect(head()).toBe(4);
  });

  test("a second # can be typed before the space", () => {
    shown("# Title", 7);
    view.dispatch({ changes: { from: 1, insert: "#" }, selection: { anchor: 2 }, userEvent: "input.type" });
    expect(head()).toBe(2);
  });
});
