# US-2472: Main owns the install record and its transactions

[EPIC-259](../../epics/EPIC-259.md). Findings: [03-catalogs-tools.md](../../reviews/code-review-2026-12-21/03-catalogs-tools.md).

## Goal

One install record per kind and id, owned by main and written inside the same lock as the checkout. A failed step leaves
the item as it was; one bad or dead record never blocks another item.

## Background (verified at `5be08ea64`)

| Bug | State | Where |
|---|---|---|
| B1 | present | `CatalogInstallService.target` calls `fs.lstat(root)` for a mapped root; the toolset `onStale` has no catch |
| B2 | present | `catalogPublishKindService.release` requires `catalogAdoptionStore.find`; install never writes it |
| B6 | present | records hold absolute roots; `target` accepts only the bound folder |
| B8 | present | `resolve` calls `onDemandCatalogService.load(kind)` (all enabled sources) |
| B9 | present | rollback calls `switchCatalogItem`, which resolves the old ref in the live catalog |
| B10 | present | `CatalogInstallRegistry.load` saves outside `changes`; two windows do not share the list |
| B13 | present | `removeSource` leaves `catalog-adoptions.json`; publish refuses another root |
| Folder created before `try` | present | `CatalogCheckoutService.install`: `mkdir(index dir)` sits after `mkdir(root)` and outside `try` |
| `data` twice | present | `target`: `path.join(getDataFolder(), "data", "site-extensions")` |

## Landing with US-2473

This task changes the shape of `installCatalogItem` and `releaseCatalogItem` and removes `switchCatalogItem`,
`dropCatalogItemIndex`, `installParent` and `registration`. Every renderer caller is a file US-2473 rewrites or deletes,
so **do not add a shim**: implement this task, then US-2473 in the same working tree, run `npm run typecheck` once after
both, and commit them together. In between, the renderer does not type-check.

## Implementation plan

### 1. Shared contract: new `src/shared/catalog/catalog-install.ts`

```ts
export interface CatalogInstallRecord { kind: OnDemandCatalogKind; id: string; sourceKey: string; root: string; path: string;
    version: string; ref: CatalogInstallRef; commit: string; treeHash: string }   // the present file format
export interface CatalogInstallSnapshot { revision: number; records: CatalogInstallRecord[] }
export type CatalogReleaseRef = Extract<CatalogCheckoutRef, { kind: "release" }>;   // what the caller saw
export interface CatalogItemKey { kind: OnDemandCatalogKind; id: string }
export const CATALOG_TARGET_CHANGED = "CATALOG_TARGET_CHANGED";
export const CATALOG_LOCAL_CHANGES = "CATALOG_LOCAL_CHANGES";
export const CATALOG_INSTALLS_CHANGED = "CATALOG_INSTALLS_CHANGED";
export const CATALOG_FOLDER_EXISTS = "CATALOG_FOLDER_EXISTS";
export const CATALOG_ID_IN_USE = "CATALOG_ID_IN_USE";
export const CATALOG_SOURCE_UNAVAILABLE = "CATALOG_SOURCE_UNAVAILABLE";
export function sameCatalogInstall(a?: CatalogInstallRecord, b?: CatalogInstallRecord): boolean; // the nine fields
```

Errors are `codedError(code, message)`; the service channel already carries `code`. Keep these English messages
(tests match substrings): "The target catalog folder already exists.", "Tracked catalog files have local changes.".

`src/ipc/contracts/boards.ts`: the calls below, event `eCatalogInstallsChanged: EventObject<CatalogInstallSnapshot>`,
and `boardTimeoutExemptions` entries for every new call that takes a root/source lock (all but detach). Remove
`switchCatalogItem`, `dropCatalogItemIndex`. `src/ipc/main/board-handlers.ts`: one line per call.

