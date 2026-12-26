# US-2620: A bad repository entry costs only itself

Epic: [EPIC-282](../../epics/EPIC-282.md). Finding: CAT2-B12.

## Goal

An entry of the repository list that cannot be read stays in the file, is skipped, and the user is told. The other
repositories keep working. A clone folder is deleted only when a marker in it proves that an add or a removal made it
disposable.

## Background

- `src/main/catalog/catalog-source-registry.ts`: `board-catalog-sources.json`, `{ version: 2, sources: [{ key, url,
  branch, name?, enabled }] }`, in a `JsonFileStore`. `validateRegistry` reads it. `loadStore` seeds the default when the
  status is `missing` or `invalid`, saves a `dirty` value, and throws on `locked`. Every mutation rewrites the validated
  projection, so unknown fields are lost.
- `src/main/catalog/catalog-source-service.ts`:
  - `initialize()` caches `initializeOnce()`: list the sources, then `cleanupOrphanSourceDirectories`, which removes
    every `data/board-sources/<key>` whose key is not in the list. It runs from `CatalogScheduler` (5 s after start, not
    in test instances) and from `addSource`.
  - `addSource`: `reserveNewSource`, then under `catalogOperationQueue.runSource` the first refresh and
    `registry.commitStagedSource`; a failure goes to `rollbackStagedAdd`, which removes `board-sources/<key>`.
  - `removeSource`: `catalogInstallStore.removeSource`, `fs.rm` of the folder, then `registry.removeSource`.
- A source folder holds `catalog.git` (with `board-index/`, `catalog-index/` and the installed pins) and `refresh.json`.
  Writers: `CatalogRepository.ensureClone`, `catalog-index-store.ts`, `board-catalog/result-store.ts`.
  `catalogRepositoryDirectory(key)` (`catalog-repository.ts`) and `CatalogSourceService.sourceDirectory` spell the path.
- The key is `sha256([url, branch])`, so adding the same repository again gives the same folder.
- `catalog-install-store.ts` is the pattern for kept entries: the raw array is held and written back; a parser projects it.
- `storage/data-file-notices.ts` queues messages until a window is ready.
- A record of a repository that is not listed shows the key instead of the name (`ToolsetCatalogSurface.row`,
  `CatalogSearchView`, `catalogSourceName`).

## Findings

| Claim | Result |
|---|---|
| One bad entry resets the list | Confirmed. `validateRegistry` returns `null`; `JsonFileStore` moves the file aside; `loadStore` saves the default alone. |
| The next cleanup deletes all other clones and their indexes | Confirmed. `cleanupOrphanSourceDirectories` trusts the reset list. |
| Items show a hex key | Confirmed (`?? record.sourceKey`). |
| Same result for a file without the default, or with `version` other than 1 and 2 | Confirmed, not named by the review. |
| A failed add deletes a folder that was there before | Confirmed. `rollbackStagedAdd` removes it unconditionally. |
| `initialize()` keeps a failed result | Confirmed, not named by the review. A locked list at the first add makes every later add fail until restart. |
| A removal that cannot delete a file leaves a half-deleted clone listed | Confirmed by the code order (`fs.rm` before `registry.removeSource`). |

**One change to the epic design.** A removal marker has no use in the present order (delete, then unlist): the folder is
still listed after a crash, and a listed folder is never cleaned up. The order becomes **mark, unlist, delete**. A crash
or a locked file after the unlist leaves an unlisted, marked folder, which the next start finishes.

## Design

### Which entries are read (owner: new `src/main/catalog/catalog-source-list.ts`, pure, no I/O)

| Case | Read | In the file |
|---|---|---|
| Not JSON, root not an object, `version` not an integer >= 1, `sources` not an array | List reset to the default, as today | File kept as `.bad` and reported |
| Wrong field type, unsafe URL or branch, bad `name`, `enabled` not boolean, not an object | Skipped | Kept |
| `key` is not `catalogSourceKey` of `url` + `branch` | Skipped | Kept |
| Same repository as an earlier good entry | Skipped; the first good one wins | Kept |
| Valid entry with extra fields | Used | Extra fields stay |
| `version` > 2 | Read with the version 2 rules | `version` and unknown top-level fields stay |
| `version` 1 | Good entries get `enabled: true`, a `name` field is dropped; bad entries untouched | Saved as version 2 |
| No good entry for the default repository | A default entry is added at the index of the first skipped default entry, else at the end; `enabled: false` of that entry is taken over | Saved; no reset, no `.bad` |

Good entries keep their relative order.

Changes to the file:

