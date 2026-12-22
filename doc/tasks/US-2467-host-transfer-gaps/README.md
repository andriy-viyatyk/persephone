# US-2467: The document keeps an owner while an editor loads

**Epic:** [EPIC-257](../../epics/EPIC-257.md). **Follows:** [US-2462](../US-2462-host-transfer/README.md) (EPIC-256).
**Backlog rows closed:** "No host while a board editor is being switched in", "A failed load on direct open shows an
empty document" (`doc/tasks/backlog.md`).

## Goal

While `transferHostInto` waits for the new editor, the page still knows its document: Ctrl+S saves it, closing asks, the
session file and the shutdown save include it. A load hook that fails on direct open hands the loaded document to the
Text editor with a message, never an empty fallback document.

## Background

### Gap 1: what the code does during a switch

`transferHostInto` (`editors/base/host-transfer.ts`) calls `next.switchFrom(old)`, which extracts the host
(`ContentHostSlot.extract`), then awaits `next.restore()`. `next` is not installed until that ends, so
`page.mainEditor` is the old editor and `old.contentHost` is `null`. `page.restore` stays `ready`, so no loading shell
is shown: the old editor's view stays on screen.

- The new board's frame does **not** exist during the wait (`BoardEditorView` mounts only after `setMainEditor`). The
  wait is main-process and file work: `BoardEditorModel.restore` awaits `boardRegistry.reload()` (IPC
  `getBoardSnapshot`), Board Info awaits `getCommonFolder` and its catalog reads.
- Old editor is a text editor: focus is in the old view or on the switch segment, both inside `text-chrome-root`, so a
  key reaches `TextPageKeymap`, which reads `editor.contentHost`, gets `null` and does nothing. The main process does
  not intercept Ctrl+S.
- Old editor is a board: the frame keeps focus, `board-shim/frame-behaviours.ts` sends `content.save`,
  `BoardContentEditorModel.saveBoardContent` calls `contentHostSlot.host?.saveFile`, which is `null`. Edits from the
  board (`setContent` -> `applyBoardContent` -> `ContentHostSlot.write`) are dropped.
- Old Monaco view: `MonacoBodyView` holds the host and calls `host.changeContent` directly, so typing still reaches the
  document. Grid, board and other editors write through `ContentHostSlot.write`, which drops the text.

### Who takes a host

`extractContentHost` has one caller, `ContentHostSlot.transferFrom`, used by `TextHostEditorModel.switchFrom`,
`BoardContentEditorModel.switchFrom` and `BoardInfoEditorModel.switchFrom`. Every host transfer goes through
`transferHostInto` (`editor-switch-strategies.ts`, `board/editor-switch-strategies.ts`,
`board-info/open-board-info.ts`). Window move and Duplicate do not extract (they read the descriptor).

### Readers of the old editor's document during a switch

| Reader | Today | After the fix |
|---|---|---|
| `TextPageKeymap` (Ctrl+S, F5, Ctrl+Shift+F) | nothing | works |
| `EditorModel.modified`, `PageModel.modified` / `needsReleaseConfirmation` / `confirmRelease` | `false`, closes silently | asks |
| `PageModel.getDescriptor` -> `getRestoreData` | no `host`; on restart the editor is dropped as unrecognized | old editor id with the host descriptor |
| `PagesPersistenceModel.saveState` (`drafts.flushOnce`), `PageModel.saveState`, `saveWindowStateForShutdown` | draft not flushed | flushed |
| `movePageOut` (`saveState`, `getDescriptor`, `handOver`) | document lost in the target window | moves with the document |
| `duplicatePage` (`ownsDuplicateCache`) | copy without document | copy with document |
| `filePath` (`findPageByFilePath`) | `undefined`: the same file can open twice | the path |
| Scripting `PageWrapper`, `getTextFileHost`, tab, footer, toolbar | empty | the document |
| `navigatePageTo` release check (`PageNavigator.ts`) | navigates without asking; the text is lost | asks |
| `TextChromeView`, `MonacoBodyView`, `GridBodyView`, `SwitchWidgetView` on a page sync | released | stay bound |
| `MarkdownBodyView`, `HtmlBodyView`, `SvgBodyView`, `FileDiffBodyView` (read `editor.host`) | blank on a sync | stay bound |
| `host-transfer.ts`: `oldEditor.contentHost !== host` | means "this call took the host" | **always false: must change** (step 2) |

### Design

