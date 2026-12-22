# US-2475: Board installs survive failures and a changed catalog

Epic: [EPIC-259](../../epics/EPIC-259.md). Findings: CAT-B4, B5 (main half), B10 (boards), B15, B16 (= PLAT-B9) in
[03-catalogs-tools.md](../../reviews/code-review-2026-12-21/03-catalogs-tools.md). Boards keep their own flow.

## Goal

A board whose catalog entry is gone, a damaged cache, a failed ZIP install or update, or a disk error during a download
leaves the board usable and removable, and never stops the main process.

## Background (verified in the code)

| Bug | State now |
|-----|-----------|
| B4 | **Present.** `BoardCheckoutService.location()` needs `board.path` from the last result; `dropIndex`, status, discard, switch use it. `BoardLifecycle.delete` calls `dropGitBoardIndex` before `removeDir` in one `try`; `rename` rolls back on it. |
| B4, found here | **Present: Rename fails for every installed board**, ZIP or Git. `rename` moves the folder, then `boardInstallRegistry.recordUpdate` runs `load()`, which finds no manifest at the old root, prunes the record, and `recordUpdate` throws "Installed catalog item changed before update". Trust and pin are already moved by then. |
| B5 broken JSON, newer error code, locked read | **Not present.** `JsonFileStore.read` keeps an invalid file aside or reports `locked`, both give `{}`. |
| B5 failed write | **Present.** `CatalogResultStore.load` saves a `dirty` value and the save can throw, so `listBoardCatalogSources` (`Promise.all`) fails for all sources. In `CatalogRefreshFlow.refresh` a failed save makes the refresh reject, and `boardGitCatalog.refresh` (`Promise.all`) rejects with it. |
| B10 queue | **Partly present.** Changes are serialized, but `load()` persists a pruned list outside the queue. Two windows are not serialized. |
| B15a, B15b | **Present** (`board-install.ts`: `downloadZipBoard` extracts into the target; `installVersion` removes the backup before `recordUpdate`). |
| B16 | **Present.** `board-download-service.ts`: `createWriteStream` has no `error` listener. |

Older versions and the new `path` field: `isValidEntry` in v5.0.25 is the same as today and ignores unknown fields, and
`CatalogInstallRegistry` keeps the parsed object. So an old version accepts the record; its switch builds a new object and drops
`path`, its other updates spread the record and keep it.

## Implementation plan

### 1. `path` in the Git board record (B4)

Owner of the rule "where an installed board lives in its repository": `BoardCheckoutService.location()`. Path check:
`validateCatalogEntryPath(boardId, value, "board")` from `src/shared/catalog/catalog-format.ts`.

- `src/ipc/contracts/boards.ts`: `GitBoardRequest` gets `path?: string`. The result types of `installGitBoard`, `switchGitBoard`
  get `path: string`.
- `src/shared/board/board-checkout.ts`: `BoardAdoptionResult` "adopted" gets `path: string`.
- `src/shared/board/board-publish.ts`: `PublishGitBoardDone`, `BoardPushDone`, `BoardReleaseDone` get `path: string`.
- `src/main/board-catalog/board-checkout.ts`:
  - `RequestBase` gets `path?: string`; `BoardLocation` gets `catalogPath?: string`.
  - `location()`:
    ```ts
    const catalogPath = state.result?.boards.find((entry) => entry.id === request.boardId)?.path;
    const itemPath = recordedPath(request) ?? catalogPath;   // recordedPath: validated, undefined when absent or invalid
    if (!itemPath) throw new Error("This board is not present in the last successful catalog result.");
    return { repo, root, index, pin, path: itemPath, catalogPath, sourceKey, boardId };
    ```
  - `assertLocationCurrent`: `if (board?.path !== location.catalogPath) throw ...` (same message). A removed entry passes.
  - `install` and `adopt` send no `path` in their request, so they use the catalog path. Both return `path: location.path`.
  - `switch`: the current checkout uses `location`; the target uses `const next = { ...location, path: location.catalogPath ?? location.path }`
    for `resolve` and `checkoutTarget`. Return `path: next.path`.
  - `status`, `discard`, `listCommits`, `listBranches`: no further change (they read `location.path`).
  - `dropIndex` no longer calls `location()`, `requireSource` or `assertLocationCurrent`:
    ```ts
    async dropIndex(request: RequestBase): Promise<void> {
        if (!request || !isCatalogSourceKey(request.sourceKey) || !isSafeBoardId(request.boardId)) throw new TypeError("Invalid board checkout request.");
        const root = BoardRoot.from(request.root);
        return catalogOperationQueue.runRootAndSource(root.key, request.sourceKey, async () => {
            const repo = catalogRepositoryDirectory(request.sourceKey);
            await catalogCheckoutService.dropIndex({ ...boardIndexTarget({ repo, root, ...boardIndexLocation(repo, root) }),
                sourceKey: request.sourceKey, itemId: request.boardId, itemPath: "" });
        });
    }
    ```
    An unregistered source has no repository folder, so `catalogCheckoutService.dropIndex` returns after the `rm`.
