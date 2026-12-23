# US-2497: `PageTransfer`, a page move that finishes or changes nothing

Epic: [EPIC-263](../../epics/EPIC-263.md). Findings: CORE-8, PLAT-B2, MAIN-B19, CORE-B17.
Implemented after US-2495 (app lifecycle) and US-2496 (`openWindows.waitUntilReady`; a request to a gone or reloaded window
fails).

## Differences from the epic design

1. **CORE-B17's overwrite no longer happens.** `TextFileModel.handOver()` (called by `movePageOut`) stops the file watcher,
   the source sync and the draft store. What is left is the leak: the source models stay alive. The protected dispose fixes
   the leak and replaces `handOver()`.
2. **A roll-back of board owners is not `confirm`.** While owners are in transit, `BoardOwnerLifetime` keeps the target's calls
   (`deferred`, `deferredReap`). A target that discards its copy calls `reapBoardOwner`, and `confirm` would then release the
   owners and kill busy jobs. `BoardOwnerTransfer.rollBack(sourceWcId)` drops the deferred calls and keeps every owner.
3. **A source refusal also rolls back.** Today `page-move.ts` calls `transfer.fail()` when `movePageOut` returns null, which
   releases the owners of a page that stays.
4. **The source asks main whether a departing page is still moving.** A source that reloads during `accept` restores from its
   state file while the target has not written yet. Without the question it shows the page, and the target takes it too.
5. **A window with an unsettled departing page is not forgotten** by `windowOnClose`. When a move succeeds after the source
   closed, main removes the entry from that window's file (no renderer writes it then).
6. **A target that cannot write its state file has not accepted.** Accepting an unwritten page would let the source drop the
   only record of it.
7. **Today text can be lost even in a successful move:** text typed after one editor's `saveState()` resolved, while another
   still runs, is cancelled by `handOver()`. The source saves again until nothing is pending, then removes the page without
   an `await` in between.
8. **The departing mark is written while the page is still in the tab strip.** So every failure before the removal leaves the
   page untouched, and no live model ever has to be put back into the strip.

## Goal

A page move between windows either ends with the page in the target or leaves it in the source. At every point, a kill
included, exactly one window owns the page and its drafts.

## Background

- `src/main/page-move.ts`: `beginTransfer` (30 s timer and abort signal in `BoardOwnerTransfer`), `movePageOut`, then
  `createWindow`, then `movePageIn`. Every failure after `movePageOut` calls `transfer.fail()` only, so the page is in
  neither window (PLAT-B2, MAIN-B19).
- `PagesLifecycleModel.movePageOut/movePageIn/duplicatePage` hold the hand-over rules in comments (CORE-8).
- `page.saveState()` **does reject** when a draft cannot be written: `EditorDraftStore.flush()` rethrows, `TextFileIOModel.saveState`
  -> `ContentHostSlot.saveState` -> `PageModel.saveState` (first rejection). `handleMovePageOut` wraps it in `guard`, so the reply
  is null and the page stays. Two writers are outside it: `ScriptPanelModel` (300 ms debounce, never flushed) and nothing tells
  whether `ImageAnnotationStore` has a newer stroke.
- `flush()` loops until the newest text of **that** store is written; it does not cover the time until the page leaves (difference 7).
- State files: the renderer writes `openFiles<N>.json` (`PagesPersistenceModel.writeState`); main reads it (`windowStates.getState`)
  in `windowOnClose`, `getWindowPages` and `WindowNode` (`main-root.ts`), and renames or deletes it (`changeIndex`, `deleteState`).
- `editorCache.protectIds(ids)` blocks `deleteFile`, `deleteFiles`, `deleteDiskFiles`, the draft store's removal, the image
  cache and the board content folder. It matches `{id}`, `{id}_…` and `{id}.…`.

### What `dispose()` deletes, stops or tells main, for a page that lives on elsewhere

