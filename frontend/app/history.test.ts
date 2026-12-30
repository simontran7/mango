// @vitest-environment happy-dom
import { beforeEach, expect, test, vi } from "vitest";

const session = vi.hoisted(() => ({ current: "a.md" as string | null, text: "text of a" }));
const paneChange = vi.hoisted(() => ({ close: () => {} }));
const versions = vi.hoisted(() => ({ load: async (): Promise<{ savedAt: number }[]> => [] }));

vi.mock("../api", () => ({ api: { versions: () => versions.load(), version: async () => "older" } }));
vi.mock("./header", () => ({ reportError: (e: unknown) => { throw e; }, setStatus() {} }));
vi.mock("./mainPane", () => ({ onPaneChange: (close: () => void) => (paneChange.close = close), showEditor: () => paneChange.close() }));
vi.mock("./session", () => ({
  get current() {
    return session.current;
  },
  save: async () => {},
  view: { state: { doc: { toString: () => session.text } }, focus() {} },
}));

const click = async (id: string) => {
  document.getElementById(id)!.click();
  await new Promise((done) => setTimeout(done, 0));
};
/** Opens another note, as session.ts does. */
function openNote(path: string, text: string): void {
  Object.assign(session, { current: path, text });
  paneChange.close();
}
const shown = () => [...document.querySelectorAll("#history-text .cm-content")].map((el) => el.textContent);

beforeEach(async () => {
  const ids = ["history-button", "history-close", "history-restore", "history-prev-change", "history-next-change"];
  document.body.innerHTML = `${ids.map((id) => `<button id="${id}"></button>`).join("")}<input id="history-show-changes" type="checkbox">
    <div id="editor-row"></div><div id="history-view" hidden><span id="history-title"></span><span id="history-nav"></span>
    <span id="history-change-count"></span><div id="history-text"></div><ul id="history-entries"></ul></div>`;
  versions.load = async () => [];
  Object.assign(session, { current: "a.md", text: "text of a" });
  vi.resetModules();
  (await import("./history")).setUpHistory();
});

test("shows only the open note's text after the history of another", async () => {
  await click("history-button");
  expect(shown()).toEqual(["text of a"]);
  openNote("b.md", "text of b");
  expect(shown()).toEqual([]);
  await click("history-button");
  expect(shown()).toEqual(["text of b"]);
});

test("stays closed when another note opens while it loads", async () => {
  let finish = () => {};
  versions.load = () => new Promise((done) => (finish = () => done([])));
  await click("history-button");
  openNote("b.md", "text of b");
  finish();
  await new Promise((done) => setTimeout(done, 0));
  expect(shown()).toEqual([]);
  expect(document.getElementById("history-view")!.hidden).toBe(true);
});
