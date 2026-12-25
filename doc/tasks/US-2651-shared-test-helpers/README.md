# US-2651: Shared test helpers

Epic: [EPIC-287](../../epics/EPIC-287.md). Findings: AUT2-3 and the "tests that accept two behaviors" small item in
[06-automation-testing.md](../../reviews/code-review-2026-12-24/06-automation-testing.md).

## Goal

A common test step has one owner. A test that expects a failure says so with `ctx.expect.rejects`. Three tests that
pass with two behaviors accept one. A lint check refuses a new identical copy.

## Background

**Order.** This task runs last in the epic. It needs `ctx.expect.rejects(fn, { message, code })` from US-2650
(options are optional, `message` is a contained string or a RegExp, `code` is compared exactly, it returns the
error). US-2652 and US-2653 move tests first. So find every place below by **symbol and file name**, not by line. If
a file was merged, apply the change to the file that holds the code now.

**Not in scope:** the four catalog modules `tools/catalog`, `tools/tools-hub`, `boards/catalog` and
`browser/site-extensions` (US-2653). Shared helpers that they import keep their export names.

**Inventory** (TypeScript parser over all 333 `.mjs` files of `integration-test/tests/`; top-level functions and
`const` arrow functions; bodies compared without whitespace, comments, `export`, trailing commas and semicolons):

- 269 names are in more than one file (868 copies). The review counted 123; this count includes `const` helpers.
- 48 names have equal bodies, 44 have some equal copies, 177 have only different bodies (same name, other job).
- 22 helpers of 40 tokens or more are equal **and** read the same file-level names. These are the real copies. A body
  can be equal and still differ in meaning: `openDirect` reads the file's own `ROOT`, `type` its own `WAIT`,
  `withBoard` its own `BOARD`, `openTree` its own `openTreePage`.
- The full list of names is in the appendix. The script that compares is the lint check of step 10.

## Decisions

- **Words used below.** *Same*: the body is equal to the new helper, or differs only in comments, parameter or local
  names. *Option*: the copy is a subset of the helper. *Stays*: it does another thing.
- A step used inside one module goes in `tests/<area>/<module>/helpers.mjs`. Used by several modules of an area:
  `tests/<area>/helpers.mjs`, or the module that owns the feature exports it. Used by two areas: `tests/helpers/`.
- One-line wrappers (`dom`, `press`, `click`, `evaluate`, `pause`, `content`, `pagePath`, `waitForContent`,
  `waitForEditor`, `lines`, `pageIds`) **stay**. They hold no rule, and moving them touches about 60 files for no gain.
- Inline dialog steps stay where the dialog is the thing under test (`shell/tabs`, `shell/dialogs`, `tools/mneme`,
  `editors/env-vars`).
- No helper gets more than one optional argument.

## Progress

- [x] Steps 1 to 10. `scripts/test-helpers-check.mjs` reports OK and runs in `lint`.
- [x] "Verify the moves": `--list` loads 1795 tests; the list by file, name and requirements differs only by the two renames; the name check reports 0; unused declarations are as before; `typecheck` and `lint` exit 0.
- [x] Step 8 proofs. With `CategoryViewModel.retry`, `TreeProviderViewModel.retryLoad`, the `normalize` call of `settings.set` and `openInDrawingEditor` broken one at a time, its test fails; the product is restored.
- [x] "Which tests run": 72 tests with `--rerun-failed --workers 2 --with git` (71 passed; `Edit Columns renames` failed on a call that step 3 changes, then passed), and the folder and SVG tests of step 8 by name. 0 skipped.
- Changed, not run (they use what the whole computer shares): `a confirm the user dismisses under the manual policy does not block the tab` (native dialog), `read-only trees offer Copy and Download to… but no write actions` (clipboard), and every other moved-helper file outside "Which tests run".

Two differences from step 8 in the folder test, both found by running it:

- `editor.items` lists the folder anew on every read, so it passed with the page's Retry broken. The test reads the category view instead.
- The junction is made before the page opens, without `openExplorerFixture`. When it was made under an open Explorer, the first `expand` left the row expanded with no listing and no error (collapse and expand again showed the error). The cause is not investigated.

## Implementation plan

Do steps 1 to 6 first (moves). Run the checks of "Verify the moves". Then do steps 7 to 9 (changed calls).

### 1. `tests/helpers/cleanup.mjs` (new)

```js
// Cleanup steps that must not hide the test result.
export async function bestEffort(action) {
    try { await action(); } catch { /* Cleanup must not hide the test result. */ }
}

export async function removeFixtureDirectory(ctx, folder) {
    try {
        await ctx.app.fs.removeDir(folder, true);
    } catch {
        // A missing fixture directory is already clean.
    }
}

export async function closePageQuietly(ctx, id) {
    if (!id) return;
    try { await ctx.app.pages.closePage(id); } catch { /* Cleanup must not hide the test result. */ }
}
```

| Helper | File (remove the copy, import) | Copy |
|---|---|---|
| `bestEffort` | `boards/helpers.mjs` (import and re-export), `boards/bridge/{content-flush,content-frames,startup}`, `boards/excalidraw/library`, `boards/lifecycle/info`, `boards/permissions/{content-open,permissions}`, `boards/sessions/sessions`, `boards/window-reload/window-reload`, `capabilities/recording/recording-failures`, `core/path-links/path-links` | same |
| `removeFixtureDirectory` | `editors/folder/folder-view`, `tools/agent-tools/agent-tools`, `tools/mneme/mneme` | same |
| `closePageQuietly` (`import { closePageQuietly as closePage }`) | `capabilities/providers/translate`, `capabilities/voice/voice-typing`, `published-boards/speech/speech-to-text` | same |

`cancelPendingDialog` in `browser/profiles/profiles` and `tools/agent-tools/agent-tools` does what
`closePendingDialog` of `shell-helpers.mjs` does: use `import { closePendingDialog as cancelPendingDialog }`
(run group).

Other `closePage` copies **stay**: `boards/bundled/terminal`, `boards/excalidraw/excalidraw`,
`boards/rest-client/helpers` (they close a board page with `closeBoardPage`), `boards/rest-client/document` (no-op for
a missing page), `editors/compare`, `editors/text/text-behavior`, `editors/markdown` (they take a page and save it),
`tools/tools-hub` (excluded).

