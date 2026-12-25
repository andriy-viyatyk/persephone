# US-2619: Board uninstall keeps an author's folder; interrupted board installs

**Status:** Implemented
**Epic:** [EPIC-282](../../epics/EPIC-282.md)
**Findings:** CAT2-B10 (board side), CAT2-B11, the small item on the cut-off version swap
([report](../../reviews/code-review-2026-12-24/03-catalogs-tools.md))

## Goal

Uninstall never deletes a board folder that the app cannot prove it made. An interrupted board install, switch or
version swap is repaired by the app.

## Background

Paths are under `src/`.

- **Records.** `renderer/api/boards/board-install-registry.ts`: `InstalledBoardEntry` in `data/installedBoards.json`,
  stored by `renderer/api/catalog/catalog-install-registry.ts` (every read and write is inside a cross-window lock).
  A record without `source` is a ZIP install. `load()` drops a record whose folder has no `board-manifest.json`
  while the parent folder exists.
- **Record writers.** `board-install.ts` `downloadZipBoard` (new record) and `installVersion` (ZIP version swap, a new
  object literal); `board-git-install.ts` `installGitBoardRelease`, `reconcileGitBoard` (spread),
  `switchGitBoardFiles` (new object literal); `board-git-adoption.ts` (spread); `board-git-publish.ts`
  `publishLocalGitBoard` (new record, `branch`), `recordUpdatedGitBoard` after Push and Release (spread; Release
  writes `tag` and no `branch`); `board-lifecycle.ts` `rename` (spread).
- **Deletion paths.**
  - `boardLifecycle.uninstall` asks "permanently removes its folder" without a path, then `delete`. Callers: Board Info
    **Uninstall** (`BoardInfoEditorModel.uninstall`), `app.boards.uninstallBoard` (also the agent call tree), and
    "Unregister board" in the permission-change dialog (`request-board-trust.ts` `removeBoard`).
  - Boards panel **Delete Board** (`BoardsSecondaryView.deleteBoard`) asks, then `boardLifecycle.delete`.
  - Board Info **Delete download** (`BoardInfoInstallModel.deleteDownload`) removes the record's folder **without any
    question**. It is shown for every recorded board that is not trusted.
- **Check after the wait.** `delete` compares the record after the page release, then stops the module service and
  removes the folder. It does not compare again after the stop. It does not check for a link. That is harmless:
  `fs.removeDir` uses the unpatched `rm`, which removes a junction or symlink itself and never its target (checked).
- **Catalog items.** `catalogFolderRemoval` (`shared/catalog/catalog-install.ts`) with `origin` (US-2544).
- **Git install.** Main `boardCheckoutService.install` (`main/board-catalog/board-checkout.ts`) checks out and pins;
  the renderer records afterwards. `installGitBoardRelease` refuses an existing folder.
- **Git switch.** `status`, `switch` and `discard` take the path from the record (`recordedPath`), else from the
  catalog. `resolveCatalogIndexPin` (`main/catalog/catalog-index-store.ts`) resolves `<pin>:<that path>`.
- **ZIP version swap.** `installVersion`: `<root>` → `.<id>.old-U`, then `.<id>.staging-U` → `<root>`, then the record,
  all inside the record lock.

## Findings

| Finding | Verdict | Cause and trigger |
|---|---|---|
| CAT2-B10, boards | Confirmed | `publishLocalGitBoard` records the author's own folder like an install. Publish a board from your folder, then Uninstall: the folder is deleted, the question names no path. |
| New: Delete download | Confirmed | `deleteDownload` deletes the recorded folder with no question, also a published or edited one. |
| CAT2-B11 (a) | Confirmed | The window closes or fails after `api.installGitBoard` returned and before `record`. The next install says the folder exists. |
| CAT2-B11 (b) | Confirmed | A switch moved the board to a new repository path and the record was not written. `<pin>:<old path>` does not exist ("Needed a single revision", checked with the bundled Git), so `reconcileGitBoard` fails before it can repair. If the old path still exists in that commit, status compares with the wrong tree. |
| Cut-off swap | Confirmed | A crash between the two renames leaves no `<root>`. The next `load()` drops the record; the backup is never restored. `.staging-*` folders are never swept. |