| Operation | Effect on the raw array |
|---|---|
| Add | Append. A skipped entry of the same repository stays (the new good entry wins over it). |
| Enable, disable | `{ ...raw, enabled }` of the good entry. |
| Move | Swap the raw positions of the two neighbouring **good** entries. Skipped entries keep their index. |
| Remove | Drop every entry whose `url` + `branch` is that repository, good or skipped: the user named it. Others stay, also one whose `key` field equals the removed key. |

### Clone folders (owner: new `src/main/catalog/catalog-source-folder.ts`)

- `sourceFoldersRoot()`, `catalogSourceFolder(key)`; `catalogRepositoryDirectory` uses the latter.
- Marker: a file `discard-allowed` in `board-sources/<key>/`. Its content is `add` or `removal` (for diagnosis only).
- `claimSourceFolderForAdd(key, listed): Promise<boolean>`: `true` when this add made the folder. `listed` is
  `(await registry.listedKeys()).has(key)`, asked by the service inside the source lock. A key that is not registered can
  still be listed by a skipped entry, and its clone can hold the indexes of installed items.
  1. Folder there and marked: when `listed`, the marker is stale: remove it, keep the folder, return `false`. Else
     `deleteSourceFolder(key)`; an error fails the add.
  2. Folder there, not marked: return `false`.
  3. Else `mkdir`, write the marker with flag `wx`, return `true`. If the write fails, `rmdir` and throw.
- `markSourceFolderForRemoval(key)`: nothing when the folder is missing or is a link; else write the marker.
- `keepSourceFolder(key)`: remove the marker. `keepAllSourceFolders()`: the same for every key folder; a failure is
  warned and does not stop the others.
- `isSourceFolderDisposable(key)`.
- `deleteSourceFolder(key)`, marker last so that a cut deletion can be finished:

```ts
const info = await lstatOrUndefined(folder);
if (!info) return;
if (!info.isDirectory()) { await fs.rm(folder, { force: true }); return; } // a link is unlinked, not followed
for (const name of await fs.readdir(folder)) {
    if (name !== MARKER) await fs.rm(path.join(folder, name), { recursive: true, force: true, maxRetries: 3 });
}
await fs.rm(path.join(folder, MARKER), { force: true });
await fs.rmdir(folder);
```

`fs.rm` recursive does not follow links or junctions inside (checked with Node on Windows: the target of a junction in the
removed folder stays; `fs.rm` without `recursive` on a junction unlinks only the junction). The clone is a bare
repository, so Electron's asar patch does not matter here.

### Rules

- A folder is deleted by the cleanup only when it is marked **and** its key is not listed. "Listed" is every entry of the
  file, good or skipped: its `key` field when it is a key, and the key computed from its `url` + `branch` when they parse.
- A marker on a listed folder is stale and is removed.
- When the list is seeded (`missing` or `invalid`), all markers are removed **before** the seeded list is saved. So a
  reset deletes no clone, in this session or later. A crash between the two gives `missing` again, which repeats it.
- A locked list: `load` throws, nothing is written or deleted, and the next call reads again.

### Telling the user (owner: registry `loadStore`)

After a successful load, one `dataFileNotices.report` when skipped entries exist whose repository has no good entry.
`loadStore` succeeds once per start, so there is at most one message. A skipped duplicate is only `console.warn`ed.

- Name of an entry: `catalogSourceDisplayName(source)` of the parsed `url` + `branch`, without the stored `name`. It holds
  path parts and host only, so no user name or password of a URL. An entry whose URL does not parse has no name.
- `main.dataCatalogRepositoriesUnreadable`: `Entries in the repository list could not be read: {count} ({repositories}). They are not used and stay in the file {copy}`
  (at least one has a name; names are unique, joined with `, `).
- `main.dataCatalogEntriesUnreadable`: `Entries in the repository list could not be read: {count}. They are not used and stay in the file {copy}`
- `{copy}` is the full path of the list file.

## Implementation plan

1. [x] **Tests** (below), run on the unfixed code.
2. [x] **`catalog-source-folder.ts`** (new), as above. `catalog-repository.ts`: only the body of `catalogRepositoryDirectory`
   becomes `path.join(catalogSourceFolder(key), "catalog.git")`; the key check stays.
