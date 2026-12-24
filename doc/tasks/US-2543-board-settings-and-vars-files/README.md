# US-2543: Unread board settings and variables are not empty

Epic: [EPIC-270](../../epics/EPIC-270.md). Findings: NAV2-B1, NAV2-B2 of the
[code review 2026-12-24](../../reviews/code-review-2026-12-24/11-navigability.md).

## Goal

A locked or unreadable `board-settings.json` or board variables file is never treated as an empty one: a read answers an
error, and a change never replaces data that was not read.

## Background

### Board settings (NAV2-B1)

`src/renderer/api/board-settings/BoardSettingsStore.ts` keeps the file in a `TextFileModel`. `TextFileModel.restore()`
swallows a failed read, and the check `model.io.providerError` can never be true for a locked file
(`reportProviderError` in `content/source-recovery.ts` sets a message only for a provider resolution error). So a locked
file parses as `{}`, the model is kept, and the next `set()` writes an object with one value over the whole file.

`src/renderer/api/watched-data-file.ts` (`WatchedDataFile<T>`, used by `api/settings/settings.ts` and
`api/window/menu-folders.ts`) already owns parse, echo guard, locked retry, keep-aside, watch and merge (guardrail 15).

Callers of `boardSettings` (all go through `board-settings-bridge.ts`):

| Caller | Store call | Contract it needs |
|---|---|---|
| `resolveBoardSettingsRequest` (board frame `persephone.settings.get`, `editors/board/frame/settings-and-vars-bridge.ts`) | `get` | Reject when the file was not read. The bridge already turns it into `{ error }`. |
| `getBoardSetting` (service RPC `api/module-service/board-service-settings.ts`; Settings page field through `editors/settings/fields/settings-store.ts`) | `get` | Same. |
| `initializeBoardSettings` (service subscribe) | `initialize` | Start the watch. Must not fail on a locked file, or the service loses its subscription. |
| `setBoardSetting`, `unsetBoardSetting` (Settings page) | `set`, `unset` | Resolve only when the file holds the change. Reject otherwise, and never write it later. |
| `migrateLegacyExcalidrawLibraryPath` | `get`, `set` | Same; a failure must not stay cached. |
| `subscribeBoardSettings` (board frames, services) | `onChanged` | Changes made here, by another window or by hand. |

### Board variables (NAV2-B2)

`src/renderer/api/board-vars/BoardEnvStore.ts` `loadModel` calls `model.restore()` and then keeps the model. The path is
`TextFileIOModel.restore` -> `readSource` -> `SourceSync.load`. `load` sets the private `readFailed` when the read
throws and rethrows; `TextFileIOModel.readSource` catches it. So `restore()` resolves, the content is `""`,
`parseBoardVarsStore` gives an empty store, and `loadedPath` is set, so the file is not read again.

- The draft branch of `TextFileIOModel.restore` returns without `source.load`, but only for a `modified` host. The
  store's model is new and unmodified, so it always goes through `source.load`.
- The script step of `TextFileModel.restore` does not read the source and does not change `readFailed`.
- The configured path is read through `FileProvider` (a local or UNC path; `ensurePipe` builds no other provider). An
  `http` address is not a supported value: `fs.exists` answers false and the result is `not-configured`, as today.

## Decisions

1. **`get` while the file was never read: reject.** Today's contract is to throw on a load error. `WatchedDataFile` gets
   `ensureRead()`: it reads again at once when the content is not established, and answers whether it is. "Established"
   means a successful read, a missing or blank file, a kept-aside file, or a successful save. It starts as false, so a
   start that failed before the read also never claims "no settings".
2. **`set` / `unset` on a locked file: reject, nothing is kept pending.** `WatchedDataFile` gets `commit(change)`: it
   pushes the change and saves inside the file's queue; on failure it removes the change and throws. `change()` is not
   used here, because its pending changes are retried later. `save()` reads the file first and throws on `locked`, so a
   change never replaces unread data, also when `ensureRead` was never called. `commit` shows no toast of its own: the
   caller reports the error (the Settings field already does), so the user gets one message.
3. **Invalid file: the data-file rule of guardrail 15.** At start the file is renamed to `board-settings.json.<time>.bad`,
   a persistent warning names the copy, and the defaults apply. While running, an invalid edit is reported, the last
   values stay, and the next save keeps the invalid text as a copy before it writes. This replaces today's "error on every
   call, no write". No data is lost and the user is told; settings and menu folders behave the same way. No existing test
   asserts the old error. The parser stays strict (one value of a wrong type makes the whole file invalid).