### 2. `tests/helpers/shell-helpers.mjs`

Move these here **unchanged**, then add `answerDialog`:

```js
/** Close a page; a changed one is closed without saving. */
export async function closePage(ctx, pageId) {
    if (!pageId) return;
    const closed = await ctx.call("pages.closePage", [pageId], { dialog: true });
    if (closed?.pending) {
        await ctx.waitFor(
            (activeContext) => activeContext.callText("dialogs[0].title", undefined, { dialog: true }).catch(() => ""),
            (title) => title === "Unsaved Changes",
        );
        await ctx.call("dialogs[0].click", ["Don't Save"], { dialog: true });
    }
    await ctx.waitFor((activeContext) => activeContext.app.pages.all, (pages) => !pages.some((page) => page.id === pageId));
}

const DIALOG_WAIT = { timeout: 10000 };

/** The title of the open dialog, or null. */
export async function dialogTitle(ctx) {
    try { return await ctx.callText("dialogs[0].title", undefined, { dialog: true }); }
    catch { return null; }
}

export const waitDialog = (ctx, title) => ctx.waitFor(
    dialogTitle, (value) => value === title, { ...DIALOG_WAIT, message: `Expected the "${title}" dialog.` },
)

/** Wait for the dialog with this title and click one of its buttons. */
export async function answerDialog(ctx, title, button) {
    await waitDialog(ctx, title);
    await ctx.call("dialogs[0].click", [button], { dialog: true });
}

export async function createTextPage(ctx, title, content) {
    const page = await ctx.app.pages.addEditorPage("monaco", "plaintext", title, content);
    await ctx.app.pages.showPage(page.id);
    await ctx.waitFor("pages.activePage.id", (id) => id === page.id);
    return page.id;
}

export async function renameTab(ctx, id, name) {
    await openTabMenu(ctx, id);
    await clickTabMenuItem(ctx, "rename");
    await ctx.waitFor(dialogTitle, (title) => title === "Rename File", DIALOG_WAIT);
    await ctx.call("window.screen.type", ['[data-name="input-dialog-input"] input', name], { dialog: true });
    await ctx.call("dialogs[0].click", ["Rename"], { dialog: true });
}
```

| Helper | File | Copy |
|---|---|---|
| `closePage` | `editors/helpers.mjs`: import it (it uses it itself) and re-export; no importer changes | same |
| `closePage` | `core/documents/encryption`: delete its `closePage` | calls change (`includes` became `===`) |
| `closePage` | `core/files/files` `closePages`, `core/session/session` `closeOwnedPages`: the loop body becomes `await closePage(ctx, page.id);`. `session` keeps its unpin line before it | calls change |
| `dialogTitle`, `waitDialog` | `core/documents/helpers.mjs`: re-export both (its `waitNoDialog` imports `dialogTitle`) | same |
| `dialogTitle` | `core/scripting/script-panel-file` | same |
| `answerDialog` | `helpers/catalog-items.mjs`: replace its own with `import` and `export` of this one (`linked-items.mjs` and the catalog modules keep their imports) | equal in behavior (run one catalog test) |
| `createTextPage` | `capabilities/providers/translate`, `capabilities/voice`, `published-boards/speech/speech-to-text` | same |
| `renameTab` | `boards/bridge/document-path`, `core/documents/source-change`; delete an unused `WAIT` only if nothing else reads it | same |

Stays: `answerDialog` of `editors/links/helpers.mjs` (clicks in the DOM); `dialogTitle` variants that return `""`
(`navigation-order`, `tools/git/helpers`, `mneme/indexing`) or read with other options (`private-downloads`,
`board-identity`, `routed-content`).

### 3. `tests/editors/grid/helpers.mjs` (new) and `tests/editors/helpers.mjs`

```js
import { readFileSync } from 'node:fs';

export const cell = (row, key) => `[data-type="data-cell"][data-row="${row}"][data-column-key="${key}"]`;
export const header = key => `.avg-header-cell[data-column-key="${key}"]`;

/** Click a cell, F2, select all, type, Enter. */
export async function editCell(ctx, selector, value) {
    const screen = ctx.app.window.screen;
    await screen.click(selector);
    await screen.pressKey('F2');
    await screen.waitFor({ selector: '.avg-cell-editor', state: 'visible' });
    await screen.pressKey('Control+a');
    for (const character of value) await screen.pressKey(character);
    await screen.pressKey('Enter');
    await screen.waitFor({ selector: '.avg-cell-editor', state: 'detached' });
}

/** Ctrl+S and return the file. `focus` is clicked first: a facade edit does not give the page the focus. */
export async function save(ctx, page, focus) {
    if (focus) await ctx.app.window.screen.click(focus);
    await ctx.waitFor(c => c.app.pages[page.id].modified, value => value === true);
    await ctx.app.window.screen.pressKey('Control+s');
    await ctx.waitFor(c => c.app.pages[page.id].modified, value => value === false);
    return ctx.callText('fs.read', [page.filePath]);
}

/** Save and compare the file on disk. */
export async function saved(ctx, page, expected) {
    await ctx.waitFor(c => c.app.pages[page.id].modified, value => value === true);
    await ctx.app.window.screen.pressKey('Control+s');
    await ctx.waitFor(c => c.app.pages[page.id].modified, value => value === false);
    ctx.expect(readFileSync(page.filePath, 'utf8')).toBe(expected);
}

export async function headerOn(ctx, id) {
    const screen = ctx.app.window.screen;
    await screen.click('[data-name="grid-csv-options"]');
    await screen.click('[data-name="csv-options-header"]');
    await ctx.waitFor(c => c.app.pages[id].editor.csvWithColumns, value => value === true);
    await screen.pressKey('Escape');
    await screen.waitFor({ selector: '[data-name="csv-options"]', state: 'detached' });
}

export async function switchTo(ctx, id, editorId) {
    await ctx.app.pages[id].editorSwitches.switchTo(editorId);
    await ctx.waitFor(c => c.callText(`pages[${JSON.stringify(id)}].editor.id`), value => value === editorId);
}

export async function columnKeys(ctx, id) {
    return (await ctx.app.pages[id].editor.columns).map(column => column.key);
}

export async function applyColumns(ctx, gridId) {
    const screen = ctx.app.window.screen;
    await screen.click('[data-name="columns-options-apply"]');
    await screen.waitFor({ selector: '[data-name="columns-options"]', state: 'detached' });
    await screen.click(`[data-name="grid-editor-${gridId}"] [data-type="data-cell"][data-row="0"]`, { nth: 0 });
    await screen.pressKey('Escape'); // the click may open the cell editor, which keeps Ctrl+S to itself
}
```

