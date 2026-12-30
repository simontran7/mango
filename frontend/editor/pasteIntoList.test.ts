// @vitest-environment happy-dom
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { describe, expect, test } from "vitest";
import { livePreview } from "./livePreview";
import { pasteIntoList } from "./pasteIntoList";

/** Pastes `text` at the end of `doc`. */
function paste(doc: string, text: string): string {
  const state = EditorState.create({ doc, extensions: [pasteIntoList] });
  return state.update({ changes: { from: doc.length, insert: text }, userEvent: "input.paste" }).state.doc.toString();
}

describe("pasting an item into an item", () => {
  test("keeps one marker", () => {
    expect(paste("- ", "- a\n- b")).toBe("- a\n- b");
    expect(paste("  1. ", "* a")).toBe("  1. a");
  });
  test("keeps one checkbox", () => {
    expect(paste("- ", "- [ ] a")).toBe("- [ ] a");
    expect(paste("- [ ] ", "- [x] a")).toBe("- [ ] a");
  });
  test("leaves other pastes alone", () => {
    expect(paste("- ", "-5 degrees")).toBe("- -5 degrees");
    expect(paste("- text ", "- a")).toBe("- text - a");
    expect(paste("", "- a")).toBe("- a");
  });
});

describe("a link whose text is a URL", () => {
  const open = (doc: string) =>
    new EditorView({ parent: document.body, state: EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage }), livePreview] }) });

  test("may break anywhere, and opens its target", () => {
    const view = open("text\n\n- [https://a.org/x](https://b.org/y) and [name](https://c.org)");
    const links = [...view.contentDOM.querySelectorAll<HTMLElement>(".cm-link[data-href]")];
    expect(links.some((l) => l.dataset.href === "https://b.org/y" && l.classList.contains("cm-url"))).toBe(true);
    const named = links.find((l) => l.dataset.href === "https://c.org")!;
    expect(named.classList.contains("cm-url")).toBe(false);
    view.destroy();
  });
});
