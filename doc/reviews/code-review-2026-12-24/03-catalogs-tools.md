> Part of the second code review, 2026-12-24. Reviewed at commit `a1e2d0b09`; line numbers drift, so search by symbol
> when they no longer match. First round: [03-catalogs-tools.md](../code-review-2026-12-21/03-catalogs-tools.md).

# 03 Catalogs, installs and the Tools & Editors hub

## Summary

**Verdict: Good for toolsets and site extensions, Mixed for boards and for publish/release. Clearly better than the
first round.**

What is good:

- `CatalogInstallStore` and `CatalogInstallService` are what the first round asked for: one record in main, written in
  the same lock as the files, compare-and-swap on every change, one bad entry never blocks the others, and a rollback
  that needs no network. `CatalogItemLifecycle` is one flow for both kinds; an install can be followed in three files.
- I traced a crash between the steps of an update. Before the pin moves, the first retry fails and puts the old tree
  back, and the second retry works (checked with the bundled Git). After the pin moves, the pin wins over the record.
  Both repair themselves.
- Install records of older versions load unchanged, and an entry that cannot be read stays in the file.
- The secrets rule (EPIC-252) is one function used by the review, the selection and the tree builder for all three
  kinds.
- The split of `CatalogService` (EPIC-268) gives a clear direction: git, then catalog, then boards. The late
  connection (`connectContent`) is small, explained, and worth it.

The three biggest problems:

1. **The network part of an install or update happens inside the file change.** `read-tree -u` downloads missing blobs
   while it holds the index lock and the repository lock, with no time limit. A stall blocks the repository; a kill
   leaves a lock file that nothing removes (B3, B4).
2. **Publish and release still have two sets of rules.** Boards and the other kinds differ in what the review shows,
   in which failures can be retried and in the suggested version (B1, B2, B14 to B16). CAT-3 and CAT-4 of the first
   round are open.
3. **Board installs and toolset registration are still owned by each window** (B8, B11), while the records next to
   them moved to main.

## Coverage

- **Read in full:** all of `src/main/catalog/` and `src/main/board-catalog/`, `published-boards-service.ts`,
  `board-download-service.ts`, `src/main/git/` (runner, binary up to the catalog part, output, push, temp index),
  `src/main/storage/{json-file-store,locked-list}.ts`, `src/shared/catalog/`, `src/shared/tools/`, `board-offer.ts`,
  `src/renderer/api/catalog/`, `src/renderer/api/tools/`, `src/renderer/api/site-extensions/`,
  `src/main/site-extensions/`, all views in `editors/tools-hub/`, `editors/tools/`, `editors/toolset/`,
  `components/catalog-publish/`. In `api/boards/`: install, version install, install registry, Git install / adoption
  / publish / errors / catalog, lifecycle, updates, update query, published boards, conflict, refresh, scaffold. Also
  `BoardPublishModel.ts`, `BoardPublishDialog.ts`, `MainSnapshotMirror.ts`.
- **Skimmed:** `BoardSourceModel.ts`, `BoardInfoInstallModel.ts`, `BoardSourceSectionView.ts`, `working-copy-*.ts`,
  the test names in `integration-test/tests/{tools,boards}/catalog/`.
- **Not opened:** the board files outside installs (`custom-editor-registry.ts` past its header,
  `board-page-router.ts`, `board-host-rpc.ts`, `board-permission-copy.ts`, `board-i18n.ts`), and the CSS files.
- Persephone was not run. Three facts were checked in a scratch folder with the bundled Git and Node: the stale lock
  (B3), the file mode on Windows (B9), and the crash during an update.

## Fixes of the first round

