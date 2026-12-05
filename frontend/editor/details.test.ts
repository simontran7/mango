import { EditorSelection, EditorState, type TransactionSpec } from "@codemirror/state";
import { describe, expect, test } from "vitest";
import { cursorOutOfTags, detailsBindings, openDetails, repairToggles, toggleDetails, visibleRange, wholeToggleSelection } from "./details";

/**
 * A document written with `|` for the cursor, or `[` and `]` around a
 * selection, and `open` for the toggles to open (by their title text).
 */
function editor(text: string, open: string[] = []) {
  const anchor = text.search(/[|[]/);
  const plain = text.replace(/[|[\]]/g, "");
  const close = text.indexOf("]");
  const head = close < 0 ? anchor : close - 1;
  let state = EditorState.create({
    doc: plain,
    selection: EditorSelection.single(anchor, head),
    extensions: [openDetails, wholeToggleSelection, cursorOutOfTags, repairToggles],
  });
  const effects = open.map((title) => toggleDetails.of(state.doc.lineAt(plain.indexOf(`<summary>${title}`)).from));
  if (effects.length) state = state.update({ effects }).state;
  const view = {
    get state() {
      return state;
    },
    dispatch(spec: TransactionSpec) {
      state = state.update(spec).state;
    },
  };
  return {
    view,
    /** Presses `key`; false when no toggle binding handled it. */
    press(key: string) {
      const run = detailsBindings.find((b) => b.key === key)!.run!;
      return run(view as never);
    },
    /** Runs a transaction as typing or deleting would. */
    apply(spec: TransactionSpec) {
      view.dispatch(spec);
    },
    /** The document, with the cursor or selection marked as in `editor`. */
    get text() {
      const { from, to, empty } = state.selection.main;
      const doc = state.doc.toString();
      return empty ? doc.slice(0, from) + "|" + doc.slice(from) : `${doc.slice(0, from)}[${doc.slice(from, to)}]${doc.slice(to)}`;
    },
  };
}

const toggle = (title: string, body: string) => `<details>\n<summary>${title}</summary>\n${body}\n</details>`;

describe("Enter", () => {
  test("in an open toggle's title starts its body, taking the text after the cursor", () => {
    const e = editor(`<details>\n<summary>Ti|tle</summary>\nbody\n</details>`, ["Title"]);
    expect(e.press("Enter")).toBe(true);
    expect(e.text).toBe(`<details>\n<summary>Ti</summary>\n|tle\nbody\n</details>`);
  });

  test("in a closed toggle's title starts a line after the toggle", () => {
    const e = editor(`<details>\n<summary>Title|</summary>\nbody\n</details>\nafter`);
    expect(e.press("Enter")).toBe(true);
    expect(e.text).toBe(`${toggle("Title", "body")}\n|\nafter`);
  });

  test("on a blank last body line leaves the toggle", () => {
    const e = editor(`<details>\n<summary>T</summary>\n\nX\n|\n\n</details>\nafter`);
    expect(e.press("Enter")).toBe(true);
    expect(e.text).toBe(`<details>\n<summary>T</summary>\n\nX\n\n</details>\n|\nafter`);
  });

  test("on the body's only line leaves the toggle and keeps the line", () => {
    const e = editor(`<details>\n<summary>T</summary>\n|\n</details>`);
    expect(e.press("Enter")).toBe(true);
    expect(e.text).toBe(`<details>\n<summary>T</summary>\n\n</details>\n|`);
  });

  test("on a blank line with text below it is left to the editor", () => {
    expect(editor(`<details>\n<summary>T</summary>\n|\nX\n</details>`).press("Enter")).toBe(false);
  });

  test("outside a toggle is left to the editor", () => {
    expect(editor("plain\n|\n").press("Enter")).toBe(false);
  });

  test("inside the hidden <summary> tag acts as at the title's start", () => {
    const e = editor(`<details>\n<summary|>Title</summary>\nbody\n</details>`, ["Title"]);
    expect(e.press("Enter")).toBe(true);
    expect(e.text).toBe(`<details>\n<summary></summary>\n|Title\nbody\n</details>`);
  });
});

describe("Backspace", () => {
  test("at a title's start turns the toggle into plain lines", () => {
    const e = editor(`before\n<details>\n<summary>|Title</summary>\nbody\n</details>`);
    expect(e.press("Backspace")).toBe(true);
    expect(e.text).toBe("before\n|Title\nbody");
  });

  test("at the start of the line after a toggle joins it onto the body's end", () => {
    const e = editor(`<details>\n<summary>T</summary>\nbody\n</details>\n|more`, ["T"]);
    expect(e.press("Backspace")).toBe(true);
    expect(e.text).toBe(`<details>\n<summary>T</summary>\nbody|more\n</details>`);
  });

  test("at the start of the line after a closed toggle joins it onto the title", () => {
    const e = editor(`<details>\n<summary>T</summary>\nbody\n</details>\n|more`);
    expect(e.press("Backspace")).toBe(true);
    expect(e.text).toBe(`<details>\n<summary>T|more</summary>\nbody\n</details>`);
  });

  test("on a blank line after a toggle deletes it", () => {
    const e = editor(`<details>\n<summary>T</summary>\nbody\n</details>\n|`, ["T"]);
    expect(e.press("Backspace")).toBe(true);
    expect(e.text).toBe(`<details>\n<summary>T</summary>\nbody|\n</details>`);
  });

  test("elsewhere is left to the editor", () => {
    expect(editor(`<details>\n<summary>T</summary>\nbo|dy\n</details>`).press("Backspace")).toBe(false);
  });
});

describe("Delete", () => {
  test("at the end of a toggle's last line does nothing", () => {
    expect(editor(`<details>\n<summary>T</summary>\nbody|\n</details>`).press("Delete")).toBe(true);
  });
});

describe("selection", () => {
  test("over all of a closed toggle's title takes the whole toggle", () => {
    const e = editor("x\n" + toggle("Title", "body") + "\nafter");
    const title = e.view.state.doc.toString().indexOf("Title");
    e.apply({ selection: EditorSelection.range(title, title + 5) });
    expect(e.text).toBe(`x\n<details>\n<summary>[Title]</summary>\nbody\n</details>\nafter`);
    e.apply({ selection: EditorSelection.range(0, title + 5) });
    expect(e.text).toBe(`[x\n${toggle("Title", "body")}\n]after`);
  });

  test("ending on a title's hidden tags stays on its text", () => {
    const e = editor("x\n" + toggle("Title", "body"), ["Title"]);
    const doc = e.view.state.doc.toString();
    e.apply({ selection: EditorSelection.range(0, doc.indexOf("</summary>") + 3) });
    expect(e.text).toBe(`[x\n<details>\n<summary>Title]</summary>\nbody\n</details>`);
  });

  test("formats as the title's text", () => {
    const e = editor(toggle("Title", "body"));
    const doc = e.view.state.doc.toString();
    expect(visibleRange(e.view.state, 0, doc.length)).toEqual({ from: doc.indexOf("Title"), to: doc.indexOf("Title") + 5 });
  });
});

describe("cursor", () => {
  test("never rests inside a toggle's hidden tags", () => {
    const e = editor(`x\n${toggle("Title", "body")}`);
    const doc = e.view.state.doc.toString();
    for (const at of [doc.indexOf("<details>") + 3, doc.indexOf("<summary>"), doc.indexOf("<summary>") + 8]) {
      e.apply({ selection: EditorSelection.cursor(at) });
      expect(e.text).toBe(`x\n<details>\n<summary>|Title</summary>\nbody\n</details>`);
    }
    e.apply({ selection: EditorSelection.cursor(doc.indexOf("<details>")) });
    expect(e.view.state.selection.main.head).toBe(doc.indexOf("<details>"));
  });
});

describe("repair", () => {
  test("deleting from above into a toggle's body drops its leftover tags", () => {
    const e = editor(`before\n${toggle("T", "one\ntwo")}`);
    const doc = e.view.state.doc.toString();
    e.apply({ changes: { from: 3, to: doc.indexOf("two") }, userEvent: "delete" });
    expect(e.view.state.doc.toString()).toBe("beftwo");
  });

  test("deleting from a body past the toggle's end puts </details> back", () => {
    const e = editor(`${toggle("T", "one")}\nafter`, ["T"]);
    const doc = e.view.state.doc.toString();
    e.apply({ changes: { from: doc.indexOf("ne"), to: doc.indexOf("ter") }, userEvent: "delete" });
    expect(e.view.state.doc.toString()).toBe(`<details>\n<summary>T</summary>\noter\n</details>`);
  });
});
