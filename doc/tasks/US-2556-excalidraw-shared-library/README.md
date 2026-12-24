# US-2556: The Excalidraw library is shared, not overwritten

Epic: [EPIC-272](../../epics/EPIC-272.md). Findings: BRD-B3, BRD-B4
([13-bundled-boards.md](../../reviews/code-review-2026-12-24/13-bundled-boards.md)). Implement after US-2554 (it takes bridge 1.81.0 and also
edits `index.html`; find code by symbol, not by line).

## Goal

The shared Excalidraw library keeps every item that any window added, a library that cannot be read is never overwritten, and installing a
library from the web works with `network: "internet"` in place of a Node script.

## Background

### The board today (`assets/boards/excalidraw/index.html`)

- `loadLibrary` returns `null` for every error; `saveLibrary` resolves the path again at each save and writes the whole in-memory list.
- `loadExistingLibrary` runs once (from `adoptExcalidrawApi`) and calls `api.updateLibrary({ libraryItems, merge: true })`.
- `queueLibrarySave` has two guards. `hasSeenNonEmptyLibrary` stops Excalidraw's own empty notification (or a failed load) from writing `[]`
  over the file. `libraryInstallInProgress` lets an empty result through during an install. Both are replaced by one rule: a write happens only
  when the list differs from the last list seen. Nothing seen and nothing in the drawing is no difference; emptying on purpose is a difference
  (removals) and writes `libraryItems: []`.
- `installReturnedLibrary` downloads with `persephone.executeNode("library-fetch.cjs")`, which `execute: false` refuses.

### What this Excalidraw version does (`lib/index.js`, `lib/chunk-K2UTITRG.js`)

- `updateLibrary({ libraryItems, merge = false, prompt = false, openLibraryMenu = false, defaultStatus = "unpublished" })`.
  `libraryItems` is an array, a Blob, **or a function of the current list**; the function runs inside Excalidraw's own update queue, so a
  replace can be applied atomically against what the user did meanwhile. `merge: false` replaces the list. `merge: true` prepends the incoming
  items that have no duplicate. `prompt` shows `window.confirm`.
- **Duplicates** are decided by element content (same element count, same `id` and `versionNonce` in order), never by item id. Removals and
  additions between two notifications are decided by item `id`.
- Every input goes through `restoreLibraryItems(items, defaultStatus)` (exported by `lib/index.js`): an item without `id` gets a **random** one,
  an item without `created` gets `Date.now()`, a version-1 item (a bare array of elements) becomes an object with both, and an item with no
  visible element is **dropped**. A Blob must have `type: "excalidrawlib"` and `version` 1 or 2 and may use `libraryItems` or `library`; the
  board's own file has no `type`, so it is read with `JSON.parse`. `libraryItemsV1` does not exist in this version.
- `onLibraryChange(items)` fires after the update queue drains: for the user's changes **and for every `updateLibrary` of the board**, also
  when nothing changed. It does not fire at mount by itself. The items are a deep clone.

**Restore is not a fixed point (checked in `lib/chunk-K2UTITRG.js`).** `updateLibrary` stores `restoreLibraryItems(input)` and
`onLibraryChange` returns a deep clone of that list, so both have the same form. But restore itself invents values:

- an element with a missing or out-of-order `index` (version-1 libraries, hand-made files) gets one through `mutateElement`, with a new
  `version` and a **random `versionNonce`** at every call on the raw item;
- an element without `id`, or with an `id` repeated inside the item, gets a random id;
- an empty text element is kept as deleted by the first restore and dropped by the second.

So a signature must not contain `version` or `versionNonce`. Excalidraw cannot edit the elements of a library item, so status, name and the ids
of the elements that are not deleted identify what can change. Missing and repeated element ids are made deterministic before restore.

**Item identity for the merge: `item.id`.** A file item without `id` (hand-made, or `library` version 1) gets a deterministic id from the JSON
of its raw elements before Excalidraw sees it, so two loads and two windows give the same id and nothing multiplies.

### Host side