| Editor / part | On dispose | With protected ids | Needs |
|---|---|---|---|
| `TextFileModel` (all text hosts, board content, env-vars, links, todo, rest) | watcher, source sync, draft store stopped, cache files deleted | files kept | nothing; remove `handOver`/`handedOver` |
| `ScriptPanelModel` | state subscription dropped | kept | `flush()` before the move |
| `ImageEditor`, `ImageAnnotationStore` | annotation store stopped, blob URL revoked, `{id}.img` removed | `.img` kept | `hasPendingDraft` |
| `VideoEditor`, `VideoStreamSession` | **deletes an unsaved recording** (not a cache file), stream session ended by its own id | **not protected** | skip when `movedOut` |
| `BrowserEditor` | tabs, popups, Tor, proxy claim released; bookmarks flushed; **`downloads.discardUnsaved`**; **`guest.clearCache(partition)`** (removes service workers) | **not protected** | skip both when `movedOut` |
| `BoardEditorModel` | content cache folder removed, `reapBoardOwner`, `unregisterBoardFrame`, pipes and resources | folder kept; main ignores the reap of an owner in transit | await dispose before replying, so these arrive before the target's calls |
| `BoardContentEditorModel`, `BoardInfoEditorModel` | host slot as `TextFileModel` | kept | nothing |
| `LogViewEditor` | pending dialogs answered as cancelled (same as closing) | — | nothing |
| `McpInspectorEditorModel` | disconnects this window's session (the target makes its own) | — | nothing |
| `MnemeConfigEditorModel` | polling stopped, this page's running requests aborted | — | accepted: same as closing the page |
| `LinkEditor`, `EnvVarsEditor` | flush pending serialize (already done by `saveState`) | — | nothing |
| `ArchiveEditor`, `ExplorerEditorModel`, `GitTreeEditorModel`, `MnemeRootEditorModel`, `FileDiffEditor`, `HtmlEditor`, `MarkdownEditor`, `MermaidEditor`, `BoardsPanelEditor`, side panels | local providers, watches, subscriptions | — | nothing |
| `PageModel.dispose` | fires `disposed` (capability intents of this window are cancelled), `editorCache.deleteFiles(editor.id)` | files kept | nothing |
| `PagesModel.detachPage` | page-keyed board pipes and video sessions released in main | — | run it before the reply (as today) |

Window recordings belong to the window, not the page: unaffected.

## Design

Owners: `src/main/page-move.ts` runs the move. New `src/renderer/api/pages/PageTransfer.ts` owns both ends, the departing
registry and Duplicate. New `src/shared/window-state.ts` owns the one reading rule:

> A descriptor with `movingTo` is **departed** when the state file of window `movingTo` lists its id in an entry that is not
> itself marked. A departed entry is not restored, shown or counted. Otherwise it counts as a normal page of its own file. An
> unreadable target file means "not listed". A marked entry never proves ownership: a window index is reused, so after a
> renumbering it can be the source's own entry.

### Data

- `PageDescriptor.movingTo?: number` (additive, `schemaVersion` stays 4). It is in `pages[]`, not in a separate list, so an
  older app restores the page (a duplicate after a kill plus a downgrade, never a loss).
- Window indexes: `changeIndex` renumbers only a sole window, and a departing entry implies the target is listed in
  `openWindows.json` too (`createWindow` saves at once). A later window that reuses an index does not list the same page id,
  so the page is kept.
- `movePageIn` result: `{ accepted: true; ownerIds: string[] } | { accepted: false }`.
- `movePageOut` params gain `targetWindowIndex`.
- New renderer method `movePagePrepare` (result `null`). Rule callers: `isDepartedPage` and `deliver` need an unmarked entry
  (`windowStateOwns`); `keepElsewhere` asks about the source's own file, where a marked entry counts (`windowStateLists`).
- New renderer method `movePageSettle: { pageId; outcome: "moved" | "restore"; page?: PageDescriptor }`.
- New IPC `isPageMoveActive(pageId): boolean`.

### Sequence

Main keeps `activeMoves: Map<pageId, …>`; a page already in it is not moved again (a second drag, a move back before settle).

1. **Target ready.** Find the target or `createWindow`, then the request `movePagePrepare` (answered through
   `runAfterStartup`, 30 s, the wait for the window included). On
   failure close the window if this move created it (normal `window.window.close()` handshake); the source was not asked.