- `board-publish.ts`: `link()` returns `path: proposeBoardCatalogPath(location.boardId)` in the done result.
- `board-release.ts`: `push()` and `release()` add `path: boardPath` to a result with `kind === "done"`. They keep reading the
  path from the catalog (a removed entry cannot be released).
- Renderer:
  - `board-install-registry.ts`: `InstalledBoardEntry.path?: string` (catalog path of a Git install). Do not validate it in
    `isValidEntry` (a bad value would drop the whole record) and do not compare it in `sameInstalledBoardEntry`.
  - `board-git-install.ts`: `installGitBoardRelease` and `switchGitBoardFiles` write `path: result.path` into the new entry
    (`switchGitBoardFiles` builds a fresh object). `reconcileGitBoard` passes `path: entry.path` to `getGitBoardStatus`; its
    `{ ...entry }` keeps it. `switchGitBoardFiles` passes `path: reconciled.path` to `switchGitBoard`.
  - `board-git-publish.ts`: publish writes `path: result.path`; `recordUpdatedGitBoard` takes `path` from push and release.
  - `board-git-adoption.ts`: `path: adopted.path`.
  - `board-lifecycle.ts` `discardGitBoardChanges`: pass `path: entry.path`.
  - `src/renderer/editors/board-info/BoardSourceModel.ts`: pass `path: entry.path` in `getGitBoardStatus`,
    `listGitBoardBranches`, `listGitBoardCommits`.

### 2. Registry: one queue, files and record in one step (B10, rename, B15b)

`src/renderer/api/catalog/catalog-install-registry.ts`:

- Rename the body of `load()` to private `read()`. All changes call `read()`, never `load()` (`SerialQueue` is not reentrant).
- Add the one entry to the queue, also across windows, and use it in `load`, `record`, `recordUpdate`, `remove`, `removeBySource`:
  ```ts
  private exclusive<R>(task: () => Promise<R>): Promise<R> {
      return this.changes.run(() => navigator.locks
          ? navigator.locks.request(`persephone:${this.options.fileName}`, task) as Promise<R> : task());
  }
  load(): Promise<void> { return this.exclusive(() => this.read()); }
  ```
- Add the primitive for a change that moves files (split the checks of `recordUpdate` so both use them):
  ```ts
  /** Change an item's files and its record as one step: no load() can run between them and drop the record as dead.
   *  `apply` and `undo` must not call this registry. */
  recordWithFiles(entry: T, expected: T, files: { apply(): Promise<void>; undo(): Promise<void> }): Promise<void>
  ```
  Order: `read()`, the `recordUpdate` checks, `files.apply()`, persist. When persist throws: `files.undo()` (log its own
  failure) and rethrow.
- `src/renderer/api/boards/board-install-registry.ts`: add `recordWithFiles` (load-free: call the shared one, then `syncState`).
  `onStale` must not wait inside the lock: `void api.dropGitBoardIndex(...).catch(...)`, returning at once.
- Do not prune while the parent folder is missing:
  ```ts
  /** Dead only when the folder is gone and its parent is there (a drive that is not connected keeps its records). */
  isLive: async (entry) => await isBoardFolder(entry.root) || !(await fs.exists(fpDirname(entry.root))),
  ```

### 3. Delete and rename (`board-lifecycle.ts`)

- `delete`: folder first, index after, as best effort. Remove the `dropGitBoardIndex` call from the `try`; after the
  `if (await fs.exists(root)) { ... }` block and `untrust`/record removal add:
  ```ts
  if (installedBeforeDelete?.source) {
      try { await api.dropGitBoardIndex({ sourceKey: installedBeforeDelete.source, boardId: installedBeforeDelete.id, root: installedBeforeDelete.root }); }
      catch (error) { console.warn(`Could not drop the Git index of a deleted board: ${errMessage(error)}`); }
  }
  ```
  A failed `removeDir` returns before this: index, trust and record stay.