- **No conditional write exists.** `writeFile` in `src/main/board-host/rpc/files.ts` authorizes, creates parent folders, rejects a target that is
  not a regular file (`lstat`, so a symbolic link is refused, also a dangling one) and calls `fs.promises.writeFile` (not atomic).
  `JsonFileStore`/`LockedList` own app data files with their own schema; they do not fit. Reusable: `writeFileAtomic` and `readDataFile`
  (`src/shared/node/durable-file.ts`), `KeyedSerialQueue` (`src/shared/serial-queue.ts`), `comparePathKey` (`src/main/core/utils.ts`).
- `boardFileAccess.authorize(..., "write")` returns the native real path for an existing file (links, junctions, 8.3 names and letter case
  resolved) and real ancestor + typed names for a missing one. `comparePathKey` of that result (lower case on Windows) is the same key for two
  spellings of one file.
- **Error codes of `persephone.readFile`** (`fileAccessError` passes Node's code through): missing file, missing folder, missing drive and
  unreachable share are all **`ENOENT`** (not `not-found`); a file opened without sharing is `EBUSY`; no access is `EPERM`/`EACCES`; a parent
  that is a file is `ENOTDIR`; some network failures are `UNKNOWN`; a missing grant is `permission-denied`. So `ENOENT` alone cannot tell an
  empty library from an unreachable one.
- **Origin:** `board://<host>` is a hash of the board **folder**, so all pages of the board share one origin. Web Locks could coordinate frames
  but not give the compare-and-replace; the owner stays main, as the epic says.
- `persephone.watch`: works for a file or a folder, but a missing target is `not-found` in both cases. Watch the **folder** (not recursive), and
  retry on a timer while it does not exist.
- `persephone.settings.onChange(({ id, value }))` fires for changes from the Settings page and for external edits of `board-settings.json`, in
  every window.
- `persephone.fetch` with `network: "internet"`: `nodeFetch` (renderer) checks `assertBoardNetworkAllowed` on the first URL **and every
  redirect** and pins the connection to the checked addresses, so loopback and private addresses are refused. Redirect limit 10, socket timeout
  30 s, `http:` allowed. The body streams to the board chunk by chunk and can be cancelled.
- A bundled board's grant is its shipped manifest, read when the trust snapshot is built. The new `network` value needs no prompt and no
  migration; it takes effect at the next app start.
- `assets/` is packaged whole (`electron-builder.yml` `extraResources`), and `scripts/build-board-lib.mjs` only removes `lib/` and rewrites the
  import map. A new `src/` file needs no build change. The inline module imports it with `await import("./src/library-store.js")` (CSP
  `script-src 'self'`; the import map does not affect a relative path).

## Refinements of the epic design

1. **A file that disappears after the drawing has read it is not "all items removed".** At the first read of a folder, missing means empty. Later,
   a missing file keeps what the drawing has, and the next local change writes the file again. A removal is only ever a difference to the last
   list seen; emptying in Excalidraw writes `[]`, it does not delete the file. (Sync tools replace files by delete + create.)
2. **A configured folder** counts as empty only when the folder or its parent exists. Both missing = unreadable (unplugged drive, unreachable
   share, moved parent). The default folder is always "empty" when missing.
3. **On a folder change, items added here and never written are kept** and go to the new folder. They are not part of the old library file.
   Everything read from or written to the old folder leaves the drawing.

## Implementation plan

### A. Conditional write (bridge)

1. [ ] `src/ipc/board-bridge/port-protocol.ts`:

   ```ts
   // before
   writeFile: { params: [path: string, data: string | Uint8Array | ArrayBuffer, encoding?: BoardFileEncoding]; result: void };
   // after
   writeFile: { params: [path: string, data: string | Uint8Array | ArrayBuffer, encoding?: BoardFileEncoding, expected?: string | null]; result: void };
   ```

2. [ ] `src/board-shim/files-api.ts`:

   ```ts
   writeFile(path, data, options?: { encoding?: "utf8" | "base64" | "binary"; expected?: string | null }): Promise<void> {
       return mainPort.rpc("writeFile", path, data, options?.encoding, options?.expected);
   }
   ```

3. [ ] New `src/main/board-host/rpc/conditional-write.ts` (the one owner of the rule; `files.ts` does not grow a queue):

   ```ts
   /** Conditional writes of one file run one after the other, whatever spelling the board used. */
   const queues = new KeyedSerialQueue();

   /** Replace `file` atomically only while it still holds `expected` (null: it does not exist); else `conflict`. */
   export function writeIfUnchanged(file: string, body: Buffer, expected: string | null): Promise<void> {
       return queues.run(comparePathKey(file), async () => {
           const read = await readDataFile(file, (content) => content.toString("utf8"));
           if (read.status === "locked") throw fileAccessError(read.error);      // EBUSY, EPERM, ...
           if (read.status === "invalid") throw fileAccessError(read.error);
           const current = read.status === "ok" ? read.value : null;
           if (current !== expected) throw new BoardRpcError("conflict", "The file changed since it was read.");
           try { await writeFileAtomic(file, body); }
           catch (error: unknown) { throw fileAccessError(error); }
       });
   }
   ```

4. [ ] `files.ts`, `writeFile` handler: take `expected`; reject with `invalid-argument` when it is defined and not `string | null`, or when the
   encoding is not `utf8` (the comparison is on UTF-8 text, the same decoding `readFile` returns). Keep authorization, `mkdir` and the regular
   file check; then:

   ```ts
   // before
   try { await fs.promises.writeFile(checkedPath, body); }
   catch (error: unknown) { throw fileAccessError(error); }
   // after
   if (expected !== undefined) return writeIfUnchanged(checkedPath, body, expected);
   try { await fs.promises.writeFile(checkedPath, body); }       // unconditional writes are unchanged
   catch (error: unknown) { throw fileAccessError(error); }
   ```

   Atomic replace, for the guides: the new file is a sibling temporary renamed over the target. A link as target is already refused; the mode
   bits are copied (a read-only file is expected to fail with `EPERM`, check it); ACLs are inherited from the folder; the hidden attribute,
   alternate streams and hard links of the old file are not kept. Another program that writes between the check and the rename is not detected.
5. [ ] `src/shared/board-bridge-version.ts`: `1.82.0` and
   `// 1.82.0 adds the expected option to persephone.writeFile(): the file is replaced atomically only while it still holds that text (null: while it does not exist), else it fails with code conflict.`

### B. `assets/boards/excalidraw/src/library-store.js` (new; the one owner of load, merge and write)

6. [ ] Interface:

   ```js
   export function createLibraryStore({ persephone, restoreItems, applyItems })
   // applyItems(updater) = api.updateLibrary({ libraryItems: updater, merge: false })
   // returns { start(): Promise<void>,            // settles after the first read, readable or not
   //           onLibraryChange(items): void,
   //           normalize(rawItems, status): items, // deterministic ids, then restoreItems
   //           dispose(): void }
   ```

   Constants in one commented block: `LIBRARY_FILENAME = "library.excalidrawlib"`,
   `LIBRARY_RETRY_MS = 5000` (a lock or an unplugged drive ends without a file event), `WRITE_ATTEMPTS = 5` (each `conflict` means another writer
   finished; five in a row is a loop).

7. [ ] State: `state` (`loading` | `ready` | `unreadable`), `folder`, `generation`, `mine` (the drawing's list, from `onLibraryChange` and the
   updater), `seen` (`Map<id, signature>` of the last list the drawing and the file agreed on), `lastEntries` (last good file entries), `reported`.
   Signature: `JSON.stringify([status, name, elements.filter(e => !e.isDeleted).map(e => e.id)])` (nothing that restore invents; see
   Background).
8. [ ] `normalize(raw, status)`: a version-1 array becomes `{ status, elements, created: 1 }`; a missing item id becomes
   `"p-" + hash(JSON.stringify(raw elements))` (a small FNV-1a); `created` defaults to `1`; a second item with the same id gets `-2`; a
   missing element id becomes `<item id>-<position>`, a repeated one `<element id>-<position>`. Then `restoreItems`. A file **entry** is `{ id, item, stored }`: `item` is the restored form (`null` when Excalidraw drops it), `stored` is the raw
   object to write back (the normalized one only when the raw had no id). An entry with `item === null` is written back unchanged and takes part
   in no comparison.
9. [ ] Read: `persephone.readFile(path, { encoding: "utf8" })`.
   - `ENOENT` or `not-found`: empty (`text: null`). For a configured folder only if the folder or its parent exists, else unreadable.
     Ask main, which does not block the window:
     `const exists = (p) => persephone.getFileAccess(p).then((access) => access.read, () => false);` With the board's full file access,
     `read` is true exactly when main's asynchronous `realpath` succeeds; `ENOENT` gives `false`, another failure rejects. Keep the trailing
     separator on a root parent (`X:/`; a bare `X:` is refused).
   - Any other error: unreadable.
   - Strip a BOM, `JSON.parse`, require a plain object whose `libraryItems ?? library` is an array, else unreadable ("damaged"; also an empty
     file). Keep the other top-level keys.
10. [ ] One three-way merge, used for the write and for applying:

    ```js
    // base: Map<id, signature>; mine: items; theirs: entries. Returns entries.
    function merge(base, mine, theirs) {
        const byId = new Map(mine.map((item) => [item.id, item]));
        const theirIds = new Set(theirs.map((entry) => entry.id));
        const changed = (item) => base.get(item.id) !== signature(item);        // also true when not in base
        const added = mine.filter((item) => !theirIds.has(item.id) && changed(item)).map(toEntry);
        const kept = theirs.flatMap((entry) => {
            if (!entry.item) return [entry];
            const item = byId.get(entry.id);
            if (!item) return base.has(entry.id) ? [] : [entry];                // removed here : new there
            return base.has(entry.id) && changed(item) ? [toEntry(item)] : [entry];
        });
        return [...added, ...kept];
    }
    ```

    An item changed here and removed there is kept; an item removed here and changed there stays removed.
11. [ ] `sync()`, one at a time (a promise chain; repeated requests coalesce to one queued run). Capture `generation`; after every `await`
    before a write or a state change, stop if it changed.
    1. Attach the folder watch if there is none (before reading).
    2. Read. Unreadable: `state = "unreadable"`, report once, arm the retry timer, end. Missing and `seen.size > 0`: `theirs = lastEntries`.
    3. Local changes (`mine` against `seen`: an id missing, new, or with another signature)? **No:** apply `theirs` if its ids/signatures differ
       from `mine`, `seen = signatures(theirs)`, end. **Yes:** `result = merge(seen, mine, theirs)`, write
       `JSON.stringify({ ...otherKeys, libraryItems: stored }, null, 2)` (drop the `library` key; set `version: 2` if a `type` key exists) with
       `{ expected: text }`. `conflict`: read again, up to `WRITE_ATTEMPTS`. Another error, or the limit: report once, arm the retry timer; the
       local changes stay.
    4. After a successful write set `seen` to the result's signatures **at once** (also if the folder changed meanwhile), then apply.
    - `ready` clears `reported`.
    - Apply keeps what the user did while the run waited; `snapshot` is the `mine` used in this run:

      ```js
      const base = signatures(snapshot);
      seen = signatures(target);
      await applyItems((current) => (mine = items(merge(base, current, target))));
      ```

12. [ ] Echo: no flag. The notification after `applyItems` has no difference to `seen`; the watch event of our own write reads the same items
    and applies nothing. **Safeguard against a loop:** `onLibraryChange` stores `mine` and requests `sync()` only when `mine` differs from
    `seen`. A difference that restore might still produce between two reads of the same file can then cause at most one apply per file event,
    never a write and never a self-triggered run.
13. [ ] Follow the file: `persephone.watch(folder, callback)`; request `sync()` on `rescan` or a change whose base name equals
    `LIBRARY_FILENAME` (ignore case on Windows); on `ended` drop the disposer and request `sync()`. `not-found` or a failed watch: arm the retry
    timer. One timer, armed while unreadable, unsaved after a failure, or without a watch. Dispose a watch that resolves after `generation`
    changed.
14. [ ] Follow the setting: `start()` subscribes `persephone.settings.onChange` first, then runs the switch. On `library-path` increment
    `generation` at once and queue on the same chain: resolve the folder (setting, else `<userData>/data/excalidraw-lib` as today); if it is the
    same, just sync; else

    ```js
    await applyItems((current) => (mine = current.filter((item) => !seen.has(item.id))));  // only never-written additions stay
    seen = new Map(); lastEntries = []; reported = false; state = "loading"; // drop the watch, then sync()
    ```

15. [ ] Messages (`persephone.notify`, English literals as in the rest of the board, BRD-3 moves them):
    - `The Excalidraw library "<path>" cannot be read (<reason>). It is left unchanged. Items you add are saved when it can be read again; keep this drawing open.`
    - `Failed to save the Excalidraw library "<path>": <reason>. Your changes are kept in this drawing and saving is tried again.`

    A failed `settings.get` or `fs.commonFolder` is reported the same way and retried.

### C. `index.html`

16. [ ] Import `restoreLibraryItems` from `./lib/index.js` (add to the destructuring) and `createLibraryStore`. Delete `LIBRARY_FILENAME`,
    `LIBRARY_MIME_TYPE`, `libraryFilePath`, `resolveLibraryPath`, `loadLibrary`, `saveLibrary`, `librarySaveQueue`, `latestLibrarySave`,
    `hasSeenNonEmptyLibrary`, `libraryInstallInProgress`, `queueLibrarySave`, `waitForLatestLibrarySave`, `loadExistingLibrary`,
    `countLibraryItems`, `downloadLibrary`.

    ```js
    // adoptExcalidrawApi: before
    libraryLoadPromise = loadExistingLibrary(api);
    // after
    libraryStore = createLibraryStore({ persephone, restoreItems: restoreLibraryItems,
        applyItems: (updater) => api.updateLibrary({ libraryItems: updater, merge: false }) });
    libraryLoadPromise = libraryStore.start();
    ```

    `handleLibraryChange(items)` becomes `libraryStore?.onLibraryChange(items)`; `beforeunload` calls `libraryStore?.dispose()`.
17. [ ] Install:

    ```js
    // Public libraries are JSON of shapes and text (images are refused by Excalidraw), expected well under 2 MB. 10 MiB leaves room and
    // bounds what is parsed, merged into the shared file and sent to every open drawing on each change.
    const MAX_LIBRARY_DOWNLOAD_BYTES = 10 * 1024 * 1024;

    async function downloadLibrary(url) {
        const response = await persephone.fetch(url);
        if (!response.ok) throw new Error(`Library download failed with HTTP ${response.status}.`);
        // Read response.body with a reader, add up byteLength, and on more than the limit: reader.cancel() and
        // throw "The library is larger than 10 MB." Then decode UTF-8, strip a BOM, JSON.parse.
    }
    ```

    Validate before the question: `type === "excalidrawlib"`, `version` 1 or 2, `libraryItems ?? library` a non-empty array of arrays (v1) or
    objects with an `elements` array; else `The downloaded file is not an Excalidraw library.` Count the question from that array. Then, instead
    of the Blob and the flag, add the items as below. Excalidraw's duplicate check compares `versionNonce`, which restore may invent, so filter
    by id as well:

    ```js
    const incoming = libraryStore.normalize(items, "published");
    await api.updateLibrary({ merge: true, prompt: false, openLibraryMenu: true,
        libraryItems: (current) => incoming.filter((item) => !current.some((own) => own.id === item.id)) });
    ```

    Deterministic ids make two windows that install the same library write one copy. Keep `decodedLibraryUrl` (`http:` stays allowed, as today:
    the user confirms, and private addresses are refused).
18. [ ] `board-manifest.json`: `"network": "internet"` (was `false`), `"minBridgeVersion": "1.82.0"`; `execute` stays `false`.
19. [ ] Delete `library-fetch.cjs` (its only reference is `downloadLibrary`).

### D. Documentation

20. [ ] `assets/guides/editors/draw.md`, Libraries: one library for all drawings and windows; follows the folder and the setting while open; an
    unreadable library is never replaced, and unsaved items are lost if the drawing is closed before it is readable; download limit 10 MB;
    local and private network addresses are refused.
21. [ ] `assets/guides/boards/bridge-integration.md` (`writeFile` row) and `assets/guides/agents/boards/files-and-app-access.md`
    (`readFile`/`writeFile` bullet): `expected` (string as read, `null` = must not exist, utf8 only), atomic replace, code `conflict`, a
    read-merge-retry example, "since 1.82.0"; also state that a missing file from `readFile` has code `ENOENT`.
22. [ ] `doc/architecture/key-files/boards-host.md`: row for `conditional-write.ts`. `boards-editor.md`: "library downloader" → the shared
    library store `src/library-store.js`.
23. [ ] `assets/guides/whats-new.md`, 5.0.26 **Bug Fixes**, one entry: the Excalidraw library is shared between open drawings, is not replaced
    when it cannot be read, and installing from the web works (bridge `1.82.0` adds the conditional `writeFile` for boards). Written by
    `/userdoc` at completion.

### E. Tests

24. [ ] New `integration-test/tests/boards/excalidraw/library.test.mjs`.

    Helpers (in the file):
    - `setLibraryFolder(ctx, folder)`: merge `{ "Persephone/Excalidraw": { "library-path": folder } }` into `board-settings.json`
      (`settingsFilePath`), then wait until the board's section on the Settings page (`selectBoardSettings`,
      `[data-name="board-setting-library-path"]`) shows the folder. The path field has only a native folder dialog, so the file is the reliable
      input; the app watches it. Every test calls this **before** opening a drawing and restores the file in `finally`.
    - `openDrawing(ctx, name, rectId)`: writes a scene with one filled rectangle (`id: rectId`, `x: 300, y: 300`, 120×80, own `versionNonce`)
      to `excalidraw-library/<test>/<name>.excalidraw`, opens it, waits for `editorIsMounted`.
    - `addToLibrary(ctx, page)`: `showPage`; in the board frame dispatch `contextmenu` on `canvas.excalidraw__canvas.interactive` at canvas
      offset (360, 340) (it selects the rectangle), then `editor.click('[data-testid="addToLibrary"] button')`. Items are told apart in the file
      by `elements[0].id`.
    - `openLibrary(page)`: click `.default-sidebar-trigger`; shown items are `.library-unit__active`.
    - `resetLibrary(page)`: open the library menu (`.library-menu-dropdown-container [data-testid="dropdown-menu-button"]`), click the button
      "Reset library", then "Confirm".
    - `returnFromLibrarySite(ctx, page, url)`: read `referrer` from `a.library-menu-browse-button`'s `href`; open a browser page on a loopback
      fixture page, give it `<a target="_blank" href="${referrer}#addLibrary=${encodeURIComponent(url)}">` and click it (the same popup route the
      real site uses; a plain navigation to the `.invalid` host does not return).
    - Alerts: `ctx.app.ui.alerts.list()`.

    | Test | Steps and assertion | On the unfixed code |
    |---|---|---|
    | Two drawings each add an item, then nothing more is written | A, B open; add in A, wait; add in B. File has both; both sidebars show two. Then record the file's `mtimeMs`, `ctx.waitFor` until more than `LIBRARY_RETRY_MS` + 1 s have passed, and the `mtimeMs` is the same | only B's |
    | Removed stays removed, and emptying works | File holds X; A, B open; A resets; wait for `[]`; B adds Y: file is exactly Y. B resets: `[]` | B writes X back |
    | A locked library is not overwritten | File holds X, locked `"None"`; open, add Y: alert names the path, content unchanged. Unlock: file gets X and Y | locked alert only for the save; X + Y never appear |
    | A damaged library is not overwritten | File `{ not json`; open, add Y: alert names the path, content unchanged. Write a good file with X: X and Y | file replaced by Y |
    | An unreachable folder is not empty | `…/missing/parent/lib`; open, add: alert names the path, `missing` does not exist. Create the folder: item written | folder and file created at once |
    | A new folder never gets the old library | Folder 1 holds X, folder 2 holds W; open; set folder 2; add Y. Folder 2 = W, Y; folder 1 = X | folder 2 = Y, X; W lost |
    | The older `library` key loads once | File `{ type, version: 1, library: [[rect X]] }`; open, add Y, close; open, add Z: X once, Y, Z | X lost at the first add |
    | An item appears in the other drawing | A, B open, B's library open; add in A: B shows one item | stays empty |
    | Install from the web | Stand-in (below); return URL; dialog "Add library" → "Add": file holds the served items | `permission-denied`, no dialog |
    | A too large download is refused | Server streams 11 MiB chunked: alert "larger than 10 MB", no dialog, file unchanged | `permission-denied` alert instead |
    | A loopback library URL is refused | Return `http://127.0.0.1:<port>/lib`: alert contains `permission-denied: "network"`, server got 0 requests | the refusal names `execute` |

    **Reaching the fixture without a hole in the product** (install and size tests): as in `boards/permissions/content-open.test.mjs`, patch the
    test app's renderer windows through `main.script.execute` (`inMain`, then `executeJavaScript` in each window) and restore in `finally`:
    `require("dns").promises.lookup` answers `us2556.invalid` with `203.0.113.7` (TEST-NET, not private, so the guard passes and pins it), and
    `require("http").Agent.prototype.createConnection` replaces the options for `host === "us2556.invalid"` with `127.0.0.1` and no `lookup`.
    `node-fetch.ts` reads both from those module objects at call time. The library URL is `http://us2556.invalid:<port>/lib.excalidrawlib`.
