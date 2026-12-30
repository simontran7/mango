// Startup: styles, then the app's parts wired together, then home: the
// welcome screen with no folder open.

import "katex/dist/katex.min.css";
import "./styles/theme.css";
import "./styles/layout.css";
import "./styles/sidebar.css";
import "./styles/editor.css";
import "./styles/panels.css";
import "./styles/print.css";

import { getCurrentWindow } from "@tauri-apps/api/window";
import { showWelcome } from "./app/mainPane";
import { mediaHooks } from "./app/mediaHooks";
import { openFolder, save, setMediaHooks } from "./app/session";
import { bindShortcuts } from "./app/shortcuts";
import { restoreToggles } from "./app/toggles";
import { treeHandlers } from "./app/treeActions";
import { fileTree } from "./ui/tree";

fileTree.setHandlers(treeHandlers);
setMediaHooks(mediaHooks);
bindShortcuts();
restoreToggles();
void getCurrentWindow().onCloseRequested(() => save());

showWelcome();
void openFolder();