- `rename`: replace `renameReleasedFolder` + the later `recordUpdate` with, when `installEntry` exists,
  `boardInstallRegistry.recordWithFiles({ ...installEntry, root: newRoot }, installEntry, { apply: () => renameReleasedFolder(boardRoot, newRoot), undo: () => renameReleasedFolder(newRoot, boardRoot) })`
  (otherwise just rename). Then drop the old root's index in a `try` that only logs; delete the rollback around it and the
  `recordUpdate` line near the end. Trust, pin and pages stay as they are. The new index is built on the next status.

### 4. Cache writes (B5) in `src/main/board-catalog/`

- `result-store.ts` `storeFor`: add `onSaveError: "warn"` next to `notice: null`. This covers the dirty save and both refresh saves.
- `refresh-flow.ts`: remove the now dead `try/catch` around `this.results.save(sourceKey, state)` ("could not be persisted").

### 5. ZIP install and update (`board-install.ts`, B15)

- `downloadZipBoard`: extract into `const staging = fpJoin(targetParentDir, `.${entry.id}.staging-${installId}`)`:
  ```ts
  await archiveService.extractTo(tempZip, staging);
  if (!await readBoardManifest(staging)) throw new Error("Downloaded archive is not a valid board (no board-manifest.json).");
  const conflict = await installedBoardConflictMessage(entry.id);
  if (conflict) throw new Error(conflict);
  if (await fs.exists(root)) throw new Error(`Target folder already exists: ${root}`);
  await renameReleasedFolder(staging, root);
  try { await boardInstallRegistry.record({ ... }); }
  catch (error) { await fs.removeDir(root, true); throw error; }
  ```
  In `finally`: `removeDir(staging, true)` and `delete(tempZip)`, each in its own `try`. The "no manifest" `removeDir(root)` goes.
- `installVersion`: after `stopModuleService`, replace the recheck, the swap, `removeDir(backupDir)` and `recordUpdate` with
  `boardInstallRegistry.recordWithFiles(next, existing, { apply, undo })`, where `apply` is the current two renames with the
  inner restore and `undo` is `root -> stagingDir`, `backupDir -> root`. After it:
  ```ts
  void fs.removeDir(backupDir, true).catch((error: unknown) => console.warn(`Could not delete the board backup ${backupDir}: ${errMessage(error)}`));
  ```
  Not awaited: `removeDir` retries at every level, which took about 30 s for one locked file (measured in the run on the unfixed
  code; the call timed out and the toast said "Installed catalog item changed before update").
- Old backups: before the download in `installVersion`, when `readBoardManifest(root)` succeeds, remove (best effort, log)
  the siblings from `fs.listDirWithTypes(parent)` that are folders and match exactly `.<id>.old-<uuid>` (escape the id in the
  RegExp). With no manifest at `root` the backup may be the only copy, so nothing is removed. `.staging-*` folders stay
  (another window may be extracting into one).

### 6. Download (`src/main/board-download-service.ts`, B16)

Replace the `reader` loop, the `out.write` promise and `out.end` with `pipeline` from `node:stream/promises`:

```ts
const body = response.body;
await pipeline(async function* () {
    const reader = body.getReader();
    for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        const chunk = Buffer.from(value);
        received += chunk.length;
        if (size && received > size) throw new Error(`Download failed: the file is larger than the declared ${size} bytes`);
        hash.update(chunk);
        // the throttled sendProgress(total) as today
        yield chunk;
    }
}, fs.createWriteStream(tempPath), { signal: controller.signal });
```

`pipeline` destroys the stream, so `out.destroy()` in the `catch` goes; the `rmSync`, checksum and cancel stay. Also call
`controller.abort()` in the `catch` so an abandoned response stops.

### 7. Comments

- `board-install.ts`: move the "Defense-in-depth path-containment guard" doc to `assertContained` in `board-install-path.ts`.
- `board-install-registry.ts`: header and `record` say that an existing id is refused (not "replace-by-id" / "moves the entry");
  "pruned on load()" gets "unless the parent folder is missing".
- `published-boards-service.ts`: delete the orphan "A board `id` becomes a folder name" block above the asset-name doc.
- `board-catalog-sources.ts`: delete the orphan "Installed boards that are tracked against this source" block above `removableSource`.

## Concerns

- **Two windows:** `navigator.locks` is recommended (step 2). All main windows share one origin and session (dev server URL,
  or `loadFile` when packaged, `renderer-window.ts`). Not measured: the implementer checks once in dev and in a packaged
  build that `navigator.locks.request` resolves; if it rejects for `file://`, drop the lock and keep the queue.