```ts
listCatalogInstalls(): CatalogInstallSnapshot
installCatalogItem({ kind, id, sourceKey, root, ref: CatalogReleaseRef }): CatalogInstallRecord
getCatalogItemStatus({ kind, id }): CatalogCheckoutStatus
updateCatalogItem({ kind, id, commit, ref: CatalogReleaseRef }): CatalogInstallRecord
revertCatalogItem({ kind, id, commit }): void
uninstallCatalogItem({ kind, id, commit }): void
detachCatalogItems({ kind, sourceKey, ids }): void
publishCatalogItem(CatalogKindPublishRequest)                      // unchanged
releaseCatalogItem({ kind, id, commit, include, version, pullRequest?, notes? })   // new CatalogKindReleaseRequest
```

`ref` in the two requests is the release ref with `version` and `expectedCommit` (the record stores `CatalogInstallRef`).
Only release refs are installed or updated; the branch-ref resolve code is deleted.
`catalog-checkout.ts` (shared): delete `CatalogInstallRequest`, `CatalogRecordedCheckoutRequest`,
`CatalogReleaseCheckoutRequest`.

### 2. Kind descriptor (CAT-7, shared and main)

- `catalog-kind.ts`: remove `DeferredCatalogInstallSlot`, `installParent`, `registration` (also in
  `shared/board/catalog-kind.ts`). Add `interface OnDemandCatalogKindDescription extends CatalogKindDescription
  { kind: OnDemandCatalogKind; label: "toolset" | "site extension"; validateManifest(text, id): { version?: string } }`.
- `catalog-kinds.ts`: the two descriptors get that type; `validateManifest` is the body of
  `validateCatalogPublishManifest` moved here; export `onDemandCatalogKinds: Record<OnDemandCatalogKind, ...>`.
- New `src/main/catalog/catalog-install-kinds.ts`: `Record<OnDemandCatalogKind, { file: "installedToolsets.json" |
  "installedSiteExtensions.json"; itemRoot(id): Promise<string>; assertTreesSafe?(target, next, current?) }>`.
  Toolset root: `path.join(getDataFolder(), "tools", id)`; only toolsets have `assertToolsetCheckoutTreesSafe`.
  Site extension root: `path.join(await siteExtensionTrustService.getBoundFolder(), id)`; folder `undefined` (list
  locked) throws `CATALOG_TARGET_CHANGED` "The site extensions folder is not known yet." No fallback path.

| Site with a kind comparison | Change |
|---|---|
| `shared/catalog/catalog-summary.ts` `summarizeCatalogManifest` | `Record<OnDemandCatalogKind, summarizer>` |
| `shared/catalog/catalog-publish.ts` `CatalogKindPublishRequest.kind` | `OnDemandCatalogKind` |
| `main/catalog/catalog-publish-kind-service.ts` `descriptor`, `reviewFor`, `folderLabel`, `makeLocation` | `onDemandCatalogKinds[kind]`, `.label`, `Object.hasOwn(onDemandCatalogKinds, kind)` |
| `main/catalog/catalog-publish-kinds.ts` | use the record and `label`; delete unused `readCatalogPublishReleaseVersion` |
| `main/catalog/catalog-checkout.ts` `MappedCatalogCheckout.catalogKind` | `OnDemandCatalogKind` |
| `main/catalog/on-demand-catalog-repository.ts` | one `Record` of repositories built from the descriptors |
| `main/catalog/on-demand-catalog-service.ts` `load`, `catalogKindPolicy`; `ipc/main/board-handlers.ts` `loadOnDemandCatalog` | the same record |
| `main/catalog/catalog-install-service.ts`, `catalog-adoption-store.ts` | rewritten / deleted |

Publish and release keep their callback policies (CAT-3 is out of scope).

### 3. `src/main/catalog/catalog-install-store.ts` (replaces `catalog-adoption-store.ts`)

Imports `JsonFileStore`, `LockedList`, `SerialQueue`, `openWindows`, shared only. **It must not import `board-catalog/`
or the trust service** (the board catalog imports it).

- Per kind one `JsonFileStore<unknown[]>` (`validate: raw => Array.isArray(raw) ? raw : null`, notice
  `"main.dataResetCatalogInstalls"`) and one `LockedList`; one shared `SerialQueue`; `lockedMessage` "The list of
  installed catalog items is locked by another program, so nothing was changed. Close that program and try again."
