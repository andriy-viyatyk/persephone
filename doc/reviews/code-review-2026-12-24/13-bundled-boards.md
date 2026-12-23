# 13 Bundled boards and other shipped assets

First review of this code. HEAD a1e2d0b09, 2026-12-24.

## Summary

**Verdict: Mixed.** The Terminal board is good: small modules, a real session-resume protocol, back pressure in both
directions, bounded input, careful teardown. The board library build scripts, the component catalog, the demo board and
`bundled-boards.ts` are also in good shape. The REST Client and Excalidraw boards are weaker. They were ported from
built-in editors, and the port lost behavior that the built-ins had (reading incomplete files, saving a waiting edit
before Save or close). Their problems are the same classes the first round found in `src/`: an edit that has not reached
its owner yet, unreadable data treated as empty, one fact held by two owners.

The three biggest problems:
1. **A new REST Client page drops the first request the user types** (BRD-B1), and a collection with a missing optional
   field can be edited but never saved (BRD-B2).
2. **The Excalidraw library file is overwritten from memory** (BRD-B3): two open drawings erase each other's additions,
   and an unreadable library is replaced. Installing a library from the web never works (BRD-B4).
3. **Edits younger than 500 ms are lost** on Ctrl+S, close, reload and editor switch in both content boards (BRD-B5).
   `src/` got a flush step for this in the last epics; boards were left out.

## Coverage

- **Read in full:** `assets/boards/rest-client/` (manifest, guide, all of `src/` except `components/icons.js`),
  `assets/boards/terminal/` (all JS, HTML, manifest, `en.json`), `assets/boards/excalidraw/` (`index.html`, manifest,
  `library-fetch.cjs`), `assets/terminal-integration/`, `assets/board-template/`, `assets/board-template-header.md`,
  `assets/board-base.css`, `assets/demo-board/` (JS, HTML, manifest, service and node scripts), `boards-assets/README.md`,
  `chart-theme.js`, `mermaid-theme.js`, `scripts/build-board-lib.mjs`, `build-terminal-lib.mjs`,
  `build-rest-client-lib.mjs`, `src/main/board/bundled-boards.ts`, `board-scaffold.ts`.
- **Read to trace a path:** `src/board-shim/` (host content, fetch, shared state, execute, frame behaviours), the frame
  bridges, `BoardContentEditorModel`, `content-host-slot.ts`, the board part of `openRawLink`, `terminal-service.ts`,
  `src/terminal-host/session*.ts`, `shells.ts`, `board-page-router.ts` (opening of bundled pages), the board guides.
- **Skimmed:** CSS of the three boards and of the demo board, `boards-assets/manifest.json`, language packs (keys were
  compared with a script; the translated text was not read), `boards-assets/*.css`.
- **Generated or vendored, left out:** `assets/boards/excalidraw/lib/`, `assets/boards/terminal/lib/`,
  `assets/boards/rest-client/lib/codemirror.js`.
- **Executed outside the app:** the REST Client model, parser and serializers in Node with a fake bridge, a generated
  `cmd` line, and the two shell integration scripts. The app was not started. There is no `assets/agents` folder.

## Fixes of the first round

Not applicable: no earlier review covered this area.

## Bugs

### BRD-B1: A new or empty REST Client page drops the request the user types
- **Severity:** High   - **Status:** CONFIRMED (path traced; reproduced with the model in Node)   - **Origin:** older
- **Where:** `assets/boards/rest-client/src/rest-client-model.js:64`, `:180`, `:460`; `board-page-router.ts`
  (`addBundledBoardPage`)
- **Trigger -> result:** **+** -> REST Client (or open an empty `.rest.json`), type a URL, wait half a second. The request
  disappears and the page shows "no request selected". The saved content is `{ requests: [] }`.
- **Why it happens:** `addBundledBoardPage` creates the page with empty content. The model then shows an in-memory default
  request that is not in the document. Typing records an `update` operation for its id. The save applies that operation to
  the document (`requests: []`), finds nothing to update, writes an empty list and takes it back as the current data.
  The Requests panel is a second frame with its **own** default request and another random id. A click on its row makes
  the two frames correct each other's `selectedRequestId` without end, with a full render each time (more than 200 merges
  within the test's time limit).
- **Fix:** an empty document gets its default request as an `add` operation, by the main frame only. The panel frame shows
  what is in the document and nothing else. `#selectFirst` in the panel frame must not write the shared selection.

