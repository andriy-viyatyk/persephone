# US-2618: Items behind links, and items moved in their repository

Epic: [EPIC-282](../../epics/EPIC-282.md). Findings: CAT2-B7, CAT2-B13 of
[03-catalogs-tools.md](../../reviews/code-review-2026-12-24/03-catalogs-tools.md). This is a security check.

## Goal

A toolset or extension that is reached through a link or a mapped drive can be updated, published, released and removed. Nothing outside
the item's folder is written or deleted through a link inside it. An item that its repository moved gets updates again, and a release from
the old path is refused before anything is pushed.

## Background (verified in the current code)

- `assertSafeItemRoot` (`src/main/catalog/catalog-item-root.ts`) refuses an item when `realpath(item) != item` **or**
  `realpath(parent) != parent`. It is used by status, update, revert, uninstall (`catalog-install-service.ts`) and by publish, release and
  the review list (`requireItemFolder`, `catalog-publish-kind-service.ts`). Install does not use it. Boards do not use it.
- `locate`, `catalogIndexLocation` and the root lock key use the stored (lexical) path. That stays.
- Git is run with `--git-dir`, `--work-tree` and a private `GIT_INDEX_FILE`. `read-tree -u` is in `catalog-checkout.ts` (`install`,
  `switch`), `board-checkout.ts` (`install`, `discard`) and `catalog-release.ts` (`updateCatalogFolderToTip`). US-2615 moves all of them
  into `CatalogCheckoutService.materialize`.
- `cleanupCreatedInstall` calls `lstat`, `readFile` and `rm` on `root + index path`. These follow a link in a folder on the way.
- `snapshotFolder` (`catalog-tree-builder.ts`) calls `lstat` on every tracked path. `ENOENT` means "deleted by the user".
  `buildFolderTree` already refuses a present file behind a link ("traverses an unsafe directory").
- `updateCandidate` (`src/renderer/api/catalog/catalog-release-selection.ts`) and `resolveRelease` (main) both require
  `entry.path === record.path`.
- A release entry's `treeHash` is read at `<tag commit>:<path the catalog lists now>` (`resolveManifestLocations`,
  `catalog-repository.ts`). After a move, releases tagged before it have no tree and are not offered. Releases tagged after it are.
- Boards: `BoardCheckoutService.switch` takes `catalogPath ?? recorded path` and returns the new path. This task does the same.

### Git on Windows and junctions (checked with the bundled Git 2.56.1, own junctions)

| Case | Result |
|------|--------|
| Tracked folder replaced by a junction; `ls-files --others`, `diff-files` | Git looks through it. Outside files are listed as item files. No link is reported. |
| `read-tree -u -m` that changes files under it | **Writes and creates files outside.** |
| `read-tree -u -m` or `--reset` that removes the folder | **Deletes the outside files of the tree, then removes the junction.** |
| `read-tree -u --reset`, `checkout-index -f` | **Overwrites changed outside files.** |
| Untracked junction where the new tree adds a folder | **Writes into it.** |
| Junction where the tree has a **file**; `--reset` or `checkout-index -f` | **Deletes everything inside the junction's target, recursively.** `diff-files` reports `D`, so a board offers Discard, which runs `--reset`. |
| `read-tree -n` (dry run) | Passes. It does not protect. |
| Work tree on a `subst` drive or under a junction | Works normally. |
| Node `fs.rm` recursive over a folder with a junction | Removes the junction only. |
| Node `lstat` of a junction / of a path through it | A link / a normal file. |

So Git never protects. The app must look for links itself before every operation that changes files.

## Findings