- The list in memory is the raw array. `parse(kind, entry)`: the rules of today's `isInstalledRecord` plus
  `path.isAbsolute(root)`; a `tag` field becomes `ref: { kind: "release", tag }`. It returns the whole object, so extra
  fields survive. An entry that does not parse is written back unchanged and ignored.
- `read()` of a `missing` file writes `[]` (today `prepareDataFile` does; existing tests read the file). After a `tag`
  upgrade, save once (log a failure).
- API: `assertWritable(kind)`, `get(kind,id)` (any record), `list()`, `isShown(record)`,
  `replace(kind, id, expected, next)` (compare-and-swap: current `get` must equal `expected` by `sameCatalogInstall`,
  `undefined` = none, else `CATALOG_INSTALLS_CHANGED`; `next` removes every entry with that id, then appends;
  `next === undefined` removes the valid entries of the id), `hide(kind,id): release()`, `setSiteExtensionFolder(folder)`,
  `detach(kind, sourceKey, ids)`, `removeSource(sourceKey)`, `snapshot()`.
- Every write: `list.require()`, save, then assign memory, then `revision++` and `openWindows.send`.
- Shown = not hidden, and for a site extension: folder unknown, or
  `resolvedPathCompareKey(path.dirname(path.resolve(root))) === key(folder)`. A changed folder also bumps and broadcasts.
- `detach`: `ids` sorted must equal the sorted ids of **shown** records of that kind and source, else
  `CATALOG_INSTALLS_CHANGED`; remove those. `removeSource`: remove every record of the source, both kinds, no-op when none.

### 4. `catalog-checkout.ts` and loading one source

```ts
// install(target, release, recordInstall?)
if (await exists(target.root)) throw codedError(CATALOG_FOLDER_EXISTS, "The target catalog folder already exists.");
await fs.mkdir(path.dirname(target.root), { recursive: true });
await recordInstall?.();            // before the folder: a crash never leaves a folder nobody owns
await fs.mkdir(target.root);        // EEXIST → the caller removes the record
try { await fs.mkdir(path.dirname(target.index), { recursive: true }); /* read-tree, update-ref */ }
catch (error) { /* existing cleanupCreatedInstall / rmdir / dropIndex */ }
```

Boards pass no hook. `switch(...)` gets an option `localOnly` that sets `noLazyFetch: true` on its `read-tree` calls.

