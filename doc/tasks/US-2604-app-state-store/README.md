# US-2604: Window sizes and check times move to the durable store

Epic: [EPIC-280](../../epics/EPIC-280.md) (design section "US-2604: `AppStateStore`").
Review: MAIN2-1 and MAIN2-B2 in [01-main-services.md](../../reviews/code-review-2026-12-24/01-main-services.md).

## Goal

A damaged, locked or read-only file of window sizes, dialog folders and check times never stops Persephone or raises an error box, and
nothing in it is lost. The package `electron-store` is removed.

## Background

### The store today

`src/main/storage/e-store.ts` wraps `electron-store` 12 (which uses `conf` 16). One file, `<userData>/config.json`. It is created on first use
(because `userData` changes when `main.ts` applies `--profile`). Users, all in main:

| File | Keys |
|------|------|
| `src/main/windows/window-geometry.ts` | `windowState`, `boardWindowState.<sha256 hex>` (from `boardWindowStateKey`) |
| `src/main/windows/dialog-folder-memory.ts` | `dialog.lastDir.open`, `.save`, `.folder` |
| `src/main/app/version-service.ts` | `version-check-lastTime`, `version-check-lastNotified` |
| `src/main/board/published-boards-service.ts` | `published-boards-lastTime`, `published-boards-catalog` (the whole cached catalog) |