2. `beginTransfer(boardOwnerIds(page), sourceWcId)`; no timer, no signal.
3. **`giveUp(pageId, targetIndex)`** (source, `RENDERER_REQUEST_NO_TIMEOUT`):
   1. refuse (`null`) when the page is missing, `!canBeginDetach`, right pinned;
   2. take the text a view still holds (`contentHost.flushPendingEdits()`), `await page.saveState()`; register `departing` (mark only) and `await persistence.writeState()`; repeat while the page
      has a pending draft (at most 5 rounds, then refuse). A rejection, a `false` write, or a page that is no longer
      `findPage(id)`: unregister and return null / throw. Nothing has changed.
   3. **No `await` from the last pending check to the removal** (the check also takes the text a view still holds first)**:** take `descriptor`, position, grouped partner and "was active";
      store them in the departing entry; `detachPage`, `removePage` as `movePageOut` does today (the last page: `ensureActivePage: false`; else default, then `checkEmptyPage`).
   4. `protectIds(editor ids and host ids)`, set `movedOut` on every editor, start `page.dispose()` (errors are logged) and wait
      for it at most `DISPOSE_WAIT_MS` (5 s): a hanging dispose must not keep the page invisible. The entry keeps the dispose
      promise. Return the descriptor. From step 3 on, nothing may throw out of `giveUp`.
4. **`accept`** (target): `restorePage(page, { purpose: "move" })` (null -> `accepted: false`), insert as today, then
   `await persistence.writeState()`. On `false` or a throw: remove the page again (detach, remove, `movedOut`, protected
   dispose) and return `accepted: false`. A recovery placeholder is `accepted: true, ownerIds: []`.
5. **Outcome** (main). A request error is not an answer: the page moved if the target's state file lists its id, else it failed.
6. **Moved:** `transfer.confirm(targetWc, ownerIds)` (after `ensureHostWired`; with a reloaded target use
   `boardOwnerIds(page)`, with a destroyed one `fail()`), then settle `"moved"`.
   **Failed:** `transfer.rollBack(sourceWc)` when the source contents are alive and not crashed, else `fail()`; then settle
   `"restore"`. The roll-back comes first: calls of the restoring source are ignored while the owner is in transit.
7. **`settle`** (source, idempotent, queued by `runAfterStartup`):
   - `moved`: a shown page with that id (a reloaded source) is disposed protected and removed; delete the entry,
     `writeState`, `releaseIds` (after the dispose ended, not awaited); if a move emptied the window and it now has no page and no departing entry, `api.closeWindow()`.
   - `restore`: page already shown -> nothing. Else build from the descriptor (`restorePage`, `purpose: "move"`; null or a
     throw -> recovery placeholder holding its own cache protection), insert at the old position, regroup, show it when it was
     active, notify `api.failedToMovePage`. **Delete the departing entry only after the insert**; then write and release.
8. **Settle cannot be delivered** (main; one retry after a reload, which `requestRenderer` waits for):
   - moved: `windowStates.removeDeparted(sourceIndex, pageId)`; if the closed window then has nothing worth keeping, delete
     its state and record.
   - failed: if the source file lists the id, do nothing. Otherwise (private browser page, unreadable file) send `movePageIn`
     to another live normal window (`ensureNormalWindow`; never during a quit).
9. Remove the page id from `activeMoves` only after the settle is delivered or handled.

A `movePageOut` request that fails (source reloaded or lost) is followed by `rollBack`/`fail` and settle `"restore"` with no
descriptor: the source uses its departing entry, or its file already holds the page.

### Restore

`PagesPersistenceModel.restoreState` passes `data.pages` to `pageTransfer.resolveDeparting()` before `applyState`: departed ->
drop; else `api.isPageMoveActive(id)` -> hold as a departing entry (protected, not shown); else strip `movingTo` and restore.
The target's file is read with `appFs.dataFileName(name for that index)` + `onDataPath` + `readDataFile` (never
`readOrKeepAside`: another window's file is not moved).

### Last page of a window