### BRD-B2: A collection with a missing optional field cannot be saved
- **Severity:** High   - **Status:** CONFIRMED (reproduced in Node)   - **Origin:** older (lost in EPIC-121)
- **Where:** `rest-client-model.js:24` (`parseContent`), `rest-client-serializer.js:9`
- **Trigger -> result:** open a hand-written, agent-written or old collection whose requests lack `headers`, `formData` or
  `formDataEntries`. The page opens, but Send, the agent model and every save throw "Cannot read properties of undefined
  (reading 'filter')" or similar, as a toast. The edit never reaches the document, so the tab is not marked modified and
  closes without a question. Requests without an `id` all share the id `undefined`: one edit
  changes every one of them.
- **Why it happens:** the built-in editor filled every missing field when it loaded (`RestClientEditor.loadData`, removed in
  8bab479f6). The board only checks `type` and `requests`. Its own guide says these fields are optional.
- **Fix:** one `normalizeRequest(raw)` in `rest-client-types.js`, called by `parseContent`, with the old defaults
  (`bodyType` is `raw` when a body exists). Give a request without an id, or with a repeated id, a new one, and write the
  ids back with the next save so both frames agree.

### BRD-B3: Excalidraw overwrites the shared library file from memory
- **Severity:** High   - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `assets/boards/excalidraw/index.html:195-204` (`loadLibrary`), `:207-213`, `:220-236`
- **Trigger -> result:**
  1. Open two drawings. Add a shape to the library in A, then another in B. B writes its own list: A's shape is gone from
     the file.
  2. The file is locked, on a folder that is not reachable, or damaged. `loadLibrary` returns `null` for every error, so
     the library looks empty. The next added item replaces the whole file with that one item.
  3. Change **Library folder** while a drawing is open. The next library change writes the old library over the file in the
     new folder.
- **Why it happens:** the file is read once at mount, and each change writes the full in-memory list to the path resolved
  at that moment. It breaks guardrail 15 (unreadable is not empty).
- **Fix:** only "not found" means empty; any other read error blocks saving and is reported once. Before writing, read the
  file again and merge by item id (removals as an explicit difference to the last list seen). Reload the library when the
  setting or the file changes (`persephone.watch`). Accept the older `library` key too.

### BRD-B4: Installing an Excalidraw library from the web always fails
- **Severity:** Medium   - **Status:** CONFIRMED   - **Origin:** older (since 94cd6b12d)
- **Where:** `excalidraw/index.html:283`, `excalidraw/board-manifest.json:19`, `src/main/board-host/rpc/events.ts`
  (`mayExecute`)
- **Trigger -> result:** Library -> Browse libraries -> Add to Excalidraw. On return: "Failed to install Excalidraw
  library: permission-denied ...".
- **Why it happens:** the download runs through `persephone.executeNode`. The manifest declares `execute: false`, and a
  bundled board gets exactly what its manifest declares. The user guide (`editors/draw.md`) describes the feature as
  working.
- **Fix:** use `persephone.fetch` with `network: "internet"` and delete `library-fetch.cjs`. This is a smaller grant than
  `execute`. Add a size limit; the current script has none.

### BRD-B5: Ctrl+S, close, reload and editor switch miss the last half second of edits
- **Severity:** Medium   - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `rest-client-model.js:449`, `:481`; `excalidraw/index.html:422`, `:875`;
  `src/renderer/editors/board/BoardContentEditorModel.ts:38`
- **Trigger -> result:** type in the URL or draw, then press Ctrl+S within 500 ms. The file is written without the last
  edit, and the tab turns modified again a moment later. Close the tab or switch to Text in that window instead: the edit
  is gone, and if it was the first edit there is no "Save changes?" question.
- **Why it happens:** both boards delay `host.setContent` by 500 ms. The shim sends `content.save` at once. The host calls
  `flushPendingEdits` before every save, leave and transfer, but `BoardContentEditorModel` gives the slot no flush
  function, because the text is in another frame. The REST Client does flush on `pagehide`, but the frame is already
  retired and `BoardFrameSession.identify` drops the message. Excalidraw cancels its timer.
- **Fix:** see BRD-1. Until then each board can flush on a capture-phase Ctrl+S and on window `blur` (a click on the tab or
  on the editor switch blurs the frame first).

