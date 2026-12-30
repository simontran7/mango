// What the editor asks of the app around it.

import { Facet } from "@codemirror/state";

/** What the images and PDFs drawn in a note ask for. */
export interface MediaHooks {
  /** Opens an embedded PDF (`target` as written in the note) at `page` in the full pane. */
  openPdf(target: string, page: number): void;
  /**
   * An image was right-clicked. `remove` takes it out of the note and returns
   * a function that puts it back.
   */
  imageMenu(event: MouseEvent, target: string, remove: () => (() => void) | undefined): void;
}

export interface EditorHooks extends MediaHooks {
  /** The document changed (to save it, refresh the outline). */
  onChange(): void;
  /** A link was clicked: a URL, a note path, or a `#heading`. */
  openHref(href: string): void;
  /** Picks an image and copies it beside the note; its note-relative path, or null. */
  importImage(): Promise<string | null>;
  /** Saves a pasted image beside the note; the markup to insert, or null. */
  savePasted(file: File): Promise<string | null>;
  /** Saves a file dropped from Finder beside the note; the markup to insert, or null. */
  saveDropped(file: File): Promise<string | null>;
}

/** Hooks that do nothing, for a note that's only shown. */
export const NO_HOOKS: EditorHooks = {
  openPdf() {},
  imageMenu() {},
  onChange() {},
  openHref() {},
  importImage: async () => null,
  savePasted: async () => null,
  saveDropped: async () => null,
};

/** The hooks of the editor a widget is in. */
export const editorHooks = Facet.define<EditorHooks, EditorHooks>({ combine: (values) => values[0] ?? NO_HOOKS });
