import { EditorSelection, EditorState, type TransactionSpec } from "@codemirror/state";
import { describe, expect, test } from "vitest";
import { atomicTags, blockPosition, detailsBindings, enclosingSummary, openDetails, Toggle, redirectTyping, toggleDetails, toggleFilters, visibleRange } from "./details";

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
    extensions: [openDetails, toggleFilters],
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

  test("at a toggle's start right after another toggle unwraps it", () => {
    const e = editor(`${toggle("A", "a")}\n|${toggle("B", "b")}`);
    expect(e.press("Backspace")).toBe(true);
    expect(e.text).toBe(`${toggle("A", "a")}\n|B\nb`);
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

describe("hidden tags", () => {
  /** The atomic ranges of `doc`'s toggles, as the text each covers. */
  const atoms = (e: ReturnType<typeof editor>) => {
    const state = e.view.state;
    const out: string[] = [];
    for (let it = atomicTags(state, 0, state.doc.length).iter(); it.value; it.next()) out.push(state.doc.sliceString(it.from, it.to));
    return out;
  };

  test("the cursor steps over an open toggle's tags and line breaks", () => {
    expect(atoms(editor(`x\n${toggle("Title", "body")}\nafter`, ["Title"]))).toEqual(["<details>\n<summary>", "</summary>\n", "\n</details>\n"]);
  });

  test("and over a closed toggle's whole body", () => {
    expect(atoms(editor(`${toggle("Title", "body")}\nafter`))).toEqual(["<details>\n<summary>", "</summary>\nbody\n</details>\n"]);
  });
});

describe("deleting part of a toggle", () => {
  const del = (e: ReturnType<typeof editor>, from: string, to: string, userEvent = "delete") => {
    const doc = e.view.state.doc.toString();
    e.apply({ changes: { from: doc.indexOf(from), to: doc.indexOf(to) }, userEvent });
    return e.view.state.doc.toString();
  };

  test("from above into its body keeps its tags", () => {
    expect(del(editor(`before\n${toggle("T", "one\ntwo")}`), "ore", "two")).toBe(`bef\n<details>\n<summary></summary>\ntwo\n</details>`);
  });

  test("from its body past its end keeps </details> on its own line", () => {
    expect(del(editor(`${toggle("T", "one")}\nafter`, ["T"]), "ne", "ter")).toBe(`<details>\n<summary>T</summary>\no\n</details>\nter`);
  });

  test("Delete at the title's end takes nothing", () => {
    const text = toggle("Title", "body");
    expect(del(editor(text, ["Title"]), "</summary>", "body")).toBe(text);
  });

  test("typing over the whole title or a body line still works", () => {
    const e = editor(toggle("Title", "body"), ["Title"]);
    const doc = e.view.state.doc.toString();
    e.apply({ changes: { from: doc.indexOf("Title"), to: doc.indexOf("Title") + 5, insert: "New" }, userEvent: "input" });
    const now = e.view.state.doc.toString();
    e.apply({ changes: { from: now.indexOf("body"), to: now.indexOf("body") + 4, insert: "b" }, userEvent: "input" });
    expect(e.view.state.doc.toString()).toBe(toggle("New", "b"));
  });

  test("over the whole toggle takes it", () => {
    expect(del(editor(`a\n${toggle("T", "one")}\nb`), "<details>", "b")).toBe("a\nb");
  });

  test("undo and the editor's own changes pass untouched", () => {
    expect(del(editor(`${toggle("T", "one")}`), "<summary>", "one", "undo")).toBe("<details>\none\n</details>");
  });
});

describe("typing and pasting at a toggle's start", () => {
  test("typing goes onto the title", () => {
    const e = editor(`x\n|${toggle("Title", "body")}`);
    const at = e.view.state.selection.main.head;
    e.apply(redirectTyping(e.view.state, at, at, "New ")!);
    expect(e.text).toBe(`x\n<details>\n<summary>New |Title</summary>\nbody\n</details>`);
  });

  test("pasted lines go before the toggle", () => {
    const e = editor(`x\n${toggle("T", "b")}`);
    e.apply({ changes: { from: 2, insert: "one\ntwo" }, userEvent: "input.paste" });
    expect(e.view.state.doc.toString()).toBe(`x\none\ntwo\n${toggle("T", "b")}`);
  });

  test("lines pasted at a title's start go before the toggle", () => {
    const e = editor(`x\n${toggle("T", "b")}`);
    e.apply({ changes: { from: e.view.state.doc.toString().indexOf("T<"), insert: "one\ntwo" }, userEvent: "input.paste" });
    expect(e.view.state.doc.toString()).toBe(`x\none\ntwo\n${toggle("T", "b")}`);
  });

  test("lines pasted into an open title split it: the rest starts the body", () => {
    const e = editor(toggle("Title", "b"), ["Title"]);
    const doc = e.view.state.doc.toString();
    e.apply({ changes: { from: doc.indexOf("tle"), insert: "a\nb\nc" }, userEvent: "input.paste" });
    expect(e.text).toBe(`<details>\n<summary>Tia</summary>\nb\nc|tle\nb\n</details>`);
  });

  test("lines pasted into a closed title put the rest after the toggle", () => {
    const e = editor(`${toggle("Title", "b")}\nafter`);
    const doc = e.view.state.doc.toString();
    e.apply({ changes: { from: doc.indexOf("Title") + 5, insert: "!\nnext" }, userEvent: "input.paste" });
    expect(e.text).toBe(`${toggle("Title!", "b")}\nnext|\nafter`);
  });

  test("a typed line break still can't go into a title", () => {
    const e = editor(toggle("Title", "b"));
    const doc = e.view.state.doc.toString();
    e.apply({ changes: { from: doc.indexOf("tle"), insert: "a\nb" }, userEvent: "input.type" });
    expect(e.view.state.doc.toString()).toBe(doc);
  });
});

describe("block markup", () => {
  const at = (doc: string, open: string[], mark: string) => {
    const state = editor(doc, open).view.state;
    return blockPosition(state, doc.indexOf(mark));
  };

  test("from a title goes to the body's start, or after a closed toggle", () => {
    const doc = `${toggle("Title", "b")}\nafter`;
    expect(at(doc, ["Title"], "tle")).toBe(doc.indexOf("b\n"));
    expect(at(doc, [], "tle")).toBe(doc.indexOf("after"));
  });

  test("from a toggle's start goes above it", () => {
    const doc = `x\n${toggle("Title", "b")}`;
    expect(at(doc, [], "Title")).toBe(2);
    expect(at(doc, [], "<details>")).toBe(2);
  });
});

describe("tables", () => {
  test("a toggle inside a table row is not a toggle", () => {
    const doc = "| a | <details><summary>Show</summary>x</details> |\n|---|---|\nafter";
    // Built directly: `editor` would read the table's pipes as cursors.
    const state = EditorState.create({ doc, extensions: [openDetails] });
    expect(Toggle.taggedAt(state, doc.indexOf("Show"))).toBeNull();
    expect(enclosingSummary(state, doc.indexOf("after"))).toBeNull();
  });
});
