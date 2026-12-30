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

/** `name` in the folder `dir` ("" for the root). */
export const childPath = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);

/** Whether a link names a scheme (`https:`, `mailto:`), so it isn't a path in the folder. */
export const hasScheme = (href: string) => /^[a-z][a-z0-9+.-]*:/i.test(href);
/** Whether an image comes from the web or its own URL, not from a file. */
export const isWebOrData = (src: string) => /^(https?:|data:)/i.test(src);

/** Escapes a path for a link or an `<img src>`, with the characters that would end it early. */
export const encodePath = (path: string) =>
  encodeURI(path).replace(/[#?()]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
/** The path a link names, its `%` escapes decoded; as written when they're malformed ("100%.md"). */
export function decodePath(href: string): string {
  try {
    return decodeURIComponent(href);
  } catch {
    return href;
  }
}

/** Text inside a quote or callout, without the `>` that starts each line. */
export const unquote = (text: string) => text.replace(/^\s*>\s?/gm, "");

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
