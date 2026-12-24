# US-2613: A drawing changes only when the user changes it

Epic: [EPIC-281](../../epics/EPIC-281.md). Findings: BRD-B13, BRD-B14, BRD-B15
([13-bundled-boards.md](../../reviews/code-review-2026-12-24/13-bundled-boards.md)). Implement after
[US-2612](../US-2612-excalidraw-board-modules/README.md) (the module names below are its names).

## Goal

A drawing that cannot be read is never overwritten, a drawing that was only opened is never marked as modified, a change of the background or grid
is saved, and a scene from outside is repaired and cannot be undone into the old one.

## Background

### Today

- `parseExcalidrawContent` calls `JSON.parse` without a catch at module level: a damaged file gives a blank page. A damaged outside change makes
  the listener throw; the old scene stays, and the next stroke writes it over the new text.
- `sceneFingerprint` covers element versions and file ids only; a background or grid change is not a change.
- `applyExternalScene` hands raw elements to `updateScene`.
- The fingerprint baseline is taken from the raw elements, so a file with incomplete elements is written back right after opening.

### Measured with the vendored Excalidraw 0.18 in the dev app

| Question | Result |
|---|---|
| Restore of a complete element | Nothing changes (same `version`, `versionNonce`) |
| Restore of a minimal element (no `seed`, `version`, `groupIds`, `index`) | Filled in; `version` 2, a random `versionNonce` at every call |
| What `restoreElements` drops | Invisibly small shapes (zero size, a linear element or freedraw with fewer than 2 points); **unknown element types**, whatever their size; `type: "selection"`. A deleted element and an empty text stay, marked deleted. Unknown properties of an element are kept |
| What makes it throw | A `null` entry; a `line`, `arrow` or `freedraw` without `points` |
| A text element without `width`/`height` | Kept by the first restore with size 0, **removed by the second one**, which Excalidraw runs on `initialData`. So the text is lost today at open |
| `refreshDimensions: true` | Gives `height: NaN` for such text: not usable |
| `convertToExcalidrawElements([element], { regenerateIds: false })` | Measures a text (also with `containerId`) without changing its id |
| `restoreAppState` | Fills about 85 keys with defaults |
| Stored part of `appState` (`serializeAsJSON(..., "local")`) | `gridSize`, `gridStep`, `gridModeEnabled`, `viewBackgroundColor` |
| `onChange` while Excalidraw loads | Never: the initial state has `isLoading: true` and `onChange` is skipped while it is set (`lib/index.js`). The first call carries the loaded scene |
| Changes Excalidraw makes by itself after mount, when `initialData` is a scene restored twice | None: elements, files and stored `appState` equal the baseline after 3 seconds, also after `updateScene` of such a scene and after fonts load (`Fonts.onLoaded` only clears caches) |
| Zoom, scroll, selection, tool, current item colours, theme, open menu | The fingerprint below does not change. Background and grid change it |
| Cost per `onChange`, 5000 elements | Element and file part 0.34 ms, stored `appState` 0.002 ms (a whole serialization is 5.7 ms) |
| Raw minimal elements through `updateScene` (unfixed) | No crash at once; the board writes the document back with `"version": null` and without the missing fields |
| `updateScene` without `captureUpdate`, then a user action, then Undo twice | The outside change is reverted and the old scene returns |
| With `captureUpdate: CaptureUpdateAction.NEVER` | The outside change survives that Undo, **but an older Undo step still writes its old value** over an element that the outside change moved. `api.history.clear()` removes the steps |
| Opening a `type: "excalidrawlib"` file or damaged JSON (unfixed) | Shown as an empty drawing / blank page |
| `persephone.call("page.editorSwitches.switchTo", { args: ["monaco"] })` from the board frame | Switches this page to the text editor (`persephone.call` is rooted at the board's own page; the manifest has `appScripting: true`) |

## Design

### 1. `readScene(text)`: one reader (new `src/scene-reader.js`)

Owner of "what is a readable drawing". Used for the first content, every outside change and therefore also for the text after an error.
`createSceneReader({ restore, restoreElements, isInvisiblySmallElement, convertToExcalidrawElements })` returns
`readScene(text) → { scene } | { error }`, where `error` is a translated reason.

| Text | Result |
|---|---|
| Empty or only whitespace | The empty scene |
| Root object, `type: "excalidraw"` or no `type`, `elements` is an array; `appState` and `files` absent or plain objects, each file an object | Read |
| Not JSON | Refused, with the parser's message |
| Root is not an object | Refused |
| `type` other than `"excalidraw"` (for example `excalidrawlib`) | Refused, names the type |
| `elements` missing or not an array | Refused |
| Restore throws (`null` entry, linear element without `points`) | Refused |
| Restore would drop an element that is not empty (unknown type) | Refused, names the type |

The last row is the answer to the silent drop: the alternative, writing the dropped elements back, would have to merge them into Excalidraw's
order and bindings on every write. Refusing loses nothing and the text editor still edits the file.

```js
const SCENE_RESTORE = { repairBindings: true };          // what Excalidraw does with initialData

function completeText(element) {                         // restore drops a text without a size
    if (element.type !== "text" || element.isDeleted || !String(element.text ?? "").trim()) return element;
    if (element.width > 0 && element.height > 0) return element;
    const [measured] = convertToExcalidrawElements([structuredClone(element)], { regenerateIds: false });
    return { ...element, width: measured.width, height: measured.height };
}

// Dropped by restore although the user made it: not deleted, not Excalidraw's own "selection", not invisibly small.
const isLost = (element) => !element.isDeleted && element.type !== "selection"
    && restoreElements(restoreElements([element], null), null).length === 0 && !isInvisiblySmallElement(element);

export function readScene(text) {
    // strip a BOM, parse, check the shape, then:
    const elements = data.elements.map(completeText);    // inside try: a null entry throws here
    const once = restore({ elements, appState: data.appState ?? {}, files: data.files ?? {} }, null, null, SCENE_RESTORE);
    // Twice: restore is not a fixed point (it drops a shape without a size only then).
    const scene = restore(once, null, null, SCENE_RESTORE);
    // Element by element only when something is missing: a large drawing is not restored one by one at every opening.
    const lost = scene.elements.length < elements.length && elements.find(isLost);
    if (lost && !hasSize(lost)) throw new Error(`${lost.type} "${lost.id}": no width or height`);   // error.damaged
    if (lost) return { error: t("error.unknownElement", { type: String(lost.type) }) };
    return { scene };
}
```

`restoreElements` does not change its input (checked).

### 2. Fingerprint and writes (`src/scene-sync.js`)

```js
// What the file keeps of appState: Excalidraw's own serializer decides, not a list here.
const storedState = (appState) => serializeAsJSON([], appState, {}, "local");

function fingerprint({ elements, appState, files }) {
    let part = "";
    const fileIds = [];
    for (const element of elements) {
        if (element.isDeleted) continue;                 // not stored: draw and undo is no change
        part += `${element.id}:${element.version}:${element.versionNonce};`;
        if (element.fileId && files?.[element.fileId]) fileIds.push(element.fileId);
    }
    return `${storedState(appState)}|${part}|${fileIds.sort().join(",")}`;
}
```

- `lastFingerprint` is taken from the scene that `readScene` returned (the baseline), then from every scene that is written. So the repair is not an
  edit, and `onChange` of a pointer move compares three short strings.
- `allowEmptySceneWrite` is **removed**. Its purpose was to ignore empty `onChange` calls before `initialData` was applied; there are none
  (`isLoading`), and the baseline covers the empty scene. With the guard, a background change of an empty drawing would still be lost.
- `initialData` is the restored scene.

### 3. Blocked state (owner: `scene-sync.js`)

`sync.blockedReason` is `undefined` or the translated reason. One function reads content:

```js
function apply(text) {                      // first content and every host.content
    cancelScheduledSave();                  // an edit that waited in the drawing is dropped, see below
    const result = readScene(text);
    if (result.error) { setBlocked(result.error); return; }
    scene = result.scene;
    lastFingerprint = fingerprint(scene);
    if (!ready) replacedBeforeReady = true;
    if (excalidrawApi) show(scene);
    setBlocked(undefined);
}

function show({ elements, appState, files }) {
    excalidrawApi.addFiles(Object.values(files));
    const stored = Object.keys(JSON.parse(storedState(appState)).appState);
    excalidrawApi.updateScene({
        elements,
        appState: Object.fromEntries(stored.map((key) => [key, appState[key]])),   // never zoom, selection, theme
        captureUpdate: CaptureUpdateAction.NEVER,
    });
    excalidrawApi.history.clear();          // an older step would write old values over the new text
}
```

`setBlocked` calls the listeners (error view, toolbar). While blocked:

| Path | Behavior |
|---|---|
| `onChange` | Marks the editor ready, then returns: nothing is scheduled |
| Delayed save | Cancelled when the block starts |
| `onFlush` (`takeWaitingSave`) | Returns `undefined` |
| `writeNow()` | Throws `new Error(blockedReason)`; `image.edit` and `diagram.edit` reject |
| `addImage`, `exportAsSvg`, `exportAsPng` | Throw an error with the reason; checked again after each `await` |
| `elementCount` | Throws the same error (a count of a stale scene would be wrong). `summarize` leaves it out |
| `editorIsMounted` | `false`, so the existing contract "false: `addImage()` throws" holds |
| New member `contentError` | The reason, or `undefined`; also in `summarize`. Summary: "Why the drawing's content cannot be read, or undefined." |
| Toolbar | `draw-copy-image`, `draw-save`, `draw-open-new-tab`, `draw-snip` are `disabled` (`toolbar.update`); the theme button stays |
| Screen snip in progress | After `startScreenSnip` returns, a blocked board inserts nothing and notifies |

**The waiting edit.** A change of the file on disk asks the board for its edit first (`SourceSync.handleSourceChanged` pulls), so the document
keeps it and the file change is not applied over it. A write of the document by a script or another editor arrives without that question. Then the
edit that waits in the 500 ms delay is dropped, as today for a readable change; it is never written over content that cannot be read.

**Content that arrives before the editor is ready.** Excalidraw applies `initialData` after it hands out the API, so a `host.content` in that window
would be overwritten by the older `initialData` and then written back. `onChange` handles it:

```js
if (!ready) {
    markReady();
    if (replacedBeforeReady && excalidrawApi && !blockedReason) { show(scene); return; }
}
```

`show` in that branch is the only place besides `apply` that pushes a scene. The adopt step no longer calls `updateScene`; `initialData` and this
rule cover it.

The `editorReady` 1000 ms floor and its comment stay.

### 4. Error view (new `src/error-view.js`, `src/error-view.css`)

A fixed overlay over `#root`, opaque (`--p-bg`, `--p-text`, `--p-text-muted`); `#root` gets `inert` while it shows, so no key or pointer reaches the
drawing under it. Excalidraw stays mounted, so the library and the listeners stay. `data-name`s: `draw-error`, `draw-error-reason`,
`draw-error-open-text`. When the content can be read again, the overlay goes and the drawing appears by itself.

The button:

```js
persephone.call("page.editorSwitches.switchTo", { args: ["monaco"] })
    .catch((error) => persephone.notify(t("error.openTextFailed", { error: errorMessage(error) }), "error"));
```

A page without a content host has no content to read, so it is never blocked.

### 5. Texts (`lang/en.json` and all 17 packs)

| Key | English |
|---|---|
| `error.title` | This drawing cannot be read |
| `error.hint` | Nothing is written to it. It appears here again when it can be read. |
| `error.openText` | Open as text |
| `error.openTextFailed` | Could not open the text editor: {error} |
| `error.json` | The text is not valid JSON: {error} |
| `error.notDrawing` | The text is not an Excalidraw drawing. |
| `error.type` | This is a file of the type "{type}", not a drawing. |
| `error.noElements` | The drawing has no list of elements. |
| `error.damaged` | A part of the drawing is damaged: {error} |
| `error.unknownElement` | The drawing holds an element of the type "{type}", which this version cannot show. |

Errors thrown to agents carry `blockedReason` as it is (the same sentence the user sees).

## Implementation plan

- [x] `assets/boards/excalidraw/src/scene-reader.js`: design 1.
- [x] `src/main.js`: import `restore`, `restoreElements`, `isInvisiblySmallElement`, `CaptureUpdateAction` from `../lib/index.js`; inject them;
      `initialData: sync.scene`.
- [x] `src/scene-sync.js`: designs 2 and 3; remove `parseExcalidrawContent`, `sceneFingerprint`, `allowEmptySceneWrite`.

  Before:

  ```js
  const unsubscribe = persephone.host.onContentChange((next) => applyExternalScene(parseExcalidrawContent(next)));
  // ...
  const isEmpty = elements.length === 0 && Object.keys(files || {}).length === 0;
  if (isEmpty && !allowEmptySceneWrite) { lastFingerprint = fingerprint; cancelScheduledSave(); return; }
  ```

  After:

  ```js
  const unsubscribe = persephone.host.onContentChange(apply);
  // ...
  if (blockedReason) return;
  const next = fingerprint(scene);
  if (next === lastFingerprint) return;
  ```
- [x] `src/error-view.js`, `src/error-view.css` (linked in `index.html` head): design 4.
- [x] `src/agent-model.js`, `export.js`, `toolbar.js`, `intents.js`, `image.js`: the table of design 3.
- [x] `lang/*.json`: design 5; `npm run i18n:check-boards`.
- [x] `integration-test/tests/boards/excalidraw/scene.test.mjs`: below.
- [ ] `assets/guides/editors/draw.md` (at completion): the error view, what is refused, the text button; background and grid are part of the drawing;
      a change from outside clears the drawing's undo history; `contentError`.

## Tests (`integration-test/tests/boards/excalidraw/scene.test.mjs`)

Synthetic scenes; files under `ctx.fixture("boards/excalidraw/scene/…")`, reset at the start; read bytes with `node:fs`; wait with `ctx.waitFor`
(a "stays unchanged" check uses the elapsed-time wait of `library.test.mjs`). Each test closes its pages. No clipboard, no native dialog.

| Test | Steps and expectations | On the unfixed code |
|---|---|---|
| A background change alone is saved | Open a complete drawing; `editor.click` `[data-testid="main-menu-trigger"]`, then `[data-testid="color-top-pick-#fffce8"]`; `modified` becomes true; `save()`; the file holds `viewBackgroundColor: "#fffce8"`. Repeat the check on an empty drawing | Fails: the page is never modified (measured) |
| A damaged file is not overwritten | Write a cut JSON with a conflict marker; open; `draw-error` is visible with a reason; `elementCount` rejects and `contentError` is set; press `r`, drag, `Control+s`; 2 s later the bytes are the same and `modified` is false; click `draw-error-open-text`; the page's editor is `monaco` | Fails: blank page, no error view, no model |
| An open drawing becomes damaged and good again | Open a complete drawing; write damaged text to the file (`fs.write`); `draw-error` shows; `addImage` rejects; 2 s later the file is the damaged text; write a drawing with two rectangles; the view goes, `elementCount` is 2, `modified` false | Fails: the old scene stays, no error view |
| Minimal elements written by a script are drawn and not rewritten | Open an empty drawing; set `pages[id].content` to a rectangle and a text with only `id`, `type`, `x`, `y`, size of the rectangle and `text`; `elementCount` 2; 2 s later `content` is exactly that text; `exportAsSvg()` contains the text | Fails: the content is rewritten with `"version": null` (measured) |
| Opening minimal elements does not modify | Same text as a file; open; `elementCount` 2; after 2 s `modified` false and the bytes are the same | Fails: modified and rewritten at once (measured) |

Existing tests: none needs a rewrite. `excalidraw.test.mjs` (complete seed scene, the 500 ms delay unchanged) and `library.test.mjs` (library only)
do not use the changed rules.

Smoke (not automated): grid on with `Control+'` marks the page; draw and Undo on an opened drawing; Undo after a script changed the content does
nothing; the error view in a dark and a light theme.

**Result on the code before this task** (after US-2612, 2026-12-24): 0 passed, 5 failed, each for the expected reason: the background change
never marked the page; no `draw-error` view (damaged file, and damaged outside change); the script's minimal text was rewritten by the board; the
minimal file was modified by opening it. The `index` values of the test rectangles were corrected afterwards (`a100` is not a valid fractional
index); that run was not repeated on the old code.

**Added in the epic owner's review:** `scene: a drawing whose shape would be lost is refused` (an unknown type; a shape without a size, which the first
version of `readScene` still dropped, seen in the dev app). Not run on the code before this task, where neither the error nor `contentError` exists. All six
tests pass together (6 passed, 0 skipped).