4. **No file is created by a read.** `WatchedDataFile` gets the option `createMissing` (default `true`); board settings
   set `false`. The path watch accepts a missing file in an existing folder (`path-watch-service.ts`), and `begin()`
   already creates the folder. The file appears with the first `set`.
5. **Notifications come from `onValue`.** The store compares the new value with the one it holds and notifies the
   differences for the origins `reload` and `save`. `set` and `unset` no longer notify by hand. The echo guard of
   `WatchedDataFile` keeps an own save from coming back. After a locked start the held value is empty, so the first
   successful read notifies every stored setting, and a board that got an error receives the values.
6. **`initialize` only starts the file.** `onChanged` starts it too, so a board that subscribes and never calls `get` sees
   changes of other windows. `start()` never rejects.
7. **Object levels have no prototype.** A setting id or a hand-written namespace `__proto__` is a name like any other.
   Today `file["__proto__"] = settings` in `parseSettingsFile` sets the prototype and the next write drops the entry.
   Reuse `bareLevel` from `api/board-vars/types.ts`; `changedSettings` uses `bareLevel()` for a missing namespace.
8. **Variables: `SourceSync.unread`, no model kept.** `loadModel` answers `error`, so the next call reads again. No toast:
   the message goes to the caller (board error `board-vars-unavailable`, or the `app.boardVars` error). The message holds
   the file name, not the full path, because it reaches board code.
9. **`model.io.providerError` stays.** After this task its only reader outside the host is
   `editors/board/BoardContentEditorModel.ts` (a missing content provider), which is what it is for.
10. **`fs.exists` in `loadModel` is unchanged.** A file that cannot be found answers `not-configured`, as today. The
    create dialog writes only when the file does not exist (`CreateBoardVarsStorageDialog.submit`).

Owners: `watched-data-file.ts` owns "read or not" and "save one change now"; `BoardSettingsStore` owns the file shape and
the change diff; `SourceSync` owns "the source was not read"; `BoardEnvStore` owns the load result.

## Implementation plan

### 1. `src/renderer/api/watched-data-file.ts`

- [x] Option:

```ts
/** `false`: a missing file is not written until something changes. Default `true`. */
createMissing?: boolean;
```

- [x] Field `private established = false;` (the content of the file, or that there is none, is known).
- [x] `load()`: set `established = true` for `ok`, `missing` and `kept`; leave it false for `locked`. The missing branch
  becomes:

```ts
} else if (read.status === "ok" || read.status === "missing") {
    if (this.options.createMissing !== false) {
        missing = true;
        this.rewrite = true;
    }
}
```

  `rewrite` must stay false when nothing is to be created, or the shutdown flusher writes the file.
- [x] `reload()`: after the `invalid` branch and **before** `if (read.status === "missing" || !read.value) return;`, set
  `established = true`.
- [x] `save()`: set `established = true` after the write.
- [x] New members:

```ts
/** Reads again when the content is not known. `false`: the file was not read, so it must not count as empty. */
async ensureRead(): Promise<boolean> {
    await this.start();
    if (!this.established) await this.reload();
    return this.established;
}

/** Save one change now. Rejects and forgets it when the file cannot be read or written. */
async commit(change: DataChange<T>): Promise<void> {
    await this.start();
    await onDataPath(this.path, async () => {
        this.pending.push(change);
        try {
            await this.save();
        } catch (error) {
            const index = this.pending.indexOf(change);
            if (index >= 0) this.pending.splice(index, 1);
            throw error;
        }
    });
}
```

  `reload()` runs inside `onDataPath`, so `ensureRead` must not be called from inside a queue task of the same file.

### 2. `src/renderer/api/board-settings/BoardSettingsStore.ts`

- [x] Remove `TextFileModel`, `TComponentState`, `readDataPath`, `writeDataPath`, `decodeBuffer`, `SerialQueue`,
  `ensureLoaded`, `isStillOnDisk`, `reloadFromModel`, `disposeModel`, `persist` and the fields `model`, `loadedPath`,
  `parsed`, `loadError`, `queue`, `modelSubscription`.
- [x] `parseSettingsFile` keeps its checks, returns `DataParse<BoardSettingsFile>` (catch its own error and answer
  `{ ok: false, problem: { error: errMessage(error) } }`), and builds both levels with `bareLevel`.
- [x] New body:

```ts
class BoardSettingsStore {
    private values: BoardSettingsFile = bareLevel();
    private readonly listeners = new Set<BoardSettingsListener>();
    private readonly file = new WatchedDataFile<BoardSettingsFile>({
        fileName: "board-settings.json",
        watchName: "board settings",
        debounceMs: 300,
        createMissing: false,
        defaultValue: () => bareLevel(),
        parse: parseSettingsFile,
        serialize: (value) => JSON.stringify(value, null, 2) + "\n",
        onValue: (value, origin) => this.publish(value, origin),
    });

    initialize(): Promise<void> {
        return this.file.start();
    }

    async get(namespace: string, id: string): Promise<BoardSettingValue | undefined> {
        if (!(await this.file.ensureRead())) {
            throw new Error("Failed to load board settings: board-settings.json could not be read.");
        }
        return this.values[namespace]?.[id];
    }

    set(namespace: string, id: string, value: BoardSettingValue): Promise<void> {
        return this.file.commit((current) => withValue(current, namespace, id, value));
    }

    unset(namespace: string, id: string): Promise<void> {
        return this.file.commit((current) => withValue(current, namespace, id, undefined));
    }

    onChanged(listener: BoardSettingsListener): () => void {
        this.listeners.add(listener);
        void this.file.start();
        return () => this.listeners.delete(listener);
    }

    private publish(value: BoardSettingsFile, origin: DataOrigin): void {
        const changes = changedSettings(this.values, value);
        this.values = value;
        if (origin !== "start") this.notify(changes);
    }
    // notify(): unchanged
}
```

- [x] `withValue` returns a copy and never mutates its input (a `DataChange` is applied again on newer content):

```ts
/** `undefined` removes the value, and the namespace when it becomes empty. */
function withValue(file: BoardSettingsFile, namespace: string, id: string, value: BoardSettingValue | undefined): BoardSettingsFile {
    const next: BoardSettingsFile = bareLevel(Object.entries(file));
    const settings = bareLevel(Object.entries(next[namespace] ?? {}));
    if (value === undefined) delete settings[id];
    else settings[id] = value;
    if (Object.keys(settings).length === 0) delete next[namespace];
    else next[namespace] = settings;
    return next;
}
```

### 3. `src/renderer/api/board-settings/board-settings-bridge.ts`

- [x] `migrateLegacyExcalidrawLibraryPath`: a rejected migration is not cached.

```ts
// before
    })();
    return legacyExcalidrawLibraryPathMigration;
// after
    })().catch((error: unknown) => {
        legacyExcalidrawLibraryPathMigration = undefined;
        throw error;
    });
    return legacyExcalidrawLibraryPathMigration;
```

### 4. `src/renderer/editors/content-host/SourceSync.ts`

US-2541 edits this file in other places. Add only this, next to `get providerError()`:

```ts
/** The source was never read successfully: the document's text is unknown, not empty. */
get unread(): boolean { return this.readFailed; }
```

### 5. `src/renderer/api/board-vars/BoardEnvStore.ts`

- [x] In `loadModel`, after the generation check and before `resetModelOnly()`:

```ts
// restore() swallows a failed read; an unread file is not an empty one, so no model is kept.
if (model.source.unread) {
    await model.dispose();
    return {
        status: "error",
        message: `The board environment variables file ${fpBasename(path)} could not be read. Try again.`,
    };
}
```

  Import `fpBasename` from `../../core/utils/file-path`. Nothing else changes: `ensureLoadedCore` returns the error, clears
  `modelLoad` and leaves `loadedPath` null, so the next call reads again. Writes are already safe (`change()` calls
  `source.reload()`, which throws).

### 6. Documents

- [x] `doc/architecture/data-files.md`: `WatchedDataFile` also holds the board settings; name `ensureRead`, `commit`,
  `createMissing`.
- [x] `doc/architecture/key-files/boards-api.md`: the board settings store row (watched data file).

## Messages

No new translated messages. Two English error texts (not in the language packs, as the other errors of these modules):

| Where | Text |
|---|---|
| `BoardSettingsStore.get` | `Failed to load board settings: board-settings.json could not be read.` |
| `BoardEnvStore.loadModel` | `The board environment variables file {name} could not be read. Try again.` |

The locked, damaged and invalid warnings of `board-settings.json` come from the existing `api.dataFileLocked`,
`api.dataFileDamaged` and `api.dataFileInvalidRunning`.

## Tests

Run on the changed code on 2026-12-24: 3 board settings tests, the variables test and the 2 "Board text setting" tests passed, 0 skipped.