One fact, one owner: **`ContentHostSlot` remembers the host it lent** until the new editor is installed.
A page-level fact was rejected: every reader above asks the editor, so `PageModel`, persistence, the keymap and the
views would each need a fallback.

- `slot.host` stays the slot's own host (`null` while lent); `slot.document` = own host or lent host. `contentHost`,
  `host`, `modified`, descriptor, `confirmRelease`, `saveState` and `write` use `document`.
- **Writes go into the lent host.** The old editor is what the user sees and works in until the new one is installed,
  and Monaco already writes directly. Dropping the writes would lose a board or grid edit silently. The new editor
  subscribes to the host content when it adopts, so it receives them. After the install the loan is over and late
  writes are dropped as before.
- `dispose()` disposes only the slot's own host, never a lent one.
- `transferHostInto` ends the loan **before** `page.setMainEditor(next)`. This order matters:
  `LinkEditor.beforeNavigateAway` keeps a modified editor on the page.

Who disposes the document, exactly once:

| Event | Owner that disposes |
|---|---|
| Switch succeeds | `next`, as any installed editor |
| Switch fails, page open | given back to the old editor; `next` released first |
| Page closed (Save / Don't save), switch then succeeds or fails | `next` (in `transferHostInto`); the old editor's dispose skips the lent host |
| Cancel on the close question | nobody; the switch continues |
| Page navigated to something else during the wait | `next`; the navigation's release check already asked about this document |
| Old editor kept on the page as a sidebar panel while another became main | given back to the old editor |
| Window move during the wait | the document moves by descriptor; `handOver` stops the source's writes |

The close question can still be open when the switch ends: it asks the host itself
(`TextFileActionsModel.confirmRelease`), so Save, Don't save and Cancel work after `next` is installed or after the
give-back.

### Gap 2: which opens reach the fallback

`TextHostEditorModel.restore` shows `newTextFileModel("")` when the slot restore fails for a host that is neither
persisted nor transferred. The fallback has no file path and no pipe, so Ctrl+S opens Save As; it cannot overwrite the
file, but the user sees an empty document in place of it and the loaded host (with its file watch) is never disposed.

| Path | `restore()` | New behavior |
|---|---|---|
| `PagesLifecycleModel.openFile` (deferred, `page.restore.start`) | page attached | yes |
| `PagesLifecycleModel.retryOpen` | page attached | yes |
| `PagesLifecycleModel.openDiff` | before `addPage` | yes |
| `PageNavigator.buildEditor` (navigation in a page) | before `setMainEditor` | yes |
| `createEditorFromFile` (`rebuildEditorOverFile`) | before `setMainEditor` | yes |
| `openFile` non-deferred `constructed.restore()`, `createEditorFromFolder`, `addBundledBoardPage` | no text load hook | unchanged |
| `restoreFromDescriptor` (startup, window move, Duplicate, Retry) | persisted host | unchanged: restore-failed page with Retry |
| Host transfer | transferred host | unchanged: US-2462 give-back |
| `createEditorFromContentHost` callers (`addEmptyPage`, `addEditorPage`, `openLinks`, `requireTextPage`, not-found pages) | load hook at build time, no `restore()` | unchanged: the caller gets the throw |

Rules:

- Move to Text only when the host is loaded (`host.state.restored`) and the failed editor is not Monaco.
- Otherwise the error is thrown: a deferred open shows the page's error state with Retry (`PageRestore`), a page-less
  open goes to the caller's existing failure handling. No empty fallback document anywhere.
- The session then stores a `monaco` descriptor, so a restart does not run the failing editor again. A page left in the
  error state stores the failing editor with its host; restart turns it into the restore-failed page, which does not
  loop.
- `title`, `sourceLink`, `language`, encoding live on the host and move with it (`prepareOpenedEditor` writes to
  `contentHost`). The failed editor's sidebar panels are cleared. The page's main editor and the editor switch are
  Monaco's; the failing editor stays offered, and switching to it gives the document back (US-2462).
  `applyCurrentPageHints` reads `page.mainEditor`, so reveal and highlight reach the Text editor.

## Implementation plan

Write the tests first. The user allowed runs of the tests this epic creates: run the two new test files once on the
unfixed code and once after the fix. No other test, module or full run.

### 1. `src/renderer/editors/base/content-host-slot.ts`

```ts
private _lent: TextFileModel | null = null;
private loanUnsubs: Array<() => void> = [];

/** The editor's document: its own host, or the one it lent to an editor that is not installed yet. */
get document(): TextFileModel | null { return this._host ?? this._lent; }
```

- `modified`, `descriptor()`, `confirmRelease()`, `saveState()`: `this._host` -> `this.document`.
- `extract()`: after `this._host = null;` set `this._lent = host` and start the loan subscriptions (they replace what
  teardown removed, and are not part of `hostUnsubs`):

```ts
this.loanUnsubs = [host.state.subscribe(() => this.owner.descriptorChanged.send(undefined))]; // session save
const flush = this.options.flushPendingEdits;
if (flush) this.loanUnsubs.push(host.addPendingEditsHook(() => flush()));                   // Ctrl+S takes pending text
```

  `_host?.…` still throws "already extracted" for a second switch and does not touch the loan.
- New private `endLoan()`: run and clear `loanUnsubs`, `_lent = null`. Call it first in `adopt()`, in `release()` and
  in `dispose()`.
- `write()`:

```ts
const target = this.document;
if (!target || target.encrypted) return;
if (this._host) this.echoGuard.arm(content);   // no content subscription while lent
target.changeContent(content, byUser);
```

- `dispose()` keeps disposing `_host` only. `setPage`, `mirrorSettings`, `subscribeContent`, `restore` keep `_host`.

### 1a. `src/renderer/editors/content-host/TextFileModel.ts`: several pending-edit hooks

With one hook, `next.adoptHost` replaces the loan hook and Ctrl+S misses text the old editor still holds.

```ts
// before: private pendingEditsHook; setPendingEditsHook replaces it
private readonly pendingEditsHooks = new Set<() => void>();

/** Hooks run in the order they were added; the returned release removes only its own. */
addPendingEditsHook(hook: () => void): () => void {
    this.pendingEditsHooks.add(hook);
    return () => { this.pendingEditsHooks.delete(hook); };
}

flushPendingEdits(): void {
    for (const hook of [...this.pendingEditsHooks]) hook();
}
```

Rename the one caller in `ContentHostSlot.adopt` too. The old editor's hook is added first (at `extract`), the new
one second (at `adopt`). The new editor's hook writes nothing while it has no edit of its own, loaded or not:

| Editor as `next` | Guard |
|---|---|
| Grid | `GridEditor.flushPendingEdits`: `!this._serializeQueued` (false until an edit is queued) |
| Env Vars | `hasUnserializedChanges`: `lastSerializedData !== null` (and `status === "ok"`) |
| Links | `hasUnserializedChanges`: `lastSerializedData !== null` |
| Log View | `flushDirty`: `dirtyIndices.size === 0` |
| Monaco, Markdown, SVG, HTML, Mermaid, File Diff | base `flushPendingEdits` is empty |
| Board content, Board Info | their slot options give no `flushPendingEdits`: no hook is added |

### 2. `src/renderer/editors/base/host-transfer.ts`, `transferHostInto`

"This call took the host" becomes `next.contentHost === host` (a second, concurrent switch never adopts it).

```ts
const mainAtStart = page.mainEditor;   // first line of the function; `null` on an empty page
const took = () => !!host && next.contentHost === host;
const oldOnPage = () => !closed && !!oldEditor && page.editors.includes(oldEditor);

// catch block: before
if (!closed && oldEditor && host && oldEditor.contentHost !== host) { giveBack(...) }
// after
if (oldEditor && host && took() && oldOnPage()) { giveBack(...) }

// after the try
if (closed) { await next.dispose(); return; }
if (page.mainEditor !== mainAtStart) {
    // The page moved on during the wait (navigation, a rebuild switch): do not replace it.
    // Also covers `oldEditor === null`, and Board Info opened on an empty page.
    if (oldEditor && host && took() && oldOnPage()) giveBack(oldEditor, next, host, stamp);
    await disposeFailed(next);
    return;
}
// The loan ends before the install: the old editor no longer owns this document.
if (host && took()) {
    host.flushPendingEdits();   // `release` does not flush: take an edit younger than the debounce first
    oldEditor?.traits.get(CONTENT_HOST_TRAIT)?.releaseContentHost();
}
await page.setMainEditor(next);
```

`giveBack` gets one line first: `host.flushPendingEdits();`. The old editor's text goes into the host before
`adoptContentHost` -> `adopt`, which ends the loan and may parse the host content again. Keep the `try`/`console.warn`
around the call.

The flushed text reaches each possible `next`: Grid, Env Vars, Links, Log View and Mermaid subscribe to host content in
`adoptHost`; Monaco, Markdown, SVG, HTML and File Diff views read the host when they mount (after the install); a board
with no mounted frame gets the current content from `ContentHostBridge.sendInitialContent` when the frame is ready, and
subscribes then; Board Info shows no content.

### 3. `src/renderer/editors/base/TextHostEditorModel.ts`

- `get contentHost()` and `get host()` return `this.contentHostSlot.document`. `_host` stays `slot.host`.
- Add `protected get documentHost(): TextFileModel | null { return this.contentHostSlot.document; }`.
- `findCompatibleEditors`, `getNavigatorTarget`, `displayTitle`: unchanged.
- `restore` (step 6).

### 4. Write-back guards that read `_host`

In these members only, `this._host` -> `this.documentHost`, so an edit made in the old editor during the wait is not
dropped and still counts as modified:

- `editors/env-vars/EnvVarsEditor.ts`: `onDataChanged`, and the `modified` getter (line 311).
- `editors/log-view/LogViewEditor.ts`: `appendToContent`, the line-rewrite method after it, `flushPendingEdits`
  (the `encrypted` test) and `flushDirty` (lines 172-207).
- `editors/link-editor/LinkEditor.ts`: `onDataChanged`, and the `modified` getter (line 803). After the loan
  `documentHost` is `null`, so `beforeNavigateAway` sees what it sees today.

`GridEditor` needs no change (`_host?.encrypted` is `undefined`, `write` checks encryption on the target).

### 5. Boards

- `editors/board/BoardContentEditorModel.ts`: `get contentHost` returns `contentHostSlot.document`;
  `saveBoardContent` calls `this.contentHost?.saveFile(...)`.
- `editors/board-info/BoardInfoEditorModel.ts`: `get contentHost` returns `contentHostSlot.document`; `openBoard` tests
  `this.contentHost` instead of `this.contentHostSlot.host`.

### 6. Gap 2: `host-transfer.ts` owns the move to the Text editor

```ts
/**
 * `editor.restore()` for a newly opened document. When the load hook fails on a loaded host, the document
 * goes to the Text editor. Returns the editor that holds it. `page` is given when `editor` is already on it.
 */
export async function restoreOpenedEditor(
    editor: EditorModel,
    options?: EditorRestoreOptions,
    page?: PageModel,
): Promise<EditorModel>
```

1. `await editor.restore(options); return editor;`
2. On a throw (`loadError`): `const host = editor.contentHost;`. Do not move when `!host?.state.get().restored`, or
   `editor.editorId === EditorId.monaco`, or `page && page.mainEditor !== editor`.
3. `const text = await editorRegistry.createEditor(EditorId.monaco);`, then stop if `options?.signal?.aborted`
   (dispose `text`; the page disposes `editor`).
4. `editor.traits.get(CONTENT_HOST_TRAIT)?.releaseContentHost();`,
   `text.traits.get(CONTENT_HOST_TRAIT)?.adoptContentHost(host);`, `(text as TextHostEditorModel).bootstrapFromHost();`.
   No `await` in this step, so the page cannot close between the release and the adopt.
   Release, not extract: the failed editor must not flush anything into the document.
   `adopt` gives `text` the host id (the failed editor's id) and stamps `host.state.editor = "monaco"`.
5. With `page`: `editor.secondaryView = undefined; await page.setMainEditor(text);` (it disposes the old editor and
   keeps the cache files, the id being the same). Without `page`: `disposeFailed(editor)` (it holds no host).
6. `ui.notify(t("editors.loadFailedOpenedAsText", { editor, name: host.state.get().title, error: errMessage(loadError) }), "error")`,
   `editor` = `editorCatalog.describe(editor.editorId)` -> `displayLabel ?? label ?? editorId`. Return `text`.

When the document is not moved or the move fails, the function throws `loadError`. Every cleanup call is in its own
`try` (as `disposeFailed`), so it cannot replace that error.

| Failure | Host is in | Cleanup before the throw | Disposed by |
|---|---|---|---|
| Step 2 says do not move; step 3 throws | `editor` | with `page`: nothing. Without: `disposeFailed(editor)` | page (Retry or close), or `editor.dispose()` |
| Step 4 throws | `text` or nobody | `giveBack(editor, text, host, stamp)` (releases `text`, gives it a new id, `editor` adopts), `disposeFailed(text)`, then as the row above | the same |
| Step 5, `setMainEditor` throws with `text` already main | the page | none; show the notice and return `text`, do not throw | page |
| Step 5 throws before the install | `text` | as "step 4 throws" | the same |

`adopt` stores the host before anything else can throw, so after a throwing give-back `editor` still holds it.
`stamp` is `host.state.editor` read before step 4.

**Retry** (deferred open only): the page keeps the failed editor and shows the load error. `page.restore.retry` is
`retryOpen`: it builds a new editor with the same target from the source, `setMainEditor` disposes the failed one with
its host, and `restoreOpenedEditor` runs again, ending in the Text editor or in the same error page.

On a page-less failure `openDiff` and `openFile` also call `pipe?.dispose()` for a pipe the host disposed already.
Keep that: `ContentPipe.dispose` can run twice.

`TextHostEditorModel.restore` becomes:

```ts
async restore(options?: EditorRestoreOptions): Promise<void> {
    try {
        await this.contentHostSlot.restore(options);
    } catch (err) {
        // Cancelled while loading: the page is closing, so there is nothing to report.
        if (options?.signal?.aborted) return;
        // The caller decides: give-back (transfer), Text editor (direct open), restore-failed page (session).
        throw err;
    }
}
```

Remove the `ui.notify` with the hardcoded English text, the fallback `adoptHost`, `fromPersistedHost` and the unused
imports. `createFallbackHost` stays (`ContentHostSlot.restore` with no host and no descriptor; also used by
`BoardContentEditorModel` with the file path). `ContentHostSlot.transferred` then has no reader: remove it and
`_transferred`.

### 7. Callers

- `api/pages/PagesLifecycleModel.ts`, `openFile`:
  `page.restore.start(async (signal) => { await restoreOpenedEditor(editor, { signal }, page); });`
- same file, `retryOpen`: same form.
- same file, `openDiff`: `return this.addPage(await restoreOpenedEditor(constructed), ...)` (the `guard` callback
  returns the helper's result).
- `api/pages/PageNavigator.ts`, `buildEditor`:

```ts
// before
keep(editor); await editor.restore(); return editor;
// after
keep(editor); return await restoreOpenedEditor(editor);
```

- `editors/editor-factory.ts`, `createEditorFromFile`: `return restoreOpenedEditor(editor);`
- `editors/base/editor-switch-strategies.ts`, `rebuildEditorOverFile`: stamp `candidate.id` on the host only when the
  requested editor was built (`built.editorId === candidate.id && built.contentHost && !candidate.boardRoot`).

### 8. Catalog key (English only; translations at the end of the epic)

`src/shared/i18n/en/editors.ts`:

- `loadFailedOpenedAsText`: `"{editor} could not load {name}: {error}. It is open in the Text editor."`

### 9. Developer doc

`doc/standards/editor-guide.md`: a lent host is still the old editor's document until the new editor is installed;
`TextHostEditorModel.restore` throws, and `restoreOpenedEditor` owns the move to the Text editor.

### Progress

- [x] Tests written and run on the unfixed code
- [x] Steps 1-5 (gap 1)
- [x] Steps 6-8 (gap 2)
- [x] Step 9
- [x] New tests pass after the fix
- [x] `npm run typecheck`, `npm run lint`
- [x] Live smoke test

## Tests

Board tests use the existing fixture `integration-test/fixtures/boards/extensions/ext-board` (content-host, `*.us2094`,
`[data-testid=file-content]`, `#save-updated`). No new fixture and no product hook.

### Holding and failing a switch

A slow fixture board cannot hold the switch: its frame loads only after the install. Hold the IPC request that the new
editor's `restore()` awaits, as `core/documents/encryption.test.mjs` intercepts `showSaveFileDialog`:

```js
await ctx.script(`const bridge = window.electron.ipcRenderer; const original = bridge.sendMessage;
    const held = [];
    bridge.sendMessage = (channel, args, id) => {
        if (channel !== "getBoardSnapshot") return original.call(bridge, channel, args, id);
        held.push([channel, args, id]); };
    window.__us2467 = {
        count: () => held.length,
        release: () => { bridge.sendMessage = original; held.splice(0).forEach(a => original.call(bridge, ...a)); },
        fail: () => { bridge.sendMessage = original; held.splice(0).forEach(([, , id]) => require("electron")
            .ipcRenderer.emit("endpoint-reply", {}, { id, ok: false, error: { message: "us2467 forced failure" } })); },
    };
    return true;`);
```

Release in `finally`; the IPC limit is 30 s, so keep the held part short. Wait for `count() > 0` before acting.

Checked in the code: `boardRegistry.reload()` -> `fetch()` -> `api.getBoardSnapshot()`; `apiClient` (`ipc/renderer/api.ts`)
calls `window.electron.ipcRenderer.sendMessage` inside `executeOnce` at call time, and the preload object is a plain
object (no context isolation). `reload()` joins a pull already in flight, so apply the patch when the app is idle.

**Unfixed code must not hang:** no test presses Ctrl+S on a page without a file path, every dialog wait is bounded,
the patch is removed in `finally` before pages close, and pages close through `closeOwnedPages` (answers "Don't Save").

Start of each board test: trust the board (`trustFixtureBoard`), open a `.us2094` file, `switchTo('monaco')`, set the
patch, click the `board-editor:<root>` segment (as `clickSwitch` in `failed-switch.test.mjs`).

### `integration-test/tests/editors/switching/held-switch.test.mjs`

| Test | Steps | Fails on unfixed code |
|---|---|---|
| Ctrl+S saves during the wait, and a failed switch gives the document back | Hold. Type at end, wait `modified`, Ctrl+S; the file holds the new text. Type again; `fail()`; wait for the "Failed to switch editor" alert. Editor `monaco`, both edits, `modified`; Ctrl+S writes them. | Page content is empty, `modified` false, the first Ctrl+S writes nothing. The last part also catches a fix that leaves the old `oldEditor.contentHost !== host` condition (the document is disposed with `next`). |
| Close asks during the wait; Cancel keeps the text and the switch finishes | Edit, hold. `pages.closePage` with `{ dialog: true }`, wait for "Unsaved Changes", cancel. `release()`. Editor `board-editor:<root>`, `file-content` shows the edited text, `modified` true. | The page closes without a question. |
| The session saved during the wait keeps the document (`requires: ["launch"]`) | Edit, hold, `ctx.restartApp()`. The page is back in `monaco` with the edited text, `modified` true. | The descriptor has no `host`; the page is not restored. |
| A board edit made while Board Info loads is saved | Open the `.us2094` file in the board, wait `frameReady`. Patch channel `getCommonFolder`. From a script start (not await) `target.editorSwitches.switchTo('board-info')`. Click `#save-updated` in the board. The file becomes `fixture-updated`. `release()`; editor `monaco` (Board Info hands the file on at once), content `fixture-updated`. | The board's text is dropped and the file stays `fixture-original`. |

### `integration-test/tests/editors/switching/failed-load.test.mjs`

`BAD` = the line of `failed-switch.test.mjs` (object `id`), file `bad.log.jsonl`.

| Test | Steps | Fails on unfixed code |
|---|---|---|
| A file whose load hook fails opens in Text, and stays there after restart (`requires: ["launch"]`) | `openFile`. Editor `monaco`, content `BAD`, `modified` false, an alert names "Log View". Ctrl+S: `fs.read` is `BAD`. `restartApp`: editor `monaco`, content `BAD`, no new alert. | Editor `log-view`, content empty. The test asserts content before Ctrl+S, because on unfixed code Ctrl+S opens a native dialog. |
| Navigating a page to such a file also opens Text | Open a plain `.txt`, then from a script `app.events.openRawLink.sendAsync(io.createLinkData(path, { pageId }))`. Same page id, editor `monaco`, content `BAD`. | Empty Log View. |

`failed-switch.test.mjs` needs no change. Record the results of both runs in this document.

### Results on the unfixed code (2026-12-22, dev target)

All 6 tests fail; no test was changed.

| Test | Failure |
|---|---|
| Held: Ctrl+S saves during the wait | `modified` stays `false` after typing |
| Held: close asks during the wait | no "Unsaved Changes" question |
| Held: session saved during the wait | the page comes back as `restore-failed`, not as a Text page with the edit |
| Held: board edit while Board Info loads | the file stays `fixture-original` |
| Failed load: direct open | the page ends with no editor (empty page), not a Text page |
| Failed load: navigation | the page stays in `log-view` |

The direct open differs from the description in Gap 2: the fallback host has a new id, `adopt` gives the editor that id, and
the page's main editor id goes stale, so the page shows no editor at all. The cause is the fallback that step 6 removes.

### Results on the fixed code (2026-12-22, dev target)

`held-switch`, `failed-load` and `failed-switch` (11 tests): all pass.

The Board Info test first expected the page to stay in `board-info`. `switchTo('board-info')` from a content-host board takes
the install strategy (the switch control's "+" entry, `transitionPageToBoardInfo`): Board Info takes the document, then its view
finds no catalog board for the file type and switches to the natural editor (`BoardInfoEditorModel.shouldAutoSwitch`). That is
unchanged behavior, so the test now expects `monaco`.

## Concerns

All decided in the plan.

- **Writes into a lent host** (design choice): the alternative, dropping them, keeps the old editor read-only in effect
  without showing it. The old editor has no host content subscription during the wait, so a file change on disk in
  those seconds is not reflected in an old Grid, and a grid edit made after it writes the grid's text. The Save
  question for a changed file still protects the disk copy.
- **A second switch during the wait** now fails with "Host already extracted" for every host editor, instead of going
  to "rebuild over file" (which today saw no host, asked nothing and lost the text).
- **A navigation during the wait** wins: the finished switch is discarded without a message, and a script's
  `switchTo` throws "did not complete".
- **Window move during the wait:** the source finishes the switch on a detached page. Nothing is written; no change.
- **A board that debounces `host.setContent`** can still hold text the host has not received (separate backlog row).
- **Not covered by a test:** page closed with Save or Don't save during the wait, navigation during the wait, Ctrl+S
  inside an old board frame.

## Acceptance criteria

- During a held switch: Ctrl+S writes the newest text, closing asks, the session file and shutdown keep the document.
- A switch that then succeeds, fails or is overtaken leaves one owner of the document; it is disposed once.
- An edit younger than 300 ms in the old editor is saved by Ctrl+S during the wait and is in the document after it.
- A direct open whose load hook fails shows the file's text in the Text editor, unmodified, with a message naming the
  editor and the error. Ctrl+S does not change the file.
- A failure of the Text editor or of the host load shows an error, never an empty document.
- Session restore of a persisted editor still shows the restore-failed page on failure.
- `npm run typecheck` and `npm run lint` pass.

## Files changed

| File | Change |
|---|---|
| `src/renderer/editors/base/content-host-slot.ts` | Lent host, `document`, `write`; remove `transferred` |
| `src/renderer/editors/base/host-transfer.ts` | New condition, overtaken switch, end of loan; `restoreOpenedEditor` |
| `src/renderer/editors/content-host/TextFileModel.ts` | A set of pending-edit hooks |
| `src/renderer/editors/base/TextHostEditorModel.ts` | `contentHost` / `host` / `documentHost`; `restore` throws |
| `src/renderer/editors/env-vars/EnvVarsEditor.ts`, `log-view/LogViewEditor.ts`, `link-editor/LinkEditor.ts` | Write-back guards |
| `src/renderer/editors/board/BoardContentEditorModel.ts` | `contentHost`, `saveBoardContent` |
| `src/renderer/editors/board-info/BoardInfoEditorModel.ts` | `contentHost`, `openBoard` |
| `src/renderer/api/pages/PagesLifecycleModel.ts` | `openFile`, `retryOpen`, `openDiff` use `restoreOpenedEditor` |
| `src/renderer/api/pages/PageNavigator.ts` | `buildEditor` uses it |
| `src/renderer/editors/editor-factory.ts` | `createEditorFromFile` uses it |
| `src/renderer/editors/base/editor-switch-strategies.ts` | Stamp only the requested editor |
| `src/shared/i18n/en/editors.ts` | `loadFailedOpenedAsText` |
| `doc/standards/editor-guide.md` | Loan and failed-load rules |
| `integration-test/tests/editors/switching/held-switch.test.mjs`, `failed-load.test.mjs` | New tests |

## No change needed

`editor-traits.ts`, `EditorModel.ts`, `PageModel.ts`, `PagesPersistenceModel.ts`, `TextPageKeymap.ts`,
`TextFileIOModel.ts`, `SourceSync.ts`, `GridEditor.ts`, `MonacoEditor.ts`, the body and chrome views,
`PageWrapper.ts`, `board/editor-switch-strategies.ts`, `open-board-info.ts`, `board-page-router.ts`,
`standalone-pages.ts`, `StartupPageRestore.ts`, `PageRecovery.ts`.
