// Reading mode (Obsidian's "reading view"): everything renders, whatever the
// selection, and the note is read-only.

import { Compartment, EditorState, Facet } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

export const readingFacet = Facet.define<boolean, boolean>({ combine: (values) => values.some(Boolean) });
export const readingMode = new Compartment();
export const readingExtension = (on: boolean) =>
  on ? [readingFacet.of(true), EditorState.readOnly.of(true), EditorView.editable.of(false)] : [];
