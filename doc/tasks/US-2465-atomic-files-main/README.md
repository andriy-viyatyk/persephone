# US-2465: One atomic writer, and main's stores keep what they cannot read

**Epic:** [EPIC-257](../../epics/EPIC-257.md) (its Design and Decisions are binding). Implemented first:
[US-2466](../US-2466-renderer-data-files/README.md) imports the shared module this task creates.
**Findings:** MAIN-7, MAIN-B8 (main half), MAIN-B9, MAIN-B10 in
[01-main-services.md](../../reviews/code-review-2026-12-21/01-main-services.md); PLAT-B1 in
[02-board-platform.md](../../reviews/code-review-2026-12-21/02-board-platform.md).

## Goal

A crash, kill or full disk during a write of a main-process data file leaves the old file complete. A data file that
cannot be read is never overwritten: it is kept aside and the user is told once. One exception: a damaged clipboard
history index is reset (step 8).

## The shared module: `src/shared/node/durable-file.ts` (new)

Pure Node code for main and renderer. Exported surface (US-2466 reuses it unchanged):

```ts
export type DataRead<T> =
    | { status: "ok"; value: T }
    | { status: "missing" }                                   // ENOENT
    | { status: "invalid"; error: unknown; content: Buffer }  // `parse` threw
    | { status: "locked"; error: unknown };                   // the file is there and was not read

export function writeFileAtomic(target: string, data: string | Buffer): Promise<void>;
export function writeFileAtomicSync(target: string, data: string | Buffer): void;               // main only

export function replaceFile(target: string, stage: (temporary: string) => Promise<void>, suffix?: string): Promise<void>;
export function moveFileOver(source: string, target: string): Promise<void>;
export function renameWithRetry(from: string, to: string): Promise<void>;
export function renameWithRetrySync(from: string, to: string): void;                            // main only

export function readDataFile<T>(filePath: string, parse: (content: Buffer) => T): Promise<DataRead<T>>;
export function readDataFileSync<T>(filePath: string, parse: (content: Buffer) => T,
    options?: { retry?: boolean }): DataRead<T>;                                               // main only

export function keepAside(filePath: string, content?: Buffer): Promise<string | undefined>;
export function keepAsideSync(filePath: string, content?: Buffer): string | undefined;          // main only

export function removeStaleTemporaries(directory: string, olderThan: number): Promise<void>;
```

Guarantees:

| Function | Guarantees |
|---|---|
| `writeFileAtomic` / `Sync` | Creates the folder. Writes a unique sibling (`wx`), `fsync`, renames over the target with the retry. Until the rename the old file is untouched; on any failure the temporary file is removed and the error is thrown. A string is written as UTF-8. A symbolic link stays a link: the file it points to is replaced (also when that file does not exist yet). The old file's mode is kept (best effort). |
| `replaceFile` | `stage` writes the temporary sibling, which is renamed over `target` (with the retry). On failure the temporary file is removed. Does not `fsync` (the stage does, if it must) and does not follow a link at `target` (as today). |
| `moveFileOver` | As `src/main/replace-file.ts` today (rename, or copy + `fsync` + rename across volumes), with the retry. |
| `renameWithRetry` / `Sync` | `fs.rename`, repeated on `EPERM` / `EACCES` / `EBUSY`; then throws. |
| `readDataFile` / `Sync` | Never writes, moves or throws. `ENOENT` is `missing`. `EPERM` / `EACCES` / `EBUSY` are retried (`retry: false`: one try), then `locked`. Every other read error is also `locked`: the content is unknown, so it must not be overwritten. A throw from `parse` is `invalid` and carries the bytes. |
| `keepAside` / `Sync` | Renames the file (the real file behind a link) to `<name>.<time>.bad`, `time` = `YYYYMMDDTHHmmssSSSZ` (UTC, sortable), then deletes all but the newest 3 copies of that name. The rename is the claim: it returns the copy's full path only to the caller whose rename succeeded. It returns `undefined` if the file is gone, or if `content` was given and the file no longer holds those bytes (someone claimed it and wrote a new one: read again, once). It throws if the rename is refused: treat the file as `locked`. |
| `removeStaleTemporaries` | Not recursive. Deletes files older (mtime) than `olderThan` that match a temporary name of ours: `.<pid>.<uuid>.tmp` (this writer), `.<8 hex>.tmp` (the draft store today), `.tmp-<pid>-<time>` (the clipboard index today). Never throws. |

