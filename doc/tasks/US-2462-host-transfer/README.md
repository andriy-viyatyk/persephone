# US-2462: A failed editor switch gives the document back

**Epic:** [EPIC-256](../../epics/EPIC-256.md). **Findings:** EDC-2, EDC-B2 in
[08-editors-content.md](../../reviews/code-review-2026-12-21/08-editors-content.md).

## Goal

A failed editor switch leaves the old editor with its document, its unsaved edits, a working Ctrl+S and the save
question. One editor switch runs the new editor's load hook once.

## Background

### The sequence today

`next.switchFrom(old)` -> `next.restore()` -> `page.setMainEditor(next)` is written three times:
`transferEditorById` (`editors/base/editor-switch-strategies.ts`), `boardContentHostStrategy`
(`editors/board/editor-switch-strategies.ts`) and `transitionPageToBoardInfo`
(`editors/board-info/open-board-info.ts`).

`ContentHostSlot.transferFrom` extracts the host from the old editor, then calls the new editor's `adoptHost` and
`onHostAttached`. A throw after the extract leaves the host in an editor that is never installed. `next.restore()`
then adopts the same host and runs the load hook again.

The file-open path does the same: `buildEditorById` -> `createEditorFromContentHost` runs the load hook on an empty,
not loaded host, then `restore()` runs it again.

### Is `adoptHost(host)` a complete way back after an extract?

`extractContentHost()` runs `ContentHostSlot.extract`: all host subscriptions are removed (content, host state, settings
mirror, editor-state subscriptions, the pending-edits hook), then `onExtracted`. `adoptHost` creates every one of
these again. The load hook does **not** need to run again: parsed data stays on the old editor model.

| Editor | Reset on extract | `adoptHost` alone |
|---|---|---|
| Monaco, Markdown, SVG, HTML | subscriptions only | Complete |
| Mermaid | subscriptions | Complete (`adoptHost` renders again) |
| Env Vars | subscriptions | Complete (`adoptHost` parses again; it may move the selection to `sourceLink.envNamespace`) |
| Log View | subscriptions | Complete; parsed entries and pending dialogs stay on the model |
| Grid (3 formats) | subscriptions | Complete for the model; the view needs a fix if it saw the gap (below) |
| Links | subscriptions; `treeProviderHost.reset()` | Complete; the `provider` getter creates the tree provider again on the next read |
| File Diff | subscriptions; `_diffStateReady=false`, `_diffResolution++` | Complete (`adoptHost` resolves the diff state again) |
| Board content | subscriptions | Complete (`adoptHost` subscribes the board listeners again) |
| Board Info | subscriptions | Complete, but it does not stamp `host.state.editor`, so the failed editor's stamp would stay |

So `transferHostInto` saves `host.state.editor` before the switch and writes it back.

### Pending edits of the old editor

Only `LinkEditor.onHostExtracted` writes its pending change today. Env Vars, Log View and Grid have
`flushPendingEdits`, but `extract` does not call it: an Env Vars or Log View change younger than 300 ms is lost on a
switch. `extract` must call it before it removes anything.

### The old editor's view while the host is away

- A throw in `switchFrom` is synchronous. The rollback runs in the same call, so no view sees a null host.
- A throw in `restore()` is after an `await`. A page sync in that gap (another page changes, a tab action) updates the
  old view with `contentHost === null`.
  - `TextChromeView.onUpdate` releases its whole branch, including the Ctrl+S keymap, and builds it again only on the
    next sync that sees the host.
  - `MonacoBodyView` releases and remounts its Monaco host view. Markdown, SVG and HTML bodies bind the host again.
  - `GridBodyView.onUpdate` releases the grid handle and model subscriptions, and never subscribes again:
    `previousHasHost` is read from the same model, so it is `true` when the host is back.
  - `SwitchWidgetView` can remove the switch.
- After a rollback nothing syncs the page by itself. The rollback bumps `page.state.version`.

A view that was not synced keeps its host reference, so typing and Ctrl+S work at once.

### Who calls `editor.restore()`

`buildEditorById` callers (all call `restore()`, so the load hook at build time can go):