| Finding | Verdict | Cause and trigger |
|---------|---------|-------------------|
| CAT2-B7 | Confirmed | The parent comparison. `site-extensions.path` behind a junction, a mapped drive or `subst`, or a linked home folder: install works; status, update, publish, release and remove fail. `fs.promises.realpath` turns a `subst` path into the target path (checked). |
| CAT2-B13 | Confirmed | Both path comparisons. The repository moves `tools/x` and tags a new release: no offer, no message. |
| New 1 (data loss) | Confirmed with Git | A link inside an item: see the table. Toolset, extension and board update, rollback, revert, board discard, release rebase. |
| New 2 (data loss) | Confirmed by code | `cleanupCreatedInstall` (install failure, revert of an install) deletes outside files with matching bytes through a link. |
| New 3 (data loss on the remote) | Confirmed by code | Release with a tracked folder linked to an empty or unreachable folder: every file under it is pushed as deleted. |
| New 4 | Confirmed with Git | The review list shows outside files behind a junction, ticked; publish then fails with a text about an "unsafe directory". |
| New 5 | Follows from the fix of B13 | `currentCheckout` reads `<pinned commit>:<record.path>`. When an update to a moved path stops between the pin and the record (crash), the old path is not in the new commit: status and update fail for ever. If the old path still exists there, the base tree is wrong. |

## Design

### Owners

- **Item root rule:** `assertSafeItemRoot` (`catalog-item-root.ts`).
- **Link-inside rule:** new module `src/main/catalog/catalog-item-links.ts`. No other module looks for links in an item.
- **Where the files of an item come from:** `resolveCatalogCheckout` (`catalog-index-store.ts`).
- **Offer and resolve rule for a moved item:** `catalogEntryOfItem` (`src/shared/catalog/catalog-update.ts`).
- **Delete or keep:** `catalogFolderRemoval` (`src/shared/catalog/catalog-install.ts`), as today.

### Folder layouts after the change

"ok" = works and touches only the item's folder.

| Layout | Install | Status | Update | Publish | Release | Remove | Outside the item |
|--------|---------|--------|--------|---------|---------|--------|------------------|
| Plain folder | ok | ok | ok | ok | ok | ok | nothing |
| Extensions or tools folder is a junction | ok | ok | ok | ok | ok | ok | nothing |
| A parent further up is a junction or symlink (linked home) | ok | ok | ok | ok | ok | ok | nothing |
| Mapped drive (real path is UNC), `subst` | ok | ok | ok | ok | ok | ok | nothing |
| Item folder itself is a junction or symlink (also a dangling one) | refused: the folder exists (dangling: `mkdir` fails, record taken back) | refused | refused | refused | refused | refused; record stays; deleting the link by hand drops the record | nothing |
| Replaced by a junction after the install | n/a | refused | refused | refused | refused | refused | nothing |
| A folder inside is a junction, on a path of the release tree | n/a (new folder) | ok; names and sizes behind it are read, never returned as changes | refused, names the path | files behind it are not listed | refused, nothing pushed | ok; the junction is removed, its target stays | read only (status) |
| A folder inside is a junction, on no path of the tree (`node_modules`) | n/a | ok | ok | files behind it are not listed | ok | ok; target stays | nothing |
| A tracked file is replaced by a junction or symlink | n/a | reports `D`/`T` | refused | not listed | refused | ok; target stays | nothing |
| A release tree has a symlink entry (Linux) and the disk has that link | ok | ok | ok: Git replaces the link itself | as today | as today (refused: not a regular file) | ok | nothing |
| A link changes between the check and the Git call | | | not closed | | | | see Concerns |
| Two paths to one item (junction path and real path) | the second is another root: refused by the id in use | | | refused: id in use | | | nothing |
| Data folder is inside the item through a link | | refused | refused | refused | refused | refused | nothing |
| Record edited by hand: drive root | | refused (name is not the id) | refused | | refused | refused | nothing |
| Record edited by hand: UNC path with the right name | | reads that folder | writes only tracked files of the release, only when unchanged | | | toolset outside the tools folder: kept; extension outside the bound folder: record not shown | the named folder only |
| Record edited by hand: a user's folder with the right name | | reads it | "local changes" unless it is an unchanged checkout | | | toolset: **kept** (step 2); extension: not shown | nothing deleted |

## Implementation plan