3. [x] **`catalog-source-list.ts`** (new). It replaces `validateRegistry`. Move
   `catalogSourceKey` here too and re-export it from the registry, so importers do not change and there is no cycle.
   - `interface SourceListDocument { version: number; sources: unknown[]; [field: string]: unknown }`
   - `parseSourceList(raw, ctx): SourceListDocument | null` (version 1 upgrade and default entry, both `markDirty`)
   - `readSourceEntries(doc): { good: { index: number; record: CatalogSourceRecord }[]; skipped: { name?: string; shadowed: boolean }[] }`
   - `listedSourceKeys(doc): Set<string>`
   - `appendSource`, `removeRepositoryEntries(doc, identity)`, `patchSourceEntry(doc, index, patch)`,
     `swapSourceEntries(doc, a, b)`: each returns a new document.
4. [x] **`catalog-source-registry.ts`**: the store type becomes `SourceListDocument`, `validate: parseSourceList`.
   `listSources`, `getSource` and `assertUnique` use the good records. The four mutations edit the raw document with the
   helpers; `moveSource` checks the boundary on the good list. One private `save(document)` does `store.save` and sets
   `this.loaded`. Add `listedKeys()`. `loadStore`:

```ts
if (loaded.status !== "ok") {
    await keepAllSourceFolders();          // a reset list proves nothing about ownership
    await store.save(seeded);
    return seeded;
}
if (loaded.dirty) await store.save(loaded.value);
this.reportSkipped(loaded.value);
return loaded.value;
```

5. [x] **`data-file-notices.ts`**: the two keys; `DataFileNoticeParams` gets `count?: number; repositories?: string`.
   **`src/shared/i18n/en/main.ts`**: the two messages. The `.bad` message stays.
6. [x] **`catalog-source-service.ts`**:
   - `initialize`: clear `this.initialization` when it rejects.
   - `cleanupOrphanSourceDirectories()` (no argument). `ENOENT` and enumeration errors as today. For every directory
     entry with a valid key:

```ts
await catalogOperationQueue.runSource(key, async () => {
    if (this.phases.has(key)) return;
    if ((await this.registry.listedKeys()).has(key)) { await keepSourceFolder(key); return; }
    if (!await isSourceFolderDisposable(key)) return;
    await deleteSourceFolder(key);
    this.content.forget(key);
}).catch(warn); // one folder that cannot be deleted does not fail adding a repository
```

     `initializeOnce` still calls `listSources()` first, so a locked list stops the cleanup.
   - `addSource`, inside the source lock:

```ts
let made = false;
try {
    made = await claimSourceFolderForAdd(staged.key, (await this.registry.listedKeys()).has(staged.key));
    ... refresh, commitStagedSource as today ...
    await keepSourceFolder(staged.key).catch(warn); // the add is stored; never turn it into a failure
    ...
} catch (error) {
    return this.rollbackStagedAdd(staged, made, error);
}
```

   - `rollbackStagedAdd(staged, made, error)`: the "registered" guard and `content.forget` stay;
     `if (made) await deleteSourceFolder(staged.key)`. A kept folder keeps its clone and indexes.
   - `removeSource`, inside the source lock:

```ts
await catalogInstallStore.removeSource(key);
await markSourceFolderForRemoval(key);
try { await this.registry.removeSource(key); }
catch (error) { await keepSourceFolder(key).catch(warn); throw error; }
this.content.forget(key);
await deleteSourceFolder(key).catch(warn); // unlisted and marked: the next start finishes it
```

   - Remove `sourceDirectory`.
7. [ ] (left for the end of the epic) `doc/architecture/board-catalogs.md` ("Sources"): kept entries, the marker, the deletion rule.

### What happens when a step fails or the app stops

| Point | State | Next |
|---|---|---|
| Add: after `mkdir`, before the marker | Empty unmarked folder | Stays; a later add uses it |
| Add: marker written, clone or refresh cut | Marked, unlisted | Cleanup deletes it; a later add deletes it first |
| Add: list stored, marker not removed | Marked, listed | Cleanup removes the marker |
| The same, and the entry is damaged later, then the repository is added again | Marked, listed as a skipped entry | The claim removes the marker and keeps the folder |
| Add fails, folder made by it | Folder deleted | If the delete fails: still marked, cleanup finishes |
| Add fails, folder was there | Untouched | |
| Removal: records dropped, marker write fails | Listed, clone intact, error shown | User repeats (records stay detached, as today) |
| Removal: marked, list write fails or app stops | Listed, clone intact | Marker removed at once or by cleanup |
| Removal: unlisted, delete fails or app stops | Marked, unlisted | Removal reports success; cleanup finishes |
| Seed: markers removed, save fails | File still missing | Repeated |

### Old versions on the same profile

- An old version never deletes less than today: with a skipped entry in the file it still resets and deletes the clones.
  This cannot be fixed from the new version.