| Caller | Restore |
|---|---|
| `constructEditorFromFile` -> `createEditorFromFile` (`editor-factory.ts`) | awaited |
| `constructEditorFromFile` -> `navigatePageTo` helper (`PageNavigator.ts`) | awaited |
| `constructEditorFromFile` -> `openFile` (`PagesLifecycleModel.ts`) | awaited, or `page.restore.start` for deferred editors |
| `constructEditorFromFile` -> `retryOpen` (`PagesLifecycleModel.ts`) | `page.restore.start` |
| `constructEditorFromFile` -> `openDiff` (`PagesLifecycleModel.ts`) | awaited |
| `createEditorFromFolder` (`editor-factory.ts`) | awaited (board editor, no load hook) |
| `addBundledBoardPage` (`api/boards/board-page-router.ts`) | awaited (board editor, no load hook) |

`createEditorFromContentHost` callers that never call `editor.restore()` (they keep the load hook): the "file not found"
page and the "failed to open" page (`PageNavigator.ts`), `addEmptyPage`, `addEditorPage`, `openLinks`
(`PagesLifecycleModel.ts`), `requireTextPage` (`standalone-pages.ts`).

### Races

- **Two switches at once.** Both hold the same old editor. The first takes the host; the second throws
  "Host already extracted" in `switchFrom`. It took nothing, so nothing is given back. The user sees one toast.
- **Page closed during the switch.** `PageModel.isInert` means "restore-failed placeholder", not "closed". A closed
  page is one that fired `page.disposed`. If it closes during `next.restore()`, the new editor is disposed with the
  host; it is not attached to the dead page. An inert page is treated as a failure, because `setMainEditor` would
  return without installing the editor.
- **Host still loading.** While `page.restore.isRestoring`, the old editor's `restore()` is still running and would
  adopt the host again after the transfer (and its dispose would then dispose the host). The switch waits for
  `page.restore.ready` first, as `navigatePageTo` does.
- **Host not `restored`** on a ready page (a script switches right after `addEditorPage`): `next.restore()` loads it
  as today. If that fails, the restore throws and the rollback runs.

## Implementation plan

Write the tests first and run this one test file on the unfixed code; run it again after the fix.

### 1. `src/renderer/editors/base/editor-traits.ts`

```ts
// before
export interface IContentHostTrait {
    extractContentHost(): TextFileModel;
}
// after
export interface IContentHostTrait {
    extractContentHost(): TextFileModel;
    /** Give back a host taken with `extractContentHost` (failed editor switch). */
    adoptContentHost(host: TextFileModel): void;
    /** Let go of a host without flushing or running hooks, so this editor writes nothing into it. */
    releaseContentHost(): void;
}
```

### 2. `src/renderer/editors/base/content-host-slot.ts`

- Fields:

```ts
/** True once the load hook ran for the current host (not merely adopted). */
private _loaded = false;
private _transferred = false;
/** True when the host came from another editor; a failed restore must not replace it. */
get transferred(): boolean { return this._transferred; }
```

- Constructor trait:

```ts
const trait: IContentHostTrait = {
    extractContentHost: () => this.extract(),
    adoptContentHost: (host) => this.owner.adoptHost(host),
    releaseContentHost: () => this.release(),
};
```

- `adopt(host)`: no change. An adopted host is not loaded yet, even when it is already `restored`.
- `bootstrap()`, `transferFrom` and `restore`: set `this._loaded = true;` right after the `onAttached` call, also when
  the owner has no `onAttached`. A hook that throws leaves the flag `false`.

```ts
// bootstrap()
if (!this._host) return;
this.options.onAttached?.(this._host);
this._loaded = true;

// transferFrom and restore
this.owner.adoptHost(host);
this.options.onAttached?.(host);
this._loaded = true;
```
- `extract()`: flush first; add `release()`:

```ts
// after the "already extracted" check
this.options.flushPendingEdits?.();   // the owner's waiting edit goes into the host it is leaving
this.teardownSubscriptions();
this.options.onExtracted?.();
this._host = null;
this._loaded = false;
return host;

release(): void {
    this.teardownSubscriptions();
    this._host = null;
    this._loaded = false;
}
```

- `transferFrom`: after `const host = trait.extractContentHost();` add `this._transferred = true;`.
- `restore`: first lines of the method:

```ts
const current = this._host;
if (current && this._loaded && current.state.get().restored) {
    this.stash(undefined);
    return current;
}
```

- `dispose()`: add `this._loaded = false;` next to `this._host = null;`.

### 3. `src/renderer/editors/base/TextHostEditorModel.ts`, `restore`

