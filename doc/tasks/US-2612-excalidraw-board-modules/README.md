# US-2612: The Excalidraw board in modules

Epic: [EPIC-281](../../epics/EPIC-281.md). Finding: BRD-3 ([13-bundled-boards.md](../../reviews/code-review-2026-12-24/13-bundled-boards.md)),
plus the small item "a theme switch in the app does not change an open drawing". Implement before
[US-2613](../US-2613-excalidraw-scene-safety/README.md).

## Goal

Move the Excalidraw board's inline script into modules with one job each, and move its user-visible texts into the board's language files,
with no other change of behavior. Then, as a separate last step, the drawing follows the app's theme.

## Background

### Today

`assets/boards/excalidraw/index.html` (827 lines) holds the first-paint styles, the generated import map and one inline module script of about 590
lines with all the state. `src/library-store.js` is the only module. `lang/en.json` is `{ "messages": {} }`; the 17 other packs hold only
`manifest.*` keys, so the toolbar, dialogs and notifications are English in every language.

### Loading rules (verified)

- The board CSP (`src/main/board/board-protocol-service.ts`, `BOARD_CSP`) is `script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'`. A
  `<script type="module" src="./src/main.js">` is allowed; the inline import map needs `'unsafe-inline'`, which it has today. An import map applies
  to bare specifiers from every module of the document, so it must stay before the script tag.
- `scripts/build-board-lib.mjs` (`writeImportMap`) rewrites only the text between `<!-- import-map:start -->` and `<!-- import-map:end -->` in
  `index.html` and removes only `lib/`. No change to the script.
- `window.EXCALIDRAW_ASSET_PATH = "./lib/"` is set **before** `lib/index.js` is imported. Static imports are hoisted, so `main.js` must keep
  `await import(...)` for React and everything under `lib/`. Local modules never import `lib/`; they receive what they need from `main.js`.
  The value is resolved against the document, so it does not change with the script's folder. Dynamic imports from `src/main.js` use
  `../lib/index.js`, `../lib/deps/excalidraw-mermaid-to-excalidraw.js`.
- A change of the app language applies after the windows are reloaded (`settings-catalog.ts`, setting `language`). The board frame is rebuilt, and
  `persephone.i18n.t` reads tables that are fixed per document. So toolbar texts need **no** live update and no listener.

### Start order (measured behavior, keep it)

1. Set `EXCALIDRAW_ASSET_PATH`, import React, `react-dom/client`, `lib/index.js`, the Mermaid converter.
2. Resolve `langCode` from `persephone.locale.code`.
3. `await persephone.host.getContent()`. It **rejects** on a page without a content host (the "New Excalidraw" row, a capability intent); the board
   then runs without a host. Parse the text.
4. `await persephone.navigation.createReturnUrl()` (a failure is logged).
5. With a host: subscribe `host.onContentChange`, register `host.onFlush`.
6. `persephone.aiVision.expose(model)`.
7. `persephone.toolbar.set(...)`, `toolbar.onAction(...)`.
8. `createRoot`, `navigation.onReturn`, `onThemeChange` (its callback runs at once and is the first render), `intent.onRequest`.
9. `beforeunload` disposes.

`initialData` is applied by Excalidraw **asynchronously**, after it hands out the API; `editorReady` settles at the first `onChange`, with a
1000 ms floor. Every comment that records a measurement moves with its code: the async `initialData` / wiped insertion at +33 ms and +111 ms,
the standalone page without a host, `clipboard.writeImage` and "Document is not focused", the flash of white before mount (stays in
`index.html`), the library download limit, restore not being a fixed point (already in `library-store.js`), "Excalidraw's duplicate check
compares versionNonce".

## Implementation plan

### 1. Before any change: record the reference output (the proof, see "Proof of the move")

### 2. New modules in `assets/boards/excalidraw/src/`

No module imports `main.js`. Allowed imports among them: everything may import `i18n.js`; `export.js`, `intents.js`, `agent-model.js` and
`toolbar.js` may import `image.js`; `toolbar.js` imports `notifyFailure` from `export.js`; `library-install.js` imports `library-store.js`.
No cycle.