### BRD-B6: Edits in the JSON headers view are not recorded
- **Severity:** Medium   - **Status:** CONFIRMED for paste, Backspace, Delete, Enter, Tab and undo; PLAUSIBLE for the last
  typed character (needs a real browser)   - **Origin:** older
- **Where:** `rest-client/src/request-builder.js:145`
- **Trigger -> result:** Headers -> JSON, paste a header object, press Send. The old headers are sent. Switching to Table
  shows the old headers.
- **Why it happens:** the editor listens to the DOM `input` event. CodeMirror handles paste and these keys itself and
  cancels the browser's own action, so no `input` event follows. For typed characters the event is dispatched before
  CodeMirror's mutation observer has updated `state.doc`, so the listener probably reads the text without the last
  character.
- **Fix:** `EditorView.updateListener` with `update.docChanged`, as the body editor already does at line 182.

### BRD-B7: An invalid JSON header text blocks other requests
- **Severity:** Medium   - **Status:** CONFIRMED (reproduced in Node)   - **Origin:** older
- **Where:** `rest-client-model.js:389`, `request-builder.js:145-151`
- **Trigger -> result:** leave the JSON headers of request A invalid, then select request B and press Send: "invalid
  headers". Every request is blocked until the user edits the JSON again. The invalid text itself is gone, because the
  render after the selection rebuilt it from the model.
- **Why it happens:** `headersJsonInvalid` is one flag on the model. It is not tied to a request and not reset by a render.
- **Fix:** keep the draft text and its error per request id, or reset the flag when the header view is built.

### BRD-B8: Every model change rebuilds the whole REST Client view
- **Severity:** Medium   - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `rest-client/src/main.js:25-69`, `views/request-tree.js:73`, `components/splitter.js:11`
- **Trigger -> result:** drag the splitter to enlarge the response and press Send: the split jumps back to 70/30. Type in
  the body while a request runs: when the response arrives the caret, focus and undo history are lost. Collapse a
  collection and click a request: the collection is open again and the tree is scrolled to the top.
- **Why it happens:** each `#notify` disposes all views and calls `root.replaceChildren()`. Split ratio, collapsed groups,
  scroll and editor state live only in the views that are thrown away.
- **Fix:** see BRD-2.

### BRD-B9: "Copy as cURL (cmd)" produces a command that breaks, and can run part of the body
- **Severity:** Medium   - **Status:** CONFIRMED (a generated line was executed with `echo` in place of `curl`)
  - **Origin:** older
- **Where:** `rest-client/src/request-copy.js:34-45`
- **Trigger -> result:** body `{"u":"http://a/?x=1&echo INJECTED"}` -> the pasted line runs `echo INJECTED` as a second
  command. Any `&`, `|`, `<` or `>` inside a JSON string does this. A body with line breaks (formatted JSON) is cut at the
  first line, and `%NAME%` is expanded. A request captured from a web page (network log -> REST Client) can carry such a
  body, so this is also a safety problem.
- **Why it happens:** `"` becomes `\"`. For `cmd.exe` that quote still ends the quoted part.
- **Fix:** Chrome's rule: escape for curl first (`\` and `"`), then put `^` before each `cmd` special character including
  the quotes, and encode line breaks. Also quote or validate `method`, which is copied unquoted in both cURL formats.

### BRD-B10: "Copy as" leaves out multipart and binary bodies
- **Severity:** Medium   - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `request-copy.js:9-18`
- **Trigger -> result:** copy a `form-data` request as cURL: no fields are in the result, without a notice. If the request
  had a raw body before, that old body is copied instead. The same happens for `binary`.
- **Fix:** `-F 'name=value'` / `-F 'name=@path'` and `--data-binary @path` for cURL; `FormData` for fetch, with a comment
  for files.

### BRD-B11: cURL import gives a wrong request for common commands
- **Severity:** Medium   - **Status:** CONFIRMED (each line run through the parser)   - **Origin:** older
- **Where:** `rest-client/src/request-parser.js:101-188`; the same code in `src/renderer/core/utils/curl-parser.ts`
- **Trigger -> result:**

  | Input | Result |
  |---|---|
  | `curl -X POST \` + CRLF + `https://...` (Windows clipboard text) | URL is a carriage return |
  | Chrome "Copy as cURL (cmd)" with `&` in the URL or a JSON body | `?a=1^&b=2`; body `^{^"k^":...` |
  | `--data-raw 'it'\''s ok'` (our own bash output) | body `it\s`, the rest is lost |
  | `$'...'` strings (Chrome, bash) | `$` stays in the body, escapes are wrong |
  | `-u user:pass https://...` | URL is `user:pass` |
  | `-F ...`, `--json ...` | dropped; the method stays GET |
  | `-d a=1 -d b=2` | only `b=2` |
  | form body `q=hello+world` | value `hello+world`, sent as `hello%2Bworld` |
  | `--data-urlencode 'q=100% sure'` | import fails, the text is pasted into the URL field |

