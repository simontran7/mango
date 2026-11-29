# Poutine

A desktop app for writing notes in a folder of Markdown files, built with Tauri: the interface in `frontend/` (TypeScript, Vite, CodeMirror) and the native side in `backend/` (Rust).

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

## Build the app

```sh
npm run tauri build
```

The first build takes a few minutes. It produces `backend/target/release/bundle/macos/Poutine.app`: drag it into `/Applications` and open it like any other app. Rebuild after making changes to pick them up.