The window stays open with no tab until settle (seconds; at most as long as the target takes). A page opened there meanwhile
stays, and the window then does not close. Close button: with another window open (the target exists) the window really
closes; its file keeps the departing entry (difference 5), so a failed move finds it there, at the next open of that window.

### Unchanged behavior

Pages opened by agents (state travels in the descriptor), pinned-left tabs (`pinSide` travels), right-pinned pages and locked
board pages (not movable, popover cannot be affected), session-only pages (not movable), private browser pages (movable, never
written to disk, lost on a kill as today). A grouped or compared page leaves the group as today; a roll-back regroups but does
not re-enter compare mode. A group is not restored after a kill during a move. The target's placement and focus are unchanged.

### Board owners

Remove `BOARD_OWNER_MOVE_TIMEOUT_MS`, `timer`, `controller`, `signal`, `expire`. `cancel()` stays for `releaseAll`. Every path of
the move calls exactly one of `confirm`, `rollBack`, `fail` (put a `finally` with `fail()` as the last guard). Busy boards: the
source's dispose is ignored by main while in transit, and `purpose: "move"` keeps `busy` in both the target and a roll-back.

### Duplicate

`PageTransfer.duplicate`: `saveState()` (a rejection changes nothing), fresh ids, `copyFiles`, `restorePage`. If a copy or the
build throws, or `restorePage` returns null: `editorCache.deleteFiles` for every new id, then rethrow (the menu's `guard`
reports it). A recovery placeholder keeps its copies.

## Failure table

"S" = source window, "T" = target. Every row has one owner.

| Step | What fails | Owner | On disk | The user sees |
|---|---|---|---|---|
| 1 | T never ready, closes, crashes, 30 s pass | S | unchanged | no new window; page stays |
| 2 | page already moving, or owners in transit | S | unchanged | nothing |
| 3.1 | source refuses | S | unchanged | page stays; created window closes |
| 3.2 | draft write fails | S | old draft, unmarked or marked entry dropped | draft error toast; page stays |
| 3.2 | state write fails | S | old state file | "Failed to move page"; page stays |
| 3.2 | S closed, crashed, reloaded | S | S file lists page (maybe marked, T does not list it) | page is in S (at reopen) |
| 3.2 | quit | S | same | page in S at next start |
| 3.3–3.4 | an editor dispose throws | T (move continues) | drafts protected | nothing |
| 3.4 | S lost or reloaded before the reply | S | marked entry | page in S (restored by settle or at reopen) |
| 3.4 | quit | S | marked entry | page in S at next start |
| before 4 | T closed or crashed | S | marked entry | page returns, toast |
| 4 | restore throws in T | T (placeholder with Retry) | T lists it | placeholder in T |
| 4 | descriptor invalid, or T cannot write | S | S marked, T does not list | page returns, toast |
| 4 | T closed/crashed before its write | S | T does not list | page returns |
| 4 | T crashed/reloaded after its write | T | T lists it | page in T |
| after 4 | T closed with an unmodified, unpinned page (its file deleted before main checks) | S | S marked | page returns in S |
| after 4 | T closed with a modified page | T (its window keeps the file) | T lists it | page in T at reopen |
| 4 | S closed, T succeeds | T | main removes the S entry | page in T |
| 4 | S closed, T fails | S | S file lists it | page at reopen of S |
| 4 | S reloaded, T succeeds / fails | T / S | marked entry held, not shown | page appears once, in T / S |
| 4 | quit | T if T lists it, else S | as stated | one copy at next start |
| 6–7 | S closed or crashed before settle | as decided | `removeDeparted`, or entry is departed by the rule | page once |
| 7 | roll-back restore throws | S (placeholder; else the entry stays) | S lists it | placeholder with Retry |
| 7 | roll-back, private page, S gone | another normal window | nothing (private) | page there |
| 7 | the same during a quit | none needed: private pages do not survive a quit | — | — |
| kill | before the mark write | S | S lists it unmarked | page in S |
| kill | after the mark, before T's write | S | S marked, T not | page in S |
| kill | after T's write, before S's settle write | T | both list it | page in T only |
| kill | after settle | T | T only | page in T |
| Duplicate | copy or build fails | original only | copies removed | error toast |