| Old id | Verdict | Note |
|---|---|---|
| CAT-B3 | partly | The dialog releases and has notes, but its file list is still the Publish list (new B2) |
| CAT-B6 | holds | A moved or copied extensions folder is followed. A folder behind a link is a new problem (B7) |
| CAT-B8 | partly | Install and update fetch one repository. Publish and release still wait for all of them (B14) |
| CAT-B10 | holds for records | The toolset registration list still has no protection between windows (B8) |
| CAT-B14 | partly | Correct on the default branch. Not for a board on another branch (B15) |
| CAT-B15 | holds | Staging and backup are right. A crash between the two renames is left (small items) |
| CAT-1 | done, with a gap | Remove now refuses a folder that is reached through a link or mapped drive; it worked before (B7) |

CAT-B1, B2, B4, B5, B7, B9, B11, B12, B13, B16 and B17 hold: I followed each path again. A `.env.example` that a
repository already tracks blocks Push and Release; that is the decision of US-2440, not a finding.

## Boards beside `CatalogItemLifecycle`

"No reason" means that no document or comment explains the difference.

| Step | Board | Toolset and site extension | Reasoned? |
|---|---|---|---|
| Owner of the record | Renderer, `installedBoards.json`, `navigator.locks` | Main, in the lock of the checkout | Only "boards can follow later" |
| Record and files | Two steps with IPC between them | One transaction | **No reason** |
| Other windows see a change | Only at their next `load()` | At once | **No reason** |
| Entry that cannot be read | Dropped at the next write (`catalog-install-registry.ts:68-86`) | Kept in the file | **No reason** |
| Failure after main installed | Folder and index stay, no record (B11) | Taken back | **No reason** |
| Folder exists at install | Offers to delete it, before the download (B6) | Refused | **No reason** |
| Corrupt clone | Cloned again (`refresh-flow.ts:119-127`) | Error until a board refresh repairs it | **No reason** |
| Resolve the release | Last stored result, no fetch | Fetches that repository | Yes |
| `minAppVersion` | Checked | No such field | **No reason**; a gap |
| Update target | Any release, branch or commit | Newest stable only | Yes |
| Folder moved inside the repository | Followed (`board-checkout.ts:83`) | No update is ever offered (B13) | **No reason** |
| Release tag moved | Offered as an update (`board-offer.ts:100`) | Not told | **No reason** |
| Record behind the pin | Repaired and shown | Used correctly, but the old version is shown until the next update | Low value |
| Open pages, busy state | Asked and released, this window only | Not checked | **No reason** for toolsets |
| Local changes | Discard | Blocked, no Discard | Backlog |
| Trust at install | Separate consent | Part of the install question | Yes |
| Trust after an update | Changed permissions wait for a review | Extension: the grant no longer matches. Toolset: stays trusted; changed commands are not shown | Toolset: **no reason** |
| Rollback on request | Any older version | None | Yes |
| Uninstall | Index last, best effort | Same | Same |
| Push without release | Yes | No | Not documented |
| Release review | Untracked files only | All files, also tracked ones (B2) | **No reason** |
| Release after a failed refresh | Refused (B1) | Works | **No reason** |
| Release from a disabled repository | Pushed, then cannot be linked (B16) | Works | **No reason** |
| Suggested version | From the manifest | From the record | **No reason** |
| Pull-request and conflict guidance | Shown | Not shown | **No reason** |

**Does moving boards onto the new lifecycle pay off now?** Moving the **record and the Git transaction** to main: yes
(CAT2-1). Moving boards onto the class `CatalogItemLifecycle`: no. Boards have two sources (ZIP and Git), three kinds
of ref, a permission review, pages to release and a service to stop. That class would need a branch for each of them,
and `BoardLifecycle` already owns these steps well.

## Bugs

### CAT2-B1: One failed refresh blocks Push and Release of every board of that repository, with a wrong message
- **Severity:** Medium - **Status:** CONFIRMED - **Origin:** older
- **Where:** `src/main/board-catalog/board-release.ts:105-109`; `refresh-flow.ts:103-113`; `catalog-scheduler.ts`
- **Trigger -> result:** The laptop starts offline or before the VPN is up. The refresh five seconds after start fails
  and stores `lastError`. Later, online, the user opens Release, fills in the notes and submits: "The board is not
  present in the last successful catalog result." The board is there. It stays like this until a manual refresh or the
  next daily one.