| Helper | Files in `editors/grid/` | Copy |
|---|---|---|
| `cell` | all 10 test files that define it (`all-columns`, `columns-kept`, `csv-source-text`, `data-operations`, `emptied-csv`, `keyboard`, `live-rows`, `number-column`, `source-text`, `write-back`); `editors/switching/failed-switch` imports from `../grid/helpers.mjs` | same |
| `header` | `columns-kept`, `csv-source-text` | same |
| `editCell` | `columns-kept`, `csv-source-text`, `emptied-csv`, `live-rows`, `number-column`, `source-text`, `write-back` | same |
| `editCell` | `editors/switching/failed-switch` | stays: types through its own `type()` |
| `save` | `columns-kept`, `emptied-csv`, `live-rows`, `write-back` | option (no `focus`) |
| `save` | `all-columns` | same |
| `save` | `number-column` (focuses a cell, then Escape); `encryption`, `rest-client/responses`, `links/helpers` (other jobs) | stays |
| `saved` | `csv-source-text`, `source-text` | same |
| `headerOn` | `columns-kept`, `emptied-csv`, `write-back` | same |
| `headerOn` | `csv-source-text` | stays: takes a page and waits for the popup to open |
| `switchTo` | `columns-kept`, `emptied-csv`, `write-back` (`csv-source-text` and `routed-content` stay) | same |
| `columnKeys` | `all-columns`, `columns-kept`, `emptied-csv` (`csv-source-text` returns a joined string: stays) | same |
| `applyColumns` | `columns-kept`, `write-back` | same |
| `applyColumns` | `source-text`: delete it; the three calls become `applyColumns(ctx, 'grid-json')` | calls change |

`waitRows`, `lines` and `openDirect` stay.

`editors/helpers.mjs` gets `readPngSummary` (from `html`, `image`, `svg`: same) and `dismissAlerts` (from
`switching/helpers.mjs`):

| Helper | File | Copy |
|---|---|---|
| `readPngSummary` | `graphics-preview/html`, `image/image`, `graphics-preview/svg` import it | same |
| `dismissAlerts` | `switching/helpers.mjs` imports and re-exports; `switching/failed-load`, `switching/failed-switch`, `image/remote-restart` import it | same |
| `dismissAlerts` | `helpers/sidebar-helpers.mjs` (closes through `ui.alerts`) | stays |

### 4. Boards

`tests/boards/trees/helpers.mjs` (new): `treePageIds`, `openTreePage`, `openTree`.

```js
export async function treePageIds(ctx, type = "test/tree") {
    const result = [];
    for (const page of await ctx.app.pages.all) {
        try { if (await ctx.app.pages[page.id].panels.explorer.providerType === type) result.push(page.id); }
        catch { /* A page without a mounted Explorer is not a tree page. */ }
    }
    return result;
}

export async function openTreePage(ctx, board, options = {}) {
    const descriptor = { type: "test/tree", config: { conn: "a" }, rootPath: "/", ...options };
    const previous = new Set(await treePageIds(ctx));
    await board.editor.evaluate(`async () => await window.persephone.openTree(${JSON.stringify(descriptor)})`);
    return await ctx.waitFor(async (active) => {
        const current = await treePageIds(active);
        const added = current.find((id) => !previous.has(id));
        if (added) return added;
        const activeId = await active.app.pages.activePage.id;
        return current.includes(activeId) ? activeId : null;
    }, Boolean);
}

export async function openTree(ctx, ...args) {
    const id = await openTreePage(ctx, ...args);
    await ctx.waitFor(async (active) => (await active.app.pages[id].panels.explorer.listItems()).length, (count) => count > 0);
    return id;
}
```

| File | Change |
|---|---|
| `loading-errors-and-restore` | import all three (same) |
| `open-browse` | import `openTreePage`, `openTree`; delete `pageIdsForProvider` (same) and use `treePageIds` |
| `mutations-and-provider` | import `treePageIds` only. Its `openTreePage` takes a connection string and returns the last page: stays, and so does its `openTree` |
| `transfer` | import `treePageIds` only. Its `openTree` waits on the DOM: stays |
| `bridge-and-ownership` | import `treePageIds` (every call passes a type) |

`tests/boards/extensions/helpers.mjs` (new): `removeFixtureTrust(ctx, root)` (same in `capabilities`, `editors`,
`providers`, `services`) and `closeOwnedPage(ctx, pageId)` (same in `editors`, `providers`). Move the bodies as they
are.

`tests/helpers/boards.mjs`: `boards/bridge/bridge-state` imports `waitUntilActionable`, `selectBoardSettings` and
`closeSettingsIfNew` (same; export `SETTING_SECTION` if the file still reads it). Add and export `resetMode`, taken
from `bridge-state`; `bridge-state` and `board-text-setting` import it (same).

```js
export async function resetMode(ctx, namespace) {
    const section = await selectBoardSettings(ctx, namespace);
    const resetSelector = `${section} button[data-type="button"]`;
    await waitUntilActionable(ctx, resetSelector);
    await ctx.app.window.screen.click(resetSelector);
}
```

### 5. `tests/published-boards/helpers.mjs`

```js
export { selectBoardSettings } from "../helpers/boards.mjs";

export async function waitForDom(ctx, editor, expression, predicate) {
    return ctx.waitFor(async () => {
        try {
            return await editor.evaluate(expression);
        } catch {
            return null;
        }
    }, predicate);
}

export async function waitForModel(ctx, id, member, predicate) {
    return ctx.waitFor(
        async (active) => {
            try {
                return await active.app.pages[id].editor.app[member];
            } catch {
                return null;
            }
        },
        predicate,
    );
}

export async function closeNewSettingsPages(ctx, before) {
    try {
        const after = await ctx.app.pages.all;
        for (const page of after) {
            if (page.editor === "settings-view" && !before.some((old) => old.id === page.id)) {
                await ctx.app.pages.closePage(page.id);
            }
        }
    } catch { /* Cleanup must not hide the test result. */ }
}
```