25. [ ] New `integration-test/tests/boards/bridge/conditional-write.test.mjs` on the fixture `bridge/bridge-board` (`fileSystem: "board"`):
    wrong `expected` → `conflict`, content unchanged; right text → replaced; `null` creates a missing file, then `null` conflicts; two writes
    with the same `expected` in one `Promise.all`, the second path in upper case → exactly one `conflict` (also with `null`); non-string
    `expected` or binary encoding → `invalid-argument`. On the unfixed code every write succeeds.
26. [ ] Run only the two new files and `boards/excalidraw/excalidraw.test.mjs` (the manifest and startup changed); `npm run typecheck`,
    `npm run lint`; smoke test one add. Installing is covered by the test with the loopback fixture; never contact the public
    library site.

## Concerns

- **Closing a drawing while the library is unreadable** loses the unsaved items; a board has no close question for this. The message says to keep
  the drawing open.
- **A crash-truncated or empty library file** from the old non-atomic write stays "damaged" until the user repairs or deletes it (by design).
- **Selectors** of Excalidraw menus and the popup return route are read from the source, not run; confirm them first when writing the tests.
- A conditional write compares decoded UTF-8 text; files that differ only in invalid byte sequences compare equal.

## Acceptance criteria

- [ ] Items added in any window are in the file and appear in the other open drawings; a removed item does not come back.
- [ ] A locked, damaged or unreachable library is not changed, is reported once with its path, and receives the added items later.
- [ ] Changing the library folder writes nothing of the old library into the new one.
- [ ] A `library` (version 1) file loads and does not multiply.
- [ ] A library installs from the web with `network: "internet"`; loopback and too large downloads are refused.
- [ ] `writeFile` with `expected` replaces atomically or fails with `conflict`; without it nothing changed. Bridge 1.82.0.