- **Why it happens:** `requireBoardPath` refuses when `state.lastError` is set, although the last good result is kept
  beside it. The same check breaks the promised retry: when a push landed and the refresh after it failed, `link`
  stores `lastError` and says "Retry to reconcile"; the retry stops at this line before it can reconcile.
- **Fix:** Drop `|| state.lastError`. The flow fetches the branch tip itself. Use the path of the install record when
  the catalog has no entry, as `BoardCheckoutService.location` does.

### CAT2-B2: The Release review of a toolset or extension offers tracked files, but unticking one has no effect
- **Severity:** Medium (privacy) - **Status:** CONFIRMED - **Origin:** older
- **Where:** `CatalogPublishCoordinator.ts:164-182` (`loadFiles`); `catalog-publish-kind-service.ts:105-124`;
  `catalog-tree-builder.ts:119-138`
- **Trigger -> result:** An installed toolset has a tracked `config.json`, now with a local password in it. The
  Release dialog lists it with a tick. The user removes the tick and releases. The file with the password is pushed.
- **Why it happens:** For a release the dialog calls the Publish listing, which reviews against an empty index, so
  every file is listed. `snapshotFolder` then adds every tracked file that exists, whatever the selection says. The
  text above the list says "Review untracked files ({count})", so the tracked file is even presented as untracked.
  Boards filter with `listCatalogPushFiles`.
- **Fix:** Use `listCatalogPushFiles` for the release of every kind. Show the changed tracked files as a plain list
  without a checkbox: the user should see them before a push, for boards too.

### CAT2-B3: A killed install or update leaves a lock file, and the item can then never be installed again
- **Severity:** Medium - **Status:** CONFIRMED (checked with the bundled Git) - **Origin:** older
- **Where:** `catalog-checkout.ts:47,190,209-215`; `board-checkout.ts:51,60,104`; nothing in `src/main` removes
  `<index>.lock`
- **Trigger -> result:** Power loss, a system crash or a killed Git during the download of an item. After the restart
  the user removes the item, which works, and installs it again: "fatal: Unable to create
  '…/catalog-index/<hash>.lock': File exists." Every retry fails. Updates of an item that kept its files fail the same
  way, and their rollback too.
- **Why it happens:** Git creates `<index>.lock` before it downloads and writes files. The index name is a hash of the
  folder, so the same folder always meets the same lock. `dropIndex` removes the index but not the lock.
  `refreshCatalogIndex` hides the problem: `update-index -q` exits with 128 and no text, which simple-git counts as
  success. The five-minute limit of `updateCatalogFolderToTip` (`catalog-release.ts:91`) can also kill Git at this
  point. The only way out is removing the repository, and the default repository cannot be removed.
  EPIC-259 lists "the item can then only be removed" as a known limit; that it cannot come back is new.
- **Fix:** All work on an index runs under the root lock of the only instance, so a lock found there is always stale.
  Remove `<index>.lock` in `dropIndex` and before the first index command of an operation, in one function of
  `catalog-index-store.ts`.

### CAT2-B4: The download of an install, update or discard has no time limit and holds the repository
- **Severity:** Medium - **Status:** PLAUSIBLE (how often a connection stalls without an error is not established) -
  **Origin:** older
- **Where:** `catalog-checkout.ts:47,190`; `board-checkout.ts:51,90,104`
- **Trigger -> result:** The VPN drops during an install. Git waits for a connection that does not answer. Until Git
  gives up, every operation on this repository waits: refresh, other installs, removal of the repository. The progress
  message has no Cancel.
- **Why it happens:** `read-tree -u` runs with lazy fetch on and no `deadlineMs`. Every other network command in this
  area has a limit.
- **Fix:** Split download and file change: list the blobs of the new tree that are missing, fetch them with
  `CatalogRepository.fetchObjectBlobs` (which has a limit), then run `read-tree` with `noLazyFetch: true`. The file
  change is then local and short, which also makes the window of B3 very small. Do not only add a limit to
  `read-tree`: killing it causes B3.

