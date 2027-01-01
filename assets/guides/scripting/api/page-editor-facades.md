---
title: "Page Editor Facades"
audience: user
summary: "How do scripts access editor facades and automate browser, board, or window pages?"
---

# Page Editor Facades

## Editor facades

### `elements` and `highlight()`

Every editor facade below, except `link-view`, has the two members. `page.tab`,
`page.editorSwitches`, `page.panels` (and each panel) and `app.pages.compare` have them too.

- `elements` lists the curated controls: `name`, `purpose`, `where` (when known), `selector`, and
  live `visible`.
- `await highlight(name, message?)` shows the page and draws a ring around the control. The result
  has `found`; repeated controls report how many were found and drawn.

```javascript
console.log(page.editor.elements.filter(e => e.visible).map(e => e.name));
await page.editor.highlight("text-word-wrap-toggle", "Word wrap"); // a text (monaco) page
```

The editor of a page without a specific facade has neither member. An agent's or a board's script
gets a `private-page` error from these members on the user's private pages; your own scripts do not.

### Facades by editor id

The current `page.editor` value exposes the following existing operation surfaces when its id is
narrowed. A drawing page is a board page, so its `pages[i].editor` value is the board facade.

- `monaco`: selection, cursor, insertion, replacement, line reveal, highlighting, and the
  page-local `wordWrap` / `toggleWordWrap()` controls. Its `saveFile()` writes nothing and throws when the
  file changed on disk or its encoding cannot hold the text; see [Save the page](page.md#save-the-page).
- `grid-json`, `grid-csv`, `grid-jsonl`: rows, columns, cell editing, search, and row/column changes.
- `link-view`: links, categories, tags, and link editing.
- `md-view`: markdown preview state and rendered HTML.
- `svg-view`: SVG source and PNG export.
- `html-view`: HTML source, preview capture, image export, and resource/image actions.
- `mermaid-view`: diagram state and PNG export.
- `board-view` and `board-editor:<id>`: board state and board-specific operations. An Excalidraw
  page uses this board facade; it no longer has a dedicated drawing-editor facade.
- `browser-view`: browser navigation, tabs, DOM queries, ref-based interaction, waits, screenshots,
  network requests, and evaluation. See [Browser, board, and window page automation](page-editor-facades.md#browser-board-and-window-page-automation)
  for the shared interaction methods. DOM, wait, screenshot, and network methods accept an optional
  `{ tabId }` for a specific internal browser tab.
- `mcp-view`: MCP connection status, server metadata, request history, and copied Tools/Resources/
  Prompts panel state. `command` and `args` are read-only; the `url` setter rejects embedded
  credentials, fragments, and credential-like query parameters.
- `board-view` and `board-editor:<id>`: board identity, trust/render state, manifest, secondary
  views, busy/frame status, and `reload()` for the open board. A folder board also exposes
  `folderPath`, the claimed folder; its installed `boardRoot` is a separate value, and
  the board bridge's `getFilePath()` remains undefined for folder mode.
- `board-info`: published-board matches, install/properties state, version history, an explicit
  install-directory setter and native picker, and download cancellation. Trust and registration
  remain user actions.
- `toolset-view`: registered toolset identity, validity and errors, plus `refresh()`, `openFolder()`
  and `openLog()`.
- `tools-hub-view`: the active hub tab (`editors`, `search`, `tools`, or `site-extensions`) and `setTab()`.
- `mneme-config`: Mneme service, root, reindex, and model state, with refresh/restart, root-config,
  reindex, and model-update actions. Each root has a `state` (`ready`, `opening`, `noIndex` or
  `unavailable`) and, when it is not ready, an `error` with the reason. Failures are reported in
  `reindex.errors` and `reindex.error` (indexing), `model.engine` and `model.engineError` (model engine),
  and `model.download.error` (download).
- `mneme-root`: Mneme search query, mode, tag/date filters, result state, `rootState` with its `error`, and
  search/filter actions.
- `image-view`: image source, bounded inline PNG reads, annotation state and controls, PNG/original
  save, drawing export, and clipboard copy.
- `video-view`: video/audio source and playback state, native media controls, and VLC handoff.
- `file-diff`: selected original/modified revisions, staged-state detection, and read-only state.
- `env-vars-view`: environment-variable namespaces, profiles, values, and encryption state.
- `archive-view`: archive entries, selection, entry opening, and extraction.
- `log-view`: Log View entries, non-blocking output/dialog pushes, dialog results, and timestamps.
- `category-view`: Folder View provider state, listing, category navigation, and refresh.
- `git-tree`: repository history, changes, refs, ahead/behind state, and changed-file navigation.

The `html` value on `md-view` and `html-view`, and the `svg` value on `svg-view`, are `undefined`
when their backing preview host is not mounted; use each facade's `viewMounted` property to tell
that state apart from genuinely empty content. Mermaid's `svgUrl` is different by design: `""`
means its state-backed diagram has not rendered yet or rendered with an error.

### Browser, board, and window page automation

Browser pages and board pages expose their automation methods through `page.editor`. Use
`app.window.screen` to inspect or operate Persephone's own window and its active page:

```javascript
const tree = await page.editor.snapshot({ interactive: true });
await page.editor.click({ ref: "e12" });

const appTree = await app.window.screen.snapshot({ interactive: true });
```

Snapshots return an accessibility tree with refs. Pass a ref as `{ ref: "e12" }`; a string
locator is interpreted as a CSS selector, or may use `text=` for exact quoted / substring unquoted
text matching with normalized whitespace. Quoted text is case-sensitive; unquoted text is
case-insensitive. Nested visible matches prefer the smallest element and `nth` selects within that
list. This shared locator works on app-window, browser-page, and board targets. Snapshots can be narrowed to a subtree with `root`,
filtered to actionable items with `interactive: true`, or bounded with `maxNodes` and `maxChars`.
The returned tree can omit content beyond its size budget, so use the suggested scope or interactive
view when the snapshot reports that it was truncated.

The shared methods include `click`, `hover`, `mouseDown`, `mouseMove`, `mouseUp`, `wheel`, `type`,
`select`, `check`, `uncheck`, `clear`, `pressKey`, `keyDown`, `keyUp`, `drag`, `fillForm`,
`setInputFiles`, `evaluate`, `waitFor`, `screenshot`, `waitForResponse`, `dialogs`, `handleDialog`,
`consoleMessages`, and `pageErrors`.
Element actions accept a CSS selector or snapshot ref. Selectors also search open shadow roots, and a
`frame=` step (`frame=#pay >> role=button`) enters an iframe; see
[Frames and shadow DOM](../../agents/browser-frames.md). Selectors matching multiple visible elements
fail with the match count; pass `{ nth }` to choose one, or use a ref. Actions check that the target
is attached, visible, stable, enabled, and receives the event. `{ force: true }` skips those checks.
`type()` and `clear()` also need a field that is not read-only.
Mouse and keyboard input is trusted by default. Pass `{ synthetic: true }` to supported input
methods when a page specifically requires synthetic events. `select()` picks options of a native
select by value or label, programmatically; use trusted clicks and keys for custom dropdowns.

`mouseDown()`, `mouseMove()`, and `mouseUp()` let a script hold a pointer button while it reads the
page between movements. `wheel({ deltaX, deltaY }, target?)` sends trusted wheel input; omitted
targets use the last pointer position. Targets can be locators or viewport CSS-pixel coordinates.
Buttons remain held until released, and web-app test cleanup releases held buttons on pages adopted
with `ctx.usePage()`.

In browser and board guests, `hover()` also applies CSS `:hover` to the target and its ancestors
until the next pointer action. On those pages, `click()` tries one hover reveal when its initial
actionability check reports that a target is not visible; pass `{ hoverFirst: false }` to disable
this. `hover(sel, { nth })` keeps `:hover` on the nth match, and releasing input at the end of a test
run leaves no `:hover` on the page. `window.screen` does not force CSS pseudo state or make this reveal attempt. On browser and
board pages, trusted left clicks report an error when a recorded press and release produce no
`click` event; pass `{ checkClick: false }` for pages that intentionally handle the press without a
click. This check does not apply to `window.screen`. A click is treated as delivered if the page
closes during its release, such as when a click closes an owned popup.

`waitFor()` accepts one selector, text, disappearing text, or time condition. Browser pages also
provide `waitForNavigation()`, `waitForURL()`, and `navigateAndWait()` for
navigation lifecycle and URL waits. `waitForResponse()` is available on all three surfaces; arm it
before the action that sends the request. A string is the exact URL, a glob or a `/path`
([rule](../../agents/browser-waits.md)); a `RegExp` also works. It resolves when response headers arrive, or when the body finishes if
`includeBody: true`.

Browser pages provide `networkRequests({ includeBodies: true })` to opt into retained request and
response bodies. Response bodies can contain secrets, are omitted unless requested, and are available
only for requests captured after automation first used the tab and while Chromium still buffers the
body. Binary bodies are base64 encoded. `waitForResponse()` can also return an opt-in body with
`includeBody: true`. Boards and `window.screen` can wait for responses but do not expose browser
request history. See the [Browser editor guide](../../editors/browser/index.md) for using the browser UI.

Every facade's `$help` describes access through `page.editor` and gives its id-narrowing example.

For an image page, `page.editor.annotationState` reports the drawing mode, pin, selected tool, color,
width, and mark count. Use `setAnnotationTool`, `setAnnotationColor`, `setAnnotationWidth`,
`setAnnotationPinned`, `undoAnnotation`, and `clearAnnotations` to operate the same controls as the
viewer; these methods also work on inactive pages. `read(options?)` returns a PNG with annotations
and applied and original dimensions for inline MCP display. It defaults to a 2048-pixel maximum
longer side, accepts a positive-integer `maxDimension`, works for inactive pages, and does not write
a file. `savePngToFile(path)`, `saveAsPng()`, clipboard copy, and Drawing handoff include marks;
`saveOriginal()` keeps the original source bytes. Annotations persist across restart and are part of
the page's modified state, so closing a marked page asks before discarding them.

The browser and board facades may also expose an optional remote model at `page.editor.app`. A
trusted board publishes it with `persephone.aiVision.expose(root)`; a participating web page
publishes it with the `ai-vision` package. The model provides its own `$help`, `$describe`,
`helpSearch(...)`,
hints, writable properties, methods, `elements`, and `highlight(...)`. Board highlighting runs in
the selected owning frame, including a secondary view; browser-page kinds use the `page:` prefix
and remain confined to `.app`. User-opened private pages are rejected before probing. See the
[Boards](../../boards/index.md) and [Browser](../../editors/browser/index.md) guides for the workflows.
The model stays available through same-document SPA navigation while the page runtime remains alive.

### Board, Tools & Editors, and Mneme facades

These pages are available through the same `page.editor` object model used by the built-in editors.
They return snapshots of live page state; optional values are absent until the corresponding data
exists. For example:

```javascript
const editor = page.editor;
if (editor.id === "board-view") {
    console.log(editor.boardName, editor.renderState, editor.busy);
    await editor.reload();
}

if (editor.id === "mneme-root") {
    editor.setMode("hybrid");
    editor.setQuery("deployment notes");
    await editor.runSearch();
    console.log(editor.results);
}
```

On a board page, `getManifest()` reads the current `board-manifest.json` and returns a copied
snapshot of the normalized values Persephone applies. For example:

```javascript
const editor = page.editor;
if (editor.id === "board-view") {
    const manifest = await editor.getManifest();
    console.log(manifest?.browserUrlMasks, manifest?.settings, manifest?.guides);
}
```

Boards acting as file editors use an id such as `board-editor:drawio` and expose the same method.

The snapshot includes the manifest's supported fields, including `browserUrlMasks`, `contentMasks`,
`singleInstance`, `settings`, `guides`, and capability `alwaysOpensNewPage`. List values and nested
declarations are copied. Manifest fields are normalized before they are returned: for example,
`permissions` are trimmed and deduplicated, URL and file masks are lowercased, and unsafe service
paths are omitted. Optional fields stay absent when the manifest does not declare them; an absent
manifest returns `undefined`.

### Board Info editor facade

An open Board Info page exposes `properties` as a copied installed-board snapshot. It includes the
same normalized manifest-backed fields where present, plus Board Info state such as `root`,
`trusted`, install status, compatibility, and registration issues. Find that page through
`app.pages.all`:

```javascript
const boardInfoPage = app.pages.all.find(candidate => candidate.editor.id === "board-info");
if (boardInfoPage?.editor.id === "board-info") {
    const properties = boardInfoPage.editor.properties;
    console.log(properties?.fileMasks, properties?.contentMasks, properties?.capabilities);
    boardInfoPage.editor.setInstallDir("C:/Demo/board-installs");
    console.log(boardInfoPage.editor.installDir);
}
```

`setInstallDir(dir)` selects an explicit download parent; `changeInstallDir()` keeps the native
folder picker. Board Info and trust UI continue to show the real, copyable filesystem path.

For a local board, `listPublishFiles(sourceKey)` returns copied review rows for a registered
catalog source. Pass the selected row paths to `publish({ sourceKey, include, pullRequest? })`.
The catalog path is always `boards/<id>`, and the included files must contain
`board-manifest.json` with a version. A pull-request result gives the review branch and optional
URL or reason; it does not link the board. After the change is merged, publish the same content
again to link it.

For an installed Git board, `listPushFiles()` reviews untracked candidates and `listPushChanges()` returns the
tracked files that a Push or Release sends or keeps (`{ path, change: "modified" | "deleted" | "kept" }`). Then call
`push({ include, message?, pullRequest? })` or `release({ include, version, notes?, pullRequest? })`.
Tracked edits are included automatically by both actions. A pull-request result may carry
`manifestWarning`: the branch is pushed, but the local manifest keeps the old version. Release requires a strict SemVer version
higher than the current version and updates `board-manifest.json`. A Release pull request creates
no tag; after merge, call `release()` again with the same version to tag the merged commit. A
pull-request option pushes a branch; Persephone opens the request automatically when GitHub
credentials are available, and otherwise reports the branch for you to open on the host.

Mutation results are `done`, `conflict`, `refused`, or `pull-request`; inspect `kind` before taking
the next step. A conflict includes `remote` and `local` changed-path lists. Coded errors and
partial-success diagnostics propagate to the caller. These methods do not open the UI dialog.

Arrays and capability payload schemas in this snapshot are copied. See [Boards — Inspecting board
metadata from scripts](../../boards/custom-editors.md#inspecting-board-metadata-from-scripts) for the normalized
field behavior.

The board and toolset actions do not accept secrets and cannot grant board trust or toolset
registration. `board-info` can prepare or cancel a download, but registering a downloaded board
still requires the user's trust-dialog click. See [Boards](../../boards/index.md), [Agent Tools](../../agent-tools.md),
and [Mneme](../../mneme.md) for the user workflows.

### Data editor facades

The Grid facade is shared by JSON, CSV, and JSONL pages. It exposes copied `rows` and `columns`,
`rowKeys` in the same order as `rows`, row counts, search/filter/sort/selection state, hidden
columns, and CSV options. Use `rowKeys[i]` with `rows[i]` when calling `editCell` or
`deleteRows`; row keys are not added to the row objects themselves. Also use `addRows`,
`addColumns`, `deleteColumns`, `setSearch`, and `clearSearch`; CSV pages support
`setCsvDelimiter` and `setCsvWithColumns`. A delimiter set with `setCsvDelimiter` is kept with the
document; an empty text, a quote or a line break throws. Data-changing methods are caution-marked in the `call`
tree. While the grid shows an error or the file is locked, the row, cell and column methods throw and
nothing is written. In `rows`, a JSON or JSONL number too large or precise for a JavaScript number is a
string; a column's `name` can be `""` (a CSV column without a header cell).

`filters` is read-only. Each `value` is a condition with an `op`: `in` / `notIn` with `values`
(`{ value, label }`), `contains` / `notContains` / `startsWith` / `equals` with `text`, `containsAny` /
`notContainsAny` with `texts`, `range` / `notRange` with `from` and `to`, or `blank` / `notBlank`.

The REST facade exposes copied request and response snapshots, including the URL, headers, body,
and response body. It can select, add, rename, move, and remove requests, change request metadata
and header/form keys, and send the selected request. It deliberately does not accept password,
token, header-value, body-value, or form-value arguments. The `.rest.json` text remains available
through `page.content`, so this facade does not claim to redact values that are already in that
text; `send()` uses the request's actual headers and body and can contact a real service.

The environment-variable facade exposes parsed namespaces, profiles, variable names and values,
plus parse/encryption state. It can select namespaces and profiles, add or remove them, and open
the existing encryption dialog without accepting or returning its password. Values are not
redacted after unlock because the plaintext is already present in the page content. The separate
`app.boardVars` service remains the value-capable store for board environment variables.

### Archive, Folder View, and Git Tree facades

The Archive facade lists copied entry metadata, opens an archive-relative entry, and extracts the
archive to a directory. Extraction writes to disk and retains the archive's path-safety checks.
The Folder View facade lists copied items, opens items or categories, reports the provider and
current selection, and refreshes the listing. The Git Tree facade reports copied commits, changes,
refs, and ahead/behind counts; it can refresh, load more history, open a changed path in File Diff,
and reveal a branch, remote branch, or tag. Git commit, checkout, stage, and push operations are
not facade methods.