The review suggests "revert in main when a later step fails" for (a). A closed window cannot ask for that; the epic
design (the next install finishes it) is used.

## Implementation plan

### 1. `origin` and the rule

- [x] `shared/catalog/catalog-install.ts`: extract the `origin` part of `catalogFolderRemoval` so both kinds use it.

```ts
/** What a known origin says; undefined for a record written before the field existed. */
export function originFolderRemoval(origin: CatalogInstallOrigin | undefined): CatalogFolderRemoval | undefined {
    if (origin === "installed") return "delete";
    if (origin === "published") return "keep-published";
    return origin === undefined ? undefined : "keep-unknown";
}
// catalogFolderRemoval starts with (a toolset "installed" outside the tools folder stays unknown):
const known = originFolderRemoval(record.origin);
if (known) return known === "delete" && record.kind === "toolset" && !inTools ? "keep-unknown" : known;
```

- [x] New `shared/board/board-folder-removal.ts` (owner of the board rule):

```ts
/** What Uninstall does with a board folder. Only publishing and Git write `source`, so a record without
 *  one and without `origin` is a ZIP install. A Git record without `origin` proves nothing: a published
 *  board gets a release tag, and an installed one can be on a branch or a commit. */
export function boardFolderRemoval(record: { origin?: CatalogInstallOrigin; source?: string }): CatalogFolderRemoval {
    return originFolderRemoval(record.origin) ?? (record.source === undefined ? "delete" : "keep-unknown");
}
```

| Old record | Result |
|---|---|
| ZIP (no `source`) | delete |
| Git, release tag (installed, adopted, or published then released) | keep-unknown |
| Git, branch (published, pushed, or switched) | keep-unknown |
| Git, commit | keep-unknown |

- [x] `board-install-registry.ts`: `InstalledBoardEntry.origin?: CatalogInstallOrigin`. `isValidEntry` does **not**
  check it (an unknown value keeps the folder). `sameInstalledBoardEntry` also compares `left.origin === right.origin`.
- [x] Writers:

| Writer | Value |
|---|---|
| `downloadZipBoard` record | `origin: "installed"` |
| `installVersion` (ZIP) literal | `origin: existing.origin ?? "installed"` |
| `installGitBoardRelease` entry | `origin: "installed"` |
| `adoptDefaultSource` `recordUpdate` | `origin: candidate.origin ?? "installed"` |
| `publishLocalGitBoard` entry, and the object it compares `current` with | `origin: "published"` |
| `switchGitBoardFiles` literal | carry `reconciled.origin` when set |
| reconcile, rename, push, release, `setLastNotified` | spread, no change |

**Older app versions:** `isValidEntry` ignores unknown fields and the file is rewritten with the objects as read. An
older switch or ZIP swap builds a new literal and drops `origin`: a Git record becomes "unknown" (folder kept), a ZIP
record is still a ZIP install. No downgrade path turns "published" into "delete".

### 2. Uninstall (`board-lifecycle.ts`)

- [x] `uninstall`: compute `const removal = boardFolderRemoval(installed)`, then ask with translated
  `dialogButton(...)` buttons (today they are literal strings):

| `removal` | Title | Message | Buttons (focus: Cancel) |
|---|---|---|---|
| `delete` | `api.deleteBoardTitle` | `api.deleteBoardConfirmation` `{ name, path }` | Delete, Cancel |
| `keep-published` | `api.uninstallBoardTitle` | `api.uninstallBoardKeepPublished` `{ name, path }` | Remove, Cancel |
| `keep-unknown` | `api.uninstallBoardTitle` | `api.uninstallBoardKeepUnknown` `{ name, path }` | Keep folder, Delete folder, Cancel |

  In the unknown case **Delete** is the user's own request for that named folder, as in the Boards panel. It keeps an
  ordinary board of an older version one click to remove completely. The app itself never picks deletion there.
  "Remove" and "Delete" read alike (one label in the Polish pack), so this question has its own buttons: stable ids `Keep folder` and
  `Delete folder`, labels `api.uninstallBoardKeepFolderButton` / `api.uninstallBoardDeleteFolderButton`, shown with
  `showConfirmationDialog` (`ui.confirm` takes no own label).
  Delete / Delete folder → `this.delete(installed.root, { expected: installed })`. Remove / Keep folder → `this.keepFolder(installed)`.
