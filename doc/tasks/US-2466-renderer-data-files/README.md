# US-2466: One durable store for the renderer's data files

**Epic:** [EPIC-257 Durable files](../../epics/EPIC-257.md)
**Findings:** CORE-5, CORE-B14, CORE-B15, CORE-B19 ([04-renderer-core](../../reviews/code-review-2026-12-21/04-renderer-core.md)),
the renderer half of MAIN-B8 and MAIN-7 ([01-main-services](../../reviews/code-review-2026-12-21/01-main-services.md))
**Depends on:** [US-2465](../US-2465-atomic-files-main/README.md) (brings `src/shared/node/durable-file.ts`)
**Status:** planned

## Goal

The renderer's data files are written atomically and in order, a file that cannot be read is never overwritten without a
copy, and a setting or side-menu change is not lost to a reload, another window or a shutdown.

## Background

### Today

- `src/renderer/api/fs.ts`: `saveDataFile` → `_writeFile` → `writeFileSync` (in place). It is effectively synchronous
  after `await this.wait()`.
- `settings.ts`: a failed JSON5 parse is silently ignored (defaults stay); the next `set()` overwrites the user's file.
  `saveSettings` writes memory without reading the file, so a change made in the file within the 300 ms debounce is lost,
  and a reload replaces a change that is not saved yet.
- `menu-folders.ts`: the same reload-before-save loss (200 ms debounce), no echo guard, `saveDataFile` not awaited.
- `PagesPersistenceModel.restoreState`: `parseObject` returns `undefined` for a cut-off file; the first save overwrites it.
- Catalog installs, MCP connections and folder view modes treat damaged text as empty and overwrite it at the next change.
- `editor-draft-store.ts` is already atomic (temp + `sync` + rename with retry, session-only check before the rename).
- `SourceSync.write` writes user documents in place (stays so, epic decision). The draft is written 1 s after the last
  edit and deleted after the write without the file being flushed to disk.

### Verified facts the plan relies on

- **Callers of the data-file functions** (there are no others; `saveCacheMiscFile` has no caller):
  `settings.ts`, `menu-folders.ts`, `pages/PagesPersistenceModel.ts`, `recent.ts`, `catalog/catalog-install-registry.ts`,
  `tools/tools-trust.ts`, `editors/browser/browser-search-history.ts`, `editors/category/FolderViewModeService.ts`,
  `editors/mcp-inspector/McpConnectionStore.ts`.
- **Scripts:** `saveDataFile` / `getDataFile` are not in `api/types/fs.d.ts` and have no ai-vision member. The contract
  stays `Promise<void>`, rejecting on failure. No `.d.ts` and no `window.persephone` change.
- **Watching:** `path-watch-service` watches the parent folder for a file path, so a missing file is watched. A rename
  over the target is delivered as `changed` or `created`; `FileWatcher` calls `onChange` for either. Renaming the watched
  file to `.bad` can be delivered as `moved` (identity match); `FileWatcher` calls `onChange` for that too, and the
  subscription stays on the original path.
- **Shutdown:** main destroys a window 2 s after an unanswered `eBeforeQuit` and right after the `close` answer. The
  answer `prompting` stops that timer (`save-window-state.ts` sends it after 1 s).
- **Toasts before mount:** `ui.notify` adds to `alertsBarModel`, and `AlertsBarView` shows the model's alerts when it is
  mounted. A persistent toast raised during settings load or `restoreState` is therefore shown.
- **Cache files of pages that were not restored** are not swept at start, so a damaged session file keeps its drafts.
- **Test instances force MCP on** (`main/test-mode/mcp.ts`), so a UI test can start the app with a broken settings file.

### Shared module (from US-2465): `src/shared/node/durable-file.ts`

Used by this task, with the signatures and guarantees of the US-2465 document:

| Function | Use here |
|----------|----------|
| `writeFileAtomic(target, data)` | every data write. Creates the folder, `fsync`, rename with retry; a symbolic link stays a link |
| `replaceFile(target, stage, suffix?)` | drafts (the `stage` writes, `sync`s and may throw to abort before the rename) and copies over an existing file |
| `readDataFile(filePath, parse)` | returns `ok` / `missing` / `invalid` (with `content`) / `locked`; never writes, moves or throws. `parse` gets the bytes |
| `keepAside(filePath, content)` | returns the copy path only to the caller whose rename succeeded; `undefined` = gone or changed, read once more; a throw = treat as locked |

