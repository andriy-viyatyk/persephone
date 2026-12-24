# US-2567: A failed load is a state of the document

**Epic:** [EPIC-275](../../epics/EPIC-275.md) · **Findings:** CORE2-3, CORE2-B4
([review](../../reviews/code-review-2026-12-24/04-renderer-core.md)) · **Status:** Done
**Order:** after US-2565 (they share `SourceSync.ts`), before US-2569.

## Differences from the epic design (review these first)

1. **Only text documents.** `loadError` belongs to `SourceSync`, so it covers Monaco, every content-host editor and content-host
   boards. Image, PDF, video and archive pages have no `SourceSync` and keep their own error handling (an image shows a toast).
   The epic goal says "in every editor"; this plan reads it as "every editor of a document".
2. **`contentHostError` of a board stays**, for errors that are not load errors (it is part of the script facade). It no longer
   reads `providerError`; the load state is `loadError` only.
3. **Nothing retries by itself when a lock is released or a drive comes back.** No file event exists for either. Retry and
   opening the file again do it. A watcher event, a provider that becomes available and a Mneme connection also reload.

## Goal

A text document whose source was never read shows the reason and Retry instead of its editor. It is never shown, read by a
script, saved or drafted as an empty text.

## Background (verified in the source)

- `SourceSync.load` (`editors/content-host/SourceSync.ts`) sets the private `readFailed` and rethrows. `TextFileIOModel.readSource`
  catches everything, so `restore()` resolves with `content === ""`. `reportProviderError` reports only missing board providers,
  and `PageRestore` never sees a failure.
- `FileProvider.stat` turns every error into `{ exists: false }`. `SourceSync.probe` turns a throwing `stat` into
  `{ exists: true }`.
- `openFile` returns an existing page without looking at its document. A watch on a missing file in a missing folder is refused by
  main (`path-watch-service.ts`, `createSubscription`), and the `ended` batch before the first batch is ignored.