Also move `readChannel` here as it is (from `speech-to-text` and `text-to-speech`).

| Helper | Files | Copy |
|---|---|---|
| `waitForDom` | `aivision-explorer`, `claude-agent`, `speech-to-text`, `text-to-speech` | same |
| `waitForModel` | `drawio-viewer`, `force-graph`, `pdf-viewer` (`audio-player` has other arguments: stays) | same |
| `selectBoardSettings` | `claude-agent`, `speech-to-text`, `text-to-speech` | same (the shared one is in `helpers/boards.mjs`) |
| `closeNewSettingsPages` | the same three | same |
| `readChannel` | `speech-to-text`, `text-to-speech` | same |

### 6. Other moves

| Helper | Owner | Files | Copy |
|---|---|---|---|
| `rowLine` | `helpers/sidebar-helpers.mjs` (move as it is) | `boards/trees/folder-page`, `editors/folder/folder-view` (their `rowRef` differ: stay) | same |
| `mainScript` | `helpers/main-script.mjs`, beside `inMain` (body below) | `boards/permissions/content-open`; `browser/private-sessions/helpers.mjs` and `browser/profiles/helpers.mjs` import and re-export | same |
| `keptCopies`, `removeKeptCopies`, `settle`, `dataFolder`, `alertMessages` | `core/data-files/helpers.mjs` (no change) | `core/data-files/main-stores` imports them | same |
| `closePages`, `pagePath` | `core/scripting/helpers.mjs` (no change) | `core/scripting/scripting` imports both | same |
| `closePages`, `pagePath` | same | `core/scripting/pending-calls` (uses `DIALOG`, which is `{ dialog: true }`) | equal in behavior |

```js
export async function mainScript(ctx, code) {
    const result = await ctx.app.main.script.execute(code);
    ctx.expect(result.isError ? result.text : "").toBe("");
    return result.result;
}
```

`mainScript` of `browser/profiles/profiles` and `boards/excalidraw/library` stay (another check; `inMain`).

### 7. `ctx.expect.rejects`

Delete every `captureError`, `refusal`, `rejection`, `rejects` and `outcome` helper below. Rules:

```js
// before
const error = await captureError(() => editor.click("#hidden"));
ctx.expect(error?.message).toContain("not visible");
// after
await ctx.expect.rejects(() => editor.click("#hidden"), { message: "not visible" });

// before: one error, several checks
const error = await captureError(() => ctx.call(path, [], { maxLength: 100 }));
ctx.expect(error?.message).toContain("maxLength 100");
ctx.expect(error?.message).not.toContain("observe-sensitive-token");
// after
const error = await ctx.expect.rejects(() => ctx.call(path, [], { maxLength: 100 }), { message: "maxLength 100" });
ctx.expect(error.message).not.toContain("observe-sensitive-token");

// before
let failed = false;
try { await ctx.app.siteThing(); } catch { failed = true; }
ctx.expect(failed).toBe(true);
// after
await ctx.expect.rejects(() => ctx.app.siteThing());
```

- Keep every assertion. A second `toContain` on the same error becomes a check of the returned error.
- A `try` that collected `String(error)` or `error.message` and then matched it uses `message` (a RegExp stays a
  RegExp).
- A call that must **succeed** (`rejects(...)).toBe(false)` in `files`) becomes a plain `await`.
- Do not give a `code` that the old test did not check.

| File | What to replace |
|---|---|
| `boards/lifecycle/frame-sessions`, `browser/automation/{actions/actions, dialogs/user-answered, actions/frames, input/input, keys/keys, observe/observe}`, `browser/popups/popups` | `captureError` (8 files, two equal spellings) |
| `browser/automation/input/editable` | `outcome` (the array of four becomes four `rejects`), and the stale `ref` block |
| `browser/automation/observe/snapshot-values` | `values must be a boolean` |
| `browser/page-models/page-models` | the loop over unknown members |
| `browser/page-tools/page-tools`, `browser/private-sessions/agent-dialogs` | `refusal` (`Boolean(await refusal(..))` becomes `rejects` without options) |
| `browser/private-sessions/private-sessions` | the `refused` flag |
| `browser/profiles/routed-content` | the `refusal` flag (`message: "routed-page"`) |
| `boards/bundled/placeholder-pages` | unregister of a bundled board |
| `boards/excalidraw/scene` | `rejects` |
| `boards/lifecycle/lifecycle` | three `errorText` blocks |
| `capabilities/providers/discovery` | `failure` (`message` and `code: "rejected"`) |
| `core/documents/save-reload` | the `failure` block of `save()` of a changed file |
| `core/files/files` | `rejects` (the file then also gets step 2) |
| `core/mcp/mcp` | the invalid window names, `duplicateFailure`, `malformedFailure`, the board window name, `ui.alerts.list` without arguments, the screen wait timeout, and the three `waitFor` error cases |
| `core/scripting/pending-calls` | `script.execute` with a missing page |
| `core/session/window-wait-and-close` | the crashed window |
| `editors/grid/write-back` | `refusal` (`A plain JSON value is not an empty table`: `rejects` without options, which is what it checks today) |
| `shell/snip/snip` | `rejection` |
| `published-boards/editors-and-games/chess`, `published-boards/file-inspectors/sqlite-viewer` | the `errorMessage` blocks |

**Stay, because** they are not "must fail": `runAtPrompt` in `boards/bundled/terminal` (a retry), the `.then` in
`browser/document-life` (expects success) and `capabilities/module-service` (a start that may fail), the script
strings of `capabilities/proc` (they run in the app, with no `ctx`), `createToolset` in `tools/agent-tools` (either
answer is allowed; the file on disk is the assertion), the nested test source in
`tools/test-runner/clipboard-helper` (a generated file), and `an invalid MCP path reports a useful member hint` in
`core/mcp` (it reads the hint from a result or an error).

### 8. Tests that accept two behaviors

**`core/settings/settings`.** `settings.set` (`src/renderer/api/settings/settings.ts`) passes the value through the
schema's `normalize`, and `normalizeClipboardMaxItems` (`settings-schema.ts`) turns `0` into `100`. It never rejects.
The right behavior is: stored as 100. Rename the test to
`clipboard item limit stores the default for an invalid value`. Replace the `rejected` flag and both branches:

