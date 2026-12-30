# Testing a CodeMirror 6 markdown editor (Tauri, vitest, cargo test)

## How CodeMirror 6 itself tests (commands, state, decorations, jsdom vs browser)

### Takeaway
CodeMirror splits its tests into plain Node (mocha) tests on `EditorState` and real-browser tests on `EditorView`. Command tests use a string format with cursor markers and a fake `{state, dispatch}` target, which is the same pattern this app already uses. Anything that needs the DOM (decorations, widgets, selection, input) runs in a headless browser. The maintainer says jsdom is not a supported target.

### Cited Findings
- The `cm-runtests` tool (from `@codemirror/buildhelper`) runs "`./test/test-*.js` as plain mocha tests" and runs "`./test/webtest-*.js`" files "using a Selenium headless browser". A `--server` flag starts a test server you can open in your own browser. — [codemirror/buildhelper README](https://github.com/codemirror/buildhelper)
- `@codemirror/view`'s `package.json` has `"test": "cm-runtests"` and only `@codemirror/buildhelper` as a devDependency. — [codemirror/view package.json](https://raw.githubusercontent.com/codemirror/view/main/package.json)
- `@codemirror/view/test` is almost all browser tests: `webtest-bidi.ts`, `webtest-composition.ts`, `webtest-coords.ts`, `webtest-domchange.ts`, `webtest-draw-decoration.ts`, `webtest-draw.ts`, `webtest-events.ts`, `webtest-hover.ts`, `webtest-motion.ts` and others, plus a `tempview.ts` helper. Only `test-heightmap.ts` is a plain Node test. — [codemirror/view test dir](https://github.com/codemirror/view/tree/main/test)
- In `@codemirror/commands`, commands are tested with no view at all. The runner is:
  ```ts
  function cmd(state: EditorState, command: StateCommand) {
    command({state, dispatch(tr) { state = tr.state }})
    return state
  }
  ```
  A per-command wrapper reads `function test(from: string, to: string) { ist(stateStr(cmd(mkState(from), indentMore)), to) }`. `mkState`/`stateStr` turn a string with `|` (cursor) and `<`/`>` (range) markers into an `EditorState` and back. An example test is `test("one\ntwo|\nthree", "one\n  two|\nthree")`. Commands that only change text compare `doc.toString()`. — [codemirror/commands test-commands.ts](https://raw.githubusercontent.com/codemirror/commands/main/test/test-commands.ts)
- Decoration tests (`webtest-draw-decoration.ts`) use a `tempView(doc, extensions)` helper that builds a throwaway real editor. Short factories `d(from,to,spec)`, `w(pos,widget,side)`, `l(pos,attrs)`, `r(from,to,spec)` create marks, widgets, line decorations and replacements, served from a `StateField` through `EditorView.decorations`. State effects (`addDeco`, `filterDeco`) change them. The assertions read the real DOM: `cm.contentDOM.innerHTML`, `querySelectorAll(".a").length`, `textContent` with zero-width spaces removed, and DOM node identity (to check that nodes are reused after a redraw). — [webtest-draw-decoration.ts](https://raw.githubusercontent.com/codemirror/view/main/test/webtest-draw-decoration.ts)
- `ist` is the assertion library: `ist(a, b)` checks equality, `ist(a, b, "!=")` takes a custom comparator, `ist(x)` checks truthiness, and `ist.throws(fn)` checks for a throw. — [webtest-draw-decoration.ts](https://raw.githubusercontent.com/codemirror/view/main/test/webtest-draw-decoration.ts)
- Marijn Haverbeke on jsdom: "It is unlikely that an editor view created with JSDom would get very far anyway. Run your tests in a headless browser." He also wrote "I don't consider this a case worth supporting in the library" and "Just keep filling in the globals you need for your tests to run." — [discuss.codemirror.net #7292](https://discuss.codemirror.net/t/editorview-assumes-the-existance-of-global-document/7292)
- In the same thread, a user reports about 1000 jsdom tests (view, decorations, autocomplete) running in 8 to 10 s. He had to override `window`, `document`, `MutationObserver` and `requestAnimationFrame`, and recommends `{pretendToBeVisual: true}`. — [discuss.codemirror.net #7292](https://discuss.codemirror.net/t/editorview-assumes-the-existance-of-global-document/7292)
- Known jsdom failure points with CM6 include `getClientRects` missing on ranges ([thread #9547](https://discuss.codemirror.net/t/typeerror-textrange-getclientrects-is-not-a-function/9547)) and `MutationObserver` ([thread #138](https://discuss.codemirror.net/t/working-in-jsdom-or-node-js-natively/138)). BlockNote saw late `DOMObserver` timers fire after jsdom teardown and fixed it by calling `view.destroy()` in `afterEach`. — [BlockNote PR 2816](https://github.com/TypeCellOS/BlockNote/pull/2816)
- Synthetic `keydown`/`keypress` events dispatched on `view.contentDOM` do not change editor state. People test input by running commands or dispatching transactions. — [discuss.codemirror.net #3847](https://discuss.codemirror.net/t/how-to-simulate-user-input-for-unit-tests/3847)

### Inferences
- The app's current approach (build `EditorState`, fake `{state, dispatch}`, run keymap commands) is the same pattern CodeMirror's own command tests use. It is the right base layer. The cheapest upgrade is a `mkState("foo|bar")` / `stateStr(state)` pair with `|` and `<`/`>` markers, so each test becomes a one-line before/after string.
- Toggle logic that lives in transaction filters, `StateField`s or decoration builders can be tested state-only by dispatching transactions and reading the field (for example, the `DecorationSet` ranges and their `spec`), with no view needed.
- For DOM-level checks of widgets and decorations, vitest browser mode (Playwright provider) is the closest match to CodeMirror's own `webtest-*` approach. It avoids jsdom polyfill churn.

### Gaps
- I could not read CodeMirror's `test/state.js` helper (`mkState`/`stateStr`) source directly, only its usage. Its behavior comes from the tests' usage.
- I did not fetch the source of `@marijn/testtool`. The buildhelper README mentions only mocha and Selenium, so how the browser runs underneath is unverified.
- Marijn's own answer in thread #3847 was not in the fetched page.

## How lezer-markdown / lang-markdown test parsing, and how to test custom grammar extensions

### Takeaway
`@lezer/markdown` uses a compact tree-markup spec: `{Type:children}`. A `SpecParser` turns the markup into a source document plus an expected tree, and `compareTree` checks the real parse against it. About 650 CommonMark examples are hand-converted into this format. Extensions are tested by building a configured parser and running the same kind of spec.

### Cited Findings
- Each test is `test(name, spec)`, which runs `let {tree, doc} = specParser.parse(spec, name); compareTree(parser.parse(doc), tree)`. — [lezer-parser/markdown test-markdown.ts](https://raw.githubusercontent.com/lezer-parser/markdown/main/test/test-markdown.ts)
- Example spec: `{H1:{h:#} foo {Em:{e:*}bar{e:*}} {Esc:\\*}baz{Esc:\\*}}`. Node codes include `P`, `H1`-`H6`, `FC` (fenced code), `Q`, `BL`/`OL`/`LI`, `Em`/`St`, `C`, `Ln`/`Im`, and lowercase marks for delimiters (`h`, `e`, `l`, `cT`). — [test-markdown.ts](https://raw.githubusercontent.com/lezer-parser/markdown/main/test/test-markdown.ts)
- The `describe("CommonMark spec")` block holds about 650 tests named like `"Tabs (example 1)"`, converted from spec revision 0.29 and checked by hand. Comments mark intentional deviations. — [test-markdown.ts](https://raw.githubusercontent.com/lezer-parser/markdown/main/test/test-markdown.ts)
- Custom tests include invariant checks: a tab-indented list item must not produce a tree longer than the document (`RangeError("Wrong tree length")`). A `parser.configure({remove: ["SetextHeading"]})` must make `abc\n---` parse as `Document(Paragraph,HorizontalRule)`. — [test-markdown.ts](https://raw.githubusercontent.com/lezer-parser/markdown/main/test/test-markdown.ts)
- Nested-language parsing (HTML, fenced code) has its own `test/test-nesting.ts`, seen in a vendored copy. — [diffdown vendored copy](https://tangled.org/diffdown.com/diffdown-app/blob/4d155fe30bf576a99ddaaeb4b403076ed8930f83/node_modules/@lezer/markdown/test/test-nesting.ts)

### Inferences
- For a custom extension (for example a toggle or wikilink syntax), the cheapest test is `parser.configure([MyExt]).parse(doc).toString()` compared against an expected string like `Document(Paragraph(Toggle(ToggleMark,...)))`. This needs no copy of `SpecParser`. Add negative cases (the syntax inside code spans or fenced code must not match) and a length invariant: `tree.length === doc.length`.
- Do not re-run the CommonMark suite against the app's own config. Upstream already covers it. Only test the deltas the app adds.

### Gaps
- I did not fetch the `spec.ts`/`compare-tree.ts` helper sources, or the GFM extension tests (the main file has none).
- I did not inspect `@codemirror/lang-markdown`'s test folder (commands like `insertNewlineContinueMarkup`). It probably uses the same `mkState`/`stateStr` style, but this is unverified.

## How ProseMirror, Lexical, Tiptap, Milkdown, Slate test

### Takeaway
ProseMirror uses document builders with inline position tags (`doc(p("foo<a>"))`). Lexical writes down a clear three-tier policy: jsdom unit tests for state logic, vitest browser mode for real input and selection, and Playwright e2e across three engines. Its rule that "contentEditable doesn't work in jsdom" is the main boundary to respect.

### Cited Findings
- `prosemirror-test-builder` exports a basic schema plus builder functions named after node and mark types (`p`, `pre`, `h1`-`h3`, `li`, `ol`, `ul`, `a`, and so on). Writing `<a>` inside a string strips it and records the position in `node.tag`. For example, `doc(p("foo<a>"))` has `.tag.a === 4`. — [prosemirror-test-builder README](https://github.com/ProseMirror/prosemirror-test-builder)
- Lexical's unit tests run in vitest with jsdom (the full suite takes about 20 s) via `pnpm test-unit`. Because "`contentEditable` doesn't work in jsdom, anything involving real user input needs a browser", unit tests drive state through the API (`selection.insertText()`, `CONTROLLED_TEXT_INSERTION_COMMAND`). — [Lexical testing docs](https://raw.githubusercontent.com/facebook/lexical/main/packages/lexical-website/docs/testing.md)
- Lexical browser tests use vitest browser mode (Playwright-backed) for real input, IME composition and selection: `pnpm test-browser`, with `VITEST_BROWSER=firefox` or `chromium,firefox`. — [Lexical testing docs](https://raw.githubusercontent.com/facebook/lexical/main/packages/lexical-website/docs/testing.md)
- Lexical e2e tests use Playwright against the full playground in Chromium, Firefox and WebKit (`pnpm test-e2e-chromium` and so on), in `packages/lexical-playground/__tests__/e2e` and `regression/`. — [Lexical testing docs](https://raw.githubusercontent.com/facebook/lexical/main/packages/lexical-website/docs/testing.md)
- Lexical's tiering rule: node creation, transforms, serialization and command logic go in unit tests. Real keystrokes, IME, click-driven selection and clipboard go in browser tests. Full user scenarios and cross-browser rendering go in e2e. — [Lexical testing docs](https://raw.githubusercontent.com/facebook/lexical/main/packages/lexical-website/docs/testing.md)

### Inferences
- The CodeMirror equivalent of ProseMirror's tags is the `|`/`<`/`>` string-marker convention. Both put the cursor inside the fixture text so a test reads as before and after.
- Lexical's tiers map directly onto this app: state-only vitest for toggles, link rewriting and parsing; a few vitest browser-mode tests for widgets and decorations; and at most a handful of real-app e2e smoke tests.

### Gaps
- I did not fetch Tiptap, Milkdown or Slate test code in this pass, so I have no sourced claims about their helpers. (Slate is known for a JSX hyperscript with `<cursor />` markers, but I did not verify it here.)

## How Obsidian plugin authors and SilverBullet, Zettlr, Logseq, Joplin test

### Takeaway
In the Obsidian ecosystem, pure logic is unit tested apart from the API (shim or mock the `obsidian` module), and e2e runs in a real Obsidian via WebdriverIO (`wdio-obsidian-service`). I could not get sourced details for SilverBullet, Zettlr, Logseq or Joplin in this pass.

### Cited Findings
- `wdio-obsidian-service` runs end-to-end plugin tests with WebdriverIO against Obsidian Desktop only, with mobile planned via Appium. The maintainer's sample plugin includes GitHub CI workflows. — [WebdriverIO docs: Obsidian service](https://webdriver.io/docs/wdio-obsidian-service); [npm](https://www.npmjs.com/package/wdio-obsidian-service)
- The obsidian-api maintainers suggested isolating purely functional code that does not depend on Obsidian's API, or mocking the package. — [obsidian-api issue #13](https://github.com/obsidianmd/obsidian-api/issues/13)
- `jest-environment-obsidian` auto-shims the `obsidian` module for Jest. — [npm jest-environment-obsidian](https://www.npmjs.com/package/jest-environment-obsidian)
- `obsidian-integration-testing` provides Vitest/Jest global setups that build a temporary vault, install the built plugin, and run callbacks inside real Obsidian via `evalInObsidian`. — [Obsidian forum](https://forum.obsidian.md/t/obsidian-integration-testing-run-your-plugins-tests-in-a-real-obsidian-on-any-version-desktop-or-android/121687)
- A write-up on Obsidian plugin E2E with WebdriverIO. — [gavvvr blog](https://gavvvr.github.io/posts/Obsidian-plugins-E2E-testing-with-WebdriverIO)

### Inferences
- The common pattern (keep logic free of the host API, and test the host-bound glue with a few real-app e2e tests) applies directly to Tauri. Keep link rewriting, toggle logic and markdown transforms as pure TS or Rust functions with no `invoke` calls.

### Gaps
- I found no sourced material on SilverBullet's, Zettlr's, Logseq's or Joplin's test suites. A targeted search for SilverBullet parser tests returned nothing relevant. Round-trip and fidelity testing on markdown corpora in these projects is unverified.

## Testing Tauri apps

### Takeaway
On the frontend, use `@tauri-apps/api/mocks` (`mockIPC`, `mockWindows`, `clearMocks`, `shouldMockEvents`) under vitest with jsdom. Real-app e2e works through WebdriverIO. On macOS, plain `tauri-driver` does not work and you need the WebdriverIO embedded-driver plugin. Rust commands are best tested as plain functions without the runtime.

### Cited Findings
- `mockIPC((cmd, args) => ...)` intercepts `invoke` with no webview or Rust backend. Combine it with `vi.spyOn(window.__TAURI_INTERNALS__, 'invoke')` to assert calls. jsdom lacks WebCrypto, so the docs polyfill `window.crypto` with Node's `randomFillSync` in `beforeAll`. — [Tauri docs: Mocking](https://v2.tauri.app/develop/tests/mocking/)
- "Remember to clear mocks after each test run" (`clearMocks`). `mockWindows('main', ...)` only fakes window labels. `mockIPC(handler, { shouldMockEvents: true })` (since 2.7.0) lets tests `emit`/`listen`, but `emitTo` and `emit_filter` are not supported. — [Tauri docs: Mocking](https://v2.tauri.app/develop/tests/mocking/)
- WebDriver: "Driven directly, only Windows and Linux are supported on desktop, as macOS has no WKWebView driver tool available." On macOS it works only through the WebdriverIO Tauri service's embedded WebDriver server (`tauri-plugin-wdio-webdriver`, `driverProvider: 'embedded'`, the default). CrabNebula's fork covers macOS with a paid API key. — [Tauri docs: WebDriver](https://v2.tauri.app/develop/tests/webdriver/)
- WebdriverIO setup: `npm create wdio@latest`, choose Desktop Testing and Tauri, then set `browserName: 'tauri'` and `appBinaryPath`. `tauri-plugin-wdio` adds `browser.tauri.execute()`, IPC mocking and log capture. A browser mode runs the frontend in Chrome against the Vite dev server without a Tauri binary. — [Tauri docs: WebDriver](https://v2.tauri.app/develop/tests/webdriver/)
- The mocking page does not cover Rust-side testing. — [Tauri docs: Mocking](https://v2.tauri.app/develop/tests/mocking/)

### Inferences
- For Rust: write `#[tauri::command]` functions as thin wrappers over plain functions that take paths or values (the app already moved folder operations into `OpenFolder`). Test those with `cargo test` against a temp directory (for example with the `tempfile` crate's `TempDir`). No Tauri runtime is needed.
- For file watchers: test the event-to-action mapping as a pure function, separately from the watcher. For an integration test, write into a temp dir and wait on a channel with a timeout instead of sleeping a fixed time. Debounced watchers are a common source of flaky tests.
- Given the macOS driver limitation, real-app e2e is the costliest tier here. The WebdriverIO "browser mode" or vitest browser mode against the Vite frontend with `mockIPC` covers most UI value more cheaply.

### Gaps
- I did not fetch sources for `tempfile` or `notify` crate testing guidance, or Tauri's `tauri::test` mock-runtime module. The Rust-side advice above is inference, not sourced.

## Property-based / fuzz testing and golden files

### Takeaway
fast-check supports model-based testing (random command sequences against a model), which fits editor invariants like balanced toggle tags or parse/serialize round-trips. I found no published example of fast-check against CM6, ProseMirror or Lexical. The closest real examples are a ProseMirror gremlins.js thread and Rust proptest suites for rich-text parsers.

### Cited Findings
- fast-check is a property-based testing framework for JS/TS. Its docs include Fuzzing and Model-based testing pages, for stateful systems where bugs appear only after certain operation sequences. — [fast-check GitHub](https://github.com/dubzzz/fast-check); [fast-check docs index](https://fast-check.dev/llms.txt)
- ProseMirror forum thread on "fuzz / monkey / gremlin testing" with gremlins.js. The poster reported no bugs found with it. — [discuss.prosemirror.net #384](https://discuss.prosemirror.net/t/fuzz-monkey-gremlin-testing/384/2)
- `tiptap-rusty-parser` uses Rust `proptest` for properties such as normalization preserving text content. — [docs.rs tiptap-rusty-parser proptest.rs](https://docs.rs/crate/tiptap-rusty-parser/0.4.3/source/tests/proptest.rs)
- `text-document` (Rust) keeps separate `fuzz_tests.rs` and `invariant_tests.rs`. — [docs.rs text-document invariant_tests.rs](https://docs.rs/crate/text-document/1.6.3/source/tests/invariant_tests.rs)
- lezer-markdown's own suite includes an invariant check (tree length must not exceed document length). This is a property worth fuzzing for custom extensions. — [test-markdown.ts](https://raw.githubusercontent.com/lezer-parser/markdown/main/test/test-markdown.ts)

### Inferences
- High-value properties for this app:
  - After any random sequence of toggle commands and edits applied through the fake-dispatch harness, toggle open and close markers stay balanced, and the selection stays inside `0..doc.length`.
  - Applying a toggle command twice returns the original doc (when the command is meant to be an involution).
  - The custom Lezer extension's tree length equals the doc length on random markdown strings, with no throws.
  - In Rust, `proptest` checks that link rewriting is idempotent and that rewriting A to B to A restores the input.
- Golden files fit link rewriting well: a `fixtures/` directory of `input.md` / `expected.md` pairs, iterated by a single test, with an env var (`UPDATE_GOLDEN=1`) to regenerate. Review the diffs in git. vitest's `toMatchFileSnapshot` or Rust's `insta` crate do the same thing. (Tool names are from general knowledge and were not fetched in this pass.)

### Gaps
- I found no sourced article applying fast-check model-based testing to a CodeMirror or ProseMirror editor specifically.
- I did not verify `insta` or vitest `toMatchFileSnapshot` docs in this pass.

## Best value for a solo developer, and common mistakes

### Takeaway
Sources agree on the order: state-only command and transaction tests first (fast, deterministic, what CM itself does), then parser tree-string tests, then a few real-browser tests for DOM-dependent behavior. Real-app e2e is the costliest tier, especially for Tauri on macOS. The main mistakes are trying to drive contenteditable in jsdom and simulating input with synthetic DOM events.

### Cited Findings
- CodeMirror keeps command logic tests state-only and puts all view behavior in real-browser tests. — [buildhelper README](https://github.com/codemirror/buildhelper); [commands tests](https://raw.githubusercontent.com/codemirror/commands/main/test/test-commands.ts)
- Lexical: "`contentEditable` doesn't work in jsdom." Test state changes through the API, and real input and selection in a browser. — [Lexical testing docs](https://raw.githubusercontent.com/facebook/lexical/main/packages/lexical-website/docs/testing.md)
- Marijn recommends a headless browser over jsdom for the view. — [discuss.codemirror.net #7292](https://discuss.codemirror.net/t/editorview-assumes-the-existance-of-global-document/7292)
- Synthetic key events on `contentDOM` do not change state. — [discuss.codemirror.net #3847](https://discuss.codemirror.net/t/how-to-simulate-user-input-for-unit-tests/3847)
- Forgetting `view.destroy()` in jsdom leaves timers that fire after teardown. — [BlockNote PR 2816](https://github.com/TypeCellOS/BlockNote/pull/2816)
- Forgetting `clearMocks()` leaks Tauri mock state between tests. — [Tauri docs: Mocking](https://v2.tauri.app/develop/tests/mocking/)
- On macOS, `tauri-driver` alone cannot drive the app. — [Tauri docs: WebDriver](https://v2.tauri.app/develop/tests/webdriver/)

### Inferences
Suggested order of adoption for this app:
1. Add `mkState`/`stateStr` with `|`/`<>` markers to the existing fake-view harness, and convert toggle tests to one-line before/after strings.
2. Add parser tests for custom Lezer extensions by comparing `tree.toString()`, plus a tree-length invariant.
3. Move link rewriting and file operations into pure Rust functions, tested with `cargo test`, temp dirs and golden fixtures.
4. Add one fast-check property test for toggle balance or round-trips.
5. Add vitest browser mode (Playwright) only when widget or decoration DOM bugs appear.
6. Add real Tauri e2e via WebdriverIO last, if ever.

Mistakes to avoid:
- Asserting on internal decoration objects or private fields instead of observable doc, selection or DOM output.
- Mocking `EditorState` itself. It is cheap and real, so build it.
- Over-mocking `invoke` so that tests only check the mocks.
- Relying on fixed `sleep`s for watchers or debounce.
- Testing selection or caret position through jsdom.

### Gaps
- I found no primary-source cost/benefit study for solo projects. The ordering above is synthesized from the projects' own tiering.