```ts
// before
if (fromPersistedHost) throw err;
ui.notify(...);
this.adoptHost(newTextFileModel(""));
this.contentHostSlot.stash(undefined);
// after
if (fromPersistedHost || this.contentHostSlot.transferred) throw err;
ui.notify(...);
this.adoptHost(newTextFileModel(""));
// The open path has no earlier load hook any more: initialize the fallback document.
this.contentHostSlot.bootstrap();
this.contentHostSlot.stash(undefined);
```

### 4. New `src/renderer/editors/base/host-transfer.ts`

```ts
import type { PageModel } from "../../api/pages/PageModel";
import type { TextFileModel } from "../content-host/TextFileModel";
import { CONTENT_HOST_TRAIT } from "./editor-traits";
import type { EditorModelInstance as EditorModel } from "./EditorModel";

/**
 * Move the page's document from `oldEditor` to `next` and install `next`, as one step: on any failure
 * before the install, the old editor gets the document back and `next` writes nothing.
 */
export async function transferHostInto(
    page: PageModel,
    oldEditor: EditorModel | null,
    next: EditorModel,
    prepare?: () => void,
): Promise<void> {
    let host: TextFileModel | null = null;
    let stamp: HostEditorStamp;
    try {
        // The old editor's own restore would adopt the host again after the transfer. A rejected
        // restore is a failed switch too: `next` is disposed and no host was taken.
        if (page.restore.isRestoring) await page.restore.ready;
        host = oldEditor?.contentHost ?? null;
        stamp = host?.state.get().editor;
        if (oldEditor) next.switchFrom(oldEditor);
        prepare?.();
        await next.restore();
        if (page.isInert) throw new Error("The page cannot take a new editor.");
    } catch (error) {
        // `contentHost` differs only when this switch took the host (not a second, concurrent switch).
        if (!closed && oldEditor && host && oldEditor.contentHost !== host) {
            try {
                giveBack(oldEditor, next, host, stamp);
            } catch (giveBackError) {
                // The switch error is the one to report.
                console.warn("[editor-switch] giving the document back failed:", giveBackError);
            }
        }
        await disposeFailed(next);
        if (!closed) page.state.update((state) => { state.version++; });
        throw error;
    } finally {
        unwatch();
    }
    if (closed) {
        await next.dispose();
        return;
    }
    await page.setMainEditor(next);
}

type HostEditorStamp = ReturnType<TextFileModel["state"]["get"]>["editor"];

function giveBack(
    oldEditor: EditorModel,
    next: EditorModel,
    host: TextFileModel,
    stamp: HostEditorStamp,
): void {
    next.traits.get(CONTENT_HOST_TRAIT)?.releaseContentHost();
    // `next` carries the old editor's id (cache files, board processes): dispose it under a new one.
    next.state.update((state) => { state.id = crypto.randomUUID(); });
    oldEditor.traits.get(CONTENT_HOST_TRAIT)?.adoptContentHost(host);
    host.state.update((state) => { state.editor = stamp; });
}

/** A failure while disposing must not replace the switch error. */
async function disposeFailed(editor: EditorModel): Promise<void> {
    try {
        await editor.dispose();
    } catch (error) {
        console.warn("[editor-switch] failed editor cleanup:", error);
    }
}
```

Notes for the implementer:
- `giveBack` runs before the first `await` of the catch block, so a synchronous failure leaves no gap.
- `page.disposed` is a `Subscription<void>`; `subscribe` returns the unsubscribe function. No change to `PageModel`.

### 5. The three callers

`editors/base/editor-switch-strategies.ts`, `transferEditorById`:

```ts
const next = await editorRegistry.createEditor(candidate.id);
await transferHostInto(page, oldEditor, next, () => {
    if (sourceLink) next.state.update((state) => { state.sourceLink = sourceLink; });
});
```

`editors/board/editor-switch-strategies.ts`, end of `boardContentHostStrategy.run` (after `createBoardEditor`):

```ts
await transferHostInto(page, oldEditor, next, () => {
    if (sourceLink) next.state.update((state) => { state.sourceLink = sourceLink; });
});
```

`editors/board-info/open-board-info.ts`, `transitionPageToBoardInfo` (keep the `confirmRelease` veto and the model
construction):