Do this after US-2615, US-2616 and US-2617. Line numbers will have moved; use the symbols.

### 1. Item root rule (`catalog-item-root.ts`)

`assertSafeItemRoot` keeps its result type.

```ts
const resolved = path.resolve(root);
if (info.isSymbolicLink()) throw codedError(CATALOG_ITEM_LINKED, resolved);
if (!info.isDirectory()) throw new TypeError(NOT_ITEM_FOLDER);
const [real, realParent, realData] = await Promise.all(
    [resolved, path.dirname(resolved), getDataFolder()].map((value) => fs.realpath(value)));
if (path.basename(resolved) !== id
    || resolvedPathCompareKey(real) !== resolvedPathCompareKey(path.join(realParent, id))
    || resolved === path.parse(resolved).root || real === path.parse(real).root
    || isPathInside(resolved, getDataFolder()) || isPathInside(real, realData)) throw new TypeError(NOT_ITEM_FOLDER);
```

`NOT_ITEM_FOLDER` is today's text. The returned state and all later paths stay lexical, so index names and lock keys do not change.
`CATALOG_ITEM_LINKED` and `CATALOG_LINKED_PATH` and `CATALOG_ITEM_MOVED` go into `catalog-install.ts`.

### 2. Delete only inside the tools folder (`catalogFolderRemoval`)

```ts
const inTools = parentKey(record.root) === resolvedPathCompareKey(toolsFolder);
if (record.origin === "installed") return record.kind === "toolset" && !inTools ? "keep-unknown" : "delete";
```

A toolset install always goes to `<data>/tools/<id>` (`install` enforces it). US-2619 also edits this function for boards; keep both rules
in it.

### 3. Links inside an item (`catalog-item-links.ts`, new)

```ts
export interface ItemPath { path: string; symlink: boolean }   // relative, "/"-separated

/** The entry at a relative path, reached through real folders only; `link` names a linked folder on the way. */
export async function lookUpItemPath(root: string, relative: string, seen?: Map<string, Stats | undefined>): Promise<ItemLookUp>

/** The first path of `paths` that is reached through a link, or is one. The root itself is not looked at. */
export async function findItemLink(root: string, paths: Iterable<ItemPath>): Promise<string | undefined>

/** Every path of these trees; `symlink` is true when the tree entry has mode 120000. */
export async function treeItemPaths(repo: string, trees: readonly string[]): Promise<ItemPath[]>

/** Throws CATALOG_LINKED_PATH (message: the relative path of the link). */
export async function assertNoItemLinks(root: string, repo: string, trees: readonly string[]): Promise<void>
```

- `lstat` each prefix once (cache in a `Map`). `ENOENT` and `ENOTDIR` end that path. Any other error is thrown: unreadable is not safe.
- A prefix must not be a link. The full path may be a link only when `symlink` is true in **every** given tree that has it.
- `treeItemPaths` uses `ls-tree -r -z <tree>` with `noLazyFetch` (trees are local in the blob-less clone) and `parseTreeEntry`.
- Volume mount points are not reported as links by Node (see Concerns).

### 4. Call sites