- It writes no marker, so a folder it made is never deleted by the new cleanup.
- It ignores the marker file. A stale marker on a source that it registered is removed by the new cleanup (listed).

### Shared places with other tasks

- **US-2615, `CatalogRepository.ensureClone`** (clone beside, then rename). Contract: the temporary clone is made
  **inside** `board-sources/<key>/`, so deleting the source folder also removes it, and the marker of the add covers it.
  It must not be named `discard-allowed`. `ensureClone` never deletes the source folder or the marker (it keeps
  `mkdir` recursive, which accepts the folder that the claim made), and removes its own stale temporary folder before it
  clones, because a kept folder is not cleaned. The claim runs before the first refresh, so `ensureClone` needs no flag.
  This task changes only `catalogRepositoryDirectory` in that file.
- **US-2615, unpatched-`fs` folder removal**: `deleteSourceFolder` does not need it.
- **US-2614 and others**: `data-file-notices.ts` and `en/main.ts` get keys from more than one task; append only.

## Tests

File: `integration-test/tests/tools/tools-hub/repositories.test.mjs`. Helpers in that file: `listPath(ctx)`
(`data/board-catalog-sources.json`), `sourceFolder(ctx, key)` (parent of `repoPathFor`), `rowKeys(ctx)`. The file is edited
in the `ctx.restartApp` callback. Each test restores the original list text with a restart and removes its sources,
folders, `.bad` copies and alerts in `finally`. The cleanup is triggered as a user triggers it: by adding another fixture
repository (the scheduler does not run in test instances). All require `launch`, `git`. The module id is
`tools/tools-hub` (`--area tools/tools-hub --test "US-2620" --with git`).

The messages about the list are persistent and cover the "Add repository" button, so a test that expects one waits for it
and then closes the alerts before it adds a repository. `addSourceThroughSettings` (`helpers/git-catalog.mjs`) now also
returns `error`, the dialog text of a refused add.

1. **`US-2620: a damaged entry costs only itself`**. Add A and B. Restart with `x-note` on A's entry and
   `enabled: "yes"` on B's. Expect rows default and A, not B; no `.bad`; one alert that names `catalog.test/<slug of B>`.
   Add C: B's clone exists. Move A up, disable and enable A: B's raw entry is unchanged and `x-note` stays. Add B again
   through the dialog: succeeds, its row appears. Before B is added again, create
   `discard-allowed` and a file `catalog.git/us2620-keep` in B's folder (without a restart: the cleanup of this session ran
   when C was added, so only the claim sees the marker): after the add the file is still there and
   the marker is gone. Remove B: no entry with B's URL is left, B's folder is gone.
   Unfixed: the list is reset, A's row is missing.
2. **`US-2620: an unreadable list deletes no clone, and adding again reuses it`**. Add A, install a toolset from it, note
   the files of `catalog.git/catalog-index`. Restart with `{"cut` in the list. Expect the default only, one `.bad`, the
   alert. Add C: A's folder exists. Restart, add D: A's folder still exists. Add A again with the same name: the index
   file is the same, the Tools row shows A's name, and `tools.catalog.search` lists the item under A's key
   (`tools.catalog` has no status member).
   Unfixed: A's folder is gone after the first add.
3. **`US-2620: a newer list without the default repository is read`**. Add A. Restart with `version: 3`, a top-level
   field, the default entry removed. Expect default and A, no `.bad`; `version` 3 and the field stay after a move.
   Unfixed: A is gone, `.bad` exists.
4. **`US-2620: only a marked folder is cleaned up`**. In a restart callback create `board-sources/<key1>` with
   `discard-allowed` and a file (an add cut off), and `board-sources/<key2>` with a file only. Add A: key1 is gone,
   key2 stays. Unfixed: key2 is deleted.
5. **`US-2620: a failed add keeps a clone that was there`**. Add A. Restart with a cut list. Delete the fixture remote.
   Add A again: the dialog shows an error; `catalog.git` of A exists. Also add an unknown URL: no folder is left.
   Unfixed: A's clone is gone.
6. **`US-2620: a removal with a locked file is finished at the next start`** (`windows`). Add A. `lockFile` on A's
   `catalog.git/config`. Remove A: the row is gone; the folder and `discard-allowed` exist. Release, restart, add B: A's
   folder is gone. Unfixed: the removal reports an error and A stays listed.