- A folder delete that fails half-way may already have removed files; the index rebuilds, the record stays unless the manifest
  is gone. Renaming the folder aside before deleting was not added.
- A record with no `path` (installed by an older version) whose entry is gone: uninstall and rename work; status and discard
  still report that the board is not in the catalog.
- A record whose whole parent folder was deleted by hand now stays in the list until Uninstall (it needs no folder).
- `catalog-install-registry.ts` also serves toolsets and site extensions until US-2473; the queue change applies to them too.
  US-2473 must keep `recordWithFiles` and `exclusive`.
- Not in this task: the `net.fetch` timeout in `published-boards-service.ts`.

## Acceptance criteria

- A Git board whose entry left the catalog can be uninstalled, renamed and deleted; its status and discard work when its
  record has `path`. Rename works for every installed board.
- No unreadable or unwritable `refresh.json` fails the source list or a refresh.
- A failed ZIP install leaves neither target nor staging folder. A failed backup delete does not fail an update.
- A download write error is a normal error; main keeps running; a body longer than `size` is stopped.
- A board whose parent folder is missing keeps its record.
- `npm run typecheck` and `npm run lint` pass. No new English catalog text.

## Tests (written, not run)

`integration-test/tests/boards/catalog/board-install-failures.test.mjs`:

| Test | On the present code |
|------|---------------------|
| a Git board removed from its catalog can still be uninstalled and renamed | fails: Uninstall keeps the folder |
| one unwritable or damaged catalog cache does not hide the other repositories | fails: the second repository row never appears (the damaged-JSON and newer-code steps already pass; they cover "Refresh repairs it") |
| a ZIP install that fails while extracting leaves no folder and the next try works | fails: the partial folder stays (Windows, `icacls`) |
| a ZIP update whose backup cannot be deleted still records the new version | fails: "cancelled or failed" (Windows) |
| an installed board stays recorded while its parent folder is missing | fails: the record is pruned |

`integration-test/tests/boards/catalog/board-download-failure.test.mjs`, "a board download that cannot write its file fails with a
message and the app keeps working" (Windows). **Run it last and alone on unfixed code:** main shows its error dialog and the
test ends by timeout.

Helper: `integration-test/tests/helpers/deny-access.mjs`. No existing test asserts behavior that changes. Not reachable by the
suite: the two-window overlap and the `load()` race (timing), the over-length body (the fixture server sends the true size).

## Files changed

| File | Change |
|------|--------|
| `src/main/board-catalog/board-checkout.ts` | record path, `dropIndex` |
| `src/main/board-catalog/board-publish.ts`, `board-release.ts` | `path` in done results |
| `src/main/board-catalog/result-store.ts`, `refresh-flow.ts` | best-effort cache writes |
| `src/main/board-download-service.ts` | `pipeline`, size limit |
| `src/main/published-boards-service.ts` | comment |
| `src/ipc/contracts/boards.ts`, `src/shared/board/board-checkout.ts`, `board-publish.ts` | `path` fields |
| `src/renderer/api/catalog/catalog-install-registry.ts` | queue, lock, `recordWithFiles` |
| `src/renderer/api/boards/board-install-registry.ts`, `board-install.ts`, `board-install-path.ts`, `board-lifecycle.ts` | steps 2, 3, 5, 7 |
| `src/renderer/api/boards/board-git-install.ts`, `board-git-publish.ts`, `board-git-adoption.ts`, `board-catalog-sources.ts` | `path`, comment |
| `src/renderer/editors/board-info/BoardSourceModel.ts` | pass `path` |

## Files that need no change

`src/main/board-catalog/catalog-service.ts` and `src/main/catalog/catalog-checkout.ts` (their `removeSource`, `requireSource`,
`install` belong to another task; `dropIndex` and `switch` are used as they are), `source-registry.ts`,
`src/main/json-file-store.ts` (`onSaveError: "warn"` exists), `src/ipc/main/board-handlers.ts` (passes the request through),
`board-version-install.ts`, `board-git-catalog.ts`, `installed-board-conflict.ts`.

## Results on the unfixed code (2026-12-23)

All 6 tests failed: the folder stayed after Uninstall; the second repository row never appeared; the partial folder stayed; the update
answered only after 30 s and failed with "Installed catalog item changed before update"; the record was dropped; the download never
answered (main stopped on its error).

## Results after the fix

All 6 passed. `navigator.locks` was checked with two hidden windows on `file://`: the second waited for the first. In dev the tests ran
with it.