## Files Changed

| File | Change |
|---|---|
| `src/ipc/board-bridge/port-protocol.ts` | `writeFile` parameter `expected` |
| `src/board-shim/files-api.ts` | `options.expected` |
| `src/main/board-host/rpc/conditional-write.ts` | new: queue, compare, atomic replace |
| `src/main/board-host/rpc/files.ts` | validate `expected`, call the conditional write |
| `src/shared/board-bridge-version.ts` | 1.82.0 and history line |
| `assets/boards/excalidraw/src/library-store.js` | new: load, merge, write, follow |
| `assets/boards/excalidraw/index.html` | use the store; download with `persephone.fetch` |
| `assets/boards/excalidraw/board-manifest.json` | `network: "internet"`, `minBridgeVersion` |
| `assets/boards/excalidraw/library-fetch.cjs` | deleted |
| `assets/guides/editors/draw.md`, `boards/bridge-integration.md`, `agents/boards/files-and-app-access.md`, `whats-new.md` | documentation |
| `doc/architecture/key-files/boards-host.md`, `boards-editor.md` | key files |
| `integration-test/tests/boards/excalidraw/library.test.mjs`, `boards/bridge/conditional-write.test.mjs` | new tests |

### Files that need no change

`durable-file.ts`, `serial-queue.ts`, `board-file-access.ts`, `board/rpc/errors.ts`, `watch.ts`, `settings-api.ts`, `board-fetch.ts`,
`node-fetch.ts`, `board-network-guard.ts`, `bundled-boards.ts`, `board-navigation-return.ts`, `board-settings-bridge.ts`,
`scripts/build-board-lib.mjs`, `electron-builder.yml`, `assets/boards/excalidraw/lang/*`, `lib/`, `doc/architecture/board-services.md` (it does
not mention `library-fetch`; its settings paragraph stays true).