7. **`US-2620: a removal that cannot mark the folder deletes nothing`** (`windows`). Add A. `denyAccess(folder, "(WD)")`.
   Remove A: an error is shown, the row stays, `catalog.git/config` exists. `restoreAccess`, remove again: gone.
   Unfixed: the first removal deletes the clone.
8. **`US-2620: a locked list is read again`** (`windows`). Restart with `lockFile(list)` held. Try to add A: it fails;
   release; the file bytes are unchanged. Add A again in the same session: succeeds. Unfixed: the second add fails
   (cached rejection).

Not tested: a process stop between two steps of one operation (the states are those of tests 4 and 6); a failed list write
after the marker.

## Test results

Run on the unfixed code; 0 skipped. No test passes before the fix.

| Test (`US-2620: ...`) | Result | Failure |
|---|---|---|
| a damaged entry costs only itself | Fails | `["38ce9eeca953d568"].toContain <key of A>`: only the default is listed |
| an unreadable list deletes no clone, and adding again reuses it | Fails | `Expected false toBe true`: A's clone is gone after C is added |
| a newer list without the default repository is read | Fails | `["38ce9eeca953d568"].toContain <key of A>` |
| only a marked folder is cleaned up | Fails | `Expected false toBe true`: the unmarked folder was deleted |
| a failed add keeps a clone that was there | Fails | `Expected false toBe true`: A's clone is gone |
| a removal with a locked file is finished at the next start | Fails | `{"listed": true, "error": "Could not remove catalog source <key>: EBUSY: resource busy or locked, unlink '...catalog.git\config'"}`, expected `{"listed": false, "error": ""}` |
| a removal that cannot mark the folder deletes nothing | Fails | `{"listed": false, "clone": false}`, expected `{"listed": true, "clone": true}` |
| a locked list is read again | Fails | second add: `Could not refresh the catalog. Detail: Catalog source registry could not be read.` |

The steps after each failing assertion did not run on the unfixed code.

After the fix: the eight tests pass, 0 skipped (run `US-2620-final`). The existing tests of the area that match `--test "Search"` pass too (11 passed, 0 skipped).

One test helper was wrong and is corrected: `removeAndSettle` returned at once on the error that an earlier removal had
left in the status line, so the second removal of test 7 was read before it ran. It now waits for a row that is gone or
for another error text.

## Concerns

| Concern | Decision |
|---|---|
| A skipped default entry stays beside the restored one | Accepted. It is shadowed, so it is not reported. |
| A skipped entry's clone is never removed | Intended: it is listed. |
| Marker-less leftovers accumulate (after a reset, or from an old version) | Accepted. Nothing proves ownership. |
| Removal succeeds although the folder stays | Accepted: the repository is gone for the user; the next start finishes. A new add before that deletes the marked folder first. |
| A corrupt kept clone is removed by `CatalogRefreshFlow` and cloned again, also during a failed add | Unchanged behaviour. Out of scope: the clone is unusable. |
| Junction in place of a source folder | The cleanup skips it (not a directory); a removal unlinks it only. |
| `window.persephone` | No change, no bridge bump. |

## Acceptance criteria

- A bad, duplicate or newer entry is kept in the file; all other repositories work; at most one message per start.
- Extra fields, the file version and the order of good entries survive every list operation.
- A missing default returns without a reset.
- After a reset no clone is deleted, in that session or later.
- The cleanup deletes only marked, unlisted folders.
- A failed add removes only a folder that it made.
- A locked list is not written, and is read again.
- `npm run typecheck`, `npm run lint`, the eight tests.

## Files changed

| File | Change |
|---|---|
| `src/main/catalog/catalog-source-folder.ts` | New: folder path, marker, deletion |
| `src/main/catalog/catalog-source-list.ts` | New: parsing and editing the list document |
| `src/main/catalog/catalog-source-registry.ts` | Raw document, kept entries, disarm on reset, notice |
| `src/main/catalog/catalog-source-service.ts` | Claim, rollback, removal order, cleanup, `initialize` |
| `src/main/catalog/catalog-repository.ts` | `catalogRepositoryDirectory` uses the folder owner |
| `src/main/storage/data-file-notices.ts` | Two keys, two parameters |
| `src/shared/i18n/en/main.ts` | Two messages |
| `doc/architecture/board-catalogs.md` | Rules of the list and of the folders |
| `integration-test/tests/tools/tools-hub/repositories.test.mjs` | Eight tests |

No change: `json-file-store.ts`, `catalog-install-store.ts`, `board-catalog/result-store.ts`, `catalog-scheduler.ts`,
`data-temporaries.ts`, `src/renderer/**`, `src/shared/catalog/catalog-source.ts`.