- [x] New private `keepFolder(expected)`:
  1. `release(root, "removing", false)` (busy refusal, "Close board & continue").
  2. `api.stopModuleService(root)`.
  3. `boardInstallRegistry.load()`; return false unless `sameInstalledBoardEntry(getById(expected.id), expected,
     { ignoreInstalledAt: true })`.
  4. `boardRegistry.untrust(root)` (also prunes the pin). A throw: nothing else has changed.
  5. `boardInstallRegistry.remove(expected.id)`. A throw: the board is untrusted and still recorded; Uninstall again works.
  6. `api.dropGitBoardIndex` when `source` (best effort, as in `delete`), then `invalidateBoardDisplayText(root)`.

  No file in the folder is touched. Pages are taken off the board as for a delete. The catalog then shows the board as
  not installed.
- [x] `delete(root, options?: { expected?: InstalledBoardEntry })`: with `expected`, return false when the record read
  at the start is not the same (the answer was given for another record). Move the record comparison after
  `api.stopModuleService(root)`, so it is the last step before `removeDir`. The Boards panel passes no `expected` and
  still deletes any folder, published ones included.
- [x] `BoardsSecondaryView.deleteBoard`: pass `path: root` to `api.deleteBoardConfirmation`.
- [x] `BoardInfoInstallModel.deleteDownload` **always asks**: a download can hold the user's edits. Replace its own
  `fs.exists` / `removeDir` / `remove` with the lifecycle (the existing owning-source check stays in front):

```ts
if (!await boardLifecycle.uninstall(installed.id)) return;
this.clearInstallUi(entry);
```

  The question is the one of the table above, so it names the path; a published folder is kept.
- [x] `request-board-trust.ts` `removeBoard`: comment only (a catalog install is uninstalled; the folder may stay).

### 3. B11 (a): finish an interrupted Git install

**Evidence, all required.** Pin and index alone are not enough: publishing and releasing also link them for an
author's folder. So `install` also sets a private ref `refs/persephone/created/<digest>` (the digest of the pin): "a
catalog install made this folder".

- [x] `main/board-catalog/board-index-store.ts` (owner of the mark): `markBoardCreated(target, commit)`,
  `readBoardCreated(target)`, `clearBoardCreated(target)` (`update-ref`, `for-each-ref`, `update-ref -d`; deleting a
  missing ref succeeds). Before a write, `clearAbandonedLocks` also takes the lock of this ref: a killed Git must not
  block Uninstall for ever.