Residual: if T's state file is unreadable at step 5 or at restore, the page is kept in S as well as possibly in T (a
duplicate is chosen over a loss).

## Implementation plan

- [x] `src/shared/window-state.ts` (new): `windowStateLists(state, pageId)`, `isDepartedPage(descriptor, targetState)`.
- [x] `src/shared/persistence.ts`: `PageDescriptor.movingTo?: number` with a one-line comment.
- [x] `src/main/window-states.ts`: `readPages(index, options)` (entries not departed), `removeDeparted(index, pageId)`
      (`writeFileAtomicSync`; never throws).
- [x] `src/main/open-windows.ts`: `windowOnClose` and `getWindowPages` use `readPages`; `windowOnClose` also keeps a window with a
      remaining `movingTo` entry:

```ts
// before
removeWindow = … && !state.value.pages.some((p) => p.modified || p.pinSide === "left" || p.pinSide === "right" || p.pinned));
// after
&& !pages.some((p) => p.movingTo !== undefined || p.modified || p.pinSide === "left" || p.pinSide === "right" || p.pinned));
```
      Add `forgetClosedWindow(index)` for step 8 (same three lines as the `removeWindow` branch; use it there too).
- [x] `src/main/mcp/ai-vision/main-root.ts`: `WindowNode.pages`/`pageCount` use `readPages`.
- [x] `src/main/board-host/BoardOwnerLifetime.ts`: remove the deadline; add

```ts
public rollBack(sourceWcId: number): void   // transfer: finish once
// lifetime: for each owner of this transfer: transfer = undefined, hostWcId = sourceWcId, deferred = [], deferredReap = false
```
- [x] `src/main/page-move.ts`: rewrite to the sequence above (small functions `prepareTarget`, `settleSource`); export
      `isPageMoveActive(pageId)`.
- [x] `src/ipc/renderer-rpc.ts`: new params, result and `movePageSettle`. `src/ipc/contracts/window.ts`,
      `src/ipc/main/window-handlers.ts`, `src/ipc/renderer/api.ts`: `isPageMoveActive`.
- [x] `src/renderer/api/pages/PageTransfer.ts` (new): `giveUp`, `accept`, `settle`, `resolveDeparting`, `departing` (read by
      `writeState`), `duplicate`, and one private `discard(page)` (protect, `movedOut`, detach, remove, dispose) used by
      `giveUp`, a refused `accept` and `settle("moved")`.
- [x] `PagesModel.ts`: `readonly pageTransfer`. `PagesLifecycleModel.ts`: delete `movePageIn`, `movePageOut`, `duplicatePage`
      bodies; keep one-line delegates only where callers need them (`PageTabView`, scripting facades: grep each name).
- [x] `PagesPersistenceModel.ts`: `writeState` returns `Promise<boolean>` (false when not restored or the unread session could
      not be kept; true for an ephemeral window). Departing entries are written with `movingTo` at their positions, filtered by
      `isPersistedPage`; a departing page still in the strip only gets the mark. Departing ids are not in `activePageId` or
      `groupings`. `restoreState` calls `resolveDeparting`.

```ts
// before
const pageDescriptors = pages.map((p) => p.getDescriptor()).filter(isPersistedPage);
// after
const pageDescriptors = this.model.pageTransfer.withDeparting(pages.map((p) => p.getDescriptor())).filter(isPersistedPage);
```
- [x] `RendererEventsService.ts`: register `movePageSettle`; `movePageOut` passes no signal; accept is not wrapped so a failure
      still returns `{ accepted: false }`.
- [x] `editors/base/EditorModel.ts`: replace `releaseMovedOut()` with

```ts
/** The page lives on in another window: `dispose()` must not delete or end what that window uses. */
movedOut = false;
/** True while a change of this editor is not on disk yet. */
get hasPendingDraft(): boolean { return this.contentHost?.drafts.pending ?? false; }
```
- [x] `ImageAnnotationStore.ts`: `get pending()`; `ImageEditor.ts`: override `hasPendingDraft`.
- [x] `editors/base/script-panel/ScriptPanel.ts`: `flush()` writes when changed since the last write;
      `TextFileIOModel.saveState` awaits it after `drafts.flush()`.