## Test results

Single tests in the isolated test app, `--with virtual-desktop --desktop 2`, 0 skipped in every run.

| Test (`library:` in `boards/excalidraw/library.test.mjs`) | Unfixed code | After |
|---|---|---|
| two drawings each add an item, then nothing more is written | failed: the file holds only B's item | passed |
| a removed item stays removed, and emptying works | failed: B writes X back | passed |
| a locked library is not overwritten | failed: after unlock the file never gets the new item | passed |
| a damaged library is not overwritten | failed: the file is replaced | passed |
| an unreachable folder is not empty | failed: the folder is created at once | passed |
| a new folder never gets the old library | failed: folder 2 = X, Y; W lost | passed |
| the older `library` key loads once | failed: X is not loaded | passed |
| an item appears in the other drawing | failed: the other library stays empty | passed |
| install from the web | failed: `permission-denied: "execute"` | passed |
| a too large download is refused | failed: the refusal names `execute` | passed |
| a loopback library URL is refused | failed: the refusal names `execute` | passed |

| Test (`conditional write:` in `boards/bridge/conditional-write.test.mjs`) | Unfixed code | After |
|---|---|---|
| a changed file is not replaced | failed: the write succeeds | passed |
| null creates only a missing file | failed: the second write succeeds | passed |
| of two writes with one expected text, one conflicts | failed: both succeed | passed |
| a wrong expected value or encoding is refused | failed: the write succeeds | passed |