```js
await ctx.app.settings.set("clipboard.max-items", 0);
ctx.expect(await ctx.app.settings.get("clipboard.max-items")).toBe(100);
```

**`editors/graphics-preview/svg`.** The bundled Excalidraw board (`assets/boards/excalidraw/board-manifest.json`) provides
`image.edit` in every test app, so `openInDrawingEditor()` must open a page. The "No image editor is registered" branch
never runs, so removing it loses no proof. Rename the test to
`Open in Drawing opens the image in a new Drawing Editor page` and replace its `try` body:

```js
page = await openSvgPage(ctx, "us-2048/svg/drawing", "graphic.svg", initialSvg);
const known = new Set((await ctx.app.pages.all).map((entry) => entry.id));
await ctx.app.pages[page.id].editor.openInDrawingEditor();
const pages = await ctx.waitFor((active) => active.app.pages.all, (list) => list.some((entry) => !known.has(entry.id)));
drawingPage = pages.find((entry) => !known.has(entry.id));
await ctx.waitFor(async (active) => {
    try { return await active.app.pages[drawingPage.id].editor.app.elementCount; } catch { return null; }
}, (count) => count === 1, { timeout: 15000 });
```

`elementCount` is the Excalidraw model member; 1 proves that the image arrived. Remove the unused
`waitForDrawingToastToClear` import (`html` still uses the helper).

**`editors/folder/folder-view`**, `a folder that cannot be read says so in the tree and on its page`. Both Retry
buttons work (`CategoryViewModel.retry`, `TreeProviderViewModel.retryLoad`). Today the folder is inside the watched
root: giving the rights back raises a file event, both views reload by themselves, and the test passes when Retry does
nothing. A file folder page and the Explorer watch only the root, recursively (`FileTreeProvider.watch`). So make the
locked folder a junction to a folder **outside** that root. Then no event comes, and only Retry can bring the listing.

```js
const folder = "us-2471/denied-folder";
const target = ctx.fixture("us-2471/denied-target");   // outside the root, so no event reaches the watcher
const link = ctx.fixture(`${folder}/locked`);
...
try {
    removeJunction(link);
    await removeFixtureDirectory(ctx, target);
    await nodeFs.mkdir(target, { recursive: true });
    await nodeFs.writeFile(path.join(target, "secret.txt"), "Secret.\n");
    fixture = await openExplorerFixture(ctx, folder, { "open.txt": "Open.\n" });
    const pageId = fixture.pageId;
    makeJunction(ctx, target, link);
    await waitForExplorerEntry(ctx, pageId, "locked");
    restore = await denyRead(target);

    await fixture.pageRoot.panels.explorer.expand(link);
    // ... the existing steps up to restore(), unchanged ...
    await restore();
    restore = undefined;
    await ctx.app.window.screen.click('[data-name="folder-view-retry"]');        // no timeout, no catch
    // ... wait for secret.txt in editor.items ...
    await ctx.app.window.screen.click('[data-name="tree-provider-folder-retry"]'); // no timeout, no catch
    // ... the two existing waits ...
} finally {
    if (restore) await restore();
    await closePage(ctx, fixture?.pageId);
    removeJunction(link);                       // before any recursive delete
    await removeFixtureDirectory(ctx, ctx.fixture(folder));
    await removeFixtureDirectory(ctx, target);
}
```

Imports: `makeJunction`, `removeJunction` from `../../helpers/linked-items.mjs`; `waitForExplorerEntry` from
`sidebar-helpers.mjs`.

**Prove each of the three.** Break the feature for a moment in the product (make `retry` in `CategoryViewModel` and
`retryLoad` in `TreeProviderViewModel` do nothing, one at a time; make `set` skip `normalize`; make
`openInDrawingEditor` return at once), run the test, see it fail, and revert.

### 9. Documents

`doc/standards/integration-tests.md`, section "Layout and naming". Replace the bullet "Steps shared inside one area
go in `tests/<area>/helpers.mjs`. ..." with:

```md
- A helper has one owner. Steps of one module go in `tests/<area>/<module>/helpers.mjs`; steps of several modules of
  an area in `tests/<area>/helpers.mjs` (or in the module that owns the feature, which exports them); steps of several
  areas in `tests/helpers/`. Extract on the second copy. `npm run lint` refuses a helper of 40 tokens or more that two
  files write with the same name and body (`scripts/test-helpers-check.mjs`). It does not find a renamed or changed
  copy: look for an owner before you write a helper.
- A call that must fail uses `ctx.expect.rejects(fn, { message, code })`, not a `try` with a flag.
- Common owners: `cleanup.mjs` (`bestEffort`, `removeFixtureDirectory`, `closePageQuietly`), `shell-helpers.mjs`
  (`closePage`, `waitDialog`, `answerDialog`).
```

`doc/tasks/backlog.md`: delete the line "Tests that accept two behaviors".

### 10. Lint check

A second copy is the usual failure, and the check costs about one second (guardrail 9). It belongs in lint, not in the
runner's discovery: every change runs lint. Add `scripts/test-helpers-check.mjs` and append
`&& node scripts/test-helpers-check.mjs` to the `lint` script of `package.json`.