`on-demand-catalog-service.ts`: move the body of the `sources.map` callback to `loadOne(kind, source, displayName)` and
add `loadSource(kind, sourceKey)` (returns that source's result; no duplicate annotation). `CatalogService.requireSource`
throws `codedError(CATALOG_SOURCE_UNAVAILABLE, <same message>)` in its three `throw`s; `load` returns `undefined` on that
code instead of comparing text; `loadSource` lets it pass. Add to the policy comment: "A disabled source is not loaded, so
toolsets and site extensions are not installed or updated from it; status, revert, uninstall, publish and release still work."

### 5. `catalog-install-service.ts` (rewrite)

New `catalog-item-root.ts` owns two functions:
- `locate(record)`: pure (no file system): repo, root, `catalogIndexLocation`, `rootKey`.
- `assertSafeItemRoot(root, id): Promise<"present" | "missing">`: ENOENT → `"missing"`; else a real directory (not a
  link) named `id`, `realpath` of root and parent equal to them (`resolvedPathCompareKey`), not a drive root, and not
  equal to or above `getDataFolder()`. Else `TypeError`. `catalog-publish-kind-service` uses it (require `"present"`)
  in place of `assertSafeCatalogRoot`.

State: `active: Map<kind\0id, number>` (running transactions, counted: two can wait for the same item), `undo: Map<kind\0id, { previous?: CatalogInstallRecord; commit }>`,
a `SerialQueue` for reconcile.

**`reconcile()`** (run at the start of `list` and of every transaction, always **outside** root/source locks; lock order is
reconcile → root → source → store):
1. `folder = await siteExtensionTrustService.getBoundFolder()`.
2. Folder known: for each site-extension record whose parent differs and `folder/id` is a real directory, under the new
   root + source lock: re-read; read the old pin (`resolveCatalogIndexPin`, record as fallback); `replace` with the new
   `root` and that commit/tree; best effort: `update-ref` the new pin, `dropIndex` the old. The index is built by the next
   status (`currentCheckout` → `ensureIndex`). Folder unknown: move nothing.
3. `store.setSiteExtensionFolder(folder)`.
4. For each shown record not in `active` (site extensions only when the folder is known): root gone (`lstat` ENOENT or
   not a directory) and `dirname(root)` is a directory → under root + source lock re-read and re-check, `replace(…,
   undefined)`, `dropIndex` best effort. Other `lstat` errors and a missing parent keep the record.

A failure for one record is logged (`errMessage`) and never fails `list` or another operation.
`siteExtensionTrustService.onChange(() => void reconcile().catch(log))` is registered in the service module: it is how a
changed folder reaches the store (the renderer's `getRoot` → `bindSiteExtensionFolder` broadcasts).
`list()` = `reconcile()` then `store.snapshot()`. It is never called inside a lock. Skipping `active` items means it
never waits behind a running install.

Every transaction: check inputs (`Object.hasOwn(onDemandCatalogKinds, kind)`, `isValidId`, `isCatalogSourceKey`, git
object ids, ref shape and `ref.tag === formatTag(id, ref.version)`, absolute `root`, strings), `reconcile()`,
`store.assertWritable(kind)` before any side effect, mark `active` in `try/finally`. "Current record" means
`get` + `isShown` + `record.commit === commit`, else `CATALOG_INSTALLS_CHANGED`; read it again inside the lock.

| Call | Steps inside the root + source lock | On failure | Crash between steps |
|---|---|---|---|
| install | `requireSource(enabled:true)`; `prior = get`: shown → `CATALOG_ID_IN_USE`; tag and tree re-check (`assertTargetCurrent`); trees safe; `hide`; `checkout.install(target, release, () => replace(prior, record))`; release hide; `undo = { previous: prior }` | if the record was written: `replace(record, prior)`; the checkout removes its own files and index; release hide | after record: dead record, dropped. After mkdir / part of read-tree: record with partial folder; Remove works |
| update | `requireSource(enabled:true)`; assert root present; `currentCheckout(target, record, ensureIndex)`; ref re-check; trees safe (next, current); status → `CATALOG_LOCAL_CHANGES`; `switch`; `replace(record, next)`; `undo = { previous: { ...record, commit: current.commit, treeHash: current.treeHash } }` (`current` = what the pin says was checked out; an older version can leave a record behind its pin) | switch restores itself; a failed `replace` → `switch(next → current, localOnly)` | after switch, before record: the pin names the new tree and every operation resolves from the pin; updating again writes the record |
| revert | `undo` entry and record commit must equal `commit`. Install: `cleanupCreatedInstall(target, true)`, `replace(record, previous)` (normally `undefined`), `dropIndex` best effort. Update: status (→ `CATALOG_LOCAL_CHANGES`), `switch(…, previous, localOnly)`, `replace(record, previous)`; delete entry. No `requireSource`, no network | the record keeps naming the new release; the entry stays for a retry | same as update / a dead record |
| uninstall | `assertSafeItemRoot`; `present` → `fs.rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })`; `replace(record, undefined)`; `dropIndex`, errors only logged; delete `undo`. No `requireSource` | a failed delete keeps the record | after delete: dead record. After record: an unused index, overwritten by the next install at that root |
| publish | existing steps; `prior = get`: if other source or other root, and it is shown and its folder is not ENOENT → `CATALOG_ID_IN_USE`; after `linkCatalogCheckout`: `replace(prior, record)`; delete `undo` | as today: `dropIndex` when the record cannot be written | after push: Publish again finds identical content and records it |
| release | record = current; location from record (`id, sourceKey, root, path`); `assertSafeItemRoot`; branch = `record.ref.kind === "branch" ? record.ref.branch : source.branch`; base = `resolveCatalogIndexPin(…, record)`; after link: `replace(record, next)`; delete `undo` | a failed `replace` is thrown; **keep** the index (the pin is right, the retry writes the record) | retry Release |

Resolve for install/update happens **before** the lock (`loadSource` takes the source lock): entry by `id` (update: also
`path === record.path`), release by tag and version; a source `error` is thrown; a missing entry or a commit other than
`ref.expectedCommit` → `CATALOG_TARGET_CHANGED`. Install then requires `resolvedPathCompareKey(request.root)` to equal
main's `itemRoot(id)`, else `CATALOG_TARGET_CHANGED`; `path` is the entry's (checked by `validateCatalogEntryPath`).
`assertTargetCurrent` throws the same code. `status`: record shown, `requireSource(enabled:false)`, safe and present
root, `currentCheckout` with `ensureIndex`, `status`.

### 6. Publish service, source removal, notice

- `catalog-publish-kind-service.ts`: the record steps above (export them from the install service or the store;
  remove every `catalogAdoptionStore` use). `publish`/`release` run `reconcile()` and `assertWritable` first and mark
  `active`. A pull-request publish or release writes no record. `release` validates only the new request fields; `root`,
  `path`, `sourceKey` come from the record.
- `CatalogService.removeSource`: inside `runSource(key, …)`, first line `await catalogInstallStore.removeSource(key)`.
- `data-file-notices.ts`, `shared/i18n/en/main.ts`: replace `dataResetCatalogAdoptions` by
  `dataResetCatalogInstalls` with the **same English text**. In each of the 17 `assets/languages/*.lang.json` rename the
  `main.dataResetCatalogAdoptions` key in the message and hash maps (the hash does not change); `npm run i18n:check`.
- Delete `catalog-adoption-store.ts`. `catalog-adoptions.json` stays on disk, not read or written.

## For US-2473 (renderer)

- Mirror: `MainSnapshotMirror<CatalogInstallSnapshot>` with `revisionOf`. The lifecycle `load` uses `reload()`, so each
  view open or Refresh runs the dead-record check.
- Site extensions: call `siteExtensionStore.getRoot()` (binds the folder) before listing or installing.
- Install sends the confirmed `root`; then check, trust; on failure `revertCatalogItem`. No record or index code.
- Uninstall: `uninstallCatalogItem`, then revoke trust. Publish: main writes the record; the renderer only adds toolset
  trust when missing. Release: `{ kind, id, commit, include, version, pullRequest, notes }`; no record update.
- `CatalogInstalledRecord` types and `installedToolsets.json` / `installedSiteExtensions.json` access leave the renderer.

## Older version on the same profile

It reads and writes the same two files (all records this task writes are valid for it). It drops entries it does not
understand, shows a site-extension record that this version hides, and knows nothing new in `catalog-adoptions.json`: an
item first published or released by the new version outside the default folder cannot be updated or removed there
(its own "not an authorized mapped root"), and it refuses Release for new installs, as before (B2).

## Concerns

1. **Older version and in-place publish** (above). Recommendation: accept; the design says the adoption file is not written.
2. The design's order "folder, record, checkout" is read as parent folder, record, item folder, checkout.
3. A dead record makes `list` wait for the source lock, which a slow fetch of that source can hold. Only dead or moved
   records do this.
4. Moving only the contents of the extensions folder and listing before the setting changes drops the record (parent
   exists). The extension stays as a local one.
5. A crash in the middle of `read-tree` during update leaves tracked changes; Update is refused until the item is removed
   (Discard is CAT-8).
6. Contract additions: the request `ref` carries `expectedCommit` and `version`; code `CATALOG_SOURCE_UNAVAILABLE`.

## Acceptance criteria

- [ ] An item published in place can be removed, and after a hand-deleted folder every catalog function works.
- [ ] An item installed from a catalog can be released.
- [ ] A changed extensions folder: install works there; a copied item can be removed; a moved one updated.
- [ ] A refused update goes back with local objects, also for a branch record.
- [ ] Installing from one source does not fetch another.
- [ ] `tag` records load; unknown entries stay in the file; a locked file refuses changes and is read again.
- [ ] Publish from a new folder works after source re-add and after the old folder is gone.
- [ ] `npm run typecheck`, `npm run lint`, `npm run i18n:check` pass (after US-2473).

## Tests (written first, not run)

Helper `integration-test/tests/helpers/catalog-items.mjs`.

| File | Test name starts "US-2472 …" | Bug | Expected failure now |
|---|---|---|---|
| `tools/catalog/install-record.test.mjs` | a toolset published in place outside the tools folder is removed… | B1 | record never leaves |
| | publish works again from a new folder… | B13, B1 | "already mapped from another local folder" |
| | a toolset installed from a catalog can be edited and released | B2 | "verified catalog mapped root" |
| | installing from one repository does not fetch another one | B8 | the second clone has the new tag |
| | a record with the old tag format loads and an unknown entry stays… | format | unknown entry dropped |
| `browser/site-extensions/install-record.test.mjs` | a site extension installed from a catalog can be edited and released | B2 | as above |
| | a changed extensions folder can be installed into, and a copied folder can be removed | B6 | no install dialog |
| | a moved extensions folder keeps the catalog record and can be updated | B6 | record dropped |
| | a refused update of a published extension goes back… | B9 | "Rollback failed", files stay new |

Existing tests need no rewrite. Not covered: "the remote disappears between checkout and revert" (no hook for that moment;
the branch-record test covers the local-only path), B10 (two writes cannot be overlapped on purpose), a locked record file,
crashes.

## Files changed

| File | Change |
|---|---|
| `src/shared/catalog/catalog-install.ts` | new |
| `src/shared/catalog/{catalog-kind,catalog-kinds,catalog-summary,catalog-publish,catalog-checkout}.ts`, `src/shared/board/catalog-kind.ts` | descriptor, requests |
| `src/main/catalog/{catalog-install-store,catalog-install-kinds,catalog-item-root}.ts` | new |
| `src/main/catalog/catalog-install-service.ts` | rewrite |
| `src/main/catalog/{catalog-checkout,catalog-publish-kind-service,catalog-publish-kinds,on-demand-catalog-service,on-demand-catalog-repository}.ts` | as above |
| `src/main/catalog/catalog-adoption-store.ts` | delete |
| `src/main/board-catalog/catalog-service.ts` | coded error, removeSource |
| `src/ipc/contracts/boards.ts`, `src/ipc/main/board-handlers.ts` | contract, handlers |
| `src/main/data-file-notices.ts`, `src/shared/i18n/en/main.ts`, `assets/languages/*.lang.json` | notice key |
| `integration-test/…` (three files above) | tests |

## Files that need no change

`catalog-index-store.ts`, `catalog-release.ts`, `catalog-publish.ts`, `catalog-repository.ts`, `catalog-remote-update.ts`,
`catalog-tree-builder.ts`, `toolset-checkout-policy.ts`, `board-checkout.ts` and the rest of boards,
`site-extension-trust-service.ts`, `json-file-store.ts`, `locked-list.ts`.

## Results on the unfixed code (2026-12-23)

All 9 tests failed for the reason in the table. The B1 test also proved the wider effect: with its dead record in the profile,
every later toolset install, publish and update in the same run failed with `ENOENT ... lstat`.

## Results after the fix

All 9 passed. Two corrections in the tests: a toolset folder is complete before it is registered (the app reads the manifest at
registration and does not watch the folder), and the Site extensions tab is refreshed before the update button is expected. Changed in
review: a folder replaced by a link keeps its record; removing an item whose folder was deleted by hand succeeds; the record follows a
moved extensions folder also when the clone is gone.