US-2465 also adds `SerialQueue.drain()` / `KeyedSerialQueue.drain()` and removes stale temporary files from the data and
cache folders at start. The renderer does neither itself.

## Design

### Owners

| Rule | Owner |
|------|-------|
| Order of reads and writes of one data file; tracking of running writes; "finish before close" | new `src/renderer/api/data-files.ts` |
| Keep aside and tell the user (renderer) | new `src/renderer/api/data-file-report.ts` |
| Pending changes, reload merge, echo guard, debounce, retry of a watched file | new `src/renderer/api/watched-data-file.ts` |
| What a settings / menu file means (parse, serialize) | `settings.ts` (helpers in new `settings-file.ts`), `menu-folders.ts` |
| Draft on disk before a document is overwritten | `editors/content-host/SourceSync.ts` |
| A written user file is on the disk | `content/providers/FileProvider.ts` |

`data-files.ts` imports only the shared module, `serial-queue` and `file-path` (no `ui`, no `fs.ts`), so `fs.ts` can use
it without a cycle and nothing new appears on `app.fs`.

### `data-files.ts`

```ts
/** writeFileAtomic, queued per path (KeyedSerialQueue, key = fpNormalizeForCompare(path)). */
export function writeDataPath(filePath: string, data: Buffer | string): Promise<void>;
/** Queued readDataFile. undefined = missing; throws when the status is locked. */
export function readDataPath(filePath: string): Promise<Buffer | undefined>;
/** Any other task on the file (delete, prepare, read and merge and write), in the same queue. */
export function onDataPath<T>(filePath: string, task: () => Promise<T>): Promise<T>;
/** replaceFile(dest, tmp => fs.promises.copyFile(src, tmp)): a failed copy keeps the old dest. */
export function copyFileOver(source: string, destination: string): Promise<void>;
/** A store with a change still waiting in a timer. Returns the unregister function. */
export function registerDataFlusher(flush: () => Promise<void>): () => void;
/** queue.drain(): resolves when no data write is running or queued (does not run flushers). */
export function dataWritesIdle(): Promise<void>;
/** Run the flushers, then wait for the writes. Never rejects, never waits longer than 10 s. */
export function flushDataFiles(): Promise<void>;
```

A task that already runs inside `onDataPath` calls `writeFileAtomic` / `readDataFile` directly; calling `writeDataPath`
for the same path from inside it would wait for itself.

### `fs.ts`

- `saveDataFile`, `saveCacheMiscFile`: `writeDataPath` (same UTF-8 bytes as today). `getDataFile`, `getCacheMiscFile`:
  `readDataPath` + `decodeBuffer`. `deleteDataFile`, `deleteCacheMiscFile`: `onDataPath`. `prepareDataFile`: exists
  check and write inside one `onDataPath` task.
- `write`, `writeBinary`, `saveBinaryFile`, `copyFile` (user files, script API) are unchanged.

```ts
// before
saveDataFile = async (fileName: string, content: string): Promise<void> =>
    await this._writeFile(await this.dataFileName(fileName), content);
// after
saveDataFile = async (fileName: string, content: string): Promise<void> =>
    await writeDataPath(await this.dataFileName(fileName), encodeString(content, undefined, reportFsCodecFailure));
```

### `WatchedDataFile<T>`

```ts
export type DataChange<T> = (value: T) => T;          // pure; never mutates its argument
export interface DataParseProblem { error: string; line?: number; column?: number }
export type DataParse<T> = { ok: true; value: T; rewrite?: boolean } | { ok: false; problem: DataParseProblem };
export type DataOrigin = "start" | "reload" | "save";

export interface WatchedDataFileOptions<T> {
    fileName: string;                 // relative to the data folder
    label: string;                    // path-watch label
    debounceMs: number;               // settings 300, menu folders 200
    defaultValue(): T;                // value when the file is missing or unreadable at start
    parse(text: string): DataParse<T>;
    serialize(value: T): string;
    onValue(value: T, origin: DataOrigin): void;   // not called for change(); the owner already has the result
}

export class WatchedDataFile<T> {
    constructor(options: WatchedDataFileOptions<T>);
    start(): Promise<void>;           // first read; never rejects
    readonly filePath: string;        // "" before start resolved the data folder
    change(change: DataChange<T>): T; // applies at once, keeps it pending, arms the debounce; returns the new value
    flush(): Promise<void>;           // save now if something is pending or a rewrite is due; rejects when it fails
    ensureExists(): Promise<void>;    // write the current value if the file is missing
    dispose(): void;
}
```

