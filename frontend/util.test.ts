import { expect, test } from "vitest";
import { decodePath, encodePath, joinPath, unquote } from "./util";

test.each(["café.png", "Screenshot at 10.16.23\u202fPM.png", "a #1 (copy)?.pdf", "100%.md"])("a path survives being written in a link: %s", (path) => {
  const written = encodePath(path);
  expect(written).not.toMatch(/[\s#?()]/);
  expect(decodePath(written)).toBe(path);
});

test("a path that was never escaped stays as it is", () => {
  expect(decodePath("100%.md")).toBe("100%.md");
});

test("joining folds dots and stays in the folder", () => {
  expect(joinPath("a/b", "../c.md")).toBe("a/c.md");
  expect(joinPath("a", "/c.md")).toBe("c.md");
  expect(joinPath("", "../c.md")).toBe(null);
});

test("unquoting takes one level off every line", () => {
  expect(unquote("> a\n> > b\nc")).toBe("a\n> b\nc");
});