### CAT2-B5: A toolset whose folder the user deleted cannot be installed again
- **Severity:** Medium - **Status:** CONFIRMED - **Origin:** older; the guide now promises that it works
- **Where:** `toolset-catalog-item.ts:51-55`; `catalog-item-lifecycle.ts:85-97`
- **Trigger -> result:** The user deletes `data/tools/weather` in Explorer, then presses Install in Search. The files
  are downloaded, then removed again: "A toolset named weather is already registered from another folder." There is no
  other folder. A crash between the removal in main and the revoke in the renderer gives the same state.
- **Why it happens:** `reconcile` drops the install record, but `trustedTools.txt` still has the folder.
  `checkInstalled` refuses an install when the root is already trusted. `assertInstallable` does not look at this
  before the download.
- **Fix:** The target folder does not exist at this point, so a registration of it is stale. Remove it in
  `assertInstallable` after the user confirmed. Add the case to the existing test that deletes a folder by hand (today
  it covers publish only).

### CAT2-B6: "Delete and continue" in Board Info deletes the old folder before the new board is downloaded
- **Severity:** Medium (data loss) - **Status:** CONFIRMED - **Origin:** older
- **Where:** `board-version-install.ts:119-133`
- **Trigger -> result:** The boards folder already holds an unrecorded `terminal` folder, for example the user's own
  copy. The user agrees to replace it. The download fails: offline, checksum, disk full. The old folder is gone for
  good and nothing is installed.
- **Why it happens:** `fs.removeDir(root)` runs before `installGitBoardRelease` / `downloadZipBoard`. This is
  guardrail 14: a new file is in place before the old one goes.
- **Fix:** Rename the old folder to `.<id>.old-<uuid>` beside it, install, then delete it; on failure rename it back.
  `installVersion` in `board-install.ts` has exactly these steps and helpers (`renameReleasedFolder`, `removeBackup`).

### CAT2-B7: An item in a folder that is reached through a link or a mapped drive can be installed, but not updated or removed
- **Severity:** Medium - **Status:** CONFIRMED (traced; that `realpath` resolves mapped drives is Node's documented
  behavior)
- **Origin:** update: older; removal and rollback: new since 2026-12-21
- **Where:** `catalog-item-root.ts:24-33`; used by `catalog-install-service.ts` (`requirePresentRoot`, `revert`,
  `removeRecorded`) and publish
- **Trigger -> result:** `site-extensions.path` is `Z:\ext` (mapped drive), or a junction, or on Linux the home folder
  is a link (`/home` -> `/var/home` on some distributions, which affects every toolset). Install works. Then status,
  update, publish and Remove all fail with "Expected the real local item folder named by its catalog id." A failed
  install check cannot be taken back.
- **Why it happens:** `assertSafeItemRoot` compares the real path of the item and of its **parent** with the stored
  path. The danger it guards against is an item folder that is itself a link. A link above it is the user's own setup.
  Before EPIC-259 the removal did not use this check.
- **Fix:** Refuse only when the item folder itself is a link: `realpath(resolved)` must equal `join(realpath(parent),
  basename)`.

### CAT2-B8: A toolset that is unregistered in one window still runs in the others, and Refresh does not help
- **Severity:** Medium - **Status:** CONFIRMED - **Origin:** older (named as open work in the header of
  `tools-trust.ts`)
- **Where:** `tools-trust.ts:44-106`; `registered-tools.ts:126-200`; `toolset-operations.ts:28-30`;
  `tool-executor.ts:278-280`
- **Trigger -> result:** Two windows are open. The user removes a toolset in window A. An agent call that goes to
  window B (`windowIndex`) still runs its tools. The other way round, a toolset installed in A is unknown in B, also
  after `tools.toolsets.refresh()`.
- **Why it happens:** Registration is the permission to run programs, but each window has its own copy.
  `registeredTools.refresh()` reads the manifests again, not the list. Since EPIC-259 the install record reaches all
  windows and the registration does not, so B now shows an item as installed that is not in its Tools list. Two
  windows can also overwrite each other's change of the file.