```js
// Refuses a test helper that is written twice with the same body. See doc/standards/integration-tests.md.
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const repository = fileURLToPath(new URL("..", import.meta.url));
const ts = createRequire(path.join(repository, "package.json"))("typescript");
const testRoot = path.join(repository, "integration-test", "tests");
const skipped = ["tools/catalog/", "tools/tools-hub/", "boards/catalog/", "browser/site-extensions/"];
const MIN_TOKENS = 40; // one-line wrappers may repeat

const files = readdirSync(testRoot, { recursive: true }).map((file) => file.replaceAll("\\", "/"))
    .filter((file) => file.endsWith(".mjs") && !skipped.some((folder) => file.startsWith(folder)));

function tokens(node, source) {
    const out = [];
    (function walk(current) {
        if (current.kind >= ts.SyntaxKind.FirstJSDocNode && current.kind <= ts.SyntaxKind.LastJSDocNode) return;
        const children = current.getChildren(source);
        if (children.length) children.forEach(walk);
        else if (current.getText(source)) out.push(current.getText(source));
    })(node);
    return out.filter((token, i) => token !== ";" && token !== "export" && !(token === "," && /^[)\]}]$/.test(out[i + 1])));
}

/** The names of the file's own top level that a function reads: not its parameters or locals, not property names. */
function freeNames(node) {
    const read = new Set();
    const local = new Set();
    (function walk(current) {
        if ((ts.isParameter(current) || ts.isVariableDeclaration(current) || ts.isBindingElement(current))
            && ts.isIdentifier(current.name) && current !== node) local.add(current.name.text);
        if (ts.isIdentifier(current)) {
            const parent = current.parent;
            const property = (ts.isPropertyAccessExpression(parent) || ts.isPropertyAssignment(parent)) && parent.name === current;
            if (!property) read.add(current.text);
        }
        ts.forEachChild(current, walk);
    })(node);
    return [...read].filter((name) => !local.has(name)).sort();
}

const copies = new Map();
for (const file of files) {
    const absolute = path.join(testRoot, file);
    const source = ts.createSourceFile(file, readFileSync(absolute, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const declared = new Map(); // name -> text that says what the name means in this file
    const functions = [];
    for (const statement of source.statements) {
        if (ts.isImportDeclaration(statement)) {
            const bindings = statement.importClause?.namedBindings;
            const specifier = statement.moduleSpecifier.text;
            const from = specifier.startsWith(".") ? path.resolve(path.dirname(absolute), specifier) : specifier;
            if (statement.importClause?.name) declared.set(statement.importClause.name.text, `default ${from}`);
            for (const element of bindings?.elements ?? []) declared.set(element.name.text, `${(element.propertyName ?? element.name).text} ${from}`);
        } else if (ts.isFunctionDeclaration(statement) && statement.name) {
            functions.push([statement.name.text, statement]);
            declared.set(statement.name.text, tokens(statement, source).join(" "));
        } else if (ts.isVariableStatement(statement)) {
            for (const declaration of statement.declarationList.declarations) {
                if (!ts.isIdentifier(declaration.name) || !declaration.initializer) continue;
                const value = declaration.initializer;
                if (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) functions.push([declaration.name.text, statement]);
                declared.set(declaration.name.text, tokens(declaration, source).join(" "));
            }
        }
    }
    for (const [name, node] of functions) {
        const body = tokens(node, source);
        if (body.length < MIN_TOKENS) continue;
        const fn = ts.isFunctionDeclaration(node) ? node : node.declarationList.declarations[0].initializer;
        const uses = freeNames(fn).filter((used) => used !== name && declared.has(used)).map((used) => declared.get(used));
        const key = JSON.stringify([name, body, uses]);
        const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
        copies.set(key, [...copies.get(key) ?? [], { name, at: `${file}:${line}` }]);
    }
}

const repeated = [...copies.values()].filter((list) => list.length > 1);
for (const list of repeated) console.error(`${list[0].name}: ${list.map((copy) => copy.at).join(", ")}`);
if (repeated.length) {
    console.error(`test-helpers-check: ${repeated.length} helper(s) written twice. Move each to a helpers module.`);
    process.exit(1);
}
console.log("test-helpers-check: OK");
```

Today it reports 22 helpers. After steps 1 to 6 it must report `OK`. A move can make two other copies equal (they then
read the same imports): move those too. The four catalog folders are skipped, because US-2653 owns them.

## Verify the moves (no test run)

1. `npm run test:ui -- --list` imports every test module: a wrong path or a missing export fails here.
2. ESLint does not read `.mjs`, so check for names that are not declared, once, with a throwaway script. It builds a
   TypeScript program over `integration-test/tests/**/*.mjs` (`allowJs`, `checkJs`, `noEmit`, `module: NodeNext`,
   `types: ["node"]`, `lib: es2023 + dom`) and prints only the diagnostics 2300, 2304, 2305, 2451, 2552 and 2614. It
   reports 0 today and must report 0 after the change. (The command line is too long for `tsc` with 333 files.)
3. `node scripts/test-helpers-check.mjs`, then `npm run lint` and `npm run typecheck`.

## Which tests run

**Changed, not run:** every file whose change is only "delete a *same* or *option* copy and import it" and that is not
in the table below. Steps 1 to 6 put about 60 files there.

**Run:** every test whose calls changed (step 7 and 8), and one test per file whose helper is not equal to the old
copy. About 75 tests. The estimate uses the review report (full run of 2026-12-23): about 3.6 s for an average test,
so about 5 minutes of test time, plus about 11 s of app start and preparation for each of about 70 commands.
**Estimate: 18 minutes.** Nothing has to be left out. A published board test needs the `persephone-boards` checkout.
Every command must show "0 skipped".

Command: `npm run test:ui -- --area <area> --test "<name part>"`. If US-2652 merged a module, take its new area id.

| Area | Name parts |
|---|---|
| `boards/lifecycle` | `a stale ref keeps` |
| `browser/automation/actions` | `overlay covers the control`, `leaves a checked box alone`, `screenshot of a missing element` |
| `browser/automation/dialogs` | `user dismisses under the manual policy` |
| `browser/automation/frames` | `ref of a removed iframe` |
| `browser/automation/input` | `strict actions reject`, `actionability rejects hidden`, `hover applies CSS`, `fillForm names the first`, `read-only`, `ref of a node that is gone`, `disabled fieldset` |
| `browser/automation/keys` | `unknown key or modifier` |
| `browser/automation/observe` | `reads whole browser values`, `waits reject after`, `waitForURL matches`, `waitForResponse matches` |
| `browser/automation/snapshot-values` | `values must be a boolean` |
| `browser/popups` | `popup IDs fail clearly`, `beforeunload refusal` |
| `browser/page-models` | `unknown page model members` |
| `browser/page-tools` | `never written to disk` |
| `browser/private-sessions` | `bookmark dialog`, `Save changes question`, `notification over the user`, `does not join an agent's page` |
| `browser/profiles` | `cannot switch the page`, `bookmarks are stored separately` |
| `boards/bundled` | `unregistering a bundled board` |
| `boards/excalidraw` | `damaged file is not overwritten`, `becomes damaged and good again` |
| `boards/lifecycle` | `name collision`, `rejects an untrusted fixture`, `refuses overwrite by default` |
| `boards/trees` | `nested list error is visible`, `reuses an identical descriptor`, `read-only connection offers no`, `read-only trees offer Copy`, `opens a claimed tree link` |
| `capabilities/providers` | `success and rejection results` |
| `core/documents` | `of a changed file reject at once`, `Encrypt does not touch the file` |
| `core/files` | `delete and mkdir failed`, `editing and saving a file` |
| `core/mcp` | `unique names and exact name`, `board windows cannot be named`, `require an argument array`, `bounded automation wait`, `retries read errors` |
| `core/scripting` | `refuses a page id that does not exist`, `cut script result` |
| `core/session` | `crashed before it was ready`, `deleted file restores from cache` |
| `core/settings` | `clipboard item limit` |
| `editors/folder` | `cannot be read says so` |
| `editors/graphics-preview` | `Open in Drawing` |
| `editors/grid` | `refuses every change`, `plain JSON value`, `Long numbers stay exact`, `opened straight in the Grid`, `deletes every row leaves the header`, `survive Compare mode`, `Edit Columns renames` |
| `shell/snip` | `missing and a crashed helper` |
| `tools/agent-tools` | `locked at start arrives later` |
| `published-boards/*` | `illegal move`, `invalid SELECT`, `persisted setting defaults`, `Speech to Text settings`, `Text to Speech settings` |
| `tools/catalog` (or `browser/site-extensions`) | one test that calls `confirmedCall` (it uses the shared `answerDialog`) |