- [x] `TextFileModel.ts`: remove `handOver`, `handedOver`; `dispose()` always calls `editorCache.deleteFiles` (protection decides).
- [x] `VideoEditor.ts`: `const unsavedRecording = !this.movedOut && this.isTemporaryRecording ? this.filePath : undefined;`
- [x] `BrowserEditor.ts`: delete the private `movedOut` and `releaseMovedOut`; gate `downloads.discardUnsaved` and `clearCache` on
      `this.movedOut`.
- [x] Docs: `doc/architecture/pages-architecture.md` (transfer sections), `browser-editor.md` (disposal lifecycle),
      `capabilities.md` (board owner hand-off), `key-files.md`, `folder-structure.md`.
- [x] `npm run typecheck`, `npm run lint`.

## Tests

New `integration-test/tests/shell/tabs/page-transfer.test.mjs`. Main-process scripts run through
`ctx.app.main.script.execute` (see `pressNativeShortcut` in `helpers/shell-helpers.mjs`); the data folder is
`(await ctx.app.main.runtime.paths).userData + "/data"`. Restart cases use `{ requires: ["launch"] }`.

1. **A target window closed before it is ready keeps the page and its unsaved text.** A modified page with typed text. A main
   script records the existing window ids, then `openWindows.subscribeWindowCreated` closes the first new one with
   `setImmediate(() => openWindows.findByWindow(w)?.close())` and stops listening. The test clicks
   `page-tab-open-in-new-window`, waits for the script's "closed" flag, checks tab, position, content and `modified`, restarts and
   checks again. Today: the page is gone.
2. **A target that cannot keep the page gives it back.** `windows.createTestWindow()`, then the test puts a directory in place of
   that window's `openFiles<N>.json`. Drag and drop as in `window-move.test.mjs`. Expect the page back in the source at its
   position with the typed text, and absent from the target. Remove the directory in `finally`. Today: the page moves although
   nothing can record it.
3. **A moved page whose file is deleted keeps the new window's text** (CORE-B17 guard). Move an unmodified file page to a test
   window, edit it there, delete the file, wait until the target marks it, then check that `{id}_draft.txt` holds the new text.
   Move it back, close with Don't Save and check the draft is gone (protection ended). The overwrite part passes today
   (`handOver`); it guards the replacement of `handOver` by the protected dispose.
4. **After a kill, a page listed in both files opens once.** Open two modified untitled pages, read their descriptors from
   `openFiles0.json`, and in `ctx.restartApp(callback)` write: `openWindows.json` with windows 0 and 1; `openFiles0.json` with
   both pages marked `movingTo: 1`; `openFiles1.json` with the first. Expect window 0 to show only the second, with its text;
   `windows[1].open()` shows the first. A second `restartApp` restores the original files. Today: window 0 shows both.

`window-move.test.mjs` stays unchanged and covers the successful move; run it by file as well, since this task replaces the
code it drives. Loss of a window exactly during `accept` has no deterministic hook; it shares the outcome code of tests 1 and 2.

Manual smoke (implementer, own pages): move the only tab of a window to a new window; move a busy board; move a playing video.

## Failure table walk

Every row was checked against the code. M = `page-move.ts`, R = `PageTransfer.ts`. Rows naming a test are exercised by it; the
others rest on reading the code.