```ts
await transferHostInto(page, old, model as unknown as EditorModel, () => {
    if (opts.boardRoot === undefined && opts.title === undefined) return;
    model.state.update((state) => {
        if (opts.boardRoot !== undefined) state.boardRoot = opts.boardRoot;
        if (opts.title !== undefined) state.title = opts.title;
    });
});
```

### 6. `src/renderer/editors/board-info/BoardInfoEditorModel.ts`, `restore`

Remove the own "no host" check and its two-line comment; the slot's loaded rule covers it.

```ts
// before
if (!this.contentHostSlot.host) await this.contentHostSlot.restore();
// after
await this.contentHostSlot.restore();
```

### 7. `src/renderer/editors/editor-factory.ts`

Split construction from the load hook.

```ts
/** Wrap a host without running the load hook; only for callers that always call `restore()`. */
function wrapContentHost(host: TextFileModel): EditorModelInstance {
    // the body of today's createEditorFromContentHost, without `editor.bootstrapFromHost()`
}

/** Build an editor around a host that will not be restored through the editor. */
export function createEditorFromContentHost(host: TextFileModel): EditorModelInstance {
    const editor = wrapContentHost(host);
    if (editor instanceof TextHostEditorModel) editor.bootstrapFromHost();
    return editor;
}
```

In `buildEditorById` both `return createEditorFromContentHost(host);` become `return wrapContentHost(host);`.

### 8. `src/renderer/editors/link-editor/LinkEditor.ts`

Without the build-time load hook, an editor closed or saved while its file is still loading has
`lastSerializedData === null` and default data. `dispose()` and `saveState()` would write an empty collection into
the host (and its draft).

```ts
// onDataChanged, after `if (!this._host) return;`
if (this.lastSerializedData === null) return;   // nothing was loaded, so there is nothing to write back

// onHostExtracted: the slot now flushes before the extract
protected onHostExtracted(): void {
    this.treeProviderHost.reset();
}
```

Update the doc comment of `onHostExtracted` to match.

### 9. `src/renderer/editors/grid/GridBodyView.ts`, `onUpdate`

```ts
// before
if (previousHasHost === false || modelChanged) {
// after: a released subscription is what says the host was away
if (modelChanged || !this.modelSubscription) {
```

`previousHasHost` stays for the no-host branch.

### 10. Comments and guide

- `src/renderer/editors/base/PageToolbarView.ts`, comment above `onSwitch`: the old editor is still installed because
  `transferHostInto` gives the document back.
- `doc/standards/editor-guide.md`: the hook order says that `transferHostInto` owns steps 2 and 3 and rolls back; the
  open-file path runs `onHostAttached` from `restore()`, not at build time; `adoptHost` alone must be a complete way
  back after `extractContentHost()`.

### Progress

- [x] Tests written and run on the unfixed code (failures as listed under Tests)
- [x] Steps 1-4 (trait, slot, restore, `transferHostInto`)
- [x] Steps 5-7 (callers, Board Info, factory)
- [x] Steps 8-10
- [x] `npm run typecheck`, `npm run lint`, live smoke test (switch a modified JSON page Text <-> Grid, open a `.csv`,
      a `.link.json` and an empty file)
- [x] The new test file passes after the fix

## Tests