- **Why it happens:** `quoteChar` is not cleared when a quote closes, only four `^` patterns are handled, line continuation
  expects LF, and options that take a value are not known.
- **Fix:** one tokenizer per dialect (bash with `$'...'`, cmd), a table of options with a value, and a notice that names
  ignored options. Do it once for both copies (BRD-4).

### BRD-B12: Office files, archives and fonts are treated as text responses
- **Severity:** Medium   - **Status:** CONFIRMED   - **Origin:** older (same rule in the removed built-in)
- **Where:** `rest-client/src/response-utils.js:8-15`
- **Trigger -> result:** download an `.xlsx` or `.docx` from an API: the pane shows broken characters, there is no **Save to
  file**, and the bytes are already lost by the UTF-8 decoding. The same for `application/msword`,
  `application/vnd.ms-excel`, `font/woff2`, `application/x-tar`, `x-7z-compressed`, `wasm` and `protobuf`.
- **Why it happens:** `includes("xml")` matches `openxmlformats`, and every unknown type counts as text.
- **Fix:** exact types and `+json` / `+xml` suffixes are text. For an unknown or missing type look at the bytes (a NUL byte
  or invalid UTF-8 means binary). Offer **Save to file** for text responses too.

### BRD-B13: A change of canvas background or grid is not saved
- **Severity:** Medium   - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `excalidraw/index.html:131-137`, `:406`
- **Trigger -> result:** change only the canvas background color and close the tab. The tab was never modified, nothing is
  asked, and the color is lost.
- **Why it happens:** the change test covers element versions and file ids. `appState` is not in it, although
  `serializeAsJSON` stores the background and grid settings.
- **Fix:** add the stored `appState` fields to the fingerprint.

### BRD-B14: A damaged `.excalidraw` file gives a blank page
- **Severity:** Medium   - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `excalidraw/index.html:121-129`, `:337`
- **Trigger -> result:** open a file with a merge conflict or a cut end: an empty page without a message, only a line in
  `ui.log`. If the open file becomes invalid through an outside change, the listener throws, the old scene stays, and the
  next stroke writes it over the new text.
- **Why it happens:** `JSON.parse` runs at module level without a catch, before the first render.
- **Fix:** an error view (the REST Client has one) that offers the Text editor, and no writes until the content parses again.

### BRD-B15: Scenes from outside skip Excalidraw's repair step
- **Severity:** Medium   - **Status:** PLAUSIBLE (the raw elements reach `updateScene`; which missing field crashes the
  renderer was not tested)   - **Origin:** older
- **Where:** `excalidraw/index.html:388-398`, `:746-753`
- **Trigger -> result:** an agent or script writes minimal elements (no `groupIds`, `seed`, `version`) into the open
  drawing. Opening such a file works through `initialData`, which Excalidraw repairs. The live update hands over the raw
  elements, so a render error is likely. Opening such a file also marks it modified, because the fingerprint was taken from
  the raw elements.
- **Fix:** pass the parsed scene through the exported `restoreElements` / `restoreAppState` in `parseExcalidrawContent`, so
  every path uses the same repaired scene.

### BRD-B16: Shell integration takes the exit code away from the user
- **Severity:** Medium   - **Status:** CONFIRMED (both scripts were executed)   - **Origin:** older
- **Where:** `assets/terminal-integration/powershell.ps1:11-14`, `bash.sh:19`
- **Trigger -> result:** PowerShell: `cmd /c exit 3`, then `$LASTEXITCODE` -> empty. A custom prompt (oh-my-posh, starship)
  also never sees it. Bash: a user's `PROMPT_COMMAND` reads `$?` as 0 after a failed command, so its error mark never shows.
- **Why it happens:** the prompt function sets `$global:LASTEXITCODE = $null` to notice the next native command, and does not
  put it back. The bash hook runs `printf` before the user's command.