`keepAside` passes `content` because another window can claim the invalid file and write a good one between the read and
the rename; without the check a second reader would move the new good file.

### Constants and retry cost

One commented block at the top of the module:

```ts
/** Windows refuses a rename or an open for a moment (virus scanner, indexer, backup tool). */
const RETRY_CODES = new Set(["EPERM", "EACCES", "EBUSY"]);
/** Waits between async attempts: 5 attempts, 400 ms in total. */
const RETRY_DELAYS_MS = [50, 100, 100, 150];
/** Waits between blocking attempts (main only): 5 attempts, 200 ms in total. */
const SYNC_RETRY_DELAYS_MS = [20, 40, 60, 80];
/** fsync errors that mean the data is not stored; any other fsync error is ignored (best effort). */
const FSYNC_FATAL_CODES = new Set(["ENOSPC", "EDQUOT", "EIO"]);
/** Copies of an unreadable file kept beside the original. */
const KEPT_COPIES = 3;
```

Worst case of a blocking call in main: one locked read or one locked rename is 200 ms; a `saveSync` of a store that
was not read (keep aside, then write) is 400 ms. Under 0.5 s.

Blocking wait: a private `sleepSync(ms)` used only by the `*Sync` functions:
`Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)` inside `try`, with a `Date.now()` loop in the `catch`
(if Electron main refuses `Atomics.wait`). The module does nothing at import time, so a window that imports it never
reaches this code.

Full disk: the temporary write (or its `fsync`) throws `ENOSPC`, the temporary file is removed, the old file stays,
the error reaches the caller. Each caller then applies its own rule (`onSaveError`, a rejected board `storage.set`).

### Imports and bundling (verified)

- `src/shared` may import Node built-ins: the `sharedBoundary` zone in `eslint.config.mjs` restricts only paths under
  `src/`. `shared/windows-executable-lookup.ts` imports `node:fs` today.
- The renderer bundles `node:` imports of shared code: `shared/service-channel-node.ts` imports `node:v8` and is used by
  the renderer; `vite.renderer.config.ts` has `electronRenderer()`, which maps built-ins to `require`. Main externalizes
  them (`scripts/dev.mjs`, `scripts/build-prod.mjs`).
- Use `import fs from "node:fs"` (and `fs.promises`, not a second `node:fs/promises` import), `node:path`,
  `node:crypto` (`randomUUID`). No `process.platform` check.
- `src/shared` is a strict folder (`scripts/typecheck-strict.mjs`); the module must be strict-clean.
- Never import it from a Web Worker or a board bundle.

## Background (verified against commit `64253a782`)

- `src/main/json-file-store.ts`: any read error but `ENOENT` is `"invalid"`; `load` returns defaults and the next save
  replaces the file. `saveSync` has its own temp-and-rename; `save` uses `src/main/replace-file.ts`.
- **Symbolic links today:** `JsonFileStore` renames over the path, so a linked data *file* is replaced by a plain file
  and the link target goes stale. A linked data *folder* works. The renderer's in-place writes follow file links.
  **Decision:** `writeFileAtomic` follows the link, so both processes treat linked settings and session files the same.
- `src/main/window-states.ts`: `readFileSync` is outside the `try`, so a locked state file **throws** out of
  `windowOnClose` and out of the MCP `windows` node. `changeIndex` deletes the target without looking at it.
- `src/main/open-window.ts` `close()` sets `this.window = null`, calls `onClose`, then `destroy()`; a throw in
  `onClose` leaves a window that cannot be closed. `canQuit` is never set to `true` anywhere, so the second half of the
  `"close"` handler is not reached today.
- `src/main/board-storage.ts`: `persistStore`, `ensureMetadata`, `refreshBundledMetadata` write in place;
  `src/main/main-setup.ts` `will-quit` gate waits only for `moduleServiceSupervisor.disposeAll()`.
- `src/main/clipboard-history-store.ts`: any read error empties the history; the next capture overwrites the index;
  `reconcileIndex` -> `sweepOrphans` then deletes every payload the new index does not name.