- **Fix:** CAT2-2 (list in main). Until then: `toolsTrust.load()` in `refreshToolsets` and before `executeToolById`.

### CAT2-B9: Publishing from Windows removes the "executable" mark of every file
- **Severity:** Medium - **Status:** CONFIRMED (mode checked with Node on Windows) - **Origin:** older
- **Where:** `catalog-tree-builder.ts:56-59,119-139`
- **Trigger -> result:** A toolset has `run.sh` with mode 755 in the repository. Its author releases it from Windows.
  The new commit has mode 644, and on Linux the tool fails with "permission denied". Also: a release without local
  changes is never "the same" as the branch, so it makes a new commit instead of only a tag, and publishing a folder
  that equals the repository ends in "path is occupied".
- **Why it happens:** `stat.mode & 0o111` is always 0 on Windows.
- **Fix:** For a tracked file take the mode of the base tree (`snapshotFolder` has it in `trackedEntries`) when the
  platform has no executable bit. In `publishCatalog` compare with the modes of the existing tree. Ask a platform
  helper, not `process.platform`.

### CAT2-B10: Removing an item that was published in place deletes the author's working folder for good
- **Severity:** Medium (data loss) - **Status:** CONFIRMED - **Origin:** older; it reaches more items since EPIC-259
- **Where:** `catalog-install-service.ts` (`removeRecorded`); `toolset-catalog-item.ts` (`confirmRemove`);
  `tools.toolsetCatalogRemoveConfirmation`
- **Trigger -> result:** An author registers `D:\work\weather`, publishes it, and later presses Remove. The question
  is "Remove weather and its folder?" It names no path and does not say "permanently". The folder with unpublished
  work is deleted without the Recycle Bin.
- **Why it happens:** Main deletes the folder of its record, and a record now also exists for a folder the user made.
  The guide says it, the question does not. Before publishing, the same button only unregisters.
- **Fix:** Show the full path and "permanently". For a folder outside the default install folder use the bin
  (`src/main/os/file-trash.ts`), as the owner decided for other deletes, or offer "keep the folder", which is what
  `detach` already does.

### CAT2-B11: A failure after main installed or switched a Git board leaves a state that the app does not repair
- **Severity:** Low - **Status:** CONFIRMED - **Origin:** older
- **Where:** `board-git-install.ts:36-53` and `:90-94`; `catalog-index-store.ts:38-51`
- **Trigger -> result:** (a) Main installed the board, then the renderer fails or closes before `record`. The folder
  stays without a record, and the next install says that the folder exists. (b) A switch moved the board to a new path
  of the repository and the record was not written. The record still has the old path; status, switch and discard fail
  from then on. Only Uninstall works.
- **Why it happens:** Files and record are two steps in two processes. For (b) `resolveCatalogIndexPin` looks for the
  new pin under the old path, so `reconcileGitBoard` fails before it can repair anything.
- **Fix:** CAT2-1. A small fix for (a) is to call a revert in main when a later step fails.

### CAT2-B12: One bad entry in the repository list resets the list and deletes the other clones
- **Severity:** Low - **Status:** CONFIRMED - **Origin:** older
- **Where:** `catalog-source-registry.ts:31-54,154-162`; `catalog-source-service.ts:181-199`
- **Trigger -> result:** One entry of `board-catalog-sources.json` fails validation: edited by hand, or written by a
  newer version. The whole file is moved aside and only the default repository is left. Five seconds later all other
  clones are deleted as orphans, with their indexes. Items installed from them show a hex key as their source.
- **Why it happens:** `validateRegistry` returns `null` for one bad entry, and the cleanup trusts a list that was just
  reset.
- **Fix:** Skip and keep a bad entry, as `CatalogInstallStore` does. No orphan cleanup in a session in which the list
  was reset.

