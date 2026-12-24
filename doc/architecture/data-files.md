# Data files

Persephone's own data files (tabs, settings, trust lists, stores, caches) follow one rule: **missing** gives
defaults; **unreadable** (parse or validation) is renamed to `<name>.<time>.bad` beside the file (newest 3 stay) and
reported once; **locked** is never overwritten; **writes** are atomic (temporary file, `fsync`, rename).
`src/shared/node/durable-file.ts` owns this for main and renderer. Do not write a data file with `fs.writeFile`.

To add a data file, pick the owner:

| Data file | Use |
|---|---|
| Main, JSON | `JsonFileStore` |
| Renderer, changed by the app and by other windows or programs | `WatchedDataFile` |
| Renderer, JSON with no merge | `readJsonData` and `fs.saveDataFile` |
| Renderer, plain text or cache | `fs.saveDataFile`, `fs.saveCacheMiscFile`, `editorCache` |
| Anything else | `durable-file.ts` |

In main, `JsonFileStore` (`src/main/storage/json-file-store.ts`) also serializes writes. Its `notice` option names the
message for a kept file (`null` for a cache). `load` returns `ok`, `missing`, `invalid` (already moved away) or
`locked`; a save keeps a file that was not read aside first, or fails. A list that must not turn into an empty one
(board trust, site-extension trust, installed catalog items) wraps the store in `LockedList`, which refuses changes
until the file is read. `data-file-notices.ts` collects the messages and shows them in the first ready normal
window. Board storage and the clipboard history index use `durable-file.ts` directly; a damaged clipboard index is
reset without a copy. `data-temporaries.ts` removes temporary files of a crash at start. Disposal on exit waits for
board storage writes and pending saves.

In the renderer, `api/data-files.ts` runs reads, writes and deletes of one path in call order (`fs.saveDataFile`,
`editorCache`), and `api/data-file-report.ts` keeps aside and reports. `api/watched-data-file.ts` (settings, menu
folders, board settings, folder view modes) owns parse, echo guard, debounce and merge: a change is a function of the value, applied
again on every newer content, and a save reads the file first. `ensureRead` answers whether the content is known, so
a locked file never counts as empty; `commit` saves one change now and forgets it when that fails; `createMissing:
false` leaves a missing file alone until something changes. A store with a delayed write calls `registerDataFlusher`;
`flushDataFiles` runs those at window shutdown and waits for the queued writes. The queue is per window: a user of
`commit` that needs two windows not to lose a change holds `underWindowLock` around it.

User documents are not data files. They are written in place (a rename would break links and file identity), after
the draft and the `modified` session state are on disk, and `fsync`ed before the draft is deleted. An archive is the
exception: it is replaced by a complete new file, never written in place
([archive entries](content-pipeline.md#archive-entries)).

Trust, permission decisions, installed toolsets and site extensions, UI preferences, open windows and recent
downloads are `JsonFileStore` files. The Git board catalog source registry and each source's last successful refresh
are also validated JSON files under `data/board-sources/`; the catalog service keeps its partial `catalog.git` clone
beside the refresh result.

**electron-store** (`src/main/storage/e-store.ts`, one shared `config.json` in `userData`) holds only machine-local,
loss-tolerant scalars and caches that nothing validates, migrates or reasons about for security: window geometry
(owned by `window-geometry.ts`, keys `windowState` and `boardWindowState.<key>`), update-check timestamps
(`version-service.ts`), the published-boards catalog cache and its timestamp (`published-boards-service.ts`), and
the last-used folder per dialog kind (`dialog-folder-memory.ts`, `dialog.lastDir.<kind>`). The wrapper creates its
store on first access so Electron has already applied the active profile's `userData` path. Anything with a
versioned shape, a security meaning (grants, trust, decisions) or a migration goes in a `JsonFileStore` file;
user-meaningful configuration goes in `appSettings.json`, geometry and MRU lists in `uiPreferences` . A new
electron-store key needs a reason from that list.
