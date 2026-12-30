// @vitest-environment happy-dom
import { beforeEach, describe, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => {
  document.body.innerHTML = '<div id="image-pane" hidden><div id="image-host"></div></div>';
  return { closers: [] as (() => void)[], assetUrl: vi.fn(async (path: string): Promise<string | null> => `asset://${path}`), setStatus: vi.fn() };
});
vi.mock("../api", () => ({ api: { assetUrl: mocks.assetUrl } }));
vi.mock("./header", () => ({ reportError: vi.fn(), setBreadcrumbs: vi.fn(), setStatus: mocks.setStatus }));
vi.mock("./session", () => ({ leaveNote: async () => {}, showFile: vi.fn() }));
vi.mock("./mainPane", () => ({
  onPaneChange: (close: () => void) => mocks.closers.push(close),
  showImagePane: () => {
    for (const close of mocks.closers) close();
    document.getElementById("image-pane")!.hidden = false;
  },
}));

import { openImage } from "./imagePane";

const img = () => document.querySelector<HTMLImageElement>("#image-host img");
/** Gives the image a natural and a drawn width, which happy-dom doesn't lay out. */
function size(natural: number, drawn: number) {
  Object.defineProperty(img()!, "naturalWidth", { value: natural });
  Object.defineProperty(img()!, "clientWidth", { value: drawn });
}

describe("the image pane", () => {
  beforeEach(() => mocks.setStatus.mockClear());

  test("a click switches a scaled-down image to full size and back", async () => {
    await openImage("images/a.png");
    expect(img()!.getAttribute("src")).toBe("asset://images/a.png");
    size(2000, 500);
    img()!.click();
    expect(img()!.classList.contains("full")).toBe(true);
    img()!.click();
    expect(img()!.classList.contains("full")).toBe(false);
  });

  test("a click does nothing to an image that already fits", async () => {
    await openImage("small.png");
    size(100, 100);
    img()!.click();
    expect(img()!.classList.contains("full")).toBe(false);
  });

  test("the last image opened wins, however slowly the first resolves", async () => {
    let finish = (_url: string) => {};
    mocks.assetUrl.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    const slow = openImage("slow.png");
    await Promise.resolve();
    await openImage("fast.png");
    finish("asset://slow.png");
    await slow;
    expect(img()!.getAttribute("src")).toBe("asset://fast.png");
  });

  test("a missing file says so, and leaving the pane clears it", async () => {
    mocks.assetUrl.mockResolvedValueOnce(null);
    await openImage("gone.png");
    expect(mocks.setStatus).toHaveBeenLastCalledWith("No file gone.png", "warning");
    await openImage("a.png");
    for (const close of mocks.closers) close();
    expect(img()).toBe(null);
    expect(document.getElementById("image-pane")!.hidden).toBe(true);
  });
});