- **Fix:** PowerShell: keep the value in a private variable, set `$global:LASTEXITCODE` back before the previous prompt is
  called, and tell a new native command apart by the history id. Bash: `(exit "$__persephone_status")` just before the
  `eval`.

### BRD-B17: Windows PowerShell with the default policy cannot load the integration script
- **Severity:** Medium   - **Status:** PLAUSIBLE (this machine has `RemoteSigned`; a machine with the Windows default,
  Restricted, was not tested)   - **Origin:** older
- **Where:** `src/terminal-host/session-launch.ts:87`, `shells.ts` (default shell)
- **Trigger -> result:** a Windows PC without PowerShell 7 and without a policy change: each new terminal opens with a red
  "running scripts is disabled on this system" message, after the 2 second wait, and without shell integration.
- **Why it happens:** the shell is started with `-File powershell.ps1` and no policy. Windows clients default to Restricted
  for Windows PowerShell 5.1.
- **Fix:** do not bypass the policy for the whole session, because user profiles would then load too. Pass the script text
  with `-Command` / `-EncodedCommand`, and load the profiles only if the policy allows scripts. Or start plain when the
  effective policy is Restricted.

### BRD-B18: OSC 8 links in the terminal ask, then do not open
- **Severity:** Low   - **Status:** CONFIRMED in code   - **Origin:** older
- **Where:** `terminal/terminal-tab.js:100-111` (no `linkHandler`), `src/main/windows/open-window.ts:168`
- **Trigger -> result:** click a link printed as an OSC 8 hyperlink (`gh`, `ls --hyperlink`, coding agents). A question
  appears, OK does nothing. While the question is open all board frames are blocked, because `window.confirm` is a
  synchronous request in boards.
- **Why it happens:** the web-links addon handles plain URLs only. For OSC 8 xterm uses its default: `confirm()`, then
  `window.open()` without a URL, which main denies.
- **Fix:** `linkHandler: { activate: (_event, url) => activateLink(url) }` in the `Terminal` options, with the real target as
  hover text. Consider Ctrl+click for both kinds; now a click that only wants focus opens the browser.

### BRD-B19: The exit message can appear before the last output
- **Severity:** Low   - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `terminal/terminal-tab.js:308-330`, `:370-382`, `:384-399`
- **Trigger -> result:** a command that ends with a lot of output: `[Process exited with code 0]` stands in the middle of it.
- **Why it happens:** output goes through `tab.outputQueue`, one chunk at a time. `writeAfterOutput` does not wait for that
  queue; it calls `term.write` directly.
- **Fix:** let `writeAfterOutput` append to `outputQueue`; remove `writeTerminal`.

### BRD-B20: An agent cannot `run` in a resumed terminal
- **Severity:** Low   - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `terminal/terminal-tab.js:336-340`, `agent-model.js:512-517`
- **Trigger -> result:** reload the board or the window, then call `tabs[0].run("dir")` on an idle shell: "Shell integration
  has not reported an idle prompt."
- **Why it happens:** the resume clears the markers, the screen replay has none, and `run` needs a last `A` or `B`.
- **Fix:** the host reports the last marker in `opened` when it resumes, or `run` accepts a resumed tab without markers when
  the cursor row is not empty.

### BRD-B21: "Open in Image Viewer" works only for PNG
- **Severity:** Low   - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `rest-client/src/views/response-viewer.js:98`, `src/renderer/api/boards/board-host-rpc.ts:77`
- **Trigger -> result:** a JPEG, GIF or WebP response -> "Failed to open image: The Board does not own this link scheme.",
  plus an unhandled rejection in the board. `image/png; charset=...` fails too.
- **Why it happens:** the link check allows only `data:image/png;base64,`. The branch that opens the image, a few lines later
  (`:230`), accepts every `data:image/`.
- **Fix:** allow raster `data:image/*;base64,` when the editor is the image viewer, in both checks (main and renderer), with
  one shared function. Catch the promise in the board.

### BRD-B22: The Requests panel can delete the saved responses
- **Severity:** Low   - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `rest-client/src/response-cache.js:42-67`
- **Trigger -> result:** send a few requests, delete one that has no response in the panel, restart: the saved responses are
  gone.
- **Why it happens:** each frame has its own cache, loaded at its start, and both write the same page-state key. A delete in
  the panel writes the panel's old copy, often the empty one, which removes the key.
