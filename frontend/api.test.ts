// @vitest-environment happy-dom
import { expect, test, vi } from "vitest";

vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (path: string) => `asset://localhost/${encodeURIComponent(path)}`,
  invoke: async () => "/notes/a b.svg",
}));

import { api, reloadAssets } from "./api";

test("reloading gives folder images a new URL and leaves others alone", async () => {
  const before = (await api.assetUrl("a b.svg", "n.md"))!;
  expect(before).toMatch(/^asset:\/\/localhost\/%2Fnotes%2Fa%20b\.svg\?v=\d+$/);
  document.body.innerHTML = `<img src="${before}"><img src="https://x.org/a.png?v=1">`;
  const [ours, web] = document.querySelectorAll("img");
  reloadAssets();
  expect(ours.src).not.toBe(before);
  expect(ours.src.split("?")[0]).toBe(before.split("?")[0]);
  expect(ours.src).toBe(await api.assetUrl("a b.svg", "n.md"));
  expect(web.src).toBe("https://x.org/a.png?v=1");
});