State: `base` (last value read from or written to disk, without pending changes), `pending: DataChange<T>[]`,
`value = pending.reduce((v, c) => c(v), base)`.

- **Load** (start and watcher): queued read, `parse`, set `base`, recompute `value`, `onValue`.
- **Save:** one task in the file's queue: read the file; on `ok` set `base` from it; apply the pending changes present
  now (count `n`); `serialize`; arm the echo guard; atomic write; `base` = written value; drop the first `n` pending;
  recompute `value`; `onValue(value, "save")`. Changes made during the write stay pending and arm the debounce again.
  Publishing on save matters: the echo guard swallows the watcher event, so this is where a change that was made in the
  file reaches the app.
- **Echo guard:** the existing `createEchoGuard<string>()`; the watcher handler reads, `consume(text)` returns early.
- **Blank text** (empty or whitespace, for example an editor between truncate and write) counts as **missing**.

| Read result | At start | While running (reload) | While saving |
|-------------|----------|------------------------|--------------|
| ok | value = parsed | `base` = parsed, pending re-applied | merge and write |
| missing | `defaultValue()`; `parse(serialize(default))` decides the first write (settings and menu create the file) | values stay | write `base` + pending |
| invalid | `keepAside(path, content)`, report, `defaultValue()`, **no write** | values stay, report the line once per text | keep aside, report the copy, write `base` + pending |
| locked | `defaultValue()`, report once, retry the read (2 s doubling to 30 s); `onValue(..., "reload")` when it works | values stay, retry | save fails; nothing is written |

- **Failed save** (locked, keep-aside refused, write error): pending stays; retry after 5 s; one toast per failure series
  (reset by the next success).
- The constructor registers a flusher: `pending or rewrite due ? flush() : resolved`.
- **Two windows:** each save reads first, so only two saves inside the same few milliseconds can lose a key. No
  cross-process lock. When `keepAside` returns `undefined`, read once more; when it throws, treat the file as locked.

**A broken settings file and a second window.** A window that starts while the file is invalid keeps it aside and does
not write. Windows that already run see "missing" and keep their good values; their next change writes them back. So
defaults are pushed to them only if the new window itself changes a setting (or a third window starts before any write,
finds the file missing and creates it). Both cases keep the user's text in the `.bad` copy. In the single-window case the
file does not exist until the first change: `SettingsView`'s "View Settings File" calls `ensureExists()` first.

### Settings

- `settings-file.ts` (new, moved out of `settings.ts`): `settingsFileHeader`, `parseSettingsFile(text)` (JSON5; non-object
  = invalid; migrations, merge with `defaultSettings`, `normalize`, `editor-categories`; `rewrite` = migration changed /
  categories absent or normalized; unknown keys kept) and `serializeSettings(value)` (comment insertion). The line and
  column come from the JSON5 error's `lineNumber` / `columnNumber`.
- `set()` stays synchronous in memory:
  `state.update` + `_onChanged.send` as today, then `file.change((s) => ({ ...s, [key]: value }))`.
  A `set()` before the load finished is now kept (it is re-applied on the loaded value).
- `emitChanges` rule: `onValue` with `"start"` only sets the state (startup starts MCP and Mneme itself); `"reload"` and
  `"save"` set the state and emit every key that differs from the previous state (union of both key sets).
- `flushSave` / `flushSettingsSave` = `file.flush()` (still rejects on failure; `languages.ts` needs that).
- Header text: "Deleting a key restores its default. Deleting the whole file is safe — it is recreated." stays true at
  the next start. While the app runs, the values stay and are written back at the next change. No header change.

### Menu folders

- `parse`: JSON object; no `folders` property (`{}`) = empty list, **not** invalid; `folders` present but failing
  `isStateValid` = invalid. The whole object is kept, so unknown top-level and per-folder fields survive. Entries without
  `id` load unchanged (no ids are assigned).
