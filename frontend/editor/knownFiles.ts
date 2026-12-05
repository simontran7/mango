// The folder's files, as the editor knows them, to flag links to files that
// don't exist. The app sets them whenever the tree changes.

import { StateEffect } from "@codemirror/state";
import { dirOf, joinPath } from "../util";

let files: ReadonlySet<string> | null = null;

/** Tells the live preview to recheck links after the files changed. */
export const filesChanged = StateEffect.define<null>();

export function setKnownFiles(paths: Iterable<string>): void {
  files = new Set(paths);
}

/**
 * Whether a link's target is missing: a relative path (not a URL or a
 * `#heading`) from note `from` that names no file in the folder.
 */
export function isBrokenLink(href: string, from: string): boolean {
  if (!files || !href || href.startsWith("#") || /^[a-z][a-z0-9+.-]*:/i.test(href)) return false;
  let target: string | null;
  try {
    target = joinPath(dirOf(from), decodeURI(href.split("#")[0]));
  } catch {
    return false; // malformed %-escapes: leave it alone
  }
  return target !== null && !files.has(target);
}