| Module | Exports | State it owns | Gets by injection |
|---|---|---|---|
| `main.js` | — (composition root) | `drawDarkMode`, `libraryReturnUrl`, the React root, `renderBoard`, `adoptExcalidrawApi`, `beforeunload` | — |
| `i18n.js` | `t(key, params)` | — | `persephone` global (as `rest-client/src/i18n.js`) |
| `scene-sync.js` | `createSceneSync({ persephone, serializeAsJSON })` | `scene`, `excalidrawApi`, `saveTimer`, `lastFingerprint`, `allowEmptySceneWrite`, `hostAttached`, `editorReady` | `serializeAsJSON` |
| `image.js` | `getImageDimensions`, `mimeFromDataUrl`, `blobToDataUrl`, `errorMessage`, `createImageInserter({ sync, convertToExcalidrawElements })` | — (constants `IMAGE_OFFSET_X/Y`, `MAX_DIMENSION`, private `capDimensions`) | |
| `export.js` | `createExporter({ persephone, sync, isDark, exportToSvg, exportToBlob })` → `{ svgText, pngBlob, copyImage, saveAs, openInNewTab }`; `notifyFailure(persephone, key, error)` | — | |
| `toolbar.js` | `createToolbar({ persephone, sync, exporter, insertImage, theme: { isDark, toggle } })` → `{ attach(), showTheme(), dispose() }` | — | |
| `intents.js` | `createIntentHandler({ persephone, sync, insertImage, converters: { convertToExcalidrawElements, parseMermaidToExcalidraw, FONT_FAMILY } })` → `(intent) => Promise<void>` | — | |
| `agent-model.js` | `createAgentModel({ sync, exporter, insertImage })` → the `aiVision` model (members and texts unchanged) | — | |
| `library-install.js` | `createLibraryInstaller({ persephone, restoreLibraryItems })` → `{ attach(api), onLibraryChange(items), handleReturn(event), dispose() }` | `libraryStore`, `libraryLoadPromise`, `MAX_LIBRARY_DOWNLOAD_BYTES` | |

`library-store.js` stays the owner of the library file. `image.js` and `agent-model.js` are additions to the epic's list: the image insertion is used
by three callers and the agent model by none of the others, and neither belongs to any of the listed files.