## Coverage

No test is removed or added. Two tests are renamed:

| Old name | New name |
|---|---|
| `clipboard item limit rejects or normalizes an invalid value` | `clipboard item limit stores the default for an invalid value` |
| `Open in Drawing follows the available image editor` | `Open in Drawing opens the image in a new Drawing Editor page` |

## Files that need no change

Product source (`src/`), `integration-test/lib/`, `run.mjs`, fixtures, the four catalog modules,
`core/data-files/helpers.mjs`, `core/scripting/helpers.mjs`, `helpers/linked-items.mjs`, `editors/links/helpers.mjs`,
`boards/rest-client/helpers.mjs`, `tests/browser/helpers.mjs`, `tools/helpers.mjs`, `tools/git/helpers.mjs`.

## Concerns

- **Folder test.** The junction design comes from reading the code; it was not run. If the Retry button vanishes by
  itself, the click fails, so the test cannot pass for the wrong reason. On Linux the link is a symbolic link, and a
  recursive watch may follow it: if the test fails there for that reason, report it; do not bring back the optional
  click.
- **Explorer row of a junction.** `explorerRowRef(ctx, "locked")` expects the row name `locked`. If the link mark
  changes the accessible name, match the row as the junction test in `folder-view` does.
- **US-2650, US-2652, US-2653** may change the files named here. Run the check of step 10 first; it lists what is left.

## Acceptance criteria

- [x] `node scripts/test-helpers-check.mjs` reports `OK`; `npm run lint` and `npm run typecheck` pass.
- [x] `--list` loads every module; the name check reports 0.
- [x] A list of tests by file and name, made before and after, differs only by the two renames of "Coverage".
- [x] No `captureError` is left; no `try` with a flag stands for "must fail" in the files of step 7.
- [x] The three tests of step 8 fail when their feature is broken, and pass when it is restored.
- [ ] Every test of "Which tests run" passed, with 0 skipped. (Passed, except the two left unrun; see Progress.)
- [x] The standard says where a helper lives; the backlog line is gone.

## Files Changed

Paths are under `integration-test/tests/` unless they start at the repository root. Test files end in `.test.mjs`.

| File | Change |
|---|---|
| `helpers/cleanup.mjs`, `editors/grid/helpers.mjs`, `boards/trees/helpers.mjs`, `boards/extensions/helpers.mjs` | new |
| `scripts/test-helpers-check.mjs`, `package.json` | new check, in `lint` |
| `helpers/{shell-helpers,boards,main-script,sidebar-helpers,catalog-items}.mjs` | new owners |
| `editors/helpers.mjs`, `editors/switching/helpers.mjs`, `published-boards/helpers.mjs`, `core/documents/helpers.mjs`, `boards/helpers.mjs`, `browser/profiles/helpers.mjs`, `browser/private-sessions/helpers.mjs` | new owners or re-exports |
| `editors/grid/{all-columns,columns-kept,csv-source-text,data-operations,emptied-csv,keyboard,live-rows,number-column,source-text,write-back}` | grid helpers; `write-back` also `rejects` |
| `editors/{graphics-preview/html,image/image,image/remote-restart,switching/failed-load,switching/failed-switch,graphics-preview/svg,folder/folder-view}` | imports; `svg` and `folder-view` also step 8 |
| `boards/bridge/{bridge-state,board-text-setting,content-flush,content-frames,startup,document-path}`, `boards/{lifecycle/info,sessions/sessions,window-reload/window-reload}`, `boards/excalidraw/{library,scene}`, `boards/permissions/{content-open,permissions}` | imports; `scene` also `rejects` |
| `boards/extensions/{capabilities,editors,providers,services}`, `boards/trees/{folder-page,loading-errors-and-restore,open-browse,mutations-and-provider,transfer,bridge-and-ownership}` | imports |
| `boards/{frame-sessions/frame-sessions,bundled/placeholder-pages,lifecycle/lifecycle}` | `rejects` |
| `browser/automation/{actions/actions,dialogs/user-answered,actions/frames,input/input,input/editable,keys/keys,observe/observe,observe/snapshot-values}`, `browser/{popups/popups,page-models/page-models,page-tools/page-tools,profiles/routed-content}`, `browser/private-sessions/{agent-dialogs,private-sessions}` | `rejects` |
| `browser/profiles/profiles` | `closePendingDialog` |
| `capabilities/{recording/recording-failures,providers/translate,voice/voice-typing,providers/discovery}` | imports; `discovery` `rejects` |
| `core/{data-files/main-stores,scripting/scripting,scripting/script-panel-file,documents/source-change,documents/encryption,session/session,path-links/path-links}` | imports and shared `closePage` |
| `core/{files/files,scripting/pending-calls,mcp/mcp,documents/save-reload,session/window-wait-and-close,settings/settings}` | `rejects`, shared helpers, step 8 |
| `shell/snip/snip`, `tools/{agent-tools/agent-tools,mneme/mneme}` | `rejects`; imports |
| `published-boards/{agents/{aivision-explorer,claude-agent},speech/{speech-to-text,text-to-speech},documents/{drawio-viewer,pdf-viewer},editors-and-games/{force-graph,chess},file-inspectors/sqlite-viewer}` | imports; `chess`, `sqlite-viewer` `rejects` |
| `doc/standards/integration-tests.md`, `doc/tasks/backlog.md` | step 9 |