| Row (step, fault) | Holds | Made true by |
|---|---|---|
| 1, T never ready / closes / still restoring after 30 s | yes (test 1) | M `prepareTarget` (`movePagePrepare`) + `closeCreated`, before `movePageOut` |
| 2, page already moving / owners in transit | yes | M `movePageToWindow` (`activeMoves`), `runMove` (`beginTransfer` null; a window made for it is closed) |
| 3.1, source refuses | yes | R `giveUp` returns null; M `runMove` `rollBack`, `closeCreated` |
| 3.2, draft write fails | yes | R `giveUp` catch -> `unmark`; `handleMovePageOut` toast |
| 3.2, state write fails | yes | R `giveUp` throws on a rejected or false `writeState`; `unmark` |
| 3.2, S closed / crashed / reloaded | yes | M `rollBack` / `fail`, `settleSource`; R `resolveDeparting`, `settle` |
| 3.2, quit | yes | `shared/window-state.ts` rule at the next start |
| 3.3-3.4, an editor dispose throws | yes | R `discard` (`page.dispose().catch`), ids protected first |
| 3.4, S lost or reloaded before the reply | yes, private pages excepted | R `resolveDeparting` holds the file entry, `settle` rebuilds it. A private page is in no file and is lost with the document, as on any reload |
| 3.4, quit | yes | rule at the next start |
| before 4, T closed or crashed | yes (lost-target test) | M `deliver` (file does not own) -> `settle "restore"` |
| 4, restore throws in T | yes | `restorePage` placeholder; R `accept` answers `ownerIds: []` |
| 4, descriptor invalid / T cannot write | yes (test 2) | R `accept` -> `withdraw`; `settle "restore"` |
| 4, T closed / crashed before its write | yes (lost-target test) | M `deliver` reads T's file |
| 4, T crashed / reloaded after its write | yes | M `deliver` reads T's file |
| after 4, T closed with unmodified page | yes | M `deliver` (`lost` and file not listing) |
| after 4, T closed with modified page | yes | M `deliver` (file lists), `transfer.fail` |
| 4, S closed, T succeeds | yes | M `settleSource` -> `removeDeparted`, `forgetClosedWindow`; `open-windows.hasNothingToKeep` keeps the record until then |
| 4, S closed, T fails | yes | M `keepElsewhere` returns when the file lists the page |
| 4, S reloaded | yes (reloaded-source test) | R `resolveDeparting` (held), `settle` |
| 4, quit | yes | rule at the next start |
| 6-7, S closed or crashed before settle | yes | M `settleSource` |
| 7, roll-back restore throws | yes | R `takeBack` -> `createRecoveryPage`; the entry is deleted only after the insert |
| 7, roll-back, private page, S gone | yes | M `keepElsewhere` |
| 7, same during a quit | yes | M `keepElsewhere` returns when quitting |
| kill, before the mark write | yes | unmarked entry |
| kill, after the mark, before T's write | yes (test 4) | `resolveDeparting` strips `movingTo` |
| kill, after T's write | yes (test 4) | departed entry dropped |
| kill, after settle | yes | only T lists it |
| Duplicate, copy or build fails | yes | R `duplicate` (`allSettled`, `deleteFiles` for every new id) |

`writeState` with an empty departing registry writes the same bytes as before (`withDeparting` returns the same array, and no
descriptor has `movingTo`); `restoreState` of a file without `movingTo` gets the same list back from `resolveDeparting`.

## Differences found while implementing

- `resolveDeparting` asks `isPageMoveActive` before reading the target's file, and reads it only when the move is over: the other order
  let a move that ended between the two restore a page that had moved.
- `hasPendingDraft` also counts a script panel change that is not written; the panel's `skipSave` became a `restoring` guard.
- `accept` refuses a page whose id this window already shows.
- A rolled-back page that was not the active one does not take over the active tab.
- The drag helpers of `window-move.test.mjs` moved to `helpers/tab-drag.mjs`, shared with the new test.

## Test results

Before the change (`--area shell/tabs --test "page transfer"`): test 1 failed (the page was gone), test 2 failed (no message; the page
moved), test 3 passed (guard, as planned), test 4 failed (window 0 showed the departed page).

After: all four pass. Added afterwards, run only after the change (they hold the target's restore on an HTTP page whose
server delays the response): "a target window lost while it takes the page gives it back" and "a source window reloaded
while the target takes the page ends with one owner". All six pass. `a tab dropped on a window ...` (`window-move.test.mjs`) passes. `typecheck` and `lint` pass.

Smoke in the isolated test instance (temporary script, removed):

- Only tab of a window dragged out to a new window: during the move the source window shows its header with no tab and an empty page
  area, no renderer errors; it closes after the move and the new window has the page.
