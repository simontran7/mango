import { EditorState } from "@codemirror/state";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { describe, expect, test } from "vitest";
import { deleteRow, editColumn, insertRow, setCell, tableAt } from "./tableModel";

/** Applies the change a table helper returns to the table in `doc`. */
function run(doc: string, edit: (state: EditorState, t: NonNullable<ReturnType<typeof tableAt>>) => unknown) {
  const state = EditorState.create({ doc, extensions: markdown({ base: markdownLanguage }) });
  ensureSyntaxTree(state, state.doc.length, 1000);
  const t = tableAt(state, 0)!;
  return state.update({ changes: edit(state, t) as never }).state.doc.toString();
}

const TABLE = "| a  | bb |\n| -- | -- |\n| 1  |    |\n| 2  | 3  |";

describe("table edits change only what they must", () => {
  test("setting a cell replaces its text and keeps the others' spacing", () => {
    expect(run(TABLE, (s, t) => setCell(s, t, 2, 0, "one"))).toBe("| a  | bb |\n| -- | -- |\n| one  |    |\n| 2  | 3  |");
  });

  test("an empty cell is filled, a missing one added, pipes escaped", () => {
    expect(run(TABLE, (s, t) => setCell(s, t, 2, 1, "x|y"))).toBe("| a  | bb |\n| -- | -- |\n| 1  | x\\|y |\n| 2  | 3  |");
    expect(run(TABLE, (s, t) => setCell(s, t, 3, 3, "z"))).toBe("| a  | bb |\n| -- | -- |\n| 1  |    |\n| 2  | 3  |  | z |");
  });

  test("rows go in and out as whole lines", () => {
    expect(run(TABLE, (s, t) => insertRow(s, t, 2))).toBe("| a  | bb |\n| -- | -- |\n| 1  |    |\n|  |  |\n| 2  | 3  |");
    expect(run(TABLE, (s, t) => deleteRow(s, t, 2))).toBe("| a  | bb |\n| -- | -- |\n| 2  | 3  |");
  });

  test("columns go in and out line by line", () => {
    expect(run(TABLE, (s, t) => editColumn(s, t, 1, "insert"))).toBe("| a  |  | bb |\n| -- | --- | -- |\n| 1  |  |    |\n| 2  |  | 3  |");
    expect(run(TABLE, (s, t) => editColumn(s, t, 2, "insert"))).toBe("| a  | bb |  |\n| -- | -- | --- |\n| 1  |    |  |\n| 2  | 3  |  |");
    expect(run(TABLE, (s, t) => editColumn(s, t, 0, "delete"))).toBe("| bb |\n| -- |\n|    |\n| 3  |");
  });
});