**Result with this task:** `--test "scene:"` 5 passed, 0 failed, 0 skipped. Existing tests of `boards/excalidraw` by name: flush, switching to
text and back, `image.edit`, `diagram.edit` (2), `library:` (13), adding an image, opening (3): all passed, 0 skipped. Some first tries failed
while another test run was active on the machine and passed when repeated.

Smoke (dev app): grid with `Control+'` marks the page; draw and Undo; Undo after a change from outside changes nothing; the error view in a dark
and a light theme, toolbar buttons disabled and enabled again; no console message or page error.

## Concerns

- **A text without a size is measured with the fonts loaded at that moment**, so its box can be a few pixels off until the user edits it. It is the
  price of not losing the text. The file is not written for it.
- **Any change from outside clears the drawing's Undo.** Keeping the history lets one Ctrl+Z write an old value over the new text. The text editor
  keeps its own history.
- **A drawing from a newer Excalidraw with a new element type is refused** instead of shown without it.
- The board's own writes are not sent back to it (the echo guard of `ContentHostSlot.subscribeContent`), so `history.clear()` does not run after a save.
- A first write after a change of an incomplete file stores the repaired scene, as Excalidraw does.
- The rule "content before ready" follows from Excalidraw's `initializeScene` (source reading); its window is too short for a test.
- No `window.persephone` change, so no `BOARD_BRIDGE_VERSION` bump. `contentError` is a member of this board's model.