- [x] `board-checkout.ts`:
  - `install`: `markBoardCreated` after `update-ref` of the pin, only when the install made the folder; into an
    existing empty folder it clears an old mark.
  - `dropIndex`: also `clearBoardCreated` (when the repository exists).
  - New `findUnrecordedInstall(request: RequestBase & { ref })`, same lock and source checks as `install`, changes no
    file of the folder. It returns `{ commit, treeHash, version, path }` only when:
    1. `resolve(location, ref)` gives the release;
    2. the root is a real directory (`lstat`, not a link);
    3. the index file exists, and both the pin and the created ref equal the release commit;
    4. `diff-index --cached --name-only -z <treeHash>` is empty (the index is this board's tree);
    5. `readStatus` has no `modified`, `deleted` or `untracked` entry (ignored files count as untracked, because no
       exclude rules are read), and `ls-files -v` has no `S` entry;
    6. the manifest on disk has the release's version.

    Any failed condition returns `undefined`.
- [x] `board-publish.ts` `publish`, after `preparePublishTip`: `clearBoardCreated(location)`. A folder the user
  publishes is theirs.
- [x] IPC: `findUnrecordedGitBoard` beside `installGitBoard` in `ipc/contracts/boards.ts` (with its timeout note),
  `ipc/main/board-handlers.ts` and the renderer `api`. Request and result types are those of `installGitBoard`, result
  `| undefined`.
- [x] `board-git-install.ts`: export `findUnrecordedGitInstall(args)`: `undefined` when
  `boardInstallRegistry.getByRoot(args.root)` exists, else the IPC call. In `installGitBoardRelease`:

```ts
// before
if (await fs.exists(args.root)) throw new Error(t("board.gitTargetFolderExists", { path: args.root }));
const result = await api.installGitBoard({ ... });
// after
const resumed = await fs.exists(args.root);
const result = resumed ? await findUnrecordedGitInstall(args) : await api.installGitBoard({ ... });
if (!result) throw new Error(t("board.gitTargetFolderExists", { path: args.root }));
...
} catch (error) {
    if (!resumed) await removeFailedCheckout(args); // never remove a folder this call did not make
    throw error;
}
```

  When `resumed`, call `boardRegistry.untrust(args.root)` (after `boardRegistry.load()`) before `record`, then
  `invalidateBoardDisplayText`: an install trusts nothing, and a replace that was cut off leaves the old folder's trust
  on the path.
- [x] `board-version-install.ts` `installLatest`: the replace question is skipped when the target is Git and
  `findUnrecordedGitInstall(...)` returns a result. `app.boards` needs no change.

In every other case (another release, a local change, an extra file, a ZIP install, a folder from an older version,
which has no mark) the behavior is as today. An interrupted ZIP install has no evidence and stays as today.

### 4. B11 (b): the checkout says where its files come from

**Owner:** `resolveCatalogCheckout(target, id, { commit, treeHash, path })` in `main/catalog/catalog-index-store.ts`,
added by US-2618 (its section 5; implemented before this task). It returns `{ commit, treeHash, path }`: today's
`resolveCatalogIndexPin` without a pin or when the pin equals the recorded commit, else the folder of the pinned commit
whose tree equals `write-tree --missing-ok` of the item's index (the recorded path, then any folder named `id`). This
task adds no search of its own.

**Checked for boards** with the bundled Git and `GIT_NO_LAZY_FETCH=1` on a partial clone:

| Case | Answer |
|---|---|
| Index with `skip-worktree` entries (adopted ZIP install), blobs missing | `write-tree --missing-ok` equals the board's tree |
| Old path still present in the pinned commit, with other content | its tree differs; the new path matches |
| Old path still present with identical content | the recorded path is returned; the files are the same, and `switch` takes its target from the catalog |
| Board path whose last part is not the id | not possible: `validateCatalogEntryPath` requires the id |

US-2618's function needs nothing more.

- [x] `board-checkout.ts`, `status`, `switch`, `discard`: replace the private `currentCheckout` so that it calls
  `resolveCatalogCheckout(this.checkoutTarget(location), location.boardId, { commit, treeHash, path: location.path })`,
  then `ensureIndex` on `{ ...location, path: resolved.path }`, and returns the three values. The callers use that
  location from there on. In `switch` the target stays `catalogPath ?? <resolved path>`. `status` and `discard` return
  `{ ..., path: <resolved path> }`. `currentCheckout` returns the location with that path.
- [x] `shared/board/board-checkout.ts`: `BoardCheckoutStatus` gets `path?: string`.
- [x] `board-git-install.ts` `reconcileGitBoard`:

```ts
const path = status.path ?? entry.path;
if (status.commit === entry.commit && status.treeHash === entry.treeHash && path === entry.path) return entry;
...
const next = { ...entry, ...(path ? { path } : {}), version: manifestVersion, commit: checkedOutCommit, ... };
```

  A failure of `recordUpdate` leaves the record as before; the next status repairs it.

### 5. The cut-off version swap

- [x] New `renderer/api/boards/board-swap-recovery.ts` (imports only `fs`, `file-path`, `board-manifest-io`, so the
  registry can use it without a cycle). It owns the swap's folder names:
  `boardStagingName(id, installId)`, `boardBackupName(id, installId)`, used by `board-install.ts`
  (`downloadZipBoard`, `installVersion`), and:

```ts
/** A version swap ends between its two renames: no board at `root`, and both its folders beside it.
 *  "blocked" means the folder is still to be put back, so the record must be kept. */
export async function recoverCutOffSwap(id: string, root: string): Promise<"restored" | "blocked" | "none">
```

  Rules: `root` does not exist; in its parent exactly one install id has **both** a real folder `.<id>.old-U` with a
  readable manifest and a real folder `.<id>.staging-U`. Then rename the backup to `root` and remove the staging folder
  (best effort). A failed listing or rename: `console.warn`, "blocked".
- [x] `board-install-registry.ts` `isLive`:

```ts
isLive: async (entry) => {
    if (await isBoardFolder(entry.root) || !(await fs.exists(fpDirname(entry.root)))) return true;
    return await recoverCutOffSwap(entry.id, entry.root) !== "none";
},
```

- **Several windows:** `isLive` runs inside the record lock (`CatalogInstallRegistry.exclusive`, across windows), and
  the swap itself runs inside the same lock. So a load never sees a swap in progress, and one load restores.
- **The staging folder is the proof.** A backup that only could not be deleted has no staging folder, so deleting a
  board by hand does not bring an old version back.
- **`.<id>.replaced-U`** (Board Info replace of an unrecorded folder): there is no record, so nothing is restored. The
  folder stays and nothing deletes it (US-2544 decision 3). A partial Git or ZIP result at `root` is handled by the
  next install (section 3, or the replace question).
- A rename cut off between the folder and the record is another case (the record is dropped, the folder is intact); not
  changed here.

### 6. Texts and descriptions

`shared/i18n/en/api.ts`:

| Key | Text |
|---|---|
| `deleteBoardConfirmation` (changed) | `Delete board "{name}"? This permanently removes its folder "{path}" and all its files.` |
| `uninstallBoardTitle` (new) | `Uninstall board` |
| `uninstallBoardKeepPublished` (new) | `Uninstall "{name}"? Only its trust and catalog link are removed. Its folder was published from this computer, so it stays: {path}` |
| `uninstallBoardKeepUnknown` (new) | `Uninstall "{name}"? Persephone cannot tell whether its folder was installed or made on this computer. The folder can stay, or be deleted permanently with all its files: {path}` |
| `uninstallBoardKeepFolderButton` (new) | `Uninstall, keep the folder` |
| `uninstallBoardDeleteFolderButton` (new) | `Uninstall and delete the folder` |

`shared/i18n/en/board.ts`: `deleteBoardFolderTitle` (changed) `Uninstall the board and remove it from trusted boards`.

- [x] `scripting/ai-vision/namespaces/boards.ts` `uninstallBoard`: summary "Uninstall a catalog board after
  confirmation."; caution "may permanently delete board files; a folder published from this computer stays".
- [x] `api/types/boards.d.ts` (`uninstallBoard`) and its copy `assets/editor-types/boards.d.ts`: the dialog says whether
  the folder is deleted; `true` means uninstalled, with or without the folder.
- No `window.persephone` change, so no `BOARD_BRIDGE_VERSION` bump.

### 7. Documentation (at completion)

`assets/guides/boards/published-boards.md` (the Uninstall bullet, the sentence "Uninstalling removes the installed
board folder", the `uninstallBoard` row), `boards/trust-and-permissions.md` ("Unregister board"),
`boards/getting-started.md` (Uninstall row), `agents/boards/published-boards.md` (`uninstallBoard`),
`whats-new.md`; `doc/architecture/board-catalogs.md` (origin for boards, the created ref, swap recovery).

## Other tasks

- **US-2615** (same file, `board-checkout.ts`): it moves the `read-tree -u` calls of `install`, `switch` and `discard`
  to `catalogCheckoutService.materialize`. This task adds `markBoardCreated` after the pin in `install`, the new method
  `findUnrecordedInstall`, and the use of `resolveCatalogCheckout` in the private `currentCheckout`. Keep those
  three when the calls move; `materialize` needs no knowledge of them. A cancelled or failed install sets no mark. A
  switch that dies between the files and the pin is US-2615's apply step, not this task.
- **US-2618** (implemented before this task) owns `resolveCatalogCheckout` (section 4). It also edits
  `catalogFolderRemoval` (its section 2); keep its rule when `originFolderRemoval` is extracted.

## Tests

Written first and run on the unfixed code. Fixture remotes and folders in the test profile only. "Record" means
`data/installedBoards.json` of the profile, edited with `node:fs` to make the state an interruption or an older
version leaves (the registry reads the file on every load).

New module `integration-test/tests/boards/catalog/board-uninstall.test.mjs` (share `installedRecord` and `uninstall`
with `board-install-failures.test.mjs` through `catalog/helpers.mjs`).

| Test (`US-2619 ...`) | Steps and expected | On unfixed code | requires |
|---|---|---|---|
| a board published from its folder keeps it on uninstall | publish an own board (helpers of `publish-release.test.mjs`); record `origin` is `published`; uninstall: message contains the root and "stays"; Remove. Files intact, no record, not trusted | buttons are Delete/Cancel; folder deleted | launch, git |
| release keeps the origin and a released published folder is not taken as an install | publish, release, record `origin` still `published`; delete the record; `downloadPublished` of that release into the parent is refused, files intact | no `origin` field | launch, git |
| a Git record of an older version keeps the folder unless Delete is chosen | install two Git boards; remove `origin` from both; uninstall one with Remove (folder stays, record gone), one with Delete (folder gone) | only Delete/Cancel | launch, git |
| a ZIP record of an older version is deleted as before | download the ZIP fixture; `origin` is `installed`; remove the field; uninstall: Delete, message has the path; folder gone | no field, no path | launch |
| a failed record write leaves the published folder and the next try works | published record (ZIP board, `origin` set to `published`); hold the record file with `lockFile(file, "Read")`; uninstall, Remove: error, folder intact; release; uninstall again: record gone | folder deleted | launch, windows |
| Delete download asks and names the path | Board Info download of the ZIP fixture (as `startReplace` does, without a folder); edit a file in it; click `board-info-delete`: dialog names the path; Cancel: files intact. Then set `origin: "published"`, call `boards.list`, click again, Remove: files intact, record gone | folder deleted at once, no dialog | launch |

New module `integration-test/tests/boards/catalog/board-interrupted.test.mjs`.

| Test (`US-2619 ...`) | Steps and expected | On unfixed code | requires |
|---|---|---|---|
| an install without a record is finished by the next install | install a Git board; remove its record; `downloadPublished` again: resolves, record has `origin: "installed"`, a file's mtime unchanged, not trusted (trust it before the second call) | "Target board folder already exists" | launch, git |
| a changed or extended folder is not taken over | same, but (1) edit a file, (2) add an ignored-name file; each time refused, folder unchanged, no record | passes (guard) | launch, git |
| a switch whose record was lost follows the moved folder | fixture: `boards/<id>` released 1.0.0, then moved to `packages/<id>` and released 1.1.0; install 1.0.0, save the record file, `installPublished(id, { version: "1.1.0" })`, write the saved file back; open Board Info of the root: record `path` becomes `packages/<id>`, version 1.1.0, `origin: "installed"`; then switch to 1.0.0 succeeds | status fails with "Needed a single revision"; record unchanged | launch, git |
| a version swap cut off between its renames gets its folder back | install the ZIP fixture; create `.<id>.staging-U` with a file, then rename the root to `.<id>.old-U`; `boards.list`: board listed, root has its files, no `.old-`/`.staging-` left | record dropped, root missing | launch |
| a leftover backup alone does not restore a deleted board | install; move the root to `.<id>.old-U`, no staging; `boards.list`: record gone, backup untouched | passes (guard) | launch |

Not tested: a window closed at the exact moment (not controllable; the tests build the state it leaves); two windows
loading at once (covered by the existing record lock); Boards panel Delete (behavior unchanged, path in the message).

Existing `catalog.test.mjs` uninstall tests and `board-install-failures.test.mjs` "removed from its catalog" install
their boards, so the dialog keeps "Delete"; run them after the change. No existing test clicks `board-info-delete`, so
none is rewritten for it.

**As written** (changes against the tables above):

- Modules: `boards/catalog/board-uninstall.test.mjs`, `board-interrupted.test.mjs`, shared steps in `boards/catalog/helpers.mjs`
  (also used by `board-install-failures.test.mjs` now); publish steps from `tests/helpers/board-publish.mjs`. Run with
  `--area boards/catalog --test "US-2619" --with git` (a module file is not an area).
- Published folder: the test presses whichever uninstall button is offered and compares the files, so the unfixed result
  shows the deleted folder.
- Release: the published board holds only published files, so the refusal depends on the created ref and not on an
  extra file. The two guard tests are named `US-2619 guard: ...`.
- Failed record write: the raw call keeps the `runId`; `script.result` returns the error (checked on the unfixed code
  through Delete: `EPERM ... rename ... installedBoards.json`).
- Moved folder: 1.0.0 is installed before the repository moves the board; then the source is refreshed. The Board Info
  menu item reads "Board properties — update available" there, so the test matches it by a part of the text.

## Test results

**After the fix, 2026-12-25:** all 11 `US-2619` tests passed in one run, 0 skipped. `npm run typecheck` and
`npm run lint` exit 0.

Existing tests (`--area boards/catalog`, 0 skipped): "uninstall" 5/5, "board download that cannot write" 1/1,
"US-2544" 4/4, "rolls back then updates" 1/1, "ZIP" 5/5, "switch" 1/2. The failure in "switch" was the moved-folder
test running after the US-2615 test, whose "Install failed" notification covered a toolbar button; it passes alone
and in the `US-2619` run.

Two tests were wrong and are corrected:

- "Delete download asks and names the path" read the folder with `fs.exists` while the question was open, which the
  app refuses. It now uses `existsSync`.
- "a switch whose record was lost follows the moved folder" switched back to 1.0.0 after the repair. The catalog lists
  no such release: the tag has no folder at the path the catalog names now (not changed by this task). It now releases
  1.2.0 and switches to that.

Until the language packs are translated, `api.deleteBoardConfirmation` (new `{path}` placeholder) shows in English.

Run on the unfixed code, 2026-12-24: 2 guards passed, 9 failed, 0 skipped. All findings exist.

| Test (`US-2619 ...`) | On unfixed code | Failure |
|---|---|---|
| a board published from its folder keeps it on uninstall | fails | buttons `Delete, Cancel`, no path, no "stays", `origin` undefined, `filesKept: false` (the folder is deleted) |
| release keeps the origin and a released published folder is not taken as an install | fails | `Expected undefined toBe "published"` (the steps after it passed in a probe without that line: a guard) |
| a Git record of an older version keeps the folder unless Delete is chosen | fails | `["Delete","Cancel"] toEqual ["Remove","Delete","Cancel"]` |
| a ZIP record of an older version is deleted as before | fails | `Expected undefined toBe "installed"` |
| a failed record write leaves the published folder and the next try works | fails | `["Delete","Cancel"] toEqual ["Remove","Cancel"]` |
| Delete download asks and names the path | fails | `{"asked": false, "folder": false} toEqual {"asked": true, "folder": true}` |
| an install without a record is finished by the next install | fails | `Error: Target board folder already exists: ...` |
| guard: a changed or extended folder is not taken over | passes (guard) | |
| a switch whose record was lost follows the moved folder | fails | `The record was not repaired: path boards/<id>, version 1.0.0. Board Info: ... fatal: Needed a single revision` |
| a version swap cut off between its renames gets its folder back | fails | `listed: false`, only `.old-` and `.staging-` folders left |
| guard: a leftover backup alone does not restore a deleted board | passes (guard) | |

Existing `board-install-failures.test.mjs` "a Git board removed from its catalog ...", which now imports the shared steps: passed.

## Concerns (decided)

1. **Unknown case offers Delete.** The epic says such a folder is kept: it is, unless the user presses Delete for the
   named path. Without that button every board installed from Git by an older version would leave a folder to remove by
   hand, and `app.boards` would refuse to install it again.
2. **A board installed and later edited or released by its maintainer** stays `installed` and Uninstall deletes it,
   after a question with the path. Only publishing in place makes a folder "published" (decision D2).
3. **Publish as a pull request** writes no record; the board stays local.
4. **A resumed install removes trust of the path**, also one the user gave by hand after the interruption. One
   Register click restores it.
5. **A kept folder** is a local board again. Installing the same id into the same place is refused by `app.boards`;
   Board Info offers the replace question.

## Acceptance criteria

- [x] Uninstall of a published board keeps every file; record, trust, pin and Git index are gone; the question names the path.
- [x] A record that does not prove an install is never deleted without the user pressing Delete on a question with the path.
- [x] Delete download always asks, with the path, before it removes anything.
- [x] Boards panel Delete still deletes, with the path in its question.
- [x] An unchanged, marked checkout is recorded by the next install; any other folder is left as today.
- [x] A lost switch record is repaired, also after the board moved in its repository.
- [x] A cut-off version swap is put back at the next load.
- [x] `npm run typecheck`, `npm run lint` and the listed tests pass with 0 skipped.

## Files changed

| File | Change |
|---|---|
| `src/shared/catalog/catalog-install.ts` | `originFolderRemoval` |
| `src/shared/board/board-folder-removal.ts` (new) | `boardFolderRemoval` |
| `src/shared/board/board-checkout.ts` | status `path` |
| `src/main/board-catalog/board-checkout.ts` | mark, `findUnrecordedInstall`, `resolveCatalogCheckout` in `currentCheckout` |
| `src/main/board-catalog/board-index-store.ts`, `board-publish.ts` | the created ref |
| `integration-test/tests/boards/catalog/board-{uninstall,interrupted}.test.mjs` | two corrections (Test results) |
| `src/ipc/contracts/boards.ts`, `ipc/main/board-handlers.ts`, renderer `api` | `findUnrecordedGitBoard` |
| `src/renderer/api/boards/board-install-registry.ts` | `origin`, recovery in `isLive` |
| `src/renderer/api/boards/board-swap-recovery.ts` (new) | swap folder names and recovery |
| `src/renderer/api/boards/{board-install,board-git-install,board-git-adoption,board-git-publish,board-version-install,board-lifecycle,request-board-trust}.ts` | writers, resume, uninstall |
| `src/renderer/editors/board/BoardsSecondaryView.ts` | path in the question |
| `src/renderer/editors/board-info/BoardInfoInstallModel.ts` | `deleteDownload` through the lifecycle |
| `src/renderer/scripting/ai-vision/namespaces/boards.ts`, `api/types/boards.d.ts`, `assets/editor-types/boards.d.ts` | texts |
| `src/shared/i18n/en/{api,board}.ts` (packs at the end of the epic) | messages |
| tests above | new |

**No change needed:** `renderer/api/catalog/catalog-install-registry.ts`, `catalog-installs.ts` and the other catalog
kinds; `main/catalog/catalog-index-store.ts`, `catalog-checkout.ts`; `installed-board-conflict.ts`;
`board-updates.ts`; `api/boards.ts`; `BoardInfoEditorModel.ts` and `BoardInfoEditorView.ts` (the new title text
applies as is); `BoardSourceModel.ts` (calls `reconcileGitBoard`).