`conf` reads keys with **dot notation**, so the file is nested: `{"dialog":{"lastDir":{"open":"..."}},"boardWindowState":{"<hex>":{...}}}`.
No key contains another dot: the board key is a hex digest. No key contains `\` or `[`, so splitting on `.` is the same as what `conf` does.

### The bug (MAIN2-B2), verified in the code

- `conf` reads the file on every `get` and `set`, and throws on a syntax error or an open that fails.
- The first reader is `OpenWindow`'s constructor (`this.geometry.initialBounds` to `WindowGeometry.read`). That runs in the required start row
  "window restoration" (`main-services.ts`), so a throw goes to `failStartup` and `app.exit(1)`.
- A later `set` runs in the `debounce` timer `OpenWindow.saveWindowSize` without a `catch`; main has no `uncaughtException` handler.
- It was not run again for this plan. The review reproduced it with the installed `conf`; the tests below run it in the app on the unfixed code.

### The durable store that replaces it

`src/main/storage/json-file-store.ts` (`JsonFileStore`): `<data folder>/<name>`, atomic writes with retry, a serial queue,
`onSaveError: "warn"`, `drainSaves()` (already awaited at quit by `drainMainWrites`), a damaged file is moved to `.bad` with a notice, a locked file
is reported as `locked`. The data folder is `getDataFolder()` = `<userData>/data`; the old file is `<userData>/config.json`.

Why `ui-preferences.ts`'s locked rule is **not** reused: it sets the key on the defaults and calls `saveSync`, and `JsonFileStore` then moves
the unread file aside and writes only the new key. For window sizes that would lose every other value. `AppStateStore` therefore **never calls
`save` while the file was not read** (so `keepAside` never runs on a locked file) and replays its changes on the loaded content.

### Quit and saves

- `electron-store` writes synchronously; the new saves are asynchronous.
- `app.quit` to `will-quit` to `appLifecycle.dispose(mainDisposers(), drainMainWrites, ...)` waits for `JsonFileStore.drainSaves()`. So every
  save that was asked for before or during disposal reaches the disk. **No change in `main-services.ts`.**
- Window sizes: only `resize` and `move` call `saveWindowSize` (500 ms debounce). After `close()` the window is `null`, so a pending debounce
  saves nothing. That is also true today (no regression). No flush at close is added.

### The published boards catalog

It is inside the same object, so a window move rewrites it too (as today). The write is now asynchronous and already limited by the 500 ms
debounce, so it stays in one file. No coalescing is added: saves are serial, and each one writes the latest values (`JsonFileStore.save`
serializes when the job runs, and the values object is the same one).

## Implementation plan

- [x] 1. `src/main/storage/json-file-store.ts`: let the first synchronous read be tried again without blocking.

  ```ts
  // before
  loadSync(): JsonLoadResult<T> {
      return this.readSync(true);
  }
  // after
  /** `retry: false`: one attempt, for a caller that already waited for this locked file once. */
  loadSync(options?: { retry?: boolean }): JsonLoadResult<T> {
      return this.readSync(options?.retry ?? true);
  }
  ```

  In the class comment, add that an asynchronous store may use `loadSync` as long as it has not asked for a save yet. No other change; the only
  callers of `loadSync()` (search for it) keep the default.

- [x] 2. New `src/main/storage/app-state-store.ts`, owner of: the file `appState.json`, the one-time import, the dot-path keys, the
  locked rule. Reuses `JsonFileStore`, `readDataFileSync` (`src/shared/node/durable-file.ts`, it never writes) and `dataFileNotices`.

  ```ts
  import path from "node:path";
  import { app } from "electron";
  import { readDataFileSync } from "../../shared/node/durable-file";
  import { dataFileNotices } from "./data-file-notices";
  import { JsonFileStore } from "./json-file-store";

  type StateObject = Record<string, unknown>;

  /** A key is a dot path, as `electron-store` wrote it: `dialog.lastDir.open` is nested on disk. */
  const RESERVED_SEGMENTS = new Set(["__proto__", "prototype", "constructor"]);

  function isStateObject(value: unknown): value is StateObject {
      return value !== null && typeof value === "object" && !Array.isArray(value);
  }

  function segmentsOf(key: string): string[] | undefined {
      const segments = key.split(".");
      if (!segments.some((segment) => RESERVED_SEGMENTS.has(segment))) return segments;
      console.warn(`[AppStateStore] reserved key ignored: ${key}`);
      return undefined;
  }
  // readAt(root, key): walk own properties only (Object.hasOwn + isStateObject), else undefined.
  // writeAt(root, key, value): create or replace a non-object step with {}, then set the last segment.

  /**
   * Main's small machine state (window sizes, dialog folders, check times, the boards catalog cache) in `appState.json`.
   * Values are in memory and saved asynchronously. A file that was not read is never written: changes wait and are
   * applied to its content when a later change can read it. Nothing is read before the first use (`--profile`).
   */
  class AppStateStore {
      private readonly file = new JsonFileStore<StateObject>("appState.json", {
          validate: (raw) => (isStateObject(raw) ? raw : null),
          defaultValue: () => ({}),
          onSaveError: "warn",
          notice: "main.dataResetAppState",
      });
      private values: StateObject = {};
      private loaded = false;
      private attempted = false;
      /** Changes made while the file was not read. */
      private readonly changes = new Map<string, unknown>();

      get<T>(key: string, defaultValue?: T): T | undefined {
          if (!this.attempted) this.load();
          // A copy: callers change what they get (`WindowGeometry.initialBounds`).
          return structuredClone((readAt(this.values, key) ?? defaultValue) as T | undefined);
      }

      set(key: string, value: unknown): void {
          if (!this.loaded) this.load();
          const copy = structuredClone(value);
          writeAt(this.values, key, copy);
          if (this.loaded) void this.file.save(this.values);
          else this.changes.set(key, copy);
      }

      private load(): void {
          // Only the first attempt may block for the retries (200 ms).
          const retry = !this.attempted;
          this.attempted = true;
          const own = this.file.loadSync({ retry });
          if (own.status === "locked") return;
          let values = own.value;
          // A damaged file was moved away: write at once, so the old `config.json` is not imported later.
          let write = own.status === "invalid";
          if (own.status === "missing") {
              const oldFile = path.join(app.getPath("userData"), "config.json");
              const old = readDataFileSync(oldFile, parseState, { retry });
              if (old.status === "locked") return;
              if (old.status === "invalid") dataFileNotices.report("main.dataOldAppStateUnreadable", { copy: oldFile });
              if (old.status === "ok") values = old.value;
              write = true; // The new file exists from now on: the old one is read, and reported, once.
          }
          for (const [key, value] of this.changes) writeAt(values, key, value);
          if (this.changes.size) write = true;
          this.changes.clear();
          this.values = values;
          this.loaded = true;
          if (write) void this.file.save(values);
      }
  }

  export const appStateStore = new AppStateStore();
  ```

  `parseState(content: Buffer): StateObject` = `JSON.parse(content.toString("utf8"))`, throw when it is not a plain object.

  Rules that follow from this code:
  - The old `config.json` is only read. It is never written, moved or deleted.
  - The import keeps the parsed object as it is, so every value stays, known or not. An own `__proto__` property stays an own property
    (checked with node: `JSON.parse`, `structuredClone` and `JSON.stringify` keep it, and `({}).x` stays `undefined`). Changes are replayed
    with `writeAt`, not merged object into object, and reserved segments are refused, so no stored key can pollute a prototype.
  - Locked old or new file: defaults for now, nothing is written; the next `set` tries again; values set in this run win.
  - A failed save is a log line (`onSaveError: "warn"`), and the values are written again at the next change.

- [x] 3. `src/main/storage/data-file-notices.ts`: add `"main.dataResetAppState"` and `"main.dataOldAppStateUnreadable"` to
  `DataFileNoticeKey`. Change the comment of `DataFileNoticeParams.copy` to "the full path of the kept file (for
  `main.dataOldAppStateUnreadable` the old file, which stays where it is)".

- [x] 4. `src/shared/i18n/en/main.ts`, after `dataResetUiPreferences` (all packs in `assets/languages/` get both keys at completion):

  ```ts
  dataResetAppState: { message: "The saved window sizes, dialog folders and check times could not be read and were reset. The old file was kept as {copy}" },
  dataOldAppStateUnreadable: { message: "The window sizes and dialog folders saved by an earlier version could not be read, so the defaults are used. The file was not changed: {copy}" },
  ```

- [x] 5. Change the four users: import `{ appStateStore }` from `../storage/app-state-store` and replace `electronStore` by `appStateStore`.
  Keys, defaults and call places do not change.
  - `src/main/windows/window-geometry.ts`: lines with `electronStore` (`save`, `read`); the comment of `WindowBounds` becomes
    "the shape is stored in `appState.json` (older versions: `config.json`) and must not change".
  - `src/main/windows/dialog-folder-memory.ts`: `getRememberedDir`, `rememberDirFromPick`.
  - `src/main/app/version-service.ts`: `checkForUpdates`; the comment at the top says "e-store", change it to "app-state-store".
  - `src/main/board/published-boards-service.ts`: `getCachedCatalog`, `getPublishedBoards`; the header comment says `electronStore`.

- [x] 5a. `WindowGeometry.read()` in `window-geometry.ts`: a readable file with a wrong shape (`"windowState": "x"`, a width that is no number) must not
  stop the start either (the `BrowserWindow` constructor throws on it). Return the stored value only when `width` and `height` are finite numbers above 0 and `x` / `y` are
  finite numbers or absent; otherwise `{ ...DEFAULT_SIZE }`. This is the only shape check; it belongs to the owner of the shape.

- [x] 6. Delete `src/main/storage/e-store.ts`.

- [x] 7. Remove the package: delete the `"electron-store"` line in `package.json`, then run
  `npm install --package-lock-only --ignore-scripts` (changes only `package-lock.json`, not `node_modules`, so the git-pinned Electron is not
  touched). Check `git diff package-lock.json`: only `electron-store`, `conf` and packages that only they used are gone, and the
  `node_modules/electron` entry is unchanged. Checked for this plan: `conf` is used only by `electron-store`; no source file or script imports
  `conf` or its dependencies; neither package is named in `vite.renderer.config.ts`, `scripts/*.mjs`, `electron-builder.yml`, a notices file or
  a user guide.

- [x] 8. Documents.
  - `doc/architecture/data-files.md`: replace the `electron-store` paragraph. New text must say: `AppStateStore`
    (`src/main/storage/app-state-store.ts`, `data/appState.json`) holds machine-local, loss-tolerant state (the same list of owners); keys
    are dot paths; it is a `JsonFileStore`; the old `userData/config.json` is imported once when the new file is missing and never changed;
    the locked rule. Keep the sentence about what must go to a `JsonFileStore` of its own or to `appSettings.json`.
  - `doc/architecture/key-files/main-process.md`: replace the `e-store.ts` row with "Main's small machine state (window sizes, dialog
    folders, check times, catalog cache) in `appState.json`, and the one-time import of `config.json`" /
    `/src/main/storage/app-state-store.ts`.
  - `doc/standards/integration-tests.md` (the sentence about `seed/config.json`): add that the app imports it into `data/appState.json`
    at its first start.
  - No user guide change. A release note line is for `/userdoc` at completion.

- [x] 9. Tests (below), written and run before the implementation.

## Tests

Existing tests that must change, because the file moved:

- `integration-test/tests/core/startup/startup.test.mjs`, "window size and position survive an app restart": `readSavedBounds` reads
  `path.join(paths.userData, "data", "appState.json")`. Read it with `fs.readFileSync` and `JSON.parse(...).windowState` (return
  `undefined` and keep waiting when the file is not there), instead of the regex over `fs.read` with `maxLength: 1024`.
- `integration-test/tests/core/startup/update-check.test.mjs`: `configPath` becomes `.../data/appState.json`.
- `integration-test/seed/config.json` stays. Each module now imports it at its first start, which tests the normal upgrade.

New file `integration-test/tests/core/startup/window-state-store.test.mjs`. Its name sorts after `startup.test.mjs` and
`update-check.test.mjs`, so the first test of the module still sees a fresh profile. Reuse `alertMessages`, `closeAlerts`, `settle`,
`readText` from `../data-files/helpers.mjs` and `lockFile` from `../../helpers/lock-file.mjs`. Only files of the test profile:
`config = <userData>/config.json`, `state = <userData>/data/appState.json`. Each test saves both texts first and, in `finally`, closes
alerts and restarts with both files put back (or removed when they did not exist). A shared helper in the file does that. Every written
`config.json` that can be read has `"published-boards-lastTime": 4102444800000`.

1. **"a damaged config.json does not stop the start and is reported once"** (`requires: ["launch"]`).
   Restart with `state` removed and `config` = `{"cut`. Wait for an alert that contains `config.json`. Expect exactly one such alert, `config`
   still `{"cut`, and `state` parses to an object. Restart again: no alert contains `config.json`, `config` unchanged.
   Unfixed code: the app exits at start, so `restartApp` fails.
2. **"a locked config.json is imported later and nothing is lost"** (`requires: ["launch", "windows"]`).
   `OLD` = `{"windowState":{"x":0,"y":0,"width":1000,"height":700},"published-boards-lastTime":4102444800000,"future-key":{"a":1}}`.
   In the `restartApp` prepare step remove `state`, write `OLD`, `release = await lockFile(config)`. Expect: the app answers, `state` does not
   exist, no alert contains `config.json`. `await release()`. Restore the window when it is maximized, then
   `window.screen.evaluate("() => window.resizeTo(900, 600)")`. Wait until `state` has `future-key` = `{a:1}` and
   `Math.abs(windowState.width - 900) <= 2`. Expect `config` text still `OLD`. Always `await release?.()` in `finally`, before the restart.
   Unfixed code: the app exits at start.
3. **"the old config.json is imported once with every value"** (`requires: ["launch"]`).
   `OLD` is raw text (an object literal cannot hold `__proto__`):
   `{"windowState":{"x":0,"y":0,"width":1000,"height":700},"published-boards-lastTime":4102444800000,"dialog":{"lastDir":{"open":"C:/made-up"}},"boardWindowState":{"aaaa":{"x":5,"y":6,"width":811,"height":613}},"future-key":{"list":[1,"two",null]},"__proto__":{"y":"keep"}}`.
   Restart with `state` removed. Wait for `state`. Expect `dialog`, `boardWindowState`, `future-key` and the own property `__proto__`
   (`Object.getOwnPropertyDescriptor`) equal to `OLD`, `config` text unchanged, and `outerWidth` of the window within 2 of 1000. Then restart
   with `config` changed to `OLD` plus a key `late-key`: `state` has no `late-key`.
   Unfixed code: `state` never exists.

Run one by one: `npm run test:ui -- --area core/startup --test "damaged config.json"`, `"locked config.json"`, `"imported once"`,
`"window size and position"`, `"failed update check"`.

No own test for: a damaged `appState.json` (the `JsonFileStore` path, covered by `core/data-files`), a locked `appState.json` (the same branch as
test 2, `own.status === "locked"`), and dialog folders (no dialog may be opened).

Also: `npm run typecheck`, `npm run lint`, and a smoke test in the dev app: after its main process runs the new code, move the window and see that
`data/appState.json` of the dev profile holds the values of its old `config.json` and the new bounds.

### Results on the unfixed code (2026-12-24)

Each new test was run once, one at a time. All three failed for the expected reason. The two existing tests with the new file path were
changed and have not been run yet.

| Test | Result on the unfixed code |
|------|----------------------------|
| damaged config.json | Failed: the app exits at start (code 1), `window restoration`: the config file is not valid JSON |
| locked config.json | Failed: the app exits at start (code 1), `window restoration`: `EBUSY` on `config.json` |
| imported once | Failed: `data/appState.json` is never written (`dialog` is `undefined`) |

## Concerns

- **A save lost at a kill.** A move in the last moment before the process is killed (not a quit) can be lost. The old file stays complete.
- **Locked at start.** Windows opened while the file is locked have the default size; the first later save keeps this window's new size and
  all other stored values.
- **Downgrade.** An older version reads its untouched `config.json`, with the values from the day of the upgrade. A new version does not import
  again while `appState.json` exists.
- **Damaged old file, repaired by hand later.** It is not imported again, because `appState.json` exists. Deleting `appState.json` imports it.
- **Wrong types in a readable file:** window bounds are checked (step 5a); the other values are handled as today.

## Acceptance criteria

- [ ] A damaged or locked `config.json` or `appState.json` never stops the start and never raises an error box.
- [ ] `config.json` is never written, moved or deleted.
- [ ] Every value of `config.json` is in `appState.json` after the import.
- [ ] A locked file is never overwritten; after it is free, the next change saves old and new values together.
- [ ] A damaged old file is reported once, with a text that says it was not changed.
- [ ] Window sizes of the main window and of board windows survive a restart and an upgrade.
- [ ] `electron-store` and `e-store.ts` are gone; typecheck, lint and the listed tests pass.

**Implemented 2026-12-24.** `npm run typecheck` and `npm run lint` pass. The UI tests have not been run on the new code and the dev smoke test is not done.

## Files changed

| File | Change |
|------|--------|
| `src/main/storage/app-state-store.ts` | New |
| `src/main/storage/e-store.ts` | Deleted |
| `src/main/storage/json-file-store.ts` | `loadSync` takes `retry` |
| `src/main/storage/data-file-notices.ts` | Two keys, comment |
| `src/shared/i18n/en/main.ts` | Two messages |
| `src/main/windows/window-geometry.ts`, `dialog-folder-memory.ts` | Use `appStateStore` |
| `src/main/app/version-service.ts`, `src/main/board/published-boards-service.ts` | Use `appStateStore` |
| `package.json`, `package-lock.json` | `electron-store` removed |
| `src/shared/version-utils.ts` | Comment names `app-state-store` instead of `e-store` |
| `doc/architecture/data-files.md`, `key-files/main-process.md`, `doc/standards/integration-tests.md` | Text |
| `integration-test/tests/core/startup/startup.test.mjs`, `update-check.test.mjs` | New file path |
| `integration-test/tests/core/startup/window-state-store.test.mjs` | New |

No change needed: `main-services.ts` (`drainSaves` is already awaited), `open-window.ts`, `durable-file.ts`, `ui-preferences.ts`,
`board-root-hashes.ts`, `main.ts`, `vite.renderer.config.ts`, `electron-builder.yml`, `integration-test/seed/config.json`.