## Acceptance criteria

- [x] A damaged, foreign or unsupported file shows its reason, offers the text editor, and its bytes never change.
- [x] An open drawing whose content becomes unreadable writes nothing and returns by itself.
- [x] Opening any readable drawing, also a minimal one or one without `index`, does not mark it as modified; its texts are all drawn.
- [x] A background or grid change alone is saved, also in an empty drawing; zoom, scroll, selection and tool changes are not a change.
- [x] A scene from outside is restored before it is shown and cannot be undone into the old one.
- [x] The six new tests pass with 0 skipped; `npm run typecheck`, `npm run lint`, `npm run i18n:check-boards` pass.

## Files changed

| File | Change |
|---|---|
| `assets/boards/excalidraw/src/scene-reader.js`, `error-view.js`, `error-view.css` | New |
| `assets/boards/excalidraw/src/main.js`, `scene-sync.js`, `agent-model.js`, `export.js`, `toolbar.js`, `intents.js`, `image.js` | Blocked state, fingerprint |
| `assets/boards/excalidraw/index.html` | Stylesheet link |
| `assets/boards/excalidraw/lang/*.json` | New keys |
| `integration-test/tests/boards/excalidraw/scene.test.mjs` | New |
| `assets/guides/editors/draw.md` | At completion |

## Files that need no change

`assets/boards/excalidraw/board-manifest.json`, `src/library-store.js`, `src/library-install.js`, `lib/`, `src/board-shim/*`,
`src/ipc/board-bridge/*`, `src/renderer/editors/board/*`, `src/renderer/editors/content-host/*`, the two existing test files.

## Changed after the epic review

`scene-sync.js` subscribes to outside changes in `load()`, before the first read; `listen()` is gone and `dispose()` ends the subscription. The screen snip no longer writes by itself: the drawing reports
the change, also on a page without a content host.