- `add` makes the id outside the change and the change skips it if that id is already present; `remove(id)` filters;
  `move(source, target)` finds both ids in the value it is given and does nothing when one is missing.
- The state is set from `change()`'s result at once. Debounce 200 ms as today. `IMenuFolders` is unchanged.

### Session file

`restoreState`:
1. `readDataPath`. Missing or blank: nothing to restore.
2. Locked: report, set `sessionUnread = true`.
3. Text that is not a JSON object with a `pages` array: keep aside, report. If the keep-aside fails, `sessionUnread`.
4. `schemaVersion !== 4`: unchanged (ignored).

`writeState`: when `sessionUnread`, keep the file aside first (report the copy) and clear the flag; when that fails,
return without writing (log once, toast through the failed-save message). Ephemeral and board windows do not read or
write (unchanged). Each window handles its own `openFiles{n}.json`.

### Other data files

| File | Owner | Change |
|------|-------|--------|
| `recentFiles.txt` | `recent.ts` | a `SerialQueue` around `add` / `remove` / `clear` (the read-modify-write is now longer). A locked file rejects in `load()` before anything is written. |
| `trustedTools.txt` | `tools-trust.ts` | the same queue around `trust` / `untrust`. |
| installed boards | `catalog-install-registry.ts` | `load`: text that is not a JSON array → keep aside, report, `[]`. A queue around `record` / `recordUpdate` / `remove` / `removeBySource`. |
| `mcp-connections.json` | `McpConnectionStore.ts` | invalid → keep aside, report; `_loaded` is set only after a successful read (cache the load promise), so a locked file is never overwritten; keep a "write pending" flag and register a flusher. |
| `folderViewMode.json` | `FolderViewModeService.ts` | invalid → keep aside, report; locked → `load()` throws and does not cache; `getViewMode` catches and returns `"list"`. |
| `browserSearchHistory-*.txt` | `browser-search-history.ts` | `removeMany` calls `load()` first when not loaded. Nothing else. |
| `board-settings.json` | `BoardSettingsStore.ts` | `persist` uses `writeDataPath`; in `ensureLoaded`, `model.io.providerError` after `restore()` → dispose the model and throw **without** setting `loadError` (today a locked file reads as `{}` and is overwritten). An invalid file is already refused and left as it is. |
| custom themes, user language packs | `custom-theme-storage.ts`, `languages.ts` | replace the private temp + rename with `writeDataPath`. `languages.save` with `merge`: when the pack file exists but `loadPacks` did not return it, keep it aside and report before saving. |
| page cache | `editor-cache.ts` | `saveFile` (script panel text, board page state) writes with `writeDataPath`; `getFile` and `deleteFile` go through the same queue; `deleteDiskFiles` awaits `dataWritesIdle()` before it lists the folder. |
| drafts | `editor-draft-store.ts` | `replaceFile(target, stage)`; see below. Remove `renameOver`, `RENAME_*`, the temp handling. |

`ui-preferences` is main's file (US-2465).

`EditorDraftStore.write` (the existing `mkdir` stays):

```ts
const sessionOnly = new Error("session only");
try {
    await replaceFile(target, async (temporary) => {
        const handle = await nodefs.promises.open(temporary, "w");
        try { await handle.writeFile(payload, "utf-8"); await handle.sync(); }
        finally { await handle.close(); }
        // The page can be marked "session only" while the write runs: throwing here prevents the rename.
        if (editorCache.isInMemory(id)) throw sessionOnly;
    });
} catch (error) {
    if (error !== sessionOnly) throw error;
    await editorCache.saveFile(id, payload, name);
    return;
}
```

The check after the rename (`unlinkIfPresent(target)`) and the removal of `{id}.txt` stay. `custom-theme-storage` and
`languages` use `writeDataPath`.

A helper in `data-file-report.ts` serves the plain stores:
`readJsonData<T>(filePath, validate): Promise<T | undefined>` (undefined = missing or kept aside; throws when locked).

### User documents (`SourceSync.write`)

Before `target.writeText`, only when the target is the existing source (`!fresh`) and the draft is not on disk yet:

```ts
if (this.model.drafts.pending) {
    await this.model.drafts.flushOnce().catch((): void => undefined);   // the store reports its failure
    await pages.persistence.writeState().catch((): void => undefined);  // the stored session says "modified"
}
```

