// Files brought into a note: pasted images, files dropped from Finder, and
// images picked with /image. Each is saved beside the note; these return
// the markup to insert, or null when nothing was saved.

import { api } from "../api";
import { dirOf } from "../util";
import { reportError } from "./header";

/** `images/` beside `note`, where pasted and dropped images go. */
const imagesDir = (note: string) => (dirOf(note) ? `${dirOf(note)}/images` : "images");

const imageTag = (src: string) => `<img src="${src.replace(/"/g, "&quot;")}" alt="" width="480">`;

const bytes = async (file: File) => new Uint8Array(await file.arrayBuffer());

/** A pasted image: screenshots arrive as "image.png" and get a dated name. */
export async function savePastedImage(note: string, file: File): Promise<string | null> {
  const ext = file.type.split("/")[1]?.replace("jpeg", "jpg").replace("svg+xml", "svg") || "png";
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
  const given = file.name && !/^image\.\w+$/i.test(file.name) ? file.name : `pasted-image-${stamp}.${ext}`;
  // A clipboard name without an extension would save as a file nothing knows is an image.
  const name = /\.\w+$/.test(given) ? given : `${given}.${ext}`;
  try {
    const saved = await api.saveFile(imagesDir(note), name, await bytes(file));
    return imageTag(encodeURI(relativeToNote(note, saved)));
  } catch (error) {
    reportError(error);
    return null;
  }
}

/** A file dropped on a note: images go in images/, anything else beside the note. */
export async function saveDroppedFile(note: string, file: File): Promise<string | null> {
  const isImage = file.type.startsWith("image/");
  const isPdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name);
  try {
    const saved = await api.saveFile(isImage ? imagesDir(note) : dirOf(note), file.name || "file", await bytes(file));
    const rel = relativeToNote(note, saved);
    const url = encodeURI(rel);
    if (isImage) return imageTag(url);
    if (isPdf) return `![](${url})`;
    return `[${rel.slice(rel.lastIndexOf("/") + 1).replace(/\.md$/i, "")}](${url})`;
  } catch (error) {
    reportError(error);
    return null;
  }
}

/** An image picked from a file dialog (/image); its note-relative path. */
export async function pickImage(note: string): Promise<string | null> {
  try {
    return await api.importImage(note);
  } catch (error) {
    reportError(error);
    return null;
  }
}

/** A root-relative path saved beside `note`, as the note refers to it. */
const relativeToNote = (note: string, saved: string) => (dirOf(note) ? saved.slice(dirOf(note).length + 1) : saved);