## Appendix: names in more than one file

`name 8/2` means 8 copies in 2 different bodies. In "differ" no two bodies are equal. State of 2026-12-25, before
US-2652 and US-2653.

**equal** (48): alertMessages 3 · alertTexts 2 · appendMarker 2 · appOf 2 · browser 2 · browserRoot 2 · cancelPendingDialog 3 · cell 11 · closeAnyDialog 2 · closeBrowser 2 · closeNewSettingsPages 3 · closeOwnedPage 2 · closeSettingsIfNew 2 · commitAll 4 · failures 2 · header 2 · inPage 2 · isShown 2 · keptCopies 2 · modelPath 2 · newId 2 · openDirect 2 · page 2 · processAlive 2 · readChannel 2 · readPngSummary 3 · removeFixtureDirectory 4 · removeFixtureTrust 4 · removeKeptCopies 2 · removeWork 2 · renameTab 2 · resetMode 2 · rowLine 2 · screenSnapshot 2 · SETTING_SECTION 2 · shortId 2 · sleep 2 · spelled 2 · START_URL 2 · terminalTest 2 · tryOpenUrl 2 · utf16le 2 · waitForDom 4 · waitForEditor 3 · waitForFocus 2 · waitUntilActionable 2 · warmCatalogs 2 · workDir 2

**partly** (44): answer 7/6 · applyColumns 3/2 · bestEffort 12/2 · captureError 8/2 · click 12/6 · clickButton 3/2 · closeDialog 3/2 · closePage 13/11 · closePages 7/6 · columnKeys 4/2 · content 13/5 · createTextPage 3/2 · dataFolder 4/3 · dataPath 4/2 · dialogTitle 8/6 · disk 4/3 · dismissAlerts 7/4 · dom 9/2 · editCell 8/2 · evaluate 11/3 · headerOn 4/2 · lines 6/4 · mainScript 5/3 · member 3/2 · monaco 3/2 · open 7/6 · openTree 4/2 · pageIds 10/5 · pagePath 11/5 · pause 8/4 · press 8/2 · readText 3/2 · save 9/6 · saved 3/2 · segment 3/2 · selectBoardSettings 5/2 · settle 8/6 · slot 6/4 · switchTo 5/3 · type 6/4 · waitForContent 10/5 · waitForModel 4/2 · waitRows 4/3 · withBoard 8/7

**differ** (177): activatePage 3 · addRelease 2 · addRow 2 · addSource 2 · alerts 2 · annotationState 2 · answerDialog 3 · begin 4 · boardRoot 2 · cancelDialog 2 · catalogText 2 · choosePageMenu 2 · chooseViewMode 2 · cleanup 12 · cleanupBoard 3 · cleanupFixture 2 · clickDialog 3 · clickSwitch 2 · close 4 · closeAlerts 2 · closeHub 3 · closeNewPages 2 · closeOwnedPages 3 · closePublishDialog 2 · collection 2 · confirmedCall 3 · contentOf 3 · create 2 · decryptText 2 · dismissTorSetupNotifications 2 · disposeWindow 2 · drawing 2 · editorOf 3 · enableHistory 2 · enableMneme 2 · encryptText 2 · end 2 · entryText 2 · exists 3 · explicitlySelectSource 2 · extensionFiles 2 · files 2 · finish 2 · focusCell 2 · focusEditor 3 · focusState 3 · folder 7 · git 2 · handlerBoard 2 · hold 2 · inApp 2 · inside 3 · install 2 · installedRecords 2 · installState 2 · installToolset 3 · inWindows 3 · isModified 2 · link 4 · listen 2 · loopback 2 · makeFolder 2 · makeZip 4 · manifest 7 · mnemeTest 2 · modified 3 · names 2 · navigate 2 · notify 2 · notRefused 2 · openBoardInfo 2 · openBrowser 2 · openClipboardPanel 2 · openDocument 2 · openFixture 2 · openHub 5 · openPage 2 · openRelease 2 · openTextPage 3 · openTorPage 3 · openTreeContextMenu 2 · openTreePage 3 · pageExists 2 · placeholder 2 · probe 2 · profileRow 2 · pushRelease 2 · quoted 2 · read 2 · readCollection 2 · readRecords 2 · records 2 · rectangle 2 · refusal 2 · registerToolset 2 · release 4 · removeFixture 2 · removeJunction 2 · removeToolset 2 · replacePageContent 2 · resetFixture 3 · resetSample 2 · restoreSettings 2 · rowExpression 2 · rowRef 2 · rows 2 · runScript 3 · scenario 14 · screen 2 · scriptSave 2 · selectSource 2 · send 2 · serve 2 · setContent 2 · setMode 2 · settled 3 · shown 2 · snapshot 2 · startDrag 2 · startProxy 2 · startServer 7 · staysFor 2 · submit 4 · tabSelector 2 · textOf 5 · toasts 2 · toolManifest 3 · toolsetFiles 2 · toolsetManifest 2 · treePageIds 4 · trust 2 · trustedBoard 2 · trustFile 2 · typeAddress 2 · typeAtEnd 5 · typePassword 3 · unhold 2 · uninstall 2 · uniqueId 3 · unlock 2 · viewSource 2 · visible 3 · waitContent 4 · waitDeleted 2 · waitDialog 5 · waitForAlert 4 · waitForBoardFrame 2 · waitForCount 2 · waitForDialog 4 · waitForElement 2 · waitForFile 3 · waitForFrame 2 · waitForHeld 2 · waitForLoaded 2 · waitForModified 3 · waitForNoDialog 3 · waitForPage 3 · waitForProvider 2 · waitForReceived 2 · waitForRecords 2 · waitForRows 2 · waitForStats 2 · waitForTorIdle 3 · watcherSettled 2 · withCase 4 · withDiffPage 2 · withMainScripts 2 · withPage 8 · withProfile 2 · withRequests 2 · withServer 4 · withServers 2 · withSource 2 · withTerminal 2 · withTor 2 · writeBoard 2 · writeFile 2