### CAT2-B13: A toolset or extension whose folder moved inside its repository never gets an update again
- **Severity:** Low - **Status:** CONFIRMED - **Origin:** older
- **Where:** `catalog-release-selection.ts:30`; `catalog-install-service.ts` (`resolveRelease` with `recordedPath`)
- **Trigger -> result:** The repository owner moves `tools/weather` to `packages/weather` and releases 2.0. Installed
  copies show "Installed" for ever. No message says why.
- **Why it happens:** Both checks require the recorded path. Boards follow the catalog.
- **Fix:** Follow the path of the catalog entry in main's `update` and store it in the record. The two-tree merge does
  not need the path.

### CAT2-B14: Publishing waits for all other repositories before the dialog can be closed
- **Severity:** Low - **Status:** CONFIRMED - **Origin:** older (rest of CAT-B8)
- **Where:** `CatalogPublishCoordinator.ts:151` -> `catalog-item-lifecycle.ts:182-185` -> `on-demand-catalog.ts`
  (`refresh`)
- **Trigger -> result:** One repository in the list is unreachable. A release to another one succeeds and its result
  is shown, but the dialog stays on "Working…" with Cancel disabled until the fetch gives up, up to two minutes.
- **Why it happens:** `afterPublish` refreshes the catalog of every enabled repository, although main has
  `loadSource`.
- **Fix:** Add `refreshSource(key)` to `OnDemandCatalog`, over `loadSource`. Use it here and in
  `RepositoriesModel.refresh`.

### CAT2-B15: Retrying a release of a board on another branch can link the wrong commit or never link
- **Severity:** Low - **Status:** CONFIRMED - **Origin:** new since 2026-12-21 (fix of CAT-B14)
- **Where:** `catalog-release.ts:171-180`; `catalog-remote-update.ts:62-76`
- **Trigger -> result:** A board follows branch `next`. Its release is pushed, linking fails, and somebody pushes to
  `next`. The retry finds the tag, but links to the tip of `next`. If the board changed there, linking fails on every
  retry. If not, the record gets the tip with the tag, and Persephone offers an "update" to the version that is
  installed.
- **Why it happens:** `linkCatalogCheckout` uses the commit it is given only on the default branch; elsewhere it reads
  the branch tip.
- **Fix:** Pass the tag commit as final for a release and check that commit, not the tip. The tip check belongs to
  Push only.

### CAT2-B16: Push and Release from a disabled repository change the remote and then always fail to link
- **Severity:** Low - **Status:** CONFIRMED - **Origin:** older
- **Where:** `board-release.ts:98-103`; `board-catalog-results.ts` (`refreshWhileSourceLocked`); the comment at
  `catalog-source-service.ts:75-78`
- **Trigger -> result:** The user disables a repository and presses Push on a board from it. The commit lands. Then:
  "Catalog source … is disabled, being removed, or is not registered." Each retry gives the same.
- **Why it happens:** The first check allows a disabled source, the refresh after the push does not. The comment
  states both rules.
- **Fix:** Refresh through the repository engine like the other kinds do, or refuse before the push with a clear text.

## Refactorings

### CAT2-1: Main owns the board install record and its Git transaction
- **Priority:** P2 - **Effort:** L
- **Where:** `board-install-registry.ts`, `catalog-install-registry.ts`, `board-git-install.ts`,
  `board-git-adoption.ts`, `board-git-publish.ts`, `board-checkout.ts`, `board-release.ts`, `catalog-install-store.ts`
- **Problem:** This is the state the first round found for toolsets. Because the record can change between any two
  steps, the renderer calls `boardInstallRegistry.load()` or `sameInstalledBoardEntry` about 65 times (21 in
  `board-lifecycle.ts` alone), and still cannot take a failed step back. `CatalogInstallRegistry` (186 lines, with a
  kind, a migration and a stale hook) now has one user.