All files are in the test profile. Restart the app before a settings test that needs an unread store, and close board
pages before the restart. `ctx.restartApp(prepare)` writes the fixture while the app is down.

### New `integration-test/tests/core/data-files/board-settings.test.mjs`

Uses `bridge/bridge-board` (`trustFixtureBoard`, `openBoardPage`; setting `mode`, default `fixture-default`),
`lockFile` from `tests/helpers/lock-file.mjs`, and the Settings page text field as
`tests/boards/bridge/board-text-setting.test.mjs` drives it (move the shared steps to `tests/helpers/boards.mjs` if both
files need them).

1. **A locked settings file is not empty.** `requires: ["launch", "windows"]`. Prepare the file as raw text with a
   namespace `"other/board": {"x": "keep"}`, a namespace `"__proto__": {"y": "keep"}` and the board's namespace with
   `mode: "stored"`. Restart, `lockFile(file, "None")`, open the board, call `persephone.settings.get('mode')`: it rejects.
   Release. The same call answers `stored`. Type `changed` in the Mode field of the Settings page. The file holds
   `changed`, `other/board` and `__proto__`.
   *Fails today:* the locked read answers `fixture-default`, and the change writes a file without the other namespaces.
2. **Reading creates no file.** `requires: ["launch"]`. Delete the file while the app is down, open the board, call
   `persephone.settings.get('mode')`: `fixture-default`, and the file does not exist. Guard for `createMissing`.
3. **A refused change is not written later.** `requires: ["launch", "windows"]`. Store `saved`, `lockFile(file, "Read")`,
   type `not-saved`, wait for the message, release, `ctx.restartApp()` (the close flushes what is pending). The file
   still holds `saved`. Guard for `commit`.

Run also the two tests of `tests/boards/bridge/board-text-setting.test.mjs` (the failed-save message must still name the
file; the error text of the rename holds its path).

### `integration-test/tests/editors/env-vars/env-vars.test.mjs`

4. **A locked variables file is an error, not an empty store.** `requires: ["windows"]`. `createStore` with a value for
   the fixture board's namespace (`createStore` sets `board-vars.file`, which drops any loaded model).
   `lockFile(filePath, "None")`, open the board, call `persephone.var.get('TOKEN')`: it rejects with the code
   `board-vars-unavailable`. Release. The same call answers the value.
   *Fails today:* the first call answers no value, and it stays so after the release.

### Baseline on the unfixed code

Tests 1 and 4 failed as expected. The guards (tests 2 and 3) and the two "Board text setting" tests passed.

## Concerns

- A board that treats a thrown `persephone.settings.get` as fatal now sees it for a locked file. That is today's contract
  for a load error.
- A file deleted while the app runs keeps the last values, and the next change writes them again (the behaviour of
  `WatchedDataFile`, also for app settings).
- `board-settings.json` is one file for all windows; `save()` reads it before each write, so changes of two windows merge.

## Acceptance criteria

- [x] With the file locked at first read, `get` rejects, and after the release every other namespace is still in the file.
- [x] `set` / `unset` reject on a locked file, and the change is not written later.
- [x] A read never creates `board-settings.json`.
- [x] A locked variables file gives `board-vars-unavailable`; the next call reads again.
- [x] The new tests pass; `npm run typecheck` and `npm run lint` pass.

## Files changed

| File | Change |
|---|---|
| `src/renderer/api/watched-data-file.ts` | `createMissing`, `ensureRead`, `commit` |
| `src/renderer/api/board-settings/BoardSettingsStore.ts` | On `WatchedDataFile` |
| `src/renderer/api/board-settings/board-settings-bridge.ts` | A failed migration is not cached |
| `src/renderer/api/board-vars/BoardEnvStore.ts` | `error` for an unread file |
| `src/renderer/editors/content-host/SourceSync.ts` | `get unread()` |
| `integration-test/tests/core/data-files/board-settings.test.mjs` | New |
| `integration-test/tests/editors/env-vars/env-vars.test.mjs` | One test |
| `doc/architecture/data-files.md`, `doc/architecture/key-files/boards-api.md` | Text |

No change needed: `settings.ts`, `menu-folders.ts`, `data-files.ts`, `data-file-report.ts`, `settings-store.ts`,
`BoardSettingsSection.ts`, `settings-and-vars-bridge.ts`, `board-service-settings.ts`, `board-vars-bridge.ts`,
`admin-api.ts`, `TextFileModel.ts`, `TextFileIOModel.ts`.
