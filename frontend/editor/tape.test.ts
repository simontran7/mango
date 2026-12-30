// @vitest-environment happy-dom
import { closeBrackets, insertBracket } from "@codemirror/autocomplete";
import { history, undo } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState, type Extension } from "@codemirror/state";
import { EditorView, runScopeHandlers } from "@codemirror/view";
import { afterEach, describe, expect, test } from "vitest";
import { livePreview } from "./livePreview";
import { readingExtension, readingMode } from "./reading";
import { MathSyntax, TapeSyntax } from "./syntax";
import { coverTape, peeledTape, Tape, tape } from "./tape";

/** Presses the tape shortcut. */
function press(view: EditorView, altKey = false): void {
  const mac = /Mac/.test(navigator.platform);
  runScopeHandlers(view, new KeyboardEvent("keydown", { key: "c", ctrlKey: !mac, metaKey: mac, shiftKey: true, altKey }), "editor");
}

/** The text of each strip in `doc`, marks included. */
function strips(doc: string): string[] {
  const state = EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage, extensions: [MathSyntax, TapeSyntax] })] });
  const out: string[] = [];
  ensureSyntaxTree(state, doc.length, 1000)!.iterate({
    enter: (node) => {
      if (node.name === "Tape") out.push(doc.slice(node.from, node.to));
    },
  });
  return out;
}

describe("tape syntax", () => {
  test("covers text, part of a word, and other markup", () => {
    expect(strips("makes {{ATP}} and mito{{chondria}}")).toEqual(["{{ATP}}", "{{chondria}}"]);
    expect(strips("{{**bold** and $x$}}.")).toEqual(["{{**bold** and $x$}}"]);
  });

  test("allows spaces and braces inside", () => {
    expect(strips("a {{ ATP }} b")).toEqual(["{{ ATP }}"]);
    expect(strips("{{a {b}}} c")).toEqual(["{{a {b}}}"]);
  });

  test("leaves empty pairs, single braces, code, math and == alone", () => {
    expect(strips("{{}} {a} {{b")).toEqual([]);
    expect(strips("`{{a}}` and $x^{{y}}$")).toEqual([]);
    expect(strips("a==b and c==d")).toEqual([]);
  });
});

describe("numbered tape syntax", () => {
  test("takes a number and a hint, as in Anki", () => {
    expect(strips("{{c1::ATP}} and {{c12::ADP::energy}}")).toEqual(["{{c1::ATP}}", "{{c12::ADP::energy}}"]);
    expect(strips("{{c1::a {{c2::b::in}} c::out}}")).toEqual(["{{c1::a {{c2::b::in}} c::out}}", "{{c2::b::in}}"]);
    expect(strips("{{c1::}} {{c1::::hint}}")).toEqual([]);
  });

  test("reads the number and the hint, but none on plain tape", () => {
    const doc = "{{c1::ATP}} {{c2::**ADP**::energy use}} {{std::vector}} {{c1::a {{x::y}} b}}";
    const state = EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage, extensions: [MathSyntax, TapeSyntax] })] });
    ensureSyntaxTree(state, doc.length, 1000);
    expect(Tape.inBlock(state, 0).map(({ number, hint }) => [number, hint])).toEqual([[1, ""], [2, "energy use"], [null, ""], [1, ""], [null, ""]]);
  });
});