- Busy board: the job keeps its process across the move and ends when the page closes in the target.
- Playing unsaved recording: plays in the target, the file stays, moves back, and is deleted when the page then closes.
- Incognito browser page: moves and comes back; neither window's file lists it.

Not exercised by a test or smoke: a crash of a window in the middle of a move, a source window closed in the middle of a move, a
failed state write in the source, a failed Duplicate.

## Concerns

All resolved.

- **Hanging dispose:** the move goes on after 5 s. The protection of the ids is released only when both the settle and the dispose are
  done, so a late dispose never deletes a file of the page's new owner, in either window.
- **A window with no tab** during a move: today the state exists only for an instant. Check that the page area and the header
  render with zero pages for several seconds; no placeholder page is added (it could collect user text and then be closed).
- **Board ids opened between drag start and drop** are not in the transfer (ids come from the drag's descriptor). A drag is in
  progress then, so it is not reachable by a user; unchanged.
- **`dispose` of a moved page is new for most editors.** The table above is the check; a new editor that deletes something
  outside the cache folder must respect `movedOut`.
- **Board page state and script panel writes** still queued in the source are flushed (`saveState`, awaited dispose) or are
  writes, never deletions.
- **US-2496 API:** `waitUntilReady` is assumed to reject for a closed or gone window and to wait across a reload. Use the quit
  state of `AppLifecycle` (US-2495) for "never create a window during a quit".

## Acceptance criteria

- No failure of the target (never ready, closed, crashed, cannot write) loses a page or its unsaved text.
- A successful move leaves no live page, editor or watcher in the source, and the target's cache files are intact.
- After a kill at any point, the page appears in exactly one window.
- A roll-back keeps busy board jobs; no timer remains in `BoardOwnerTransfer`.
- A page moved away and back is deleted normally when closed.
- A failed Duplicate leaves no cache files.
- `typecheck`, `lint` and the new tests pass.

## Files changed

| File | Change |
|---|---|
| `src/shared/window-state.ts` | new: departed rule |
| `src/shared/persistence.ts` | `movingTo` |
| `src/main/page-move.ts` | the sequence |
| `src/main/board-host/BoardOwnerLifetime.ts` | no deadline, `rollBack` |
| `src/main/window-states.ts`, `open-windows.ts`, `mcp/ai-vision/main-root.ts` | departed entries |
| `src/ipc/renderer-rpc.ts`, `contracts/window.ts`, `main/window-handlers.ts`, `renderer/api.ts` | protocol |
| `src/renderer/api/pages/PageTransfer.ts` | new owner |
| `src/renderer/api/pages/PagesLifecycleModel.ts`, `PagesModel.ts`, `PagesPersistenceModel.ts` | use it |
| `src/renderer/api/internal/RendererEventsService.ts` | settle |
| `src/renderer/editors/base/EditorModel.ts`, `base/script-panel/ScriptPanel.ts` | `movedOut`, `hasPendingDraft`, flush |
| `src/renderer/editors/content-host/TextFileModel.ts`, `TextFileIOModel.ts` | no `handOver`; script flush |
| `src/renderer/editors/image/ImageEditor.ts`, `ImageAnnotationStore.ts` | pending |
| `src/renderer/editors/video/VideoEditor.ts`, `browser/BrowserEditor.ts` | `movedOut` |
| `integration-test/tests/shell/tabs/page-transfer.test.mjs` | new tests |
| `integration-test/tests/helpers/tab-drag.mjs`, `shell/tabs/window-move.test.mjs` | shared drag helpers |
| `doc/architecture/*` | as listed |

## Files that need no change

`src/main/drag-model.ts`, `renderer-rpc.ts`, `board-bridge.ts` (`ensureHostWired` stays as is), `PageModel.ts`,
`PageRecovery.ts`, `page-tab-state.ts`, `page-session-privacy.ts`, `editor-cache.ts`, `editor-draft-store.ts`,
`ui/tabs/PageTabView.ts`, `page-tab-transfer.ts`, the other editors in the table. No new i18n messages.
