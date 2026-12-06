// Startup: styles, then the app's parts wired together, then the notes.

import "katex/dist/katex.min.css";
import "./styles/theme.css";
import "./styles/layout.css";
import "./styles/sidebar.css";
import "./styles/editor.css";
import "./styles/panels.css";

import { getCurrentWindow } from "@tauri-apps/api/window";
import { showEditor } from "./app/mainPane";
import { openLibrary, save } from "./app/session";
import { bindShortcuts } from "./app/shortcuts";
import { restoreToggles } from "./app/toggles";
import { treeHandlers } from "./app/treeActions";
import { fileTree } from "./ui/tree";

fileTree.setHandlers(treeHandlers);
bindShortcuts();
restoreToggles();
void getCurrentWindow().onCloseRequested(() => save());

showEditor(false);
void openLibrary();