- When the draft is not pending, it was written by its own 1 s timer or by the session save (500 ms), so the session
  already says "modified": nothing is written again. A program that saves often pays nothing extra.
- `writeState`, not `saveState`: it does not start a draft write of other pages.
- Use the way `content-host/` reaches the pages today (import zones in `eslint.config.mjs`); no `await import()`.
- The second line is needed: the session file is written 500 ms after an edit. A save inside that time would otherwise
  leave a session that says "not modified", and restore ignores the draft.
- Hosts without a page (`skipSave`) have no draft. An encrypted
  document writes an encrypted draft. A session-only document keeps its draft in memory only, so it has no second copy.
  Save As to a new file needs neither step (the source is not touched).
- Accepted limit: an **unmodified** document that is saved again has no draft; a power loss during that write can cut the
  file. A draft of a document with no edits is not added.

`FileProvider.writeBinary`:

```ts
const handle = await nodefs.promises.open(this.filePath, "w");
try {
    await handle.writeFile(data);
    await handle.sync().catch((): void => undefined);   // best effort: a share or file system may refuse
} finally {
    await handle.close();
}
```

The write stays in place; errors of open, write and close are thrown as before. `sync` is asynchronous, so a large file
or a network drive delays the save but does not block the window. `createFileWriteSession` (streamed copies) is not
changed.

**After a crash in the middle of a save:** the session says `modified`, `TextFileIOModel.restore` reads the draft and
puts its text in the editor (the page stays modified), `noteDraftRestored` marks the source as suspect if no stamp is
known; with a stored stamp the cut-off file differs in time or size. Ctrl+S then compares with the file and asks
(Overwrite / Reload / Compare). The draft is removed only by a successful write or a reload. No code change there.

### Shutdown

The one function is `flushDataFiles()`. In `save-window-state.ts`:

- the `appWindow.isEphemeral` return must not skip it (board windows change settings too);
- the 1 s `prompting` timer covers it;
- it runs **last**, after `pages.persistence.writeState()`, in the `finally`.

`handleBeforeQuit` and `handleReloadForLanguage` both reach it through `saveWindowStateForShutdown`. It runs each flusher
once (a locked file fails once, no retry loop) and is bounded to 10 s.

### Catalog keys (`src/shared/i18n/en/api.ts`; translations at the end of the epic)

| Key | English |
|-----|---------|
| `dataFileDamaged` | `{file} could not be read. A copy was kept as {copy}.` |
| `dataFileLocked` | `{file} is in use by another program and was not read. It will not be overwritten.` |
| `dataFileSaveFailed` | `Could not save {file}: {error}` |
| `settingsInvalidAtStart` | `The settings file has an error at line {line}, column {column}: {error}. Default settings are in use. Your file was kept as {copy}.` |
| `settingsInvalidRunning` | `The settings file has an error at line {line}, column {column}: {error}. The current settings stay in use until it is fixed.` |
| `settingsKeptAside` | `The settings file with the error was kept as {copy} before the new setting was saved.` |

All are persistent toasts of type `warning` (`error` for a failed save).

### Compatibility

File names and formats do not change. An older version on the same profile ignores `.bad` and `.tmp` files and reads
everything else as before.

## Implementation plan

US-2465 is implemented first (shared module, `drain()`, the test-host argument).

- [x] 1. Write the two test modules (see Tests) and run only them on the unfixed code; note the results here.
- [x] 2. New `src/renderer/api/data-files.ts`; switch the data and cache-misc functions in `src/renderer/api/fs.ts`.
- [x] 3. `flushDataFiles()` in `src/renderer/api/internal/save-window-state.ts`.
- [x] 4. New `data-file-report.ts` and the catalog keys in `src/shared/i18n/en/api.ts`.
- [x] 5. New `watched-data-file.ts`.
- [x] 6. New `settings-file.ts`; move `settings.ts` onto `WatchedDataFile`; `ensureExists` (a `Settings` method, not in
  `ISettings`) used by `src/renderer/editors/settings/SettingsView.ts` before it opens the file.