- **Fix:** only the main frame owns the cache (BRD-2).

## Refactorings

### BRD-1: A flush request for content boards
- **Priority:** P1   - **Effort:** M   - **Where:** `src/ipc/board-bridge/frame-protocol.ts`, `src/board-shim/host-content-api.ts`,
  `content-host-bridge.ts`, `BoardContentEditorModel`, both content boards
- **Problem:** the host has one mechanism for edits that are not in the document yet (`addPendingEditsHook`), but it is
  synchronous and boards cannot join it. Every content board, also those of other authors, loses its last edits (BRD-B5).
- **Refactor:** `persephone.host.onFlush(() => content | undefined)`. The host asks the frame before save, leave, transfer
  and editor switch, waits a short fixed time, and then continues. `BoardContentEditorModel` owns the waiting. Reuse the
  existing host-to-frame request; no new correlator. In the shim, Ctrl+S runs the same callback first, so that path needs
  no round trip.
- **Payoff:** one fix for all content boards; board authors keep their delay without losing data.
- **Risk / contracts:** `BOARD_BRIDGE_VERSION` bump and guide text. A frame that does not answer must not block closing.

### BRD-2: REST Client: one owner of the document, views that update
- **Priority:** P1   - **Effort:** M   - **Where:** `rest-client-model.js` (504 lines), `main.js`, `response-cache.js`, `views/`
- **Problem:** the main frame and the panel frame each run the full model: own data, own save queue, own response cache, own
  default request. They meet only in the text of the document, so they need an operation log and echo comparison, and two
  saves at the same moment can still drop one. Each change also rebuilds all DOM. BRD-B1, B7, B8 and B22 come from this.
- **Refactor:** the main frame owns document, cache and selection. The panel sends commands (`add`, `delete`, `move`,
  `select`) and draws a small tree snapshot (id, name, method, collection) from the shared state. Split the model into
  `CollectionDocument` (parse, normalize, operations, save), `RequestRunner` (send, cancel, cache) and view state
  (split ratios, collapsed groups, header draft). `main.js` tells the views what changed instead of rebuilding them.
- **Payoff:** four bugs lose their cause, and a feature such as request history (already in the backlog) gets a clear home.
- **Risk / contracts:** main-frame loading order: the panel can load first and must wait for the snapshot. No credentials in
  the shared state. The agent model stays the same.

### BRD-3: Move the Excalidraw board out of `index.html`
- **Priority:** P2   - **Effort:** M   - **Where:** `excalidraw/index.html` (about 890 lines, most of it one inline script)
- **Problem:** library storage, scene sync, export, toolbar, capability handlers and startup share one scope and about 15
  mutable variables. The import map is generated into the same file. It is the hardest board to change, and the only one
  whose toolbar and messages are English only, although it ships 18 language packs (their only texts are for the manifest).
- **Refactor:** `src/scene-sync.js` (parse with restore, fingerprint, write, external change), `src/library-store.js`
  (BRD-B3), `src/export.js`, `src/intents.js`, `src/toolbar.js`, `src/main.js`. `index.html` keeps the import map and one
  script tag. Move the texts to `lang/en.json`.
- **Payoff:** B3, B13, B14 and B15 each become a change in one small file; the texts can be translated.
- **Risk / contracts:** `build-board-lib.mjs` writes between the import-map markers; keep them. Keep the comments on the async
  `initialData`; they record measured behavior.

### BRD-4: One cURL and fetch parser
- **Priority:** P2   - **Effort:** S-M   - **Where:** `rest-client/src/request-parser.js`, `src/renderer/core/utils/curl-parser.ts`
- **Problem:** two copies with the same bugs (BRD-B11) that already differ: `--url`, `-v` and `-i` are known only in `src/`;
  duplicate headers and `--data-urlencode` only in the board. The header comment in `src/` says the board uses it. It does
  not.
- **Refactor:** `src/shared/http-command-parser.ts` returns headers as a list plus the ignored options. The renderer imports
  it; `build-rest-client-lib.mjs` bundles it into the board's `lib/`, as it does with CodeMirror. The opposite direction
  (`request-copy.js`) belongs in the same module, so a round trip can be checked.
- **Payoff:** the quoting rules exist once, for import and export.
- **Risk / contracts:** the built file is committed: name the source in its banner and check in `npm run lint` that it is
  current.