| Where | Change | Failure |
|-------|--------|---------|
| `CatalogCheckoutService.materialize` (US-2615) | `assertNoItemLinks(root, repo, [current, next])` first, before download and dry run; again directly before the apply. For discard: the current tree. | Nothing changed; the pin, index and record stay. |
| `materialize`, the put-back after a failed apply | Every path goes through `lookUpItemPath` (it replaces the module's own walk): a path behind a link is skipped and added to the error. | The path stays; the error names it. |
| `cleanupCreatedInstall` | Skip a record that `lookUpItemPath` does not reach, or that is a link without mode `120000`. | The file stays; folders that are not empty stay. |
| `snapshotFolder` | `assertNoItemLinks(root, repo, [baseTree])` before the loop. | Release refused before any push or manifest write. |
| `CatalogPublishFileReview.list` | Drop a row when `findItemLink` reports it (`symlink: false`). US-2616 changes the listing; apply the filter to the rows of both lists. | A row is missing from the list. |
| `updateCatalogFolderToTip` | No change: since US-2615 it returns "conflict" only for `CATALOG_CHECKOUT_REFUSED`. | No false "conflict". |

`materialize` serves boards too, so board install, switch, discard and rollback get the rule with no board code. A board folder that is
itself a junction stays allowed, as today.

If US-2615 is implemented differently, the call goes to whatever function runs `read-tree -u` or `checkout-index`.

### 5. Where the files come from (`catalog-index-store.ts`)

```ts
export async function resolveCatalogCheckout(target: CatalogIndexTarget, id: string, recorded: { commit; treeHash; path }):
    Promise<{ commit: string; treeHash: string; path: string }>
```

1. No pin, or pin equals `recorded.commit`: today's `resolveCatalogIndexPin`, `path = recorded.path`.
2. Else, when the index file exists: `indexTree = write-tree --missing-ok` with the item's index.
   - `<pin>:<recorded.path>` equals `indexTree`: that path.
   - Else the folder of `ls-tree -r -d -z --full-tree <pin>` whose name is `id` or ends with `/<id>` and whose object is `indexTree`.
3. Else today's behavior.

It uses local objects only. `CatalogInstallService.currentCheckout` calls it, sets `itemPath` of the target it passes on
(`ensureIndex` needs it) and returns `path`. `followFolder` calls it instead of `resolveCatalogIndexPin` and stores `path`.
US-2619 repairs the same crash state for boards and can call the same function.

### 6. Update follows the catalog (`catalog-install-service.ts`, `catalog-update.ts`, `catalog-release-selection.ts`)

`catalog-update.ts`:

```ts
/** The catalog entry of an installed item: by id alone, because a repository may move the folder. */
export function catalogEntryOfItem<T extends { id: string }>(entries: readonly T[], id: string): T | undefined {
    return entries.find((entry) => entry.id === id);
}
```

- `updateCandidate` and `resolveRelease` use it. `resolveRelease` loses the `recordedPath` parameter.
- `update`: `const { itemPath, release } = await this.resolveRelease(kind, id, before.sourceKey, ref);`
  - `current = await this.currentCheckout(target, record)` (old or repaired path).
  - `assertTargetCurrent({ ...target, itemPath }, ...)`: it must read `<commit>:<new path>`.
  - `next = { ...record, path: itemPath, version, ref, commit, treeHash }`.
  - Undo entry: `previous: { ...record, path: current.path, commit: current.commit, treeHash: current.treeHash }`, so `revert` restores
    the old path.
- `switch` merges two trees and needs no path.

Failure points of an update: before `materialize` nothing changed; a failed apply is put back (US-2615); a failed record write switches
back (existing code); a crash after the pin is repaired by step 5 at the next status or update; the record keeps the old version, so the
update is offered again and then only writes the record.

Same content under a new path: offered only with a new, higher release; the switch changes no file and the record gets the new path. A move
with no new release offers nothing, which is right. A path that changes between offer and confirm: main resolves the entry again and
requires the confirmed commit, tag and version; a release that has no tree at the new path gives the existing "The selected release
changed" refusal.

Downgrade: the record has the same fields, and `path` is a valid catalog path ending in the id. An older version reads it, and its two
path comparisons match because record and catalog agree.

### 7. Release of a moved item (`CatalogPublishKindService.release`)

After `requireSource` and `requireItemFolder` (the catalog read needs the folder as Git's work tree), before the pin lookup and any write:

```ts
const tip = await onDemandCatalogRepository.preparePublishTip(request.kind, record.sourceKey, source);
const listed = parseEntry(await builder.readCatalogAtTip(location, tip), request.id, kind);
if (listed && listed.path !== record.path) throw codedError(CATALOG_ITEM_MOVED, listed.path);
```

No entry: the record's path is used, as US-2617 does. Today the same case ends in a "conflict" result, or, when the old folder still
exists, pushes a release whose tag the catalog cannot read. US-2617 edits the same method: keep this check first, and keep US-2617's own
catalog read after it (one read if US-2617 already has one). A move that lands after the check: the plan finds the old folder gone and
returns "conflict" before the push (existing code).

### 8. Renderer texts

`catalogChangeErrorMessage` (`catalog-download-progress.ts`) maps the three codes, with the error message as `{path}`. Catalog items
(`CatalogItemLifecycle.translate`) and boards (`knownGitBoardErrorMessage`) both use it, so `board-git-errors.ts` needs no change.
`CatalogItemLifecycle` also translates the status read of `update` and the file list of `review`; `CatalogPublishCoordinator` translates
the errors of the release and publish dialog.

| Key | English |
|-----|---------|
| `tools.catalogItemLinked` | The item folder is a link, so it was not changed: {path}. Put the real folder there, or delete the link. |
| `tools.catalogLinkedPath` | A folder or file inside the item is a link: {path}. Nothing was changed. Remove the link and try again. |
| `tools.catalogItemMoved` | The repository now keeps this item in {path}. Update the item first, then release it. |

### 9. Documentation

`doc/architecture/board-catalogs.md`: the item root rule, the link rule and its owner, the path that follows the catalog.
No `BOARD_BRIDGE_VERSION` change.

## Tests

UI tests. Junctions are made in the test host with `fs.symlinkSync(target, link, "junction")` (no elevation). Each test unlinks its
junctions in `finally` (`lstat().isSymbolicLink()` then `unlink`) **before** `fs.promises.rm` of its folder; never `rmSync`, which follows
junctions in the test host. No `subst` test: a junction above the folder gives the same "real path differs". If one is added, use
`freeDriveLetter` and `defer(unmap)` as `core/documents/failed-load.test.mjs` does; a `subst` drive left by a killed run lasts until
logoff and is removed with `subst X: /d`. All need `requires: ["launch", "git"]` (test 6 also `windows`, for `lockFile`). All outside
folders are inside `ctx.fixture`: the shared helper `integration-test/tests/helpers/linked-items.mjs` makes junctions only to a target
inside it and checks each one again (`assertFixtureJunction`) before the action.

A call that asks a question returns before its action ends, so a later refusal is not in its reply. Where a test expects a refusal after a
question, it uses the hub button and reads the error toast (`hubAction`, `hubOutcome` in the same helper).

Selections (the module is the folder): `--area browser/site-extensions`, `--area tools/catalog`, `--area boards/catalog`, each with
`--test "US-2618" --with git`.

`browser/site-extensions/install-record.test.mjs`:

1. **US-2618 an extensions folder behind a junction can be updated and removed.** `site-extensions.path` = junction to a real folder.
   Install 1.0.0, push 1.1.0, update, remove. Unfixed: update fails "Expected the real local item folder".
2. **US-2618 an item folder that became a junction is not touched.** Install; rename the folder to `keep`; junction at the item path.
   Update and Remove (the card's update button and ×) are refused with a toast containing "is a link"; `keep` is unchanged and the record stays.
   Unfixed: the text differs.

`tools/catalog/install-record.test.mjs`:

3. **US-2618 an update does not write through a junction inside the item.** Toolset with tracked `lib/a.js`. Copy `lib` outside, add
   `mine.txt`, replace `lib` with a junction. Push 1.1.0 that changes `a.js`; update. Refused naming `lib`; outside `a.js` and `mine.txt`
   unchanged; record 1.0.0. Remove the junction, restore the folder, update succeeds. Then junction an untracked `extra` folder and remove
   the item: the outside folder stays. Unfixed: outside `a.js` gets the 1.1.0 text.
4. **US-2618 a release refuses a linked folder.** Installed toolset; `lib` becomes a junction to an empty folder; release 1.1.0. Error
   names `lib`; `git ls-remote` refs unchanged. Unfixed: the release succeeds and the remote tree has no `lib/a.js`.
5. **US-2618 a toolset moved in its repository is updated.** `git mv tools/<id> packages/<id>`, catalog path changed, tag 2.0.0.
   Refresh, update. Record: `path` `packages/<id>`, `version` 2.0.0, `commit` of the tag. Then release 2.0.1: the remote has it under
   `packages/`. Unfixed: "No newer stable release".
6. **US-2618 an update to a moved path that stopped halfway is finished (failure in the middle).** Install 1.0.0, move and tag 1.1.0.
   First hold `installedToolsets.json` open with `lockFile(file, "Read")` and update: it fails, files and status are 1.0.0 again. Release the
   lock, update, then write the old record back and `restartApp()` (the state a crash leaves). Update again: succeeds, record has the new
   path, and a further update to 1.2.0 succeeds (it is refused on local changes, so this shows a clean status). Updates are started with
   the hub button. Unfixed: no update is offered.
7. **US-2618 a release of a moved item is refused before the push.** Install; in the repository copy the folder to `packages/<id>` and
   point the catalog there (old folder kept). Release: error names the new path; remote refs unchanged. Unfixed: the release is pushed.
8. **US-2618 a toolset published from a folder behind a junction.** `createLocalToolset` under a junction parent; publish succeeds.
   Unfixed: publish fails.
9. **US-2618 a record that points to a user's folder does not delete it.** Install; change `root` in `installedToolsets.json` to
   `ctx.fixture(".../<id>")` holding a user file; `restartApp()`; remove. Confirm the question (its button that is not Cancel); the user's file stays and the question said "stays". Unfixed: deleted.

`boards/catalog/kind-neutral-catalog.test.mjs`:

10. **US-2618 Discard does not empty a folder linked in place of a board file.** Install a Git board; replace one tracked file with a
    junction to an outside folder with `keep.txt`; Discard in Board Info. An error names the file; `keep.txt` exists. Unfixed: `keep.txt`
    is deleted.

Not tested: a mapped network drive (needs a share; the `subst` check shows the same real-path rule), a symlink entry on Linux (no Linux
run; check by hand in the Linux test machine if it is used for the release), `cleanupCreatedInstall` through a link (the folder is new at
that moment; no user action reaches it between install and undo).

## Test results

Unfixed code, 2026-12-24. All 10 fail, 0 skipped.

| Test | Result | Failure |
|------|--------|---------|
| 1 extensions folder behind a junction | fails | `siteExtensions.catalog.update`: "Expected the real local item folder named by its catalog id." |
| 2 item folder became a junction | fails | update toast is "Expected the real local item folder named by its catalog id.", expected "is a link" |
| 3 update through a junction inside | fails | outside `a.js`: `"// lib 1.1.0\n"` to be `"// lib 1.0.0\n"` |
| 4 release refuses a linked folder | fails | remote refs changed: `main` moved and `tools/<id>/v1.1.0` was pushed |
| 5 moved toolset is updated | fails | `tools.catalog.update`: "No newer stable release is available from the installed source." |
| 6 update stopped halfway | fails | "the hub offers [data-name="catalog-toolset-update-<id>"]" never true: no update is offered |
| 7 release of a moved item | fails | remote refs changed: `main` moved and `tools/<id>/v1.1.0` was pushed |
| 8 publish from a folder behind a junction | fails | publish dialog error "Enter a version for this toolset before publishing."; the app log shows the cause: the review call throws "Expected the real local item folder named by its catalog id.", so no version is filled in |
| 9 record points to a user's folder | fails | the user's file is gone: `false` to be `true` |
| 10 Discard with a junction in place of a file | fails | `keep.txt` in the outside folder: `"deleted"` to be `"kept"` |

After the fix, 2026-12-25: all 10 pass, 0 skipped (tests 1-2 in `browser/site-extensions`, 3-9 in `tools/catalog`, 10 in `boards/catalog`).
`npm run typecheck` and `npm run lint` end with 0.

One helper correction in `helpers/linked-items.mjs`: `hubAction` now clicks away the toasts of the action before. An error toast stays
until it is clicked and covered the update button (test 6).

## Concerns (decided)

1. **Check then use.** A link made between the check and the Git call is followed. Git has no option against it. The writer would need
   write access to the item folder while running as the same user, who can write outside anyway. The check before apply keeps the window
   short. Accepted.
2. **Status reads through a link.** Only names and file data are read locally, nothing is changed or sent. Accepted; status is not made to
   fail, so the item can still be shown and removed.
3. **A junction on an unchanged tracked path blocks the update.** One simple rule: any link on any path of either tree. The error names it.
4. **Volume mounted into a folder** is a normal folder for Node and Git, and counts as part of the item. Needs administrator rights.
   Accepted, not tested.
5. **Two spellings of one folder** get two indexes and two locks. A second spelling is refused by "id in use" for install and publish. An
   extensions folder spelled differently in the setting is followed by `followFolder` and drops grants as today. No change.
6. **A release retried after a landed push, when the item moved in between,** is refused by step 7. The user discards the manifest version
   change and updates. Rare; no special path.
7. **Old releases of a moved item** are not offered (their tag has no folder at the new path). Unchanged catalog behavior, out of scope.
8. **Board release of a moved board** is outside B13; boards already follow the path on switch.

## Acceptance criteria

- Behind a junction, mapped drive or `subst` above the item, every operation works.
- An item folder that is a link is refused with a clear text; nothing changes.
- No install, update, switch, revert, rollback, discard or cleanup writes or deletes through a link inside an item.
- A release never records a file behind a link as deleted and never offers files behind a link.
- A moved item is offered and updated; its record has the new path, also after an interrupted update.
- A release from the old path is refused before anything is pushed.
- Removing a toolset deletes only a folder inside the tools folder.
- `npm run typecheck`, `npm run lint`, the tests above.

## Files changed

| File | Change |
|------|--------|
| `src/main/catalog/catalog-item-root.ts` | item root rule |
| `src/main/catalog/catalog-item-links.ts` | new: link rule |
| `src/main/catalog/catalog-checkout.ts` | link check in `materialize` and `cleanupCreatedInstall` |
| `src/main/catalog/catalog-index-store.ts` | `resolveCatalogCheckout` |
| `src/main/catalog/catalog-install-service.ts` | update follows the path; repaired checkout |
| `src/main/catalog/catalog-publish-kind-service.ts` | moved-item refusal |
| `src/main/catalog/catalog-publish-review.ts` | no rows behind links |
| `src/main/catalog/catalog-tree-builder.ts` | link check in `snapshotFolder` |
| `src/shared/catalog/catalog-install.ts` | three codes; delete rule |
| `src/shared/catalog/catalog-update.ts` | `catalogEntryOfItem` |
| `src/renderer/api/catalog/catalog-release-selection.ts` | use it |
| `src/renderer/api/catalog/catalog-download-progress.ts` | texts of the three codes |
| `src/renderer/api/catalog/catalog-item-lifecycle.ts` | translate status and review errors |
| `src/renderer/components/catalog-publish/CatalogPublishCoordinator.ts` | translate dialog errors |
| `src/shared/i18n/en/tools.ts` | three keys |
| `integration-test/tests/…` (three modules) | tests |
| `integration-test/tests/helpers/linked-items.mjs` | new: junctions inside the fixture, hub actions and their toasts |
| `doc/architecture/board-catalogs.md` | rules |

## Files that need no change

`catalog-install-store.ts` (record format unchanged; a path change is already compared by `sameCatalogInstall`),
`site-extension-trust-service.ts` (the bound folder stays lexical), `catalog-install-kinds.ts`, `toolset-checkout-policy.ts`,
`catalog-repository.ts`, `catalog-remote-update.ts`, `path-containment.ts`, `platform.ts`, `board-checkout.ts` (gets the link rule through
`materialize`), `toolset-catalog-item.ts`, `site-extension-catalog-item.ts`.