New file `integration-test/tests/editors/switching/failed-switch.test.mjs`. In this epic the new tests are run (the
user's instruction): once on the unfixed code, once after the fix, only this file
(`npm run test:ui -- --area editors/switching/failed-switch`). No other module and no full run.

### The failure used

A Log View line whose `id` is `{"toString":0,"valueOf":0}`. `JsonlLogDocument.parse` accepts it (valid JSON, has
`type` and `id`); after the parse loop, outside its `try`, `observeEntryId(entry.id)` calls `parseInt(id, 10)`, which
throws `TypeError: Cannot convert object to primitive value`. The throw goes through `LogViewEditor.onHostAttached`
inside `switchFrom`, after the host was taken. It needs no product hook and US-2463 does not touch it. The file is a
plain `.jsonl` with `"type":"log.` text: it opens in Text and offers Log View. If Log View is hardened later, the
test must take another thrower (the `parseInt` patch of test 3 works).

### Shared helpers in the file

```js
const BAD = '{"type":"log.info","id":{"toString":0,"valueOf":0},"text":"boom"}\n';
const SEGMENT = '[data-name="page-editor-switch"] [role="radio"]';
const failures = async ctx => (await ctx.app.ui.alerts.list())
    .filter(alert => alert.message.includes('Failed to switch editor')).length;

async function clickSwitch(ctx, id, editorId) {
    const options = await ctx.app.pages[id].editorSwitches.options;
    const nth = options.findIndex(option => option.id === editorId);
    ctx.expect(nth >= 0).toBe(true);
    await ctx.app.window.screen.click(SEGMENT, { nth });
}

async function failSwitch(ctx, id, editorId) {
    const before = await failures(ctx);
    await clickSwitch(ctx, id, editorId);
    await ctx.waitFor(c => failures(c), count => count > before);
}
```

Open with `ctx.fixture('us-2462/<test>/<file>')`, `ctx.app.fs.write`, `ctx.app.pages.openFile`, then wait for the
editor id and for the content (`ctx.callText('pages["<id>"].content')`). Close every page in `finally` with
`closeOwnedPages` from `../../helpers/shell-helpers.mjs`. To type in Monaco: click
`.monaco-editor-host-root .view-lines`, `pressKey('Control+End')`, then one `pressKey` per character (letters only).

### Test 1: a failed switch keeps the text, the unsaved edit and Ctrl+S

1. Open `bad.jsonl` with `BAD` (editor `monaco`).
2. Type `first`. Wait for `modified === true` and content `BAD + 'first'`.
3. `failSwitch(ctx, id, 'log-view')`.
4. Assert: editor id is `monaco`; content is `BAD + 'first'`; `modified` is `true`; the switch still offers
   `log-view`.
5. Click the editor, `Control+End`, type `second`. Wait for content `BAD + 'firstsecond'`.
6. Press `Control+s`. Wait for `modified === false`. Assert `fs.read` of the file equals `BAD + 'firstsecond'`.

Unfixed code: the toast appears, then step 4 fails (the page has no host: content is empty, `modified` is `false`).

### Test 2: the close question still appears after a failed switch

1. Open `bad.jsonl`, type `first`, wait for `modified`.
2. `failSwitch(ctx, id, 'log-view')`.
3. `ctx.call('pages.closePage', [id], { dialog: true })`; wait for `dialogs[0].title` to include `Unsaved Changes`.
4. `ctx.call('dialogs[0].cancel', [], { dialog: true })`.
5. Assert: the page is still in `pages.all`; content is `BAD + 'first'`; `modified` is `true`.

Unfixed code: the page closes without a question; step 3 times out.

### Test 3: a Grid page that fails to switch can still edit and save its cells

The Grid cannot show the object `id` of test 1 (it converts cells to text), so this test makes the same call fail
with a patch of a built-in, set from the test.

1. Open `rows.grid.jsonl` with
   `{"type":"log.info","id":"us2462-fail","text":"a"}\n{"type":"log.info","id":"2","text":"b"}\n` (editor
   `grid-jsonl`); wait for `rowCount === 2`.
2. Edit cell row 0, column `text` to `one` (click `[data-type="data-cell"][data-row="0"][data-column-key="text"]`,
   `F2`, `Control+a`, type, `Enter`, as in `grid/columns-kept.test.mjs`). Wait for `modified`.
3. Patch, and restore in `finally`:
   ```js
   await ctx.script(`const real = window.parseInt; window.__us2462Restore = () => { window.parseInt = real; };
       window.parseInt = (value, radix) => { if (value === 'us2462-fail') throw new Error('us2462 forced failure');
       return real(value, radix); }; return true;`);
   ```
4. `failSwitch(ctx, id, 'log-view')`, then `window.__us2462Restore?.(); delete window.__us2462Restore;`.
5. Assert: editor id `grid-jsonl`; `modified` `true`; the rows hold `one` and `b`.
6. Edit cell row 1 `text` to `two`; `Control+s`; wait for `modified === false`.
7. Assert the file's non-empty lines parse to `text` values `one`, `two`, with both `id` values unchanged.

Unfixed code: step 5 fails (`modified` is `false`); the edit of step 6 is never written.

### Test 4: one switch loads the document once

Observable without a product hook: Log View parses each line with the global `JSON.parse`, and nothing else parses
this line during a switch.

1. Open `once.jsonl` with `{"type":"log.info","id":"1","text":"us2462-once"}\n` (editor `monaco`).
2. Patch, restore in `finally`:
   ```js
   await ctx.script(`const real = JSON.parse; window.__us2462Count = 0;
       window.__us2462Restore = () => { JSON.parse = real; };
       JSON.parse = function (text, reviver) {
           if (typeof text === 'string' && text.includes('us2462-once')) window.__us2462Count++;
           return real.call(this, text, reviver); };
       return true;`);
   ```
3. `clickSwitch(ctx, id, 'log-view')`; wait for editor id `log-view`.
4. Assert `ctx.script('return window.__us2462Count;')` is `1`.

Unfixed code: the count is `2` (`switchFrom`, then `restore()`).

### Test 5: an Env Vars change younger than 300 ms survives a switch

Env Vars writes its change into the host after a 300 ms debounce. The facade has synchronous mutators
(`addNamespace`), so one script changes the data and switches with no delay between them.

1. Open `vars.env.json` with `{"app":{"default":{"KEY":"1"}}}` (editor `env-vars-view`); wait for
   `editor.status === "ok"`.
2. Run:
   ```js
   await ctx.script(`const page = app.pages.findPage(${JSON.stringify(id)});
       if (!page.editor.addNamespace('us2462added')) throw new Error('not added');
       await page.editorSwitches.switchTo('monaco');
       return true;`);
   ```
3. Wait for editor id `monaco`. Assert the page content parses to an object with the keys `app` and `us2462added`,
   and `modified` is `true`.

Unfixed code: the content is the original text (the debounced write finds no host) and `modified` is `false`.

### Not covered by a test

"The failed editor writes nothing" (`releaseContentHost` instead of `extract`): the only editor whose extract writes
is Links, and no document makes the Links load or adoption throw (`LinkCollection.parse` and `publish` run inside a
`try`). A board-editor or Board Info rollback has no data-only thrower either; all three callers share
`transferHostInto`. The same holds for the Grid load hook after US-2463.

### Results on the unfixed code (2026-12-22)

Run as `npm run test:ui -- --area editors/switching --test "Failed switch"` (`--area` takes a folder, not a file).

| Test (`Failed switch: ...`) | Result | Failure |
|---|---|---|
| 1 the text, the unsaved edit and Ctrl+S survive | fails, as expected | content is `""` after the failed switch |
| 2 the close question still appears | fails, as expected | no `dialogs[0]`: the page closed without a question |
| 3 a Grid page can still edit and save its cells | fails, as expected | `modified` is `false` |
| 4 one switch loads the document once | fails, as expected | count is 2, not 1 |
| 5 an Env Vars change survives a switch | fails, as expected | only the key `app`; `us2462added` is lost |

Changes to the specified steps: selectors are scoped to the page slot; each test dismisses its alerts at the end (the
toast covers the editor switch of the next test, reported as "clipped by body"); the script of test 5 uses `target`
(`page` is already declared there); test 4 converts the script result with `Number`.

### Results on the fixed code (2026-12-22)

Same command. 5 passed, 0 failed, 0 flaky. `npm run typecheck` and `npm run lint` pass. The live smoke test has not
been run.

| Test (`Failed switch: ...`) | Result |
|---|---|
| 1 the text, the unsaved edit and Ctrl+S survive | passes |
| 2 the close question still appears | passes |
| 3 a Grid page can still edit and save its cells | passes |
| 4 one switch loads the document once | passes |
| 5 an Env Vars change survives a switch | passes |

## Concerns (all resolved)

- **A directly opened file no longer runs the Grid's "empty page" setup before it loads.** That setup also queued
  focus on cell 0,0. A file with rows now opens without that forced cell focus; an empty file still gets it from
  `restore()`. Accepted: the setup on a not loaded host is what the design removes.
- **Scripts that read a Grid right after `openFile`** see no rows until the restore ends (before: one blank row).
  Tests already wait on `rowCount` or `rows`.
- **`adoptHost` on give-back runs editor side effects again** (Mermaid renders, Env Vars parses). Harmless.
- **The failed editor may leave its own `editorSettings` slot on the host** (Monaco writes word wrap). It is keyed by
  that editor's id and is only read by it.
- **US-2464 overlap:** this task changes `GridBodyView.ts` and does not change `GridEditor.ts`. After a restore-stage
  failure with a view sync in the gap, the grid's added or deleted rows depend on US-2464's "`setGrid(null)` takes the
  rows back". No load hook can throw at that stage today.

- **`oldEditor.adoptHost` itself throws during the give-back.** `giveBack` is inside its own `try`: the error is
  logged, `next` is still disposed and the original switch error is the one thrown. `ContentHostSlot.adopt` stores
  the host first, so a throw later in `adoptHost` leaves the old editor holding it.

## Acceptance criteria

- A switch that throws leaves the old editor installed with its host, text, `modified`, Ctrl+S and close question.
- The failed editor writes nothing into the document and does not change `host.state.editor`.
- A second switch started while one runs ends with one editor that holds the host.
- A switch never replaces a transferred host with an empty one.
- An Env Vars or Log View change still waiting for its debounce is in the document after a switch.
- One switch runs the new editor's load hook once; a file open runs it once, after the load.
- A `.link.json` file closed while loading is not changed.
- `npm run typecheck` and `npm run lint` pass.

## Files changed

| File | Change |
|---|---|
| `src/renderer/editors/base/host-transfer.ts` | New: `transferHostInto` |
| `src/renderer/editors/base/editor-traits.ts` | Two members on `IContentHostTrait` |
| `src/renderer/editors/base/content-host-slot.ts` | Loaded and transferred flags, `release`, flush in `extract` |
| `src/renderer/editors/base/TextHostEditorModel.ts` | Restore throws after a transfer; load hook on the fallback |
| `src/renderer/editors/base/editor-switch-strategies.ts` | Use `transferHostInto` |
| `src/renderer/editors/board/editor-switch-strategies.ts` | Use `transferHostInto` |
| `src/renderer/editors/board-info/open-board-info.ts` | Use `transferHostInto` |
| `src/renderer/editors/board-info/BoardInfoEditorModel.ts` | Remove the own host check |
| `src/renderer/editors/editor-factory.ts` | No load hook on the file-open path |
| `src/renderer/editors/link-editor/LinkEditor.ts` | Write nothing before a load |
| `src/renderer/editors/grid/GridBodyView.ts` | Subscribe again when the host returns |
| `src/renderer/editors/base/PageToolbarView.ts` | Comment |
| `doc/standards/editor-guide.md` | Hook order |
| `integration-test/tests/editors/switching/failed-switch.test.mjs` | New: five tests |

## No change needed

`GridEditor.ts`, `MonacoEditor.ts`, `MonacoBodyView.ts`, `TextChromeView.ts`, `TextEditorPageView.ts`,
`MarkdownEditor.ts`, `MermaidEditor.ts`, `SvgEditor.ts`, `HtmlEditor.ts`, `EnvVarsEditor.ts`, `LogViewEditor.ts`,
`FileDiffEditor.ts`, `BoardContentEditorModel.ts`, `EditorModel.ts`, `editor-switch.ts`, `PageModel.ts`,
`PagesLifecycleModel.ts`, `PageNavigator.ts`, `standalone-pages.ts`, `board-page-router.ts`, `BrowserBookmarks.ts`,
`TextFileModel.ts`.

## Seen, not in scope

- A `.log.jsonl` file opened directly, with a line that makes the load hook throw, shows an empty fallback document
  instead of the file (`TextHostEditorModel.restore`), and the loaded host is not disposed.
- While a switch to a board or Board Info waits in `restore()`, the old editor has no host: Ctrl+S does nothing and
  closing the page asks no question. Only the failure and close cases are handled here.
- The "rebuild over file" switch asks the old editor to release, then builds; it was not reviewed here.
- A board that debounces `host.setContent` (EPIC-256, backlog).

### Backlog rows (ready to copy into `doc/tasks/backlog.md`)

| Task | Description | Priority |
|------|-------------|----------|
| No host while a board editor is being switched in | While a switch to a board or Board Info waits in `restore()`, the old editor has no content host: Ctrl+S does nothing and closing the page asks no save question, so unsaved text is lost. Keep the page's release check and save on the taken host until the new editor is installed (`editors/base/host-transfer.ts`). Seen in EPIC-256 / US-2462. | Medium |
| A failed load on direct open shows an empty document | When an editor's load hook throws while a file is opened directly (for example a `.log.jsonl` line with an object `id`), `TextHostEditorModel.restore` shows an empty fallback document in place of the file and does not dispose the loaded host. Keep the loaded host and open it in the Text editor, or show the restore-failed page. Pre-existing; seen in EPIC-256 / US-2462. | Medium |
