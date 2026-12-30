# Mango

A desktop app for writing notes, built with Tauri. It edits the Markdown files in a folder: click the folder's name at the top of the sidebar, or press ⌘O, to open another. It always starts on the home screen with no folder open. There, ⌘N starts an untitled note, kept in the app's data folder until ⌘S saves it to a file and opens that file's folder. The code lives in two parts: the interface in `frontend/` (TypeScript, Vite, CodeMirror) and the native side in `backend/` (Rust).

## Install

Download Mango from the [latest release](https://github.com/simontran7/mango/releases/latest).

On a Mac (Apple silicon or Intel), get the `.dmg`, open it, and drag Mango into Applications. The app isn't notarized by Apple, so macOS blocks it the first time. Try to open it once, then go to System Settings > Privacy & Security and click Open Anyway.

On Windows, get the `-setup.exe` and run it. It isn't signed, so SmartScreen may warn about it: click More info, then Run anyway. Exporting a note as a PDF and undoing a delete work only on macOS so far.

## Requirements

To build it yourself, you need:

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

## Release

Every push to `main` and every pull request runs the tests, the linter and the format check (`.github/workflows/ci.yml`). To publish a release, set the new version in `backend/Cargo.toml` (the app takes its version from there), run a build so `Cargo.lock` follows, commit, and push a matching tag:

```sh
git tag v0.1.1
git push origin v0.1.1
```

GitHub Actions then builds the app for macOS and Windows and publishes the `.dmg` and the `.exe` (`.github/workflows/release.yml`).

## Code layout

```
frontend/
  main.ts            startup: wires the parts below together
  util.ts            small shared helpers (paths, $, platform)
  api.ts             typed wrappers around the backend's commands
  app/               the app's behavior
    session.ts       the open folder and note, saving, editor hooks
    mainPane.ts      which pane shows: editor, PDF, image, or welcome
    header.ts        breadcrumbs and status
    pdfPane.ts       the PDF viewer pane
    imagePane.ts     the image viewer pane
    exportPdf.ts     the Export as PDF button
    mediaHooks.ts    what images and PDFs in a note do: the image menu, opening a PDF
    treeActions.ts   what the file tree's actions do
    search.ts        ⌘P switcher and ⌘⇧F search
    toggles.ts       reading mode, outline, sidebar
    shortcuts.ts     keyboard shortcuts and header buttons
    attachments.ts   pasted, dropped and picked files
  editor/            the CodeMirror editor
    setup.ts         assembles the extensions for a note
    livePreview.ts   renders markdown in place (Obsidian-style): the layers and when they redraw
    drawing.ts       what each markdown construct draws
    guides.ts        indent guides of lists and toggles
    hooks.ts         what the editor asks of the app
    widgets/         what the preview draws: math, images, tables, diagrams…
    details.ts       <details> toggles: state, keys, and the Toggle class
    blockSelection.ts shades drawn blocks at a selection's edges
    edgeClicks.ts    clicks beyond a line's text land outside its hidden marks
    headings.ts      headings: level menu, keys, and the Heading class
    marginClicks.ts  clicks in the page's margins work on the text beside them
    listEnter.ts     Enter before an item's text adds an item above
    printSheet.ts    a whole note drawn for printing
    tape.ts          {{tape}} and {{c1::tape}} over answers: state, clicks, and the Tape class
    formatting.ts, slashCommands.ts, events.ts, renumber.ts, …
  ui/                self-contained interface pieces
    tree.ts          the file tree
    outline.ts, palette.ts, pdfView.ts, imageView.ts, contextMenu.ts, fileIcons.ts, icons.ts
  styles/            theme, layout, sidebar, editor, panels, print
backend/src/
  lib.rs             registers the commands
  commands/          what the frontend can call: open, notes, draft, files, export, search
  open_folder.rs     the open folder: notes, files, versions, outside changes
  state.rs           the lock around the open folder
  watch.rs           opening a folder and watching it for changes on disk
  markdown.rs        code fences and link paths, for the index and relinking
  index.rs, history.rs, folder.rs, relink.rs, search.rs
```