- **Refactor:** Move only record and Git transaction. Steps, each can be released alone:
  1. `BoardInstallStore` in `main/board-catalog/` over the same `installedBoards.json`, in its present format, with
     the compare-and-swap, unknown-entry and snapshot code taken from `CatalogInstallStore` (extract the file-list
     part on this second use). The renderer reads it through a `MainSnapshotMirror`. Write calls stay as they are,
     over IPC.
  2. `BoardCheckoutService.install`, `switch`, `adopt` write the record in the lock they hold and take root, path and
     commit from it. Delete `reconcileGitBoard`, the write part of `adoptDefaultSource`, and the renderer's rollback.
  3. Publish, Push and Release write the record in main, as `CatalogPublishKindService` does.
  4. ZIP swap and rename: one main call "move this folder and its record", which replaces `recordWithFiles`.
  5. Delete `CatalogInstallRegistry` and the handler map `catalog-install-kinds.ts`; `removeSource` in main detaches
     all kinds.
- **Payoff:** Removes B11 and most of the comparison code, all windows agree, and Board Info no longer has to repair
  records.
- **Risk / contracts:** File format and `app.boards.*` stay. Pages, busy state, permission review and the service stop
  stay in `BoardLifecycle`. The digest of the board index must not change. Do B1, B3 and B4 first: they are small and
  independent.

### CAT2-2: The list of registered toolsets moves to main
- **Priority:** P1 - **Effort:** M
- **Where:** `tools-trust.ts`, `registered-tools.ts`, `toolset-catalog-item.ts`
- **Problem:** B5 and B8. It is the last list that decides what may run and that no single process owns.
- **Refactor:** `ToolsetTrustService` in main with `LockedList`, the snapshot event and the same text file, as board
  and extension trust have. `toolsTrust` becomes a `MainSnapshotMirror`. `CatalogInstallService` can then drop the
  registration of a deleted folder itself.
- **Payoff:** Revoking works everywhere. Install and removal of a toolset become one step in main, like the record.
- **Risk / contracts:** Keep `trustedTools.txt` as it is. Exact-path matching stays.

### CAT2-3: One publish and release flow without policies (CAT-3 and CAT-4 of the first round, still open)
- **Priority:** P2 - **Effort:** L (two steps of M)
- **Where:** `catalog-publish-kind-service.ts:126-322`, `board-release.ts:112-168`, `board-publish.ts`,
  `board-tree-builder.ts`, `board-remote-update.ts`, `catalog-release.ts:24-32,100-125`, `CatalogPublishModel.ts`,
  `BoardPublishDialog.ts`
- **Problem:** Six of the bugs above (B1, B2, B9, B14, B15, B16) are in this code. In each case the shared flow is
  right and a callback of one kind differs, or the shared flow cannot say what it means. Two policy objects with more
  than 20 functions each are filled twice, nearly word for word.
- **Refactor:** Main: `CatalogItemWorkspace` (repository, root, index, pin, id, path, source) with real methods for
  tip, tree, commit, push, tag and link; `publish`, `push` and `release` are functions over it. A kind gives its
  descriptor, version reader, error texts and "refresh and find my path". Renderer: one dialog model that owns the
  state; the kind gives texts, `listFiles` and `submit`. Delete `CatalogPublishModel`, which only forwards.
- **Payoff:** About 400 lines of forwarding go away, and rules such as "tracked files are not selectable" exist once.
- **Risk / contracts:** Error codes, messages and `data-name` values stay. Fix the bugs first, so the merge starts
  from one behavior.

### CAT2-4: A catalog checkout step that prepares, then applies
- **Priority:** P1 - **Effort:** S
- **Where:** `catalog-checkout.ts`, `board-checkout.ts:51,104`
- **Problem:** B3 and B4. Three places spell `read-tree -u` with their own options.
- **Refactor:** `CatalogCheckoutService.materialize(target, tree, mode)`: remove a stale lock, fetch the missing blobs
  with a limit, then apply offline. Install, switch and discard of all kinds use it. Discard for toolsets (backlog)
  then is one more caller.
- **Payoff:** A network problem can no longer leave a half-changed folder.
- **Risk / contracts:** None on disk.