From `excalidraw.test.mjs`, "opening an Excalidraw fixture loads its drawing" and the "flush:" test passed after the change; the
rest of that file was not run. A rename over a read-only file was checked in Node on Windows: it fails with `EPERM`. No separate
smoke test in the dev app.

## Deviations

- `library-store.js` resolves the folder at the start of every run, so one path covers a changed setting and a failed
  `settings.get`.
- The folder watch is kept while the folder stays the same; its callback checks the watched folder, not the generation.
- An error stays reported once until a run succeeds, so a write that keeps failing is not reported at every retry.
- The downloaded bytes are decoded with `Blob.text()`, which also drops a BOM.
- The tests count library items without Excalidraw's "add the selection" tile.
- `whats-new.md` (section D, step 23) is left to `/userdoc`.

## Review correction: `seen` and restore

`seen` holds only items that the drawing holds or held: after a write it takes the drawing's list of that run, not the
merged result; `apply` sets it inside the updater and puts the old value back when Excalidraw rejects the update, so the
retry adds and removes nothing by mistake. Items are restored twice, as restore is not stable after one pass.

| Test (`library:`) | Before the correction | After |
|---|---|---|
| an item written by another drawing survives a setting changed and set back | failed: the other item leaves the file | passed |
| an item that Excalidraw drops stays in the file | failed: the item leaves the file | passed |

"two drawings", "removed item", "new folder" and "damaged library" passed after it. The "removed item" test once found
the menu entry clipped in the context menu, so the helper now clicks the element. A rejected `updateLibrary` has no test.

## Review correction: a missing folder

While the library folder does not exist, its parent is watched for that name, and the watch then moves to the folder. The
5 s retry is left for a folder and parent that cannot both be watched, an unreadable library and a failed write; a fresh
install no longer polls. All 13 `library:` tests passed. "an item appears in the other drawing" starts with a missing
folder: with the parent event filtered out on purpose it failed, so it passes by the event and not by a timer.