- [x] 7. Move `menu-folders.ts` onto `WatchedDataFile`.
- [x] 8. `PagesPersistenceModel.restoreState` / `writeState`.
- [x] 9. The "Other data files" table.
- [x] 10. `SourceSync.write` and `FileProvider.writeBinary`.
- [x] 11. "Overwrite in place" (US-2449, all three parts are in the renderer):
  `src/renderer/api/copy-files.ts` `copyEntry` and `src/renderer/api/window-recording.ts` `saveAs` use `copyFileOver`
  instead of `fs.copyFile` (`copyEntry` keeps the parent-folder creation that `fs.copyFile` did: its parents exist;
  `saveAs` writes where the save dialog points, so the folder exists). `api/boards/board-scaffold.ts`
  `generateBoardAuthoringGuide`: remove `await fs.delete(boardGuidePath);` (`fs.rename` replaces the old file).
- [x] 12. `doc/tasks/backlog.md`: remove the "Overwrite in place" line and add: "**A crash while writing a ZIP damages
  all its entries** (`archive-service.ts`, and `FileProvider` under `ArchiveTransformer`): a rename-over would fix it but
  changes the identity of a user's file, which EPIC-257 keeps in place."
- [x] 13. `npm run typecheck`, `npm run lint`, run the two new test modules (not an area, not the suite), and a live smoke
  test: change a setting, move a menu folder, edit `appSettings.json`, save a document, restart.

## Tests

Only these two new modules are run (on the unfixed code and after the fix), never an area or the suite.

Folder `integration-test/tests/core/data-files/`. Files are read and damaged with `node:fs` under
`main.runtime.paths.userData/data`. Each test restores the original files in `finally`.

**Test host:** files are changed while the app is stopped through `ctx.restartApp(whileStopped)`, added by US-2465
step 10. "While stopped" below means inside that callback.

`settings-and-menu.test.mjs`:

| Test | Steps | Fails on unfixed code because |
|------|-------|-------------------------------|
| broken settings at start are kept, reported once, and a fixed file applies (`launch`) | while stopped, write text with a syntax error and a marker; after start: default value in use, one alert naming the line and the copy, a `.bad` with the exact text; restart: no alert, no new `.bad`; write the fixed text: the marker setting applies | silent defaults, no copy, no alert |
| a typo while running is in the copy after the next change | write broken text; wait for the alert with the line; `settings.set`; the `.bad` has the broken text, the file parses and holds the new and the earlier values | no alert, no copy, file overwritten |
| a setting changed in the app and one in the file both stay | one script: `app.settings.set(a)`, then at once `app.fs.write` of the current text with key `b` changed; wait for both in memory and on disk | the app's save overwrites `b` |
| two folder moves 0.4 s apart both stay | add three folders; one script: move, wait 400 ms (the timing is what is tested), move; after the file settles, order in memory and on disk has both | the reload of the first write undoes the second |
| a setting changed right before a restart is kept (`launch`) | `settings.set`, then `ctx.restartApp()` with nothing between | the 300 ms debounce is lost at close (can pass if closing takes longer) |

`session-file.test.mjs`:

| Test | Steps | Fails on unfixed code because |
|------|-------|-------------------------------|
| a damaged session file is kept and reported once (`launch`) | while stopped, write a cut-off `openFiles0.json`; after start: one alert, a `.bad` with that text, the app works; restart: no alert | no alert, no copy, overwritten |
| data files are replaced, not rewritten | `fs.linkSync` a second name to `openFiles0.json` and `appSettings.json`; open a page and change a setting; wait for the new content; both links still hold the old text | an in-place write changes the links too |

No UI test for the user-document save (a crash in the middle cannot be produced); it is covered by review and the smoke
test.

### Results on the unfixed code (2026-12-22)

All 7 tests fail, each for the reason in the tables above:

| Test | Seen |
|------|------|
| broken settings at start | defaults, no `.bad`, no alert |
| a typo while running | no alert, no `.bad`, the file is overwritten |
| app setting and file setting | the key changed in the file is lost |
| two folder moves | the second move is lost |
| setting right before a restart | the value is lost (timing dependent: it can pass when closing is slow) |
| damaged session file | no `.bad`, no alert |
| replaced, not rewritten | both hard links change with the file |

The folder test waits 1 s before the first move, so that the reload of the three adds does not interfere. Shared
steps are in `helpers.mjs`.

### Implementation notes (2026-12-22)

