// @vitest-environment happy-dom
/// <reference types="vite/client" />
import { beforeEach, expect, test, vi } from "vitest";
import page from "../../index.html?raw";

let pane: typeof import("./mainPane");
const shown = (ids: string[]) => ids.filter((id) => !document.getElementById(id)!.hidden);
const panes = () => shown(["editor-row", "welcome", "pdf-pane", "image-pane"]);
const buttons = () => shown(["history-button", "outline-toggle", "export-button", "mode-toggle"]);

beforeEach(async () => {
  document.body.innerHTML = /<body>([\s\S]*)<\/body>/.exec(page)![1].replace(/<script[\s\S]*?<\/script>/g, "");
  vi.resetModules();
  pane = await import("./mainPane");
});

test("one pane shows at a time, and what it replaces is torn down", () => {
  const close = vi.fn();
  pane.onPaneChange(close);
  pane.showPdfPane();
  expect(panes()).toEqual(["pdf-pane"]);
  expect(buttons()).toEqual([]);
  pane.showEditor();
  expect(panes()).toEqual(["editor-row"]);
  expect(close).toHaveBeenCalledTimes(2);
});

test("the untitled note has no history and can't be exported", () => {
  pane.showEditor({ untitled: true });
  expect(buttons()).toEqual(["outline-toggle", "mode-toggle"]);
  pane.showEditor();
  expect(buttons()).toHaveLength(4);
});

test("home offers only to open a folder or write a note", () => {
  const actions = () =>
    [...document.querySelectorAll<HTMLElement>("#welcome-actions button")].filter((b) => !b.hidden).map((b) => b.dataset.action);
  pane.showWelcome();
  expect(actions()).toEqual(["folder", "new"]);
  pane.setFolderOpen(true);
  pane.showWelcome("can't open");
  expect(actions()).toEqual(["switch", "new", "search"]);
  expect(shown(["welcome-message"])).toEqual(["welcome-message"]);
});