### BRD-5: Make the blank template follow its own guide
- **Priority:** P2   - **Effort:** S   - **Where:** `assets/board-template/`
- **Problem:** agents copy this. `index.html` styles the bare `button` element and gives it vertical padding: exactly what
  `board-base.css` and the guides warn about (it restyles controls of vendored libraries and gives oversized buttons).
  `scripts/hello.js` is not called by anything, its comment points to code in `app.js` that is not there, `execute` is off,
  and its form (`node` from `PATH`) is the one the guides advise against.
- **Refactor:** use `.p-toolbar`, `.p-btn primary` and a small `style.css`. Rename the script to `hello.mjs`, state in its first
  line that it needs `execute: true`, and show the `executeNode(...).getJson(/@@RESULT@@(.*)/)` call in a comment in `app.js`.
- **Payoff:** each new board starts right.
- **Risk / contracts:** `board-template-header.md` and `agents/boards/index.md` name the files.

### BRD-6: Check the copied board styles
- **Priority:** P3   - **Effort:** S   - **Where:** `assets/boards/*/board-base.css`, `rest-client/styles/dialog.css`
- **Problem:** bundled boards carry copies of `assets/board-base.css` and `boards-assets/dialog.css`. For user boards a
  snapshot is intended; for our own boards it is drift. The REST Client copy already misses the `.p-btn[hidden]` rule.
- **Refactor:** a check in `npm run lint` that the bundled copies equal their source. Do not add a new serving route.
- **Payoff:** a base style fix reaches our boards.
- **Risk / contracts:** none.

Not recommended: a shared component library for the three boards. They repeat small things (popup menu, splitter, icon
strings), but the copies do not have to change together.

## Small items

- `rest-client`: `setContentType` exists three times (`rest-client-model.js:16`, `request-builder.js:35`,
  `ai-vision-model.js:142`), the GET/HEAD body rule twice (`request-builder.js:95`, `ai-vision-model.js:106`), and the
  language and body lists twice. Give each one owner.
- `rest-client`: dead code: `BODY_TYPES`, `readOnly` and `getRows` in `key-value-table.js`, `#permanentlyDisposed` next to
  `#disposed`, and `views/request-editor.js`, which only forwards.
- `rest-client/src/components/confirm.js:6`: "never use window.confirm" is outdated since US-1762.
- `rest-client`: editing in the JSON headers view turns disabled headers on and drops repeated names; repeated `Set-Cookie`
  headers are merged in the JSON view of a response.
- `rest-client`: multipart field names and file names are not escaped (`"` breaks the part header).
- `response-cache.js`: a response over 9 MB pushes out all other saved responses before it is dropped itself.
- `terminal`: `error.tabClosed` is not in `lang/en.json` (the text is only used internally); five messages are unused
  (`provider.remote`, `action.chooseShell`, `shell.default`, `error.shells`, `agent.help.activate`).
- `terminal`: the serialize addon is loaded for each tab and never used.
- `terminal`: Restart moves the tab to the end of the list and forgets its folder.
- `terminal`: a right click pastes at once. Without bracketed paste a text with several lines runs directly. Windows Terminal
  and VS Code ask first; a question for multi-line text is worth adding. `editors/terminal.md` lists no shortcuts and does
  not mention the right click.
- `terminal/theme.js:29`: `` `${accent}66` `` needs a six-digit hex color; all built-in themes have one, a custom theme may not.
- `excalidraw`: a theme switch in the app does not change an open drawing; `onThemeChange` only renders again with the old
  value.
- `boards/bridge.md:85`: `info.exitCode` is `undefined`; the exit event has `{ code, signal }`.
- `boards/bridge.md:118`, `agents/boards/bridge.md:94`, `agents/boards/services.md:90` and `demo-board/app.js:316` treat one
  stdout chunk as one JSON line. A chunk is bytes and can hold half a line. Show a line buffer once and reuse it.
- `demo-board/index.html:435` says bridge 1.70.0, the manifest says 1.71.0. `demo-board/app.js:297` uses `C:\` and fails on
  Linux.
- `boards-assets`: README and manifest say av-grid 2.12.1, the agent guide says 2.16.0 or later. The Mermaid URL is
  `mermaid@11` although the entry is described as pinned.
- Navigation: `key-files/boards-editor.md` has one row per bundled board, which is enough for the Terminal. Add for each
  content board which file owns parse, save and external changes, and name the three `build-*-lib` scripts.