`npm run typecheck` and `npm run lint` pass. The two test modules have not run on the fixed code, and the live smoke
test is not done. Differences from the design above:

- A seventh key, `dataFileInvalidRunning`, reports an invalid file that changed while the app runs (menu folders).
- The watched file's label option is `watchName` (the lint rule for UI strings refuses `label`).
- The data folder is created and watched before the first read; a missing file is written at once. Settings use the
  parse of `{}` as the value of a missing file, as before.
- A reload or save keeps the identity of unchanged setting values and updates no state when nothing differs.
- `editorCache.copyFiles` also waits for running data writes.
- The draft and session are written at the start of a save attempt (before the pipe and the snapshot are taken); a
  failed `fsync` that means "not stored" fails the save; `copyFileOver` stages a temporary file only over an existing
  destination.
- A locked MCP connections file: `load()` leaves the list empty, `save` and `delete` reject.

## Concerns / decisions

- **Main reads the session file too.** In US-2465 a read in main never moves it, so the renderer owns keep-aside for a
  window that opens. Main keeps aside and reports only when it would delete or overwrite an invalid one.
- A save of a modified document now writes the draft and the session file first: a few milliseconds more per save.
- `fs.saveDataFile` now takes longer than one microtask. Every caller was checked; `recent`, `tools-trust` and the catalog
  registry get queues for that reason.
- No open questions.

## Acceptance criteria

- No renderer data file is written in place (user documents, per the epic, still are); no `.tmp` stays after a successful write.
- An invalid data file is kept aside and reported once; a locked one is not overwritten.
- A setting or menu change survives a reload, an external edit of another key, and a close or restart.
- Settings file comments, migrations, normalize and the "initial load does not emit" rule behave as before.
- A save of a modified document has its draft and a `modified` session on disk before the file is touched; the file is
  flushed before the draft is deleted.
- Old data files load unchanged; no `.d.ts` and no board bridge change.
- `npm run typecheck` and `npm run lint` pass.

## Files changed

| File | Change |
|------|--------|
| `src/renderer/api/data-files.ts` | new: per-file queue, atomic write, copy over, flush |
| `src/renderer/api/data-file-report.ts` | new: keep aside and report, `readJsonData` |
| `src/renderer/api/watched-data-file.ts` | new: `WatchedDataFile<T>` |
| `src/renderer/api/settings-file.ts` | new: header, parse, serialize |
| `src/renderer/api/settings.ts` | uses the three above |
| `src/renderer/api/menu-folders.ts` | pending changes |
| `src/renderer/api/fs.ts` | data and cache-misc functions |
| `src/renderer/api/internal/save-window-state.ts` | `flushDataFiles` |
| `src/renderer/api/pages/PagesPersistenceModel.ts` | durable restore and first save |
| `src/renderer/api/recent.ts`, `tools/tools-trust.ts`, `catalog/catalog-install-registry.ts` | queues, keep aside |
| `src/renderer/api/board-settings/BoardSettingsStore.ts` | atomic write, locked read |
| `src/renderer/api/custom-theme-storage.ts`, `languages.ts` | shared write |
| `src/renderer/api/editor-cache.ts`, `editor-draft-store.ts` | shared write |
| `src/renderer/api/copy-files.ts`, `boards/board-scaffold.ts` | overwrite without loss |
| `src/renderer/editors/browser/browser-search-history.ts`, `category/FolderViewModeService.ts`, `mcp-inspector/McpConnectionStore.ts` | small changes |
| `src/renderer/editors/settings/SettingsView.ts` | `ensureExists` before opening |
| `src/renderer/editors/content-host/SourceSync.ts` | draft and session before the write |
| `src/renderer/content/providers/FileProvider.ts` | `sync` |
| `src/shared/i18n/en/api.ts` | six keys |
| `src/renderer/api/window-recording.ts` | copy over |
| `doc/tasks/backlog.md` | one line removed, one added |
| `integration-test/tests/core/data-files/*.test.mjs` | new |

No change needed: `api/types/*.d.ts`, `ipc/*`, `file-write-session.ts`, `TextFileIOModel.ts`, `file-watcher.ts`,
`path-watch.ts`, `echo-guard.ts`, `archive-service.ts`, `shared/serial-queue.ts`, `src/test-host/*` (US-2465).