- `ContentHostSlot.restore` runs `adoptHost`, then `onAttached` (the editor's load hook). The open-file path
  (`wrapContentHost`) calls `adoptHost` *before* the load, so content subscribers already handle "text arrives later". The hook
  must not run on the empty text: `GridEditor.reparseRows("")` creates a blank column `a` which a later parse keeps, and the CSV
  delimiter is detected only in `onHostAttached`.
- `MnemeProvider.readBinary` and `stat` throw `Error("Mneme is not connected")`. Today the page is empty; on connect
  `mnemeConnection.refreshAllWatchers` fires `change` and `handleSourceChanged` reads it.

## Owners

| Rule | Owner |
|---|---|
| "This document was never read" | `SourceSync.loadError` |
| "This file is missing" or "it cannot be judged" | `FileProvider.stat` |
| Error text for the user and the "waiting" kind | new `content/source-errors.ts` |
| Loading / waiting / error / ready of a page | new `api/pages/page-load-state.ts` |
| Running the editor's load hook only on loaded text | `ContentHostSlot` |

## Implementation plan

### 1. `content/source-errors.ts` (new)

No UI imports.

```ts
/** The source cannot be reached yet and will be read later without the user. */
export class SourceWaitingError extends Error {}
/** The drive or share of a file is not there. */
export class SourceUnavailableError extends Error {}

export interface LoadError {
    readonly kind: "waiting" | "error";
    readonly message: string;   // translated, may hold two lines: reason, raw text
    readonly retrying: boolean;
}
export function toLoadError(error: unknown): LoadError;
```

`toLoadError`: `SourceWaitingError` → `waiting`, `editors.loadErrorMneme`. Else `error`, with a reason chosen by class or `code`:
`EBUSY` → `loadErrorBusy`; `EACCES`, `EPERM` → `loadErrorNoAccess`; `SourceUnavailableError` → `loadErrorDriveAway`;
`ERR_FS_FILE_TOO_LARGE`, `ERR_STRING_TOO_LONG`, message `Invalid string length` → `loadErrorTooLarge`. A mapped reason is
followed by `\n` and `errMessage(error)` (not for drive away). Any other error: `errMessage(error)` alone (HTTP status, missing
archive entry, missing provider).

### 2. Missing or cannot be judged

`core/utils/file-path.ts`: add `fpRoot(p)` (`path.parse(p).root`).

`content/providers/FileProvider.ts`:

```ts
// before
} catch {
    return { exists: false };
}
// after
} catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
    const root = fpRoot(this.filePath);
    if (root) {
        try { await nodefs.promises.stat(root); }
        catch { throw new SourceUnavailableError(`The drive or share ${root} is not available`); }
    }
    return { exists: false };
}
```

A file whose parent folder is gone, on a present drive, is still missing.

`content/providers/MnemeProvider.ts`: `requireClient` throws `new SourceWaitingError("Mneme is not connected")`.

Callers of `stat` and what a throw does (no change needed unless stated):

| Caller | Effect of a throw |
|---|---|
| `SourceSync.probe` | changed, see step 3 |
| `TextFileIOModel.markIfSourceDeleted` | caught: not deleted. Correct |
| `TextFileIOModel.readSource` catch block | removed, `SourceSync` decides |
| `ContentPipe.stat` (pass-through) | goes to its callers below |
| `pipe-resource-server.resolveTotalSize` | request fails, as it did with "no usable size" |
| `BoardContentResources` | pipe disposed, the board gets the real reason |
| `VideoStreamSession` | existing catch, resource invalidated (not reached for `local-file`) |
| `copy-pipe-content` | transfer fails with the real reason |
| `ContentPipe._writeBinary` `readProviderOriginal` | caught: empty original, the same result as `exists: false` today |
| `MissingProvider.stat` (`registry.ts`) | passes on; "cannot be judged" |
| Scripts (`io` providers) | may now throw for locked or denied files: update the `stat` comment in `api/types/io.provider.d.ts` |

`src/main`, `src/ipc` and `src/shared` do not use `FileProvider`. `GuideProvider`, `ProxyProvider` and `HttpProvider` (no `stat`)
stay as they are. `PageCollectionWrapper.openFolder` and `tree-provider-path.ts` call tree providers, not this one.

### 3. `SourceSync.ts`

- `readonly loadError = new TOneState<LoadError | undefined>(undefined)`.
- Remove `readFailed`, `get unread` and `get providerError`. `lastProviderError` stays private, only to show one toast once on a
  *later* read.
- `probe`: the catch returns `{ exists: true, unknown: true }`.
- `handleSourceChanged`: after the probe, `if (source.unknown) { this.changeSeen = true; return; }`. So a drive that goes away
  never marks an open document deleted or modified, and never clears `deleted`. Start with `if (this.loadError.get()) return;`.
  Drop `!this.readFailed &&` from the `provesSame` line.
- **Unknown stamp after a good read or write** (`load`, `write`, `apply`): `accept` sets `changeSeen = source.unknown === true`
  instead of `false`. The next save then reads the file and compares it with the baseline: the same text saves with no question,
  other text asks. Without this a missing stamp makes `stampSuspect` answer "no" and a later external change could be
  overwritten. No false conflict can come from it.
- `noteFailedWrite` needs no change: an unknown probe has no stamp, `provesSame` is false, so the document is marked modified,
  drops its baseline and is drafted. That is right when the file cannot be judged after a failed write, and the same as today
  for `exists: false`.
- Save while the drive is away needs no change: the unknown probe has no stamp, `compare` reads, fails and returns
  `unreadable`.
- `load`, catch of `read()` (not disposed):

```ts
// before
this.readFailed = true;
this.lastProviderError = reportProviderError(error, this.lastProviderError);
// after (no toast: the page shows the reason)
this.changeSeen = true;
if (!source.exists) {                      // missing: "deleted", as today
    this.loadError.set(undefined);
    this.model.state.update((s) => { s.deleted = true; });
} else if (this.isCurrent(before)) {       // a script wrote during the read: the page has its own text
    this.loadError.set(toLoadError(error));
}
```

- Clear `loadError` in `accept`, in the `keepContent` branch of `load`, and in `noteDraftRestored`. Every successful read goes
  through one of them. In `compare`, delete the `readFailed` lines.
- `onSourceChanged`: when `loadError` is set, call `void this.model.io.retryLoad()` first (it only reads), then queue
  `handleSourceChanged` as now (it runs after the load and catches a change made during it). A watcher event or "available"
  never calls `setupWatch`: see the comment in `TextFileIOModel.setupWatch`.
- `save`: no change; `saveFile` refuses before it (step 6).

### 4. `TextFileIOModel.ts` and `TextFileModel.ts`

- Remove `get providerError`.
- `readSource` catch: keep the abort return. Replace the `stat` block with: set `s.title` from the file name when it is empty or
  `untitled`, and `s.temp = false`. Do not touch content, language or encoding.
- Retry, deduplicated, with no second load path, so title, language, encoding, `encrypted` and `temp` are set exactly as on a
  normal open:

```ts
private retrying: Promise<void> | undefined;
/** Read again. Safe inside a watch callback: it does not touch the subscription. */
retryLoad = (): Promise<void> => this.retrying ??= this.runRetry().finally(() => { this.retrying = undefined; });
/** Retry asked for by the user: the watch may have been refused, so it is set up again. */
retryByUser = (): Promise<void> => { this.setupWatch(); return this.retryLoad(); };
// runRetry: return when disposed, no pipe or no loadError. Set loadError.retrying = true (same kind and message).
// await this.readSource(pipe, this.model.state.get().filePath);

/** Opened again by the user: try a failed or missing source once more. */
loadAgain = (): Promise<void> => { /* loadError → retryByUser(); else deleted → setupWatch(), source.onSourceChanged() */ };
```

  `readSource` must call `source.load` before its first `await` (it does), so the queued change event runs after it.
- `TextFileModel`: add `get loadError(): LoadError | undefined` and `assertLoaded()`, which throws
  `Error(`"${title}" could not be loaded: ${message}`)`. `changeContent` calls `assertLoaded()` first. It is the one entry for
  content written by editors, scripts and boards, and no editor view is mounted on a failed document.
- A draft cannot exist with `loadError` (content never changes), and `confirmRelease` asks nothing (`modified` is false). The
  session keeps the tab with its pipe descriptor; after a restart it loads or fails again. No change in `getDescriptor`.

### 5. `editors/base/content-host-slot.ts`

Replace the three `this.options.onAttached?.(host)` calls (`transferFrom`, `restore`, `bootstrap`) with `this.attach(host)`:

```ts
/** The load hook runs on read text only: now, or when the failed load succeeds. */
private attach(host: TextFileModel): void {
    if (!host.loadError) { this.options.onAttached?.(host); return; }
    const off = host.source.loadError.subscribe(() => {
        if (host.loadError) return;
        off();
        this.options.onAttached?.(host);
    });
    this.registerSubscription(off);
}
```

The order is then the same as a normal open: content subscribers, then the hook. No editor changes. A file that turns out to be
missing on retry runs the hook on `""`, as opening a missing file does today.

### 6. Refusals

- `TextFileIOModel.saveFile`, after the `disposed` check and before Save / Save As are chosen:
  `ask` → `ui.notify(editors.notSavedUnread, "warning")`, return false; `notify` → `source.notifyNotSaved(...)`, return false;
  `throw` → `throw saveRefused(model, { kind: "unreadable", reason: loadError.message })`. This covers Save As and Ctrl+S.
- `save-errors.ts`: no change (`source-unreadable` exists).
- `TextFileEncryptionModel.change`: when `loadError`, notify `notSavedUnread` and return false. `showEncryptionDialog`: the same,
  without opening the dialog.
- `editors/shared/editor-menu-items.ts` `textFileMenuItems`: `disabled` when `host.loadError` for `save`, `save-as`, `encrypt`,
  `decrypt`, `make-unencrypted`.
- **Rename stays allowed.** It moves the file, not the text; its own errors are reported.
- `scripting/api-wrapper/PageWrapper.ts` (the one place for scripts and agents):
  - `contentOf` calls `editor.contentHost?.assertLoaded()` (covers `content` and `runScript`). The setter is covered by
    `changeContent`, `save()` by `saveFile`.
  - `get editor` calls `assertLoaded()` before it creates a facade, so facade members give the reason.
  - `aiSummary` uses `this.currentEditorId()` instead of `this.editor.id`; `aiChildren` adds no `.editor` child for a failed
    document. Listing pages never throws.
  - Add `get loadError(): string | undefined` from `pageLoadState` (also reports a failed `page.restore`, which agents do not see
    today), a `PAGE_MEMBERS` row, and `summary.loadError`.
  - `api/types/page.d.ts`: `readonly loadError?: string`.

### 7. `api/pages/page-load-state.ts` (new)

```ts
export type PageLoadState =
    | { status: "ready" }
    | { status: "loading" }
    | { status: "waiting" | "error"; message: string };

export function pageLoadState(page: PageModel): PageLoadState;
/** Fires on restore, main editor and document load changes; rebinds when the main editor's host changes. */
export function subscribePageLoadState(page: PageModel, changed: () => void): () => void;
export function retryPageLoad(page: PageModel): void;
```

`pageLoadState`: `page.restore.state` `loading` or `error` wins. Else `page.mainEditor?.contentHost?.loadError`: `retrying` →
`loading`, else its kind and message. Else `ready`. `subscribePageLoadState` subscribes `page.restore.state`, `page.state` and
the current host's `source.loadError`. `retryPageLoad`: restore error → `page.restore.retry?.()`, else
`host.io.retryByUser()`.

Keyboard, grouping and Back/Forward buttons (`KeyboardService`, `PagesLayoutModel`, `PageHistoryControls`) keep reading
`page.restore`: Back must work on a failed document.

### 8. View

`ui/app/PageContentView.ts`:
- Replace the `restoreSubscription` on `page.restore.state` with `subscribePageLoadState`.
- `restore.status !== "ready"`: as today (no sidebar).
- Compare mode: if `pageLoadState` of the left or right page is not `ready`, clear compare and show the shell of that page
  (left first) inside the left page. Also subscribe the right page's load state while compare is shown.
- Else, document not ready: `clearCompare()`, **`syncSecondary(page)`** (the Explorer stays), then the shell instead of
  `syncContent`.
- `syncLoadingShell(page)`: `onClose` closes that page, `onRetry` calls `retryPageLoad(page)`.

`components/pipe-status/PageLoadingShellView.ts`: read `pageLoadState` / `subscribePageLoadState` instead of
`page.restore.state`. `data-state` = `loading | waiting | error`; Retry visible for `waiting` and `error`; `aria-busy` only for
`loading`. CSS: `white-space: pre-line` on the message.

### 9. Opening again and navigation

- `PagesLifecycleModel.openFile`, existing page with `restore.status === "ready"`:
  `void existingPage.mainEditor?.contentHost?.io.loadAgain();`.
- `PagesLifecycleModel.openDiff`: the same for each side that already existed. A new side with a load error still groups and
  enters compare.
- `PageNavigator.runNavigation`, reuse branch: `void existing.contentHost?.io.loadAgain();`.
- New `content/source-presence.ts`:

```ts
/** Missing for sure. A path that cannot be judged is not missing. */
export async function isSourceMissing(path: string, pipe?: IContentPipe): Promise<boolean>;
// virtual path → false. appFs.exists(path) true → false. Else: false when (pipe?.provider ?? new FileProvider(path)).stat()
// rejects, or when appFs.exists itself rejects (locked archive); otherwise true.
```

  Use it in `PageNavigator.buildEditor` (instead of `found`) and in `PageHistory.replay` (so a drive that is away does not drop
  the history entry). A navigation to an unreadable file then builds the normal editor and shows the shell.
- No change: restored tabs, move to another window and Duplicate (all restore the editor, which loads or fails again);
  `retryOpen` (used only for a failed `page.restore`).

### 10. Hosts without a page, and boards

- `api/board-vars/BoardEnvStore.ts` `loadModel`: `model.source.unread` → `model.loadError`; put `loadError.message` in the result
  message. Fix the comment.
- `editors/browser/BrowserBookmarks.ts` `init`, after `restore()`: when `textFileHost.loadError`, notify
  `editors.bookmarksUnreadable` unless `silent`, and return false. `BrowserBookmarksModel` already disposes on false, so no empty
  collection exists that could be saved.
- `editors/board/BoardContentEditorModel.ts`: delete the `providerError` line in `onHostStateChanged` and the
  `state.contentHostError = ...providerError` update after `contentHostSlot.restore`. A failed board document never mounts.

### 11. Messages

`src/shared/i18n/en/editors.ts`, each with a note (reuse `menus.retry`, `menus.unableToLoadContentPeriod`, `common.loading`):

| Key | English |
|---|---|
| `loadErrorBusy` | The file is in use by another program. |
| `loadErrorNoAccess` | You do not have permission to read the file. |
| `loadErrorDriveAway` | The drive or network share is not available. |
| `loadErrorTooLarge` | The file is too large to open as text. |
| `loadErrorMneme` | Waiting for Mneme to connect. |
| `notSavedUnread` | "{title}" was not saved: its content has not been loaded. |
| `bookmarksUnreadable` | The bookmarks file could not be read: {error} |

Language packs are updated at epic completion.

## Cases

| Case | Result |
|---|---|
| Missing file (command line, `pages.openFile`, launch operand, link) | "deleted" empty page, as today |
| New file in a tree, library script, new board-variables or bookmarks file | created on disk before opening; unchanged |
| Configured bookmarks or variables file does not exist | the existing `exists` check, unchanged |
| Locked, no permission, too large | shell with reason and Retry |
| Encrypted file | read fails like any file; after a successful Retry it is locked, as on a normal open |
| Missing entry in an existing archive | with US-2565's `stat`: "deleted". Without it: shell with "not found" |
| Corrupt or locked archive | shell |
| HTTP offline or 404 | shell with Retry (today: empty page) |
| Cancelled load (page closed) | no `loadError` |
| Board provider not registered or unavailable | shell, no toast; reloads when the provider becomes available |
| Mneme not connected | shell in `waiting`; loads on connect. Also when Mneme is turned off |
| Draft restored | no `loadError`; the draft is shown as now |

Reveal hints (line, anchor) of the first open are not applied again after Retry.

## Seams with other tasks

- **US-2565:** `ArchiveEntryProvider.stat` must answer `exists: false` only for an absent archive (by the `FileProvider` rule) or
  an entry that is not listed, and must throw when the archive cannot be read. Its optional `stamp` in `probe` goes together
  with the `unknown` flag added here. If it lands first, `isSourceMissing` needs nothing for archives.
- **US-2569:** changes `SourceSync.readSource` and the draft timer; this task changes neither. The strict UTF-8 check must not
  swallow a string-size error into a legacy decode.

## Tests

New file `integration-test/tests/core/documents/failed-load.test.mjs`, using `lock-file.mjs`, `deny-access.mjs` and
`core/documents/helpers.mjs`. Locks and ACLs: `requires: ["windows"]`. Always release in `finally`.
"Shell" is `[data-name="page-loading-shell"][data-state="error"]` of the active page.

| Test name | Steps | Fails today because |
|---|---|---|
| a locked file shows the reason and Retry, is not saved, and loads on Retry | lock `None`; open; expect shell text "in use"; `page.save()` rejects; file bytes unchanged; unlock; click Retry; editor shows the text; edit, save, read disk | no shell, empty page |
| a CSV without read permission shows the shell in the grid editor and loads after Retry | `denyAccess(file, "(RD)")`; open `.grid.csv`; shell "permission"; restore; Retry; grid has the file's columns and rows (not a column `a`) | blank grid |
| a click on an unreadable file in the Explorer keeps the tree | Explorer page on a folder; lock one file; click it; shell shown and the tree still visible; click another file; it opens | empty editor |
| a restored tab with a locked file shows the error, then loads | open; `ctx.restartApp()` with the file locked (lock taken before the restart); shell; unlock; Retry; text | empty tab |
| a script cannot read the content of a failed page | locked; `page.content` rejects with "could not be loaded"; `page.loadError` is set; `app.pages.all` still lists it | returns `""` |
| opening the same file again after unlock loads it | locked; open; unlock; open the same path; same page id, text shown | the empty page is only activated |
| a missing file opens as an empty deleted page | open a path that does not exist; no shell; type; no error | passes today (guard) |
| a Mneme page waits while Mneme is not connected | open `mneme://none/x.md` (the seed has Mneme off); shell `data-state="waiting"` | empty page |
| a file on a drive that is away is not shown as empty or deleted | see below | tab empty and struck through |

### Existing tests

Searched `integration-test/tests` for the old behavior (`providerError`, `contentHostError`, `unread`, missing-provider toast,
`mneme://`, HTTP 404 and offline pages, failed reads, `page-loading`, locks and ACLs).

| File, test | Rewrite |
|---|---|
| `core/documents/save-reload.test.mjs`, "a file that could not be read is not overwritten by an empty document" | **Yes.** It waits for `content === ""` and expects the conflict dialog on Ctrl+S. New: the shell shows, `content` rejects, save is refused, the file keeps its text, Retry shows it. The `unreadable` dialog stays covered only for a file that was read once |
| `core/documents/drafts.test.mjs`, "a draft that cannot be read gives the restore-failed page, and Retry loads it" | No: `page.restore` error and the same `page-loading-retry` |
| `boards/permissions/content-open.test.mjs`, "a Mneme document needs full file access" and "a board reads its own Mneme source and no other document" | No: the board is `editorKind: "simple"` (no text document) and the error still comes from `pipe.stat` |
| `boards/trees/loading-errors-and-restore.test.mjs`, "an open tree reports a missing provider and recovers..." | No: a tree provider, not a document |
| `editors/image/unreadable-images.test.mjs` (both unreadable tests) | No: images are out of scope |
| `core/data-files/board-settings.test.mjs` (locked store), `boards/excalidraw/library.test.mjs` "library: a locked library is not overwritten" | No: not text documents |

No test reads `contentHostError`, `providerError` or `unread`, and none opens an HTTP 404 or offline text page.

**Drive away without another computer:** `subst` needs no elevation and lasts only for the logon session. The test picks the
first letter from `Z:` down for which `X:\` does not exist, runs `subst X: <work folder>`, opens `X:\file.txt`, runs
`subst X: /d`, restarts the app, expects the shell with "not available", runs `subst` again, clicks Retry and expects the text.
`finally` removes the mapping. A hard kill of the runner leaves it until logoff; it points only at the test work folder. The
test instance must run at the same elevation as the runner (it is a child of it). Deleting a document's drive while it is open is
not tested: no dependable watcher event follows.

Too-large files are not tested (a 512 MB fixture); the mapping is checked by reading the code.

## Concerns

- `page.ready` and `pages.openFile` resolve for a failed document; a script learns of it from `page.loadError` or the throw.
- A script can write into a page while its first read is running. If that read fails, the page has text of its own, so no
  `loadError` is set (step 3): the text stays visible and drafted, and a save asks because the file cannot be read.

## Files that need no change

`PageRestore.ts`, `PageRecovery.ts`, `StartupPageRestore.ts`, `PagesPersistenceModel.ts`, `PageTransfer.ts`, `PageModel.ts`,
`editor-factory.ts`, `host-transfer.ts`, `TextHostEditorModel.ts` and every editor model and view under `editors/*` except those
listed, `source-recovery.ts`, `source-watch.ts`, `ContentPipe.ts`, `registry.ts`, `open-handler.ts`, `save-errors.ts`,
`document-state.ts`, `PageTabView.ts`, `path-watch-service.ts`, `path-watch.ts`, `BoardEditorView.ts`, `BoardEditorFacade.ts`.

## Acceptance criteria

- [x] A locked, unreadable or unreachable text source shows the reason and Retry in Monaco, Grid and a content-host board; the
      editor does not mount.
- [x] A successful Retry gives the same page as a normal open (title, language, editor, encryption state).
- [x] Nothing saves, drafts or encrypts a failed document; scripts and agents get the reason on content read and write.
- [x] A missing file behaves as before; a drive that goes away never marks an open document deleted or modified.
- [x] The Explorer stays on a page with a load error, and Back works.
- [x] Opening the file again retries; a restored tab, navigation, Compare and Open Diff use the same state.
- [ ] A Mneme page waits and loads on connect. (Waiting is tested; loading on connect is read in the code only.)
- [x] An unreadable bookmarks or variables file is never taken as empty. (Bookmarks tested; variables read in the code.)
- [x] `readFailed`, `unread` and `providerError` are gone.
- [x] `npm run typecheck` and `npm run lint` pass; the new tests pass, 0 skipped.

## Progress

- [x] 1-2 errors and `stat`
- [x] 3-5 document state and load hook
- [x] 6 refusals
- [x] 7-9 view, reopen, navigation
- [x] 10-11 hosts without a page, messages
- [x] Tests (the UI tests are also the live check; no separate manual smoke test)

## Files Changed

All under `src/renderer/` unless stated.

| File | Change |
|---|---|
| `content/source-errors.ts` | new: error classes, `LoadError`, `toLoadError` |
| `content/source-presence.ts` | new: `isSourceMissing` |
| `content/providers/FileProvider.ts` | `stat`: missing or throw |
| `content/providers/MnemeProvider.ts` | `SourceWaitingError` |
| `core/utils/file-path.ts` | `fpRoot` |
| `editors/content-host/SourceSync.ts` | `loadError`, unknown probe |
| `editors/content-host/TextFileIOModel.ts` | `retryLoad`, `retryByUser`, `loadAgain`, save refusal |
| `editors/content-host/TextFileModel.ts` | `loadError`, `assertLoaded` |
| `editors/content-host/TextFileEncryptionModel.ts` | refusal |
| `editors/base/content-host-slot.ts` | deferred load hook |
| `editors/shared/editor-menu-items.ts` | disabled items |
| `editors/board/BoardContentEditorModel.ts` | drop `providerError` |
| `editors/browser/BrowserBookmarks.ts` | refuse an unread file |
| `api/board-vars/BoardEnvStore.ts` | use `loadError` |
| `api/pages/page-load-state.ts` | new |
| `api/pages/PagesLifecycleModel.ts` | load again on reopen and diff |
| `api/pages/PageNavigator.ts` | `isSourceMissing`, load again on reuse |
| `api/pages/PageHistory.ts` | `isSourceMissing` |
| `ui/app/PageContentView.ts` | shell for a document error, sidebar kept, compare |
| `components/pipe-status/PageLoadingShellView.ts`, `.css` | page load state, waiting, two lines |
| `scripting/api-wrapper/PageWrapper.ts` | refusals, `loadError` |
| `api/types/page.d.ts`, `api/types/io.provider.d.ts` | types and comment |
| `src/shared/i18n/en/editors.ts` | new messages |
| `integration-test/tests/core/documents/failed-load.test.mjs` | new tests |

## Results

| Test (`core/documents`) | Before | After |
|---|---|---|
| failed-load: a locked file shows the reason and Retry, is not saved, and loads on Retry | failed (no shell) | passed |
| failed-load: a CSV without read permission shows the shell in the grid editor and loads after Retry | failed (no shell) | passed |
| failed-load: a click on an unreadable file in the Explorer keeps the tree | failed (no shell) | passed |
| failed-load: a restored tab with a locked file shows the error, then loads | failed (no shell) | passed |
| failed-load: a script cannot read the content of a failed page | failed (read `""`) | passed |
| failed-load: opening the same file again after unlock loads it | failed (content `""`) | passed |
| failed-load: a missing file opens as an empty deleted page (guard) | passed | passed |
| failed-load: a Mneme page waits while Mneme is not connected | failed (no shell) | passed |
| failed-load: a file on a drive that is away is not shown as empty or deleted | failed (no shell) | passed |
| save-reload: a file that could not be read is not overwritten by an empty document (rewritten) | failed (no shell) | passed |

0 skipped. `npm run typecheck`: exit 0. `npm run lint`: exit 0.

Added after the review (they ran only on the fixed code): a content-host board (REST Client) on a locked file, Back to a
locked file, a locked bookmarks file, and "Open Diff" with one locked side. The whole module: 13 passed, 0 skipped.
`npm run typecheck`: exit 0. `npm run lint`: exit 0.

The board test found a defect: the board's own sidebar panel (REST Client requests) still mounted its frame and showed
the document as empty. `PageContentView` now mounts no panel of an editor whose document has a load error.

Not covered by a test: loading on Mneme connect, the board-variables file, Compare entered on already grouped pages.

### Deviations from the plan

- `PageContentView` binds the loading shell to the page object, not the page id. Startup restore replaces the placeholder
  page under the same id, so the shell of a restored tab stayed on "loading".
- `SourceSync.probe` keeps the error of a throwing `stat`. A read on a missing drive says only `ENOENT`, so the drive-away
  reason is taken from the `stat` error.
- `ContentHostSlot.write` ignores a write into a failed document, so a late editor or board write cannot throw from a timer.
- The board-variables message ends with the reason instead of "Try again."
- The restart tests wait for the page's `sourceStamp` in the saved window state before they restart.
- US-2565 needed no change here: its `ArchiveEntryProvider.stat` already answers as this task needs.
