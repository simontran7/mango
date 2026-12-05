// What the editor asks of the app around it.

export interface EditorHooks {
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
