# Mango

A desktop app for writing notes, built with Tauri. The app keeps its own library of notes as Markdown files in its data folder (on macOS, `~/Library/Application Support/app.mango.desktop/Notes`), so there is no folder to open. The code lives in two parts: the interface in `frontend/` (TypeScript, Vite, CodeMirror) and the native side in `backend/` (Rust).

## Requirements

- [Node.js](https://nodejs.org/) and npm
- [Rust](https://www.rust-lang.org/tools/install) (via `rustup`)
- On macOS, the Xcode Command Line Tools: `xcode-select --install`

Install the JavaScript dependencies once:

```sh
npm install
```

## Run while developing

```sh
npm run tauri dev
```

This opens the app and reloads it as the code changes. Keep the terminal open; closing the window or pressing Ctrl+C stops it.

## Test

```sh
npm test                          # editor behavior (vitest)
cargo test --manifest-path backend/Cargo.toml
```

Editor tests run on plain editor states; the widget tests (`*.test.ts` that
start with `@vitest-environment happy-dom`) draw into a simulated DOM.
`details.property.test.ts` plays random edits over toggles with fast-check.
Link rewriting has golden cases in `backend/fixtures/relink/`: each folder
holds `case.txt`, `input.md` and `expected.md`.

## Build the app

```sh
npm run tauri build
```

The first build takes a few minutes. It produces `backend/target/release/bundle/macos/Mango.app`: drag it into `/Applications` and open it like any other app. Rebuild after making changes to pick them up.

## Code layout

```
frontend/
  main.ts            startup: wires the parts below together
  util.ts            small shared helpers (paths, $, platform)
  api.ts             typed wrappers around the backend's commands
  app/               the app's behavior
    session.ts       the notes library and open note, saving, editor hooks
    mainPane.ts      which pane shows: editor, PDF, or welcome
    header.ts        breadcrumbs and status
    pdfPane.ts       the PDF viewer pane
    treeActions.ts   what the file tree's actions do
    search.ts        ⌘P switcher and ⌘⇧F search
    toggles.ts       reading mode, outline, sidebar
    shortcuts.ts     keyboard shortcuts and header buttons
    attachments.ts   pasted, dropped and picked files
  editor/            the CodeMirror editor
    setup.ts         assembles the extensions for a note
    livePreview.ts   renders markdown in place (Obsidian-style)
    widgets/         what the preview draws: math, images, tables, diagrams…
    details.ts       <details> toggles: state, keys, and the Toggle class
    formatting.ts, slashCommands.ts, events.ts, renumber.ts, …
  ui/                self-contained interface pieces
    tree.ts          the file tree
    outline.ts, palette.ts, pdfView.ts, contextMenu.ts, fileIcons.ts
  styles/            theme, layout, sidebar, editor, panels
backend/src/
  lib.rs             registers the commands
  commands/          what the frontend can call: open, notes, files, tools
  library.rs         where the notes library lives; moves in an older folder
  open_folder.rs     the open library: notes, files, versions, outside changes
  state.rs           the lock around the open library
  watch.rs           opening the library and watching it for changes on disk
  index.rs, history.rs, folder.rs, relink.rs, search.rs
```
