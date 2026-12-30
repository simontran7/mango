// @vitest-environment happy-dom
/// <reference types="vite/client" />
import { beforeEach, expect, test, vi } from "vitest";
import page from "../../index.html?raw";

/** The backend: the kept draft, the files saved, and the open folder. */
const disk = vi.hoisted(() => ({ draft: "", files: {} as Record<string, string>, pick: null as string | null, broken: false }));

vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl() {} }));
vi.mock("../api", () => ({
  CONFLICT: "conflict: ",
  reloadAssets() {},
  api: {
    onChange() {},
    readDraft: async () => disk.draft,
    writeDraft: async (text: string) => void (disk.draft = text),
    pickDraftFile: async () => disk.pick,
    async saveDraft(path: string, content: string) {
      const note = path.split("/").pop()!;
      disk.files[note] = content;
      return { folder: "/notes", note };
    },
    async openFolder(path?: string) {
      if (disk.broken) throw "can't open";
      return path ? { root: path, notes: [], folders: [], assets: [] } : null;
    },
    listTree: async () => ({ notes: [], folders: [], assets: [] }),
    readNote: async (path: string) => disk.files[path],
    writeNote: async (path: string, content: string) => void (disk.files[path] = content),
  },
}));

let session: typeof import("./session");
const type = (insert: string) => session.view.dispatch({ changes: { from: session.view.state.doc.length, insert } });
const text = () => session.view.state.doc.toString();

beforeEach(async () => {
  Object.assign(disk, { draft: "", files: {}, pick: null, broken: false });
  document.body.innerHTML = /<body>([\s\S]*)<\/body>/.exec(page)![1].replace(/<script[\s\S]*?<\/script>/g, "");
  vi.resetModules();
  session = await import("./session");
});

test("an untitled note is kept, and removed once emptied", async () => {
  await session.openDraft();
  type("hello");
  await session.save();
  expect(disk.draft).toBe("hello");
  session.view.dispatch({ changes: { from: 0, to: 5 } });
  await session.save();
  expect(disk.draft).toBe("");
});

test("home offers to continue a kept draft", async () => {
  disk.draft = "left over";
  await session.openFolder();
  expect(document.getElementById("welcome-new")!.textContent).toBe("Continue untitled note");
  await session.openDraft();
  expect(text()).toBe("left over");
  // In a folder, that button makes a new note instead.
  await session.openFolder("/notes");
  expect(document.getElementById("welcome-new")!.textContent).toBe("New note");
});

test("saving writes the file, opens it, and drops the draft", async () => {
  disk.pick = "/notes/a.md";
  await session.openDraft();
  type("hello");
  await session.saveNote();
  expect(disk.files).toEqual({ "a.md": "hello" });
  expect(disk.draft).toBe("");
  expect(session.current).toBe("a.md");
  // From here on it saves like any note.
  type(" again");
  await session.save();
  expect(disk.files["a.md"]).toBe("hello again");
  expect(disk.draft).toBe("");
});

test("cancelling the dialog keeps the draft open", async () => {
  await session.openDraft();
  type("hello");
  await session.saveNote();
  expect([text(), disk.draft, session.current]).toEqual(["hello", "hello", null]);
});

test("edits are still kept when the saved note's folder can't be opened", async () => {
  Object.assign(disk, { pick: "/notes/a.md", broken: true });
  await session.openDraft();
  type("hello");
  await session.saveNote();
  type(" again");
  await session.save();
  expect(disk.draft).toBe("hello again");
});

test("opening a folder keeps the draft to continue", async () => {
  await session.openDraft();
  type("hello");
  await session.openFolder("/notes");
  expect(disk.draft).toBe("hello");
  expect(document.getElementById("toast")!.textContent).toContain("Continue");
  await session.openDraft();
  expect(text()).toBe("hello");
});

test("the suggested name is the first line without markup", () => {
  expect(session.draftName("\n## Plan: a/b\nrest")).toBe("Plan ab");
  expect(session.draftName("- [ ] ../x")).toBe("[ ] ..x");
  expect(session.draftName("  \n")).toBe("Untitled");
});
