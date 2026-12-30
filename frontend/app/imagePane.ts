// The image pane: an image from the folder shown in place of the editor.

import { api } from "../api";
import { ImageView } from "../ui/imageView";
import { $ } from "../util";
import { reportError, setBreadcrumbs, setStatus } from "./header";
import { onPaneChange, showImagePane } from "./mainPane";
import { leaveNote, showFile } from "./session";

/** The path of the image shown, if any. */
let shown: string | null = null;
let image: ImageView | null = null;

onPaneChange(() => {
  image?.destroy();
  image = null;
  shown = null;
  $("image-pane").hidden = true;
});

/** Opens an image from the folder (root-relative path). */
export async function openImage(path: string): Promise<void> {
  await leaveNote();
  showImagePane();
  shown = path;
  showFile(path);
  setBreadcrumbs(path);
  setStatus("");
  try {
    const url = await api.assetUrl(path, "");
    if (shown !== path) return;
    if (url) image = new ImageView($("image-host"), url, path, () => setStatus(`Can't open image: ${path}`, "error"));
    else setStatus(`No file ${path}`, "warning");
  } catch (error) {
    reportError(error);
  }
}