- `electron-store` (`e-store.ts`, window bounds) writes atomically itself. Not changed.

### Every `JsonFileStore` user

| File / owner | Loads | Uses `status` today | Change |
|---|---|---|---|
| `openWindows.json` (`open-windows.ts`) | once, sync, at start | no | notice; `onSaveError: "warn"` (MAIN-B10) |
| `trustedBoards.json` (`board-trust-store.ts`) | once per `boardTrustService.init` | `!== "ok"` imports the old `.txt` | import on `missing` only; see step 4 |
| `board-catalog-sources.json` (`source-registry.ts`) | once, cached (also the rejection) | `invalid` throws for ever | `invalid` seeds; a failed load is not cached |
| `board-sources/<key>/refresh.json` (`result-store.ts`) | before each refresh | `invalid` throws | silent; returns `loaded.value` |
| `browser-permissions.json` (`site-permission-store.ts`) | once, sync, at start | no | notice only |
| `uiPreferences.json` (`ui-preferences.ts`) | once, sync, cached | no | notice; cache only a load that is not `locked` |
| `recentDownloads.json` (`download-service.ts`) | once, sync, at start | no | notice only |
| `trustedSiteExtensions.json` (`site-extension-trust-service.ts`) | once, cached | no | notice; a `locked` load is not cached (the renderer's `bindFolder` saves right after start) |
| `catalog-adoptions.json` (`catalog-adoption-store.ts`) | before each change | no | notice only |

No user saves without loading first. The validate functions do not change, so files of released versions load as before,
and the `dirty` rewrite (trust flags, registry version 1, catalog error codes) goes on working.

## Who owns each new rule

| Rule | Owner |
|---|---|
| atomic write, rename retry, read states, keep aside, copy names, temporary names | `shared/node/durable-file.ts` |
| "never overwrite what was not read", for JSON data files | `main/json-file-store.ts` |
| main's messages about kept files | `main/data-file-notices.ts` (new) |
| which window-state file may be deleted or renumbered | `main/window-states.ts` |
| old trust list is imported only on a real first run | `main/board-trust-store.ts` |
| board storage files | `main/board-storage.ts` |
| clipboard index (locked: never written over) | `main/clipboard-history-store.ts` |
| which folders are cleaned at start | `main/data-temporaries.ts` (new) |

## Implementation plan

### Step 0: tests first

- [x] Add the test-host option (step 10) and `integration-test/tests/core/data-files/main-stores.test.mjs` (see Tests).
  The user allowed runs of the tests this epic creates, not whole areas and not the suite: run this module once on
  the unfixed code and once after the fix.

### Step 1: shared module

- [x] Create `src/shared/node/durable-file.ts` as specified above. `replaceFile` / `moveFileOver` come from
  `src/main/replace-file.ts` (temporary name `<first 100 chars of name>.<pid>.<uuid><suffix>` unchanged).
- [x] Delete `src/main/replace-file.ts`; `json-file-store.ts` and `download-service.ts` import from the shared module.

### Step 2: `src/main/data-file-notices.ts` (new)

Collects; shows in the first ready normal window. It must **not** import `open-windows` (that module imports
`json-file-store`, which imports this one). Imports only `t`, `sendRendererEvent` and types.

```ts
class DataFileNotices {
    private readonly pending: DataFileNotice[] = [];
    private target: () => WebContents | undefined = () => undefined;

    setTargetProvider(provider: () => WebContents | undefined): void;
    /** `key` is a `main.*` message with a {copy} placeholder. */
    report(key: DataFileNoticeKey, params: { copy: string; board?: string }): void;  // push, then flush
    flush(): void;  // with a target: send each as eBoardNotify { message: t(key, params), type: "warning", persistent: true }
}
export const dataFileNotices = new DataFileNotices();
```

The text is translated in `flush`, not in `report` (early reports come before the language is loaded).

- [x] `open-windows.ts`: `dataFileNotices.setTargetProvider(() => openWindows.byRecentFocus({ includeBoardMode: false,
  readyOnly: true })[0]?.window.window.webContents)` after `openWindows` is constructed (not
  `getLastFocusedNormalRenderer`: it skips a window that never had focus), and `dataFileNotices.flush()` at the end of
  `markRendererReady`. The renderer subscribes to `eBoardNotify` before it sends `windowReady`.

### Step 3: `JsonFileStore`

- [x] `JsonLoadResult.status`: `"ok" | "missing" | "invalid" | "locked"`. `invalid` means **the file has been moved
  away** (by this call or another); if it could not be moved, the result is `locked`.
- [x] New required option `notice: DataFileNoticeKey | null` (`null` = keep aside silently).
- [x] Fields `private unread = false; private seen = false;`.
- [x] `load` / `loadSync`: `readDataFile(Sync)` with a parse that does `JSON.parse` + `validate` (throw on `null`).
  `ok` and `missing` clear `unread`. `invalid` -> `keepAside(path, content)`: copy -> report, `invalid`; `undefined`
  -> read once more; throws -> `unread = true`, `locked`. `locked` -> `unread = true`. Log every non-ok read as today.
- [x] `save` / `saveSync`: inside the existing `onSaveError` handling, first: if not `seen`, read (sync:
  `retry: false`); if `unread`, `keepAside(Sync)(path)` (a throw fails this save), report the copy, `unread = false`.
  Then `writeFileAtomic(Sync)`. The private `tempPath` and both hand-written temp-and-rename bodies go.
- [x] Keep the "one write mode per store" comment and `SerialQueue`.

### Step 4: trust lists (`board-trust-store.ts`, `board-trust-service.ts`, `site-extension-trust-service.ts`)

`BoardTrustStore.load()`:

```ts
// before
if (loaded.status === "ok") { ...return loaded.value.boards; }
// ...import trustedBoards.txt and save

// after
if (loaded.status === "ok") { /* unchanged, incl. dirty rewrite */ }
if (loaded.status === "locked") throw new Error("The trusted boards list could not be read.");
if (loaded.status === "invalid") {
    await this.save([]);   // the next start must not find "missing" and import the old list
    return [];
}
// missing: import as today, but a read error of trustedBoards.txt other than ENOENT returns [] without saving
```

The `save([])` is required: after the rename the JSON file is missing, and a next start would bring back trust the
user removed.

- [x] `BoardTrustService.init`: clear `this.initialization` when it rejects, so the next call reads again. Every
  public method already awaits `ready()`.
- [x] `SiteExtensionTrustService.init`: on `locked`, throw and clear `this.initialization` the same way.
- [x] Both stores: `notice` keys. A record that `validate` skips is dropped as today (not part of this task).

**Changed after the first run on the fixed code (this replaces "throw on locked" above).** A rejected `init` failed the
renderer's start-up entry `board-and-editor-registries` and left the registries half started for the session.

- `main/locked-list.ts` (new, `LockedList`, shared by both trust services) owns the "not read yet" state: a locked
  list does not fail `init`; it is read again by itself (1 s, doubling to 60 s, `unref`) and published when that
  works; every change calls `require()` first (one more read, else the change is rejected and nothing is written).
- `BoardTrustStore.load` returns `undefined` for a locked JSON list, and also for a locked `trustedBoards.txt` (not
  `[]`). `BoardTrustService` starts with no user grants; all grant changes go through its private `change()`, and
  `saveGrants` refuses a list that was not read.
- `SiteExtensionTrustService` answers an empty snapshot; `bindFolder` remembers the folder and applies it to the list
  when it is read, before any grant is visible. The renderer gets `eSiteExtensionTrustChanged`.
- `source-registry` is read only on demand (catalog service), so its rejection stays.

### Step 5: the other `JsonFileStore` users

- [x] `open-windows.ts`: `notice`, `onSaveError: "warn"`.
- [x] `source-registry.ts`: `notice`; `loadStore`: `locked` throws `"Catalog source registry could not be read."`;
  `invalid` and `missing` seed and save; `dirty` unchanged. `load()` clears `this.loaded` when the promise rejects.
- [x] `result-store.ts`: `notice: null`; `load` returns `loaded.value` for every status (`{}` when not `ok`), dirty
  rewrite unchanged.
- [x] `ui-preferences.ts`: `getPreferences` assigns `preferences` only when the status is not `locked` (else returns
  the defaults for this call). `setUiPreference` then changes that returned object and saves it, so keep one local:
  `const current = getPreferences(); current[key] = value; store.saveSync(current); preferences = current;`.
- [x] `site-permission-store.ts`, `download-service.ts`, `catalog-adoption-store.ts`: `notice` keys only.

### Step 6: window states and window close (MAIN-B8 main half, MAIN-B10)

`window-states.ts` — a read never moves a file and never reports:

```ts
getState(windowIndex: number, options?: { retry?: boolean }): DataRead<WindowState>
// parse: JSON.parse; throw unless it is an object with an array `pages`
deleteState(windowIndex: number): void
// missing: nothing. ok: unlink. invalid: keepAsideSync(path, content) and report "main.dataResetWindowSession".
// locked: leave it. Never throws.
changeIndex(oldIndex: number, newIndex: number): boolean
// deleteState(newIndex); if the target still exists -> false. If the source exists:
// renameWithRetrySync, false when it throws. -> true
```

An unreadable source is renamed with its window (that renderer keeps it aside, US-2466).

- [x] `open-windows.ts` `restoreState`: set `windows[0].index = 0` only when `changeIndex` returned `true`.
- [x] `open-windows.ts` `windowOnClose`: with more than one normal window, remove the window only when the state is
  `missing`, or `ok` without a modified / pinned / side-pinned page. `invalid` and `locked` keep the file and the
  record. (The board-window branch needs no change: `deleteState` now protects the file.)
- [x] `getWindowPages` and `mcp/ai-vision/main-root.ts` (`pageCount`, `activePageId`, `pages`, `children`): use
  `getState(i, { retry: false })` and take the value only when `ok`. They are called often and must not block or move
  anything.
- [x] `open-window.ts` `close()`:

```ts
close = () => {
    const win = this.window;
    this.window = null;
    try {
        this.voiceTypingController.clearSession();
        this.onClose?.(this);
    } catch (error) {
        console.warn(`Window ${this.index} close bookkeeping failed: ${errMessage(error)}`);
    } finally {
        win?.destroy();
    }
};
```

- [x] `"close"` handler, `canQuit` path: wrap `this.onClose?.(this)` in the same `try` / `catch` (the window closes
  either way there).

### Step 7: board storage (PLAT-B1)

- [x] `shared/serial-queue.ts`: `SerialQueue.drain(): Promise<void>` returns `this.tail`;
  `KeyedSerialQueue.drain()` loops `while` any queue is not `idle`, awaiting their `drain()`.
- [x] `board-storage.ts` `loadStore`: `readDataFile(storePath, ...)` with `validateStore(JSON.parse(...))`.
  - `missing`: cache `{}` (as today).
  - `locked`: throw `Failed to read board storage: ...`; cache nothing (an error for this call only).
  - `invalid`: `keepAside(storePath, content)`; a copy -> `dataFileNotices.report("main.dataResetBoardStorage",
    { copy, board: path.basename(context.boardRoot) })`, cache `{}`; `undefined` -> read once more; a throw from the
    rename -> throw as for `locked`.
  - `ok`: then the size check; an oversized valid store keeps today's `RangeError`.
- [x] `persistStore`, `ensureMetadata` (the `access` -> `ENOENT` branch already guards "create once"; the queue
  serializes per board, so drop the `EEXIST` branch) and `refreshBundledMetadata` use `writeFileAtomic`. A damaged
  `board.json` is a diagnostic sidecar: no change in how it is read.
- [x] `board-storage.ts`: `export function flushBoardStorage(): Promise<void> { return queues.drain(); }`.
- [x] `main-setup.ts`: the raced promise becomes `Promise.all([disposal, flushBoardStorage()])`; the same
  `SERVICE_QUIT_GATE_TIMEOUT_MS`, the same `finally`.

### Step 8: clipboard history, torrc

- [x] `clipboard-history-store.ts` `load()`: `readDataFile(indexPath(), ...)`, parse = `JSON.parse` + `isValidIndex`
  (throw when false).
  - `locked`: log, leave `loaded = false` (the next call reads again), items empty. `capture` gets `await this.load()`,
    and `writeIndex` throws while `!this.loaded`, so an unread index is never written.
  - `invalid`: log and start empty, as today. **No kept copy, no message:** the history is short-lived and sensitive,
    so no copy of it may stay on the disk after the user clears it or it ages out.
- [x] `writeIndex` and `stagePayloads` use `writeFileAtomic` (keep the rollback of committed payloads). The orphan
  sweep does not change.
- [x] `tor-service.ts` `ensureTorrc`: `writeFileAtomicSync`. The file is written only when missing, so a cut-off one
  would stay for ever.

Left as they are:

| Write | Why |
|---|---|
| `board-log.ts` | a log; losing the tail costs nothing |
| `board-window-identity.ts` icon, `board-shortcut-*.ts` | generated again on demand |
| `catalog/catalog-index-store.ts`, `recording-service.ts`, `board-download-service.ts` | already staged to a second file, or scratch files |
| `catalog/catalog-release.ts`, `board-host/rpc/files.ts` | the user's own files, not Persephone's data |
| `browser-registration-linux.ts` | the system's `mimeapps.list` and `.desktop` files |
| `download-service.ts` `Zone.Identifier`, `catalog-publish-review.ts`, `test-mode/*` | stream mark, empty temp file, test only |

**Backlog "Overwrite in place" (US-2449)** has no main-process part, so nothing of it is in this task. All three live
in the renderer: `api/window-recording.ts` `saveAs` and `api/copy-files.ts` `copyEntry` (both through `app.fs.copyFile`,
`copyFileSync` in `api/fs.ts`), and `api/boards/board-scaffold.ts` `generateBoardAuthoringGuide` (deletes `CLAUDE.md`
first). `replaceFile(dest, (tmp) => fs.promises.copyFile(src, tmp))` fixes the first two in a few lines; the third
needs the early `delete` removed. For US-2466 or the backlog.

### Step 9: stale temporary files

- [x] `src/main/data-temporaries.ts` (new): `removeStaleDataTemporaries()` calls `removeStaleTemporaries(dir,
  Date.now() - process.uptime() * 1000)` for the data folder, `data/cache`, `data/clipboard`, each folder of
  `data/board-storage` and `data/board-sources`, and `userData/tor`. Errors are ignored.
- [x] `main-services.ts`: a row in phase `"ready"` that starts it without awaiting. Only the primary instance runs
  services, and only files older than this process are touched.

### Step 10: test host

- [x] `test-host/launcher.ts`:

```ts
async restart(whileStopped?: () => void | Promise<void>): Promise<McpClient> {
    await this.stop();
    try { await whileStopped?.(); }
    finally { await this.start(); }   // the run can go on even if the callback threw
    return this.client!;
}
```

(write it strict-clean: keep the value `start()` returns, and rethrow the callback error after).
- [x] `test-host/context-operations.ts` and `context.ts`: `restartApp(whileStopped?: () => void | Promise<void>)`.
- [x] `assets/guides/agents/web-app-tests/index.md` (the `restartApp()` line) and
  `doc/standards/integration-tests.md`: document the argument; `npm run guides:check`. The guide describes this same
  host (`persephone-test.exe` runs `src/test-host`, which owns `ctx.restartApp`), so the argument belongs there.

### Step 11: messages

- [x] `src/shared/i18n/en/main.ts` (main's catalog area). Translations of all packs come at the end of the epic. Keys,
  each with `{copy}` (full path of the copy, which contains the file name):

| Key | English |
|---|---|
| `dataResetOpenWindows` | The list of open windows could not be read and was reset. The old file was kept as {copy} |
| `dataResetWindowSession` | The saved tabs of a window could not be read. The file was kept as {copy} |
| `dataResetTrustedBoards` | The list of trusted boards could not be read and was reset; boards must be trusted again. The old file was kept as {copy} |
| `dataResetSiteExtensionTrust` | The list of trusted site extensions could not be read and was reset. The old file was kept as {copy} |
| `dataResetSitePermissions` | Saved site permissions could not be read and were reset. The old file was kept as {copy} |
| `dataResetUiPreferences` | Saved layout preferences could not be read and were reset. The old file was kept as {copy} |
| `dataResetRecentDownloads` | The list of recent downloads could not be read and was reset. The old file was kept as {copy} |
| `dataResetCatalogSources` | The list of board catalog sources could not be read and was reset to the default. The old file was kept as {copy} |
| `dataResetCatalogAdoptions` | The list of installed catalog items could not be read and was reset. The old file was kept as {copy} |
| `dataResetBoardStorage` | The stored data of board "{board}" could not be read; the board starts with empty data. The old file was kept as {copy} |

## Tests

`integration-test/tests/core/data-files/main-stores.test.mjs` (new module). All tests declare `requires: ["launch"]`
(the lock tests also `"windows"`). The test reads the profile's data folder from
`ctx.call("main.runtime.paths").userData` + `data`, and damages files with `node:fs` inside `ctx.restartApp(...)`.
All content is made up. Each test closes its pages and removes its trust in `finally`.

A lock from the test host: spawn `powershell.exe -NoProfile -Command` running
`$f=[IO.File]::Open('<path>','Open','Read','None'); 'locked'; [Console]::In.ReadLine()`, wait for `locked` on stdout,
release by ending stdin and awaiting exit (always in `finally`).

| Test | Does | Fails on unfixed code because |
|---|---|---|
| a damaged board store lets the board store again | trust the `bridge/bridge-board` fixture, `storage.set`, close the page; restart writing `{"cut` into its `data/board-storage/*/store.json`; open the board: `get` is empty, `set` + `get` work; exactly one `store.json.*.bad` with those bytes; one alert naming it (`app.ui.alerts.list()`) | `get` and `set` reject with "invalid JSON"; no copy, no alert |
| a board store write replaces the file and never edits it in place | after a `set`, `fs.linkSync(store.json, probe)`; `set` another value; `probe` still holds the first content, `store.json` the second, no `.tmp` in the folder | the in-place write changes the hard link too |
| damaged data files are kept, reported once, and old trust stays removed | restart writing cut-off JSON into `openWindows.json`, `browser-permissions.json`, `trustedBoards.json`, plus a `trustedBoards.txt` naming the fixture board; assert one `.bad` per file with the bytes, one alert per file, board not trusted; restart again: no alert with `.bad`, no new copy, board still not trusted | no copies and no alerts; the board is trusted again from the `.txt` |
| a locked trust list at start is not replaced | trust board A (a copy of the fixture under `ctx.fixture`, second copy for B); restart taking the lock on `trustedBoards.json` while stopped; release it; trust B; both A and B are trusted, no `.bad` | the failed load is cached, so trusting B is rejected |
| a window closes although the window list cannot be saved | count `owners` of kind `"window"` in `main.processes`; `window.openNew()`, wait for 2 windows; lock `openWindows.json`; `windows[1].window.close`; wait until the count is back | `saveState` throws before `destroy()`, so the window stays |

No test for the symbolic link (needs rights on Windows), full disk, or the clipboard store; smoke them by reading and,
where possible, live.

### Run on the unfixed code (2026-12-22)

Run with `npm run test:ui -- --area core/data-files` (the module id; `core/data-files/main-stores` matches no module).

| Test | Result | Observed |
|---|---|---|
| a damaged board store lets the board store again | failed, as planned | `get` and `set` reject with "invalid JSON" |
| a board store write replaces the file and never edits it in place | failed, as planned | the hard link holds the second value: written in place |
| damaged data files are kept, reported once, and old trust stays removed | failed, as planned | no copies, no alerts, the board is trusted again from the `.txt` |
| a locked trust list at start is not replaced | failed, as planned | the failed load is cached: `boards.registerBoard` for B is never answered (not rejected), A is not listed as trusted |
| a window closes although the window list cannot be saved | failed, as planned | 2 windows stay after `window.close` |

In the first full-module run test 4 hung for 200 s and left the app unable to answer test 5 (and the file cleanup). Test 4
now bounds its trust calls to 15 s and restarts the app when it fails; tests 4 and 5 were then run one at a time.

### Run on the fixed code (2026-12-22)

First run of the module: "a locked trust list at start is not replaced" failed (the start-up fault above). After the
change in step 4 it passes, and so does "a window closes although the window list cannot be saved", whose cleanup now
saves the window list again (it was left naming the closed window, which changed the start of a later test).

## Verification

- [x] `npm run typecheck`, `npm run lint` (2026-12-22: typecheck clean; lint reports only two files of US-2466; `describe-tables-check` run separately, passes).
- [x] Live check: the UI tests cover board storage, a second window and restarts in the test profile; the dev app was restarted on the new code.
- [x] Run the new module after the fix; note both runs and their results in this document.

## Concerns / decisions

- **Locked store, later save.** The design rule applies: a save keeps the unread file aside and writes. A short lock at
  start can therefore reset a list on the first change; the copy and the message keep it recoverable. The trust
  services, clipboard history and UI preferences avoid even that by reading again.
- **A locked file that is readable again at the first save** is moved aside although it is fine: the value being saved
  was built without it. The messages of step 11 stay true for it (it "could not be read" when it was needed, the list
  "was reset", and the copy is the whole old file), so it uses the same keys.
- **Read-only target** (attribute set by the user or a sync tool): on Windows the rename over it fails with `EPERM`
  after the retries and the caller gets that error; an in-place write fails with the same error today. On Linux the
  rename succeeds when the folder is writable (as `JsonFileStore` does today).
- **Draft temporaries in `data/cache`** (`.<8 hex>.tmp`): a crash can leave one holding the last typing that the draft
  does not have, but no code ever reads a draft temporary, so that text is already lost to the app; removing a file
  older than this process loses nothing the app could restore.
- **`electron-store` `config.json`** (window bounds) is atomic but throws on damaged JSON. Not in the findings; not
  changed.
- **Mode and attributes:** rename creates a new file; the mode is copied, a Windows "hidden" attribute is not.
  `JsonFileStore` already behaves this way.
- No open questions.

## Acceptance criteria

- [x] No temp-and-rename or in-place write of a main data file remains outside the shared module, except the table of
  writes left as they are.
- [x] An invalid file of any main store is kept aside and reported once (not `refresh.json`; the clipboard index is
  reset without a copy); a locked one is never overwritten without a copy.
- [x] Board trust imports `trustedBoards.txt` only on a first run.
- [x] A window closes even when the window list cannot be saved; a quit waits for board storage writes within the
  present limit.
- [x] Data files of released versions load unchanged.
- [x] No import cycle (`data-file-notices` does not import `open-windows`); lint zones pass.

## Files changed

| File | Change |
|---|---|
| `src/shared/node/durable-file.ts` | new |
| `src/shared/serial-queue.ts` | `drain()` |
| `src/shared/i18n/en/main.ts` | 10 keys |
| `src/main/replace-file.ts` | deleted |
| `src/main/locked-list.ts` | new (step 4) |
| `src/main/data-file-notices.ts`, `src/main/data-temporaries.ts` | new |
| `src/main/json-file-store.ts` | read states, keep aside, shared writer, `notice` |
| `src/main/open-windows.ts`, `open-window.ts`, `window-states.ts` | MAIN-B8, B10 |
| `src/main/mcp/ai-vision/main-root.ts` | read result of `getState` |
| `src/main/board-trust-store.ts`, `board-trust-service.ts`, `site-extension-trust-service.ts` | trust rules |
| `src/main/board-catalog/source-registry.ts`, `result-store.ts`, `catalog/catalog-adoption-store.ts` | step 5 |
| `src/main/site-permission-store.ts`, `ui-preferences.ts`, `download-service.ts` | `notice`, import |
| `src/main/board-storage.ts`, `main-setup.ts` | PLAT-B1 |
| `src/main/clipboard-history-store.ts`, `tor-service.ts`, `main-services.ts` | steps 8, 9 |
| `src/test-host/launcher.ts`, `context-operations.ts`, `context.ts` | `restartApp(whileStopped)` |
| `integration-test/tests/core/data-files/main-stores.test.mjs` | new |
| `assets/guides/agents/web-app-tests/index.md`, `doc/standards/integration-tests.md` | the argument |

No change: `src/main/e-store.ts`, `window-geometry.ts`, `window-names.ts`, `launch-dispatch.ts`,
`src/main/module-service/storage.ts`, `src/main/board-host/rpc/storage.ts`, `eslint.config.mjs`, everything under
`src/renderer/` (US-2466). Do not move folders (MAIN-3).