### CAT2-5: Simplify the board search tab
- **Priority:** P3 - **Effort:** S
- **Where:** `SearchBoardsTab.ts:48-262`
- **Problem:** `renderCards` always creates one group with the fixed key `"tool"`. `BoardGroupView`, its keyed list,
  the root-to-view map and three callbacks exist only for that one group.
- **Refactor:** One `KeyedList` of `BoardCardView`. Delete `BoardGroupView`, `BoardGroupItem` and `usageGroup` in this
  view.
- **Payoff:** About 90 lines less, and the view reads like `CatalogSearchView`.
- **Risk / contracts:** Keep `data-part="board-cards"`.

## Open refactorings of the first round

| Old id | State | Note |
|---|---|---|
| CAT-1 | done | Good. Toolset registration is what is left (CAT2-2) |
| CAT-2 | done | Good. `CatalogItemKind` has only real differences |
| CAT-3 | open | Still worth it; now CAT2-3 |
| CAT-4 | open | Still worth it; now CAT2-3 |
| CAT-5 | done | Import direction is clean and lint keeps it |
| CAT-6 | done | |
| CAT-7 | done | The few `=== "toolset"` left narrow a type or a tree node |
| CAT-8 | open | In the backlog; becomes small with CAT2-4 |

## Small items

- `registered-tools.ts:95-99`: `initialized` is set before the list is loaded. A second caller at start-up gets an
  empty list ("Unknown toolId"), and a locked file leaves the list empty for the whole session. Keep the promise
  instead of a flag and clear it on failure.
- `CatalogPublishCoordinator.ts:90-92`: the suggested version comes from the record. When the author already raised
  the manifest to 1.1.0, the dialog suggests 1.0.1 and the submit is refused. Boards use the manifest.
- `CatalogPublishCoordinator.ts`: after "done" the submit button stays active with the old record; a second press
  gives "The installed catalog items changed". Kinds also lack the pull-request and conflict guidance that boards
  show.
- `board-install.ts:182-187`: a crash between the two renames leaves the board only in `.<id>.old-<uuid>`. The next
  load drops the record and nothing restores the backup. `.staging-*` folders are never swept.
- `board-lifecycle.ts:288-309`: open pages and busy state are checked in this window only. Update and delete do not
  notice a board that is open in another window, although main knows which owner is busy (`isBoardOwnerBusy`).
- `BoardsSecondaryView.ts:473-476`: "Remove from tools" on a catalog toolset only unregisters it. It is then in no
  list, Search says "Installed", and the hub has no way to remove it. `TrustedToolsListView` handles this case; use
  the same function.
- `toolset-catalog-item.ts:61-75`: the update question lists new tool names only. A changed command of an existing
  tool runs without being shown. Say "commands changed" at least.
- `EditorCategoriesView.ts:58`: "New category" from the tree menu starts the rename without `isNew`, so Escape leaves
  a category without a name.
- `catalog-repository.ts:244`: `git fsck` still runs on every load and several times per publish.
- `catalog-repository.ts:120-139`: a clone that was cut off leaves `catalog.git`. The kinds then show an error until a
  board refresh repairs it. Clone into a temporary folder and rename.
- `published-boards-service.ts:228,285`: still no time limit on `net.fetch`; while offline after 24 hours, each
  `load()` waits for it again.
- `OnDemandCatalog` drops its cache on every change of the repository list. Moving a repository up fetches all of them
  again.
- A fetch that hits its limit is reported with the raw abort text and the code "other". A "took too long" code would
  help the user.
- Many errors a user can see are fixed English texts (`catalog-item-lifecycle.ts:105,127,133,207,229`, most of
  `catalog-publish-kind-service.ts`).
- The comment on `CatalogInstallRegistry` (`catalog-install-registry.ts:21`) says "shared … per-kind"; only boards use it.
- `OnDemandCatalogEntry.tagCommits`, `CatalogRefreshResult.movedTags` and `deletedTags` are filled, but only tests
  read them.
- `catalog-publish-review.ts:71-74`: the catch for "exit code 1" never matches; simple-git does not fail for an exit
  without text.