`scene-sync.js` surface (names of today's functions in brackets):

```js
export function createSceneSync({ persephone, serializeAsJSON }) {
    return {
        load(),                 // step 3: getContent with the no-host catch, parse
        listen(),               // step 5: onContentChange (applyExternalScene) and onFlush (takeWaitingSave); returns unsubscribe
        attach(api),            // excalidrawApi = api; addFiles; updateScene      (the body of adoptExcalidrawApi)
        get api(),
        get scene(),            // the scene for initialData and elementCount before mount
        current(),              // getCurrentScene
        onChange,               // scheduleHostWrite (bound function; passed to <Excalidraw onChange>)
        writeNow(),             // writeCurrentSceneToHost
        cancelScheduledSave(),
        ready,                  // editorReady promise
        markReady(),
    };
}
```

`scene` and `excalidrawApi` are read elsewhere only through `sync.current()`, `sync.scene` and `sync.api`; only `scene-sync.js` assigns them.

`main.js`, shape:

```js
import { createSceneSync } from "./scene-sync.js";   // local modules only; they import nothing from lib/
// ...
window.EXCALIDRAW_ASSET_PATH = "./lib/";
const reactModule = await import("react");
// react-dom/client, ../lib/index.js, ../lib/deps/excalidraw-mermaid-to-excalidraw.js
const sync = createSceneSync({ persephone, serializeAsJSON });
await sync.load();
// createReturnUrl, sync.listen(), exporter, image inserter, agent model expose, toolbar.attach(), root, onReturn, onThemeChange, intent.onRequest, beforeunload
function adoptExcalidrawApi(api) {
    if (sync.api) return;
    sync.attach(api);
    library.attach(api);
    setTimeout(sync.markReady, 1000);
}
```

`index.html` before: `<script type="module">` with the whole board. After:

```html
<body>
    <div id="root"></div>
    <script type="module" src="./src/main.js"></script>
</body>
```

The `<head>` (styles with their comment, import map between its markers) does not change.

### 3. Texts

All user-visible texts go to `lang/en.json` and are read with `t()`. `library-store.js` imports `t` directly. Errors thrown to a caller (intent
`TypeError`s, `addImage()` / "not mounted", `"The drawing board has no content host."`), `aiVision` summaries and console lines stay English. The
`SVG` / `PNG` filter names stay.

| Key | English |
|---|---|
| `toolbar.theme.light` | Switch to Light Theme |
| `toolbar.theme.dark` | Switch to Dark Theme |
| `toolbar.copyImage` | Copy Image to Clipboard |
| `toolbar.save` | Save as file |
| `toolbar.save.svg` (also the save dialog title) | Save as SVG |
| `toolbar.save.png` (also the save dialog title) | Save as PNG |
| `toolbar.openNewTab` | Open in new tab |
| `toolbar.openNewTab.svg` | Open as SVG |
| `toolbar.openNewTab.image` | Open as Image |
| `toolbar.snip` | Screen Snip |
| `export.defaultName` | drawing |
| `export.nothing` | Nothing to export — the drawing is empty |
| `errors.filePath` | Failed to determine the drawing file path: {error}. Using a default name. |
| `errors.copyImage` | Failed to copy image: {error} |
| `errors.export` | Export failed: {error} |
| `errors.screenSnip` | Screen snip failed: {error} |
| `library.confirm.message` | `{ "one": "This will add {count} item to your library.", "other": "This will add {count} items to your library." }` |
| `library.confirm.title` | Add library |
| `library.confirm.add` | Add |
| `library.confirm.cancel` | Cancel |
| `library.install.failed` | Failed to install Excalidraw library: {error} |
| `library.install.invalidUrl` | The returned library URL is not valid. |
| `library.install.protocol` | The returned library URL must use HTTP or HTTPS. |
| `library.install.http` | Library download failed with HTTP {status}. |
| `library.install.tooLarge` | The library is larger than 10 MB. |
| `library.install.notLibrary` | The downloaded file is not an Excalidraw library. |
| `library.save.failed` | Failed to save the Excalidraw library "{path}": {error}. Your changes are kept in this drawing and saving is tried again. |
| `library.read.failed` | The Excalidraw library "{path}" cannot be read ({reason}). It is left unchanged. Items you add are saved when it can be read again; keep this drawing open. |
| `library.read.unreachable` | the folder cannot be reached |
| `library.read.damaged` | the file is damaged: {error} |
| `library.read.noItems` | it holds no library items |
| `library.read.noUserData` | Persephone user data folder is unavailable. |

`{error}` carries the technical message (with its code prefix where today's `notifyFailure` adds it). `ui.confirm` returns the chosen button text,
so the answer is compared with `t("library.confirm.add")`, not with `"Add"`. English output is character for character what it is today.

Add the same keys, translated, to the 17 other packs in `assets/boards/excalidraw/lang/` with the plural categories of each language, using the
glossary in `assets/guides/agents/languages-glossary.md`. Check with `npm run i18n:check-boards`.

### 4. Small edits

- `src/renderer/api/board-settings/board-settings-bridge.ts`: the comment names `assets/boards/excalidraw/index.html`; name `src/library-store.js`.
- `doc/architecture/key-files/boards-editor.md`: list the modules in the Excalidraw row.

### 5. Run the proof again and compare

### 6. Last step: the drawing follows the app's theme (the one change of behavior)

Before: `let drawDarkMode = !!persephone.theme.isDark;` once, and `onThemeChange(renderBoard)` re-renders with that stale value. After, in
`main.js`:

```js
let appDark = !!persephone.theme.isDark;
let pickedDark;                                    // undefined: the drawing follows the app
const theme = {
    isDark: () => pickedDark ?? appDark,
    toggle() {                                     // the drawing's own button
        const next = !theme.isDark();
        pickedDark = next === appDark ? undefined : next;   // back on the app's theme: follow it again
        renderBoard();
        toolbar.showTheme();
    },
};
persephone.onThemeChange((palette) => { appDark = !!palette.isDark; renderBoard(); toolbar.showTheme(); });
```

`theme.isDark` also drives `exportWithDarkMode`. Owner of the rule: `theme` in `main.js`. The choice lasts while the frame lives (as today).
Smoke: with a drawing open, switch the app to a light theme and back (drawing and button follow); press the drawing's button and switch the app
again (the drawing keeps its choice); press the button back and switch the app (it follows again).

## Proof of the move

Run steps 1-3 on the code **before** the change and again **after** step 5, in the dev app with the same app theme. Work in a scratch folder.

1. Create `move-proof.excalidraw` by script. Every element is complete (`index`, `seed`, `version`, `versionNonce`, `updated`, `groupIds`,
   `frameId`, `boundElements`, `isDeleted: false`, `link: null`, `locked: false`, `angle`, stroke and fill fields), so opening changes nothing:
   - a rectangle with a bound text (`containerId`, `boundElements`), `fontFamily: 1`;
   - a free text with `fontFamily: 5` (Excalifont), `fontSize: 28`, two lines;
   - an arrow with `startBinding` to the rectangle and `endBinding` to an ellipse (both list the arrow in `boundElements`);
   - a diamond and a line in one group (same `groupIds`), and a short `freedraw`;
   - an image element with `fileId: "proof-image"`, and `files["proof-image"]` = a 2x2 PNG data URL;
   - `appState`: `viewBackgroundColor: "#fff9db"`, `gridModeEnabled: true`, `gridSize: 20`.
2. Open it (`pages.openFile`), wait for `editor.app.editorIsMounted`, wait 2 seconds. Record: `pages[id].modified`, `editor.app.elementCount`,
   `editor.app.exportAsSvg()` to `<name>.svg`, `editor.app.exportAsPng({ scale: 1 })` to `<name>.png.txt`, a screenshot of the toolbar and of both
   toolbar menus.
3. Click the canvas, press `Control+a`, `ArrowRight`, `ArrowLeft`, wait 1 second, write `pages[id].content` to `<name>.json`. Close without saving.
4. Compare: `.svg` and `.png.txt` are byte-identical; `.json` is identical after removing `versionNonce`, `updated` and `source`; `modified` and
   `elementCount` are equal; the toolbar looks the same.
5. After only: open a blank drawing from **Tools & Editors** (no content host) and add a shape; run `capabilities["image.edit"].open` with a PNG and
   `capabilities["diagram.edit"].open` with a two-node flowchart; open a library drawing page and check the console log of the board is empty.

## Concerns

- A static `import` of anything under `lib/` in `main.js` or a module would run before `EXCALIDRAW_ASSET_PATH` is set. Only dynamic imports.
- `persephone.toolbar.update` before `toolbar.set` must not happen: `onThemeChange` is registered after the toolbar, as today.
- `sync.load()` must be awaited before `createReturnUrl`, and `listen()` must come after it, to keep today's order.
- The texts of `library-store.js` are read by tests of US-2556 through English; keep the English wording.
- No `window.persephone` change, so no `BOARD_BRIDGE_VERSION` bump. Manifest id, file masks, capabilities, settings and `data-name`s do not change.

## Acceptance criteria

- [x] `index.html` holds only the first-paint styles, the import map between its markers and one script tag.
- [x] The modules above exist; no import cycle; `lib/` is imported only dynamically by `main.js`.
- [x] Every measurement comment is kept beside its code.
- [x] The proof of the move passes.
- [x] All user-visible texts come from the language files; `npm run i18n:check-boards` reports every pack complete.
- [x] The drawing and its theme button follow the app's theme until the drawing's button chooses the other one.
- [x] `npm run typecheck` and `npm run lint` pass.

**Verification (2026-12-24, dev app):** proof of the move passed (`.svg` and `.png` byte-identical, `.json` identical without `versionNonce`,
`updated`, `source`, `modified` and `elementCount` equal, toolbar and both menus the same); blank drawing, `image.edit`, `diagram.edit` and a
library drawing page logged nothing; the theme smoke of step 6 passed. `createIntentHandler` takes no `persephone` (it does not use it). The 17
translated packs were written separately from this implementation.

## Files changed

| File | Change |
|---|---|
| `assets/boards/excalidraw/index.html` | Script moved out |
| `assets/boards/excalidraw/src/main.js`, `i18n.js`, `scene-sync.js`, `image.js`, `export.js`, `toolbar.js`, `intents.js`, `agent-model.js`, `library-install.js` | New |
| `assets/boards/excalidraw/src/library-store.js` | Texts through `t()` |
| `assets/boards/excalidraw/lang/*.json` | New keys, 18 packs |
| `src/renderer/api/board-settings/board-settings-bridge.ts` | Comment only |
| `doc/architecture/key-files/boards-editor.md` | Module list |
| `assets/guides/editors/draw.md` | The theme follows the app (at completion, `/userdoc`) |

## Files that need no change

`assets/boards/excalidraw/board-manifest.json`, `lib/`, `scripts/build-board-lib.mjs`, `src/board-shim/*`, `src/ipc/board-bridge/*`,
`src/main/board/*`, `integration-test/tests/boards/excalidraw/*.test.mjs` (they drive the board through the page and agent members, which stay).
