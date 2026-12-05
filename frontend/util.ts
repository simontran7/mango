// Small helpers shared across the app.

export const IS_MAC = /Mac|iPhone|iPad/.test(navigator.userAgent);
/** The platform's command key, as shown in tooltips: "⌘" or "Ctrl". */
export const MOD = IS_MAC ? "⌘" : "Ctrl";

export const $ = (id: string) => document.getElementById(id)!;

/** A note's path without `.md`. */
export const bare = (path: string) => path.replace(/\.md$/, "");
/** The last part of a path: a file or folder name. */
export const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);
/** A note's file name without `.md`. */
export const stem = (path: string) => bare(baseName(path));
/** The folder part of a path ("" at the root). */
export const dirOf = (path: string) => path.slice(0, Math.max(path.lastIndexOf("/"), 0));

/** Joins `href` onto folder `base`, folding `.` and `..`; null if it leaves the root. */
export function joinPath(base: string, href: string): string | null {
  const parts = href.startsWith("/") ? [] : base.split("/").filter(Boolean);
  for (const part of href.split("/")) {
    if (part === "..") {
      if (!parts.pop()) return null;
    } else if (part && part !== ".") {
      parts.push(part);
    }
  }
  return parts.join("/");
}

/** `path` moved from `from` to `to`, when it is `from` or inside it. */
export const shiftPath = (path: string, from: string, to: string) =>
  path === from ? to : path.startsWith(`${from}/`) ? to + path.slice(from.length) : path;