describe("tape in the editor", () => {
  let view: EditorView;
  afterEach(() => view.destroy());

  function open(doc: string, reading: boolean, extra: Extension = []) {
    view = new EditorView({
      parent: document.body,
      state: EditorState.create({
        doc,
        extensions: [
          readingMode.of(readingExtension(reading)),
          markdown({ base: markdownLanguage, extensions: [MathSyntax, TapeSyntax] }),
          livePreview,
          tape,
          extra,
        ],
      }),
    });
  }
  const click = (selector: string) =>
    view.contentDOM.querySelector(selector)!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  const count = (selector: string) => view.contentDOM.querySelectorAll(selector).length;

  test("a click peels only that strip, and another covers it", () => {
    open("one {{two}} three {{four}}", true);
    expect(view.contentDOM.textContent).toBe("one two three four");
    expect(count(".cm-tape")).toBe(2);
    click(".cm-tape");
    expect(count(".cm-tape")).toBe(1);
    expect(view.contentDOM.querySelector(".cm-tape-peeled")!.textContent).toBe("two");
    click(".cm-tape-peeled");
    expect(count(".cm-tape")).toBe(2);
  });

  test("a peeled strip of only math covers again when the math is clicked", () => {
    open("energy {{$E=mc^2$}}", true);
    click(".cm-tape");
    expect(count(".cm-tape-peeled .cm-math")).toBe(1);
    click(".cm-tape-peeled .cm-math");
    expect(count(".cm-tape")).toBe(1);
  });

  test("covering all, or changing mode, covers peeled strips", () => {
    open("one {{two}} three {{four}}", true);
    click(".cm-tape");
    click(".cm-tape");
    expect(count(".cm-tape")).toBe(0);
    coverTape(view);
    expect(count(".cm-tape")).toBe(2);
    click(".cm-tape");
    view.dispatch({ effects: readingMode.reconfigure(readingExtension(false)) });
    expect(count(".cm-tape")).toBe(2);
  });

  test("a peeled strip stays peeled when text before it changes", () => {
    open("one {{two}}", true);
    click(".cm-tape");
    view.dispatch({ changes: { from: 0, insert: "zero " } });
    expect([...view.state.field(peeledTape)]).toEqual([9]);
    expect(count(".cm-tape-peeled")).toBe(1);
  });

  test("while editing, a cursor or selection in a strip shows its whole source", () => {
    const doc = "one {{two}} {{c1::three::hint}} four";
    open(doc, false);
    expect(count(".cm-tape")).toBe(2);
    for (const [anchor, head] of [[4, 4], [7, 7], [11, 11], [6, 9]]) {
      view.dispatch({ selection: { anchor, head } });
      expect(view.contentDOM.textContent).toBe("one {{two}} hint four");
    }
    for (const [anchor, head] of [[12, 12], [20, 20], [18, 23], [25, 29]]) {
      view.dispatch({ selection: { anchor, head } });
      expect(view.contentDOM.textContent).toBe("one two {{c1::three::hint}} four");
    }
  });

  test("Mod-Shift-c removes the tape around the cursor or part of its text", () => {
    for (const [anchor, head] of [[7, 7], [6, 8], [11, 11]]) {
      open("one {{two}} three", false);
      view.dispatch({ selection: { anchor, head } });
      press(view);
      expect(view.state.doc.toString()).toBe("one two three");
      view.destroy();
    }
    open("one {{two}} three", false);
    view.dispatch({ selection: { anchor: 12, head: 17 } });
    press(view);
    expect(view.state.doc.toString()).toBe("one {{two}} {{c1::three}}");
  });

  test("strips with the same number peel together, in their own block only", () => {
    open("- {{c1::a}} {{c2::b}}\n    - {{c1::c}} {{d}}\n\ntext {{c1::e}}", true);
    expect(count(".cm-tape")).toBe(5);
    const peeled = () => [...view.contentDOM.querySelectorAll(".cm-tape-peeled")].map((el) => el.textContent);
    click(".cm-tape");
    expect(peeled()).toEqual(["a", "c"]);
    click(".cm-tape");
    expect(peeled()).toEqual(["a", "b", "c"]);
    click(".cm-tape-peeled");
    expect(peeled()).toEqual(["b"]);
  });

  test("a hint shows on the tape until it's peeled", () => {
    open("x {{c1::ATP::energy}}", true);
    expect(view.contentDOM.querySelector(".cm-tape-hint")!.textContent).toBe("energy");
    expect(view.contentDOM.textContent).toBe("x energy");
    click(".cm-tape");
    expect(view.contentDOM.textContent).toBe("x ATP");
  });

  test("Mod-Shift-c tapes with the next number, and with Alt the last one again", () => {
    open("one {{c1::two::hint}} three four\n\nfive std::vector", false);
    const tape = (text: string, again = false) => {
      const anchor = view.state.doc.toString().indexOf(text);
      view.dispatch({ selection: { anchor, head: anchor + text.length } });
      press(view, again);
    };
    tape("three");
    tape("four", true);
    expect(view.state.doc.line(1).text).toBe("one {{c1::two::hint}} {{c2::three}} {{c2::four}}");
    press(view);
    expect(view.state.doc.line(1).text).toBe("one {{c1::two::hint}} {{c2::three}} four");
    tape("five", true);
    tape("std::vector");
    expect(view.state.doc.line(3).text).toBe("{{c1::five}} {{std::vector}}");
  });

  test.each([
    ["    - b", "    - {{c1::b}}"],
    ["    - ", "    - {{c1::}}"],
    ["- [ ] b", "- [ ] {{c1::b}}"],
    ["1. b", "1. {{c1::b}}"],
    ["## b", "## {{c1::b}}"],
  ])("a whole line picked tapes only its text, and again removes it: %j", (line, taped) => {
    open(`- a\n${line}\n- c`, false);
    const pick = () => view.dispatch({ selection: { anchor: 4, head: view.state.doc.line(3).from } });
    pick();
    press(view);
    expect(view.state.doc.toString()).toBe(`- a\n${taped}\n- c`);
    if (!line.endsWith("b")) return; // an empty strip isn't tape yet
    pick();
    press(view);
    expect(view.state.doc.toString()).toBe(`- a\n${line}\n- c`);
  });

  test("quick clicks each peel or cover, and select nothing", () => {
    open("one {{two}} three", true);
    for (let detail = 1; detail <= 5; detail++) {
      const strip = view.contentDOM.querySelector("[data-tape]")!;
      const press = new MouseEvent("mousedown", { bubbles: true, cancelable: true, detail });
      // happy-dom can't take the editor's own handling of a first press.
      if (detail > 1) {
        strip.dispatchEvent(press);
        expect(press.defaultPrevented).toBe(true);
      }
      strip.dispatchEvent(new MouseEvent("click", { bubbles: true, detail }));
      expect(count(".cm-tape-peeled")).toBe(detail % 2);
    }
    expect(view.state.selection.main.empty).toBe(true);
  });

  describe("typing tape", () => {
    /** Types `text` at `anchor`..`head`, pairing brackets as the editor does. */
    function type(doc: string, text: string, anchor: number, head = anchor) {
      open(doc, false, [closeBrackets(), history()]);
      view.dispatch({ selection: { anchor, head } });
      for (const char of text) {
        const { main } = view.state.selection;
        const paired = insertBracket(view.state, char);
        view.dispatch(paired ?? { ...view.state.replaceSelection(char), userEvent: "input.type" });
        if (!paired && !main.empty) throw new Error("replaced the selection");
      }
      return view.state.doc.toString();
    }

    test("fills in the next number, and the cursor goes after it", () => {
      expect(type("a {{c1::b}} ", "{{ATP}} x", 12)).toBe("a {{c1::b}} {{c2::ATP}} x");
      view.destroy();
      expect(type("a ATP b", "{{", 2, 5)).toBe("a {{c1::ATP}} b");
      const { from, to } = view.state.selection.main;
      expect(view.state.sliceDoc(from, to)).toBe("ATP");
    });

    test("fills it in when the tape closes after text that was there", () => {
      expect(type("a {{ATP", "}}", 7)).toBe("a {{c1::ATP}}");
      expect(view.state.selection.main.head).toBe(13);
    });

    test("leaves math, code and text with :: alone", () => {
      expect(type("$x^", "{{", 3)).toBe("$x^{{}}");
      view.destroy();
      expect(type("`a `", "{{", 3)).toBe("`a {{`");
      view.destroy();
      expect(type("{{std::vector", "}}", 13)).toBe("{{std::vector}}");
    });

    test("one undo takes back the brace and the number", () => {
      type("a ", "{{", 2);
      expect(view.state.doc.toString()).toBe("a {{c1::}}");
      undo(view);
      expect(view.state.doc.toString()).not.toContain("c1");
    });
  });
});
