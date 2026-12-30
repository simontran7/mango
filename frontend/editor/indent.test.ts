// @vitest-environment happy-dom
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorView, runScopeHandlers } from "@codemirror/view";
import { expect, test, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: async () => null, convertFileSrc: (path: string) => path }));

import { NO_HOOKS } from "./hooks";
import { createState } from "./setup";

test.each(["- a\n- b", "1. a\n2. b"])("Tab nests an item by four spaces, and Shift-Tab takes it back: %j", (doc) => {
  const view = new EditorView({ parent: document.body, state: createState(doc, "n.md", NO_HOOKS) });
  const press = (shiftKey: boolean) => runScopeHandlers(view, new KeyboardEvent("keydown", { key: "Tab", shiftKey }), "editor");
  view.dispatch({ selection: { anchor: doc.length } });
  press(false);
  expect(view.state.doc.line(2).text).toMatch(/^ {4}(- b|\d\. b)$/);
  let lists = 0;
  ensureSyntaxTree(view.state, view.state.doc.length, 1000)!.iterate({ enter: (n) => void (/List$/.test(n.name) && lists++) });
  expect(lists).toBe(2);
  press(true);
  expect(view.state.doc.line(2).text).toMatch(/^(- b|\d\. b)$/);
  view.destroy();
});
