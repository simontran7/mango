import { EditorSelection, EditorState, type TransactionSpec } from "@codemirror/state";
import fc from "fast-check";
import { expect, test } from "vitest";
import { atomicTags, detailsBindings, openDetails, redirectTyping, toggleDetails, toggleFilters } from "./details";

const START = "intro\n<details>\n<summary>One</summary>\n\nbody\n\n<details>\n<summary>Two</summary>\n\ninner\n\n</details>\n\n</details>\nend";

type Op =
  | { kind: "key"; key: "Enter" | "Backspace" | "Delete"; at: number }
  | { kind: "type"; at: number; text: string }
  | { kind: "paste"; at: number; text: string }
  | { kind: "delete"; at: number; length: number }
  | { kind: "toggle"; at: number };

const op: fc.Arbitrary<Op> = fc.oneof(
  fc.record({ kind: fc.constant("key" as const), key: fc.constantFrom("Enter" as const, "Backspace" as const, "Delete" as const), at: fc.nat() }),
  fc.record({ kind: fc.constant("type" as const), at: fc.nat(), text: fc.constantFrom("x", "word", "- ", "**") }),
  fc.record({ kind: fc.constant("paste" as const), at: fc.nat(), text: fc.constantFrom("a\nb", "\n", "\n<details>\n<summary>P</summary>\n\nx\n\n</details>\n") }),
  fc.record({ kind: fc.constant("delete" as const), at: fc.nat(), length: fc.integer({ min: 1, max: 40 }) }),
  fc.record({ kind: fc.constant("toggle" as const), at: fc.nat() }),
);

/** Moves `pos` out of hidden tags, as the editor's atomic ranges do for the cursor. */
function reachable(state: EditorState, pos: number): number {
  for (let it = atomicTags(state, 0, state.doc.length).iter(); it.value; it.next()) {
    if (it.from < pos && pos < it.to) return it.from;
  }
  return pos;
}

const balanced = (doc: string) => (doc.match(/^\s*<details\b/gim) ?? []).length === (doc.match(/^\s*<\/details>/gim) ?? []).length;

/** Plays `ops` from START; returns the documents after each, and whether toggles stayed balanced. */
function play(ops: Op[]): { ok: boolean; trace: string[] } {
  let state = EditorState.create({ doc: START, extensions: [openDetails, toggleFilters] });
  const view = {
    get state() {
      return state;
    },
    dispatch(spec: TransactionSpec) {
      state = state.update(spec).state;
    },
  };
  const trace: string[] = [];
  for (const o of ops) {
    const at = reachable(state, o.at % (state.doc.length + 1));
    view.dispatch({ selection: EditorSelection.cursor(at) });
    if (o.kind === "key") {
      const run = detailsBindings.find((b) => b.key === o.key)!.run!;
      if (!run(view as never)) {
        // What the editor does when the toggle keys pass.
        if (o.key === "Enter") view.dispatch({ changes: { from: at, insert: "\n" }, userEvent: "input" });
        else if (o.key === "Backspace" && 0 < at) view.dispatch({ changes: { from: reachable(state, at - 1), to: at }, userEvent: "delete.backward" });
        else if (o.key === "Delete" && at < state.doc.length) view.dispatch({ changes: { from: at, to: at + 1 }, userEvent: "delete.forward" });
      }
    } else if (o.kind === "type") {
      // Enter is a key; typing never inserts a line break.
      view.dispatch(redirectTyping(state, at, at, o.text) ?? { changes: { from: at, insert: o.text }, userEvent: "input.type" });
    } else if (o.kind === "paste") {
      view.dispatch({ changes: { from: at, insert: o.text }, userEvent: "input.paste" });
    } else if (o.kind === "delete") {
      view.dispatch({ changes: { from: at, to: Math.min(state.doc.length, at + o.length) }, userEvent: "delete" });
    } else {
      view.dispatch({ effects: toggleDetails.of(state.doc.lineAt(at).from) });
    }
    trace.push(`${JSON.stringify(o)} at ${at}: ${JSON.stringify(state.doc.toString())}`);
    const { head } = state.selection.main;
    if (!balanced(state.doc.toString()) || head < 0 || state.doc.length < head) return { ok: false, trace };
  }
  return { ok: true, trace };
}

test("typing, deleting and toggle keys keep every toggle's tags balanced", () => {
  fc.assert(
    fc.property(fc.array(op, { minLength: 1, maxLength: 25 }), (ops) => {
      const { ok, trace } = play(ops);
      if (!ok) throw new Error(trace.join("\n"));
    }),
    { numRuns: 500 },
  );
  expect(true).toBe(true);
});
