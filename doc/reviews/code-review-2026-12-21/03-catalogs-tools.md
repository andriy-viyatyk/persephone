> Part of the [2026-12-21 code review](../code-review-2026-12-21.md). Reviewed at commit `0bdca988`; line numbers drift, so search by symbol when they no longer match.

# 03 Catalogs, installs and the Tools & Editors hub

## Summary

**Verdict: Mixed.** The Git part of the new engine is good. The item lifecycle above it is not one engine yet.

What is good:

- `src/main/catalog/catalog-repository.ts`, `catalog-checkout.ts`, `catalog-index-store.ts` and
  `catalog-manifest-batch.ts` are one engine for all three kinds. Path checks are strict (`validateCatalogEntryPath`,
  `isSafeCatalogSegment`, real-path and symlink checks), commits are pinned, tags cannot silently move under an install,
  and all Git work goes through one lock order (folder, then source).
- Publish and release share one flow (`publishCatalog`, `releaseCatalogFolder`), and board publish uses the same flow.
- Trust after an update is right for site extensions: a grant holds only for the exact hosts, fetch hosts and rules
  (`site-extension-trust.ts:14-19`), so an update that asks for more stops working until the user trusts it again.

Is it one engine with three kinds? **Git layer: yes. Install, update and uninstall: no.** Boards have their own flow.
Toolsets and site extensions have two almost identical copies of a second flow, built around small "coordinator"
helpers that hold only the try/catch.

The three biggest problems:

1. **One fact has two owners.** The renderer keeps `installedToolsets.json` / `installedSiteExtensions.json`; main keeps
   `catalog-adoptions.json`. They disagree in normal use. This causes the two High bugs (B1, B2) and three others.
2. **One bad record or one unreadable cache file stops everything** (B1, B5, B11), because "load" functions also repair,
   validate and call main, and any throw goes to every caller.
3. **Toolset and site-extension code is copied, and publish / release is built from about 50 callbacks** that are nearly the
   same for each kind. A fresh agent needs about 12 files to follow one install.

### Step-by-step comparison

"No reason" means that I found no document or comment that explains the difference.

| Step | Board | Toolset | Site extension | Reasoned? |
|---|---|---|---|---|
| Catalog data | Persisted `refresh.json`, daily refresh | Loaded on demand, session cache | Same as toolset | Yes (EPIC-251 decision 2) |
| Corrupt clone | Removed and cloned again (`refresh-flow.ts:124-132`) | Error until a board refresh heals it | Same | **No reason** |
| Resolve the release at install | From the last result, no network | Refetches **all** enabled sources (`catalog-install-service.ts:143`) | Same | **No reason** (B8) |
| `minAppVersion` check | Yes | No such field | No such field | **No reason**; a gap |
| Folder already exists | Board Info offers to replace it | Refused, no way forward | Refused | **No reason** |
| Check of installed files | Version only | Full manifest summary | Permissions and version | Partly |
| Rollback of a failed install | Main rolls back its own part; the renderer part leaves the folder | Full rollback | Full rollback | **No reason** |
| Trust at install | Separate consent step | Granted by the install dialog | Granted by the install dialog | Yes (decision 6) |
| Busy / open guard | `BoardLifecycle.release` | None; a running tool is not checked | None | **No reason** for toolsets |
| Pin and record disagree | `reconcileGitBoard` repairs the record | Not repaired | Not repaired | **No reason** |
| Update | Git switch, any ref | Newest stable only | Newest stable only | Yes |
| Update dialog | Points to the permission review | Lists new tool names; changed commands are not shown | One general sentence | Partly |
| Failed update | Main restores the old tree | Second switch **through the catalog** | Same as toolset | **No reason** (B9) |
| Local changes | Discard is offered | Blocked, no Discard | Blocked, no Discard | **No reason** |
| Uninstall order | Index, folder, trust, record | Trust, folder, index, record | Trust, folder, index, record | **No reason** (B1) |
| Uninstall after the entry left the catalog | Fails (B4) | Works | Works | **No reason** |
| Dead record on load | Index error is logged | Index error **throws** | Index error is logged | **No reason** (B1) |
| Publish: who may map a folder | Checked by the renderer | `catalog-adoptions.json` in main | Same as toolset | **No reason** |
| Push without a release | Yes | No | No | Not documented |
| Release of an item installed from the catalog | Works | **Always refused** (B2) | **Always refused** (B2) | **No**; the guide promises it |
| Release dialog | Notes field, no source list | Publish form, no notes (B3) | Same | **No** |

## Coverage

- **Read in full:** all of `src/main/catalog/`, `src/main/board-catalog/`, `published-boards-service.ts`,
  `board-download-service.ts`, `src/shared/catalog/`, `src/shared/tools/`, `src/renderer/api/catalog/`, the
  `site-extension-*catalog*`, `-management` and `-trust` files, the `toolset-*`, `registered-tools`, `tools-trust`,
  `tool-search`, `tool-log` and `dotenv` files, `src/renderer/components/catalog-publish/`. In `api/boards/`: install,
  version install, lifecycle, install registry, Git install / publish / adoption / catalog mirror, catalog sources,
  updates, published boards, board registry. In `tools-hub/`: the search, repositories, site-extensions, toolset surface
  and hub root views. `BoardInfoEditorModel`, `BoardPublishModel`, `BoardPublishDialog`.
- **Skimmed:** `tool-executor.ts`, `BoardSourceModel.ts`, `src/shared/board/board-publish.ts`, `git-binary.ts`,
  `git-runner.ts`, `site-extension-trust-service.ts`, the publish/release UI test for toolsets.
- **Not opened:** `custom-editor-registry.ts`, `board-page-router.ts`, `board-host-rpc.ts`, `board-i18n.ts`,
  `board-permission-copy.ts`, `board-scaffold.ts`, `boards.ts`, `tool-scaffold.ts`, `tool-stats.ts`,
  `site-extension-request-rules.ts`, `BoardInfoEditorView.ts` and its components, `ToolsetEditorView.ts`, the
  `EditorsTree` / `EditorCategor*` views, `AddRepositoryDialog*`.
- Nothing was run. All bugs come from reading code.

## Bugs

### CAT-B1: Removing a toolset that was published in place breaks all toolset catalog functions for good
- **Severity:** High   - **Status:** CONFIRMED
- **Where:** `src/main/catalog/catalog-install-service.ts:99-115` (`fs.lstat(root)` at 106);
  `src/renderer/api/catalog/catalog-removal-coordinator.ts:15-20`;
  `src/renderer/api/tools/toolset-catalog-install.ts:37-38`; `src/renderer/api/catalog/catalog-install-registry.ts:36-39`
- **Trigger -> result:** The user registers a toolset outside `<userData>/data/tools`, publishes it, then chooses Remove.
  The folder is deleted, then "removal was incomplete and can be retried" appears. Every retry fails. From then on the
  toolset update list, install, update, uninstall, publish and **removal of any repository** fail.
  Deleting, moving or renaming the folder outside Persephone, or unplugging its drive, has the same effect.
- **Why it happens:** `removeCatalogItem` deletes the folder first, then calls `dropCatalogItemIndex`. Main's `target()`
  sees a root that is not the default one, finds the adoption, and calls `lstat(root)`, which throws ENOENT. The record is
  then kept on purpose. The next `CatalogInstallRegistry.load()` finds the record dead and calls `onStale`, which makes the
  same failing call. The toolset `onStale` does not catch it (the site-extension one does, line 87-91), so `load()`
  throws every time. `board-catalog-sources.ts:110-111` calls the same load before removing a source. The UI test
  (`publish-release.test.mjs`) checks only that the folder is gone, so it passes.
- **Fix:** In main, split "locate the index of a known item" from "check that the folder is safe to write".
  `drop` needs only the first. In the registry, a failed `onStale` must be logged and must never fail `load()`. Do not
  prune a record when the folder's parent is missing (unplugged drive). CAT-1 removes the whole class.

### CAT-B2: Release always fails for a toolset or site extension that was installed from a catalog
- **Severity:** High   - **Status:** CONFIRMED
- **Where:** `src/main/catalog/catalog-publish-kind-service.ts:233-234`;
  `src/renderer/editors/tools-hub/ToolsetCatalogSurface.ts:71-72`; `SiteExtensionsTab.ts:244-245`
- **Trigger -> result:** On a second computer the author installs their own toolset, edits it and presses Release. The
  dialog opens, lists the files, and on submit shows "Release requires a verified catalog mapped root."
- **Why it happens:** `release` needs a record in `catalog-adoptions.json`. Only publish and release write it
  (lines 194 and 282). `CatalogInstallService.install` does not. The button is shown for every installed record, and the
  guide says "A catalog-installed toolset shows **Release**" (`assets/guides/catalog-repositories.md:95-98`).
- **Fix:** Accept the default install folder of the kind, as `CatalogInstallService.target` already does, or record the
  install in main (CAT-1). Add a UI test that installs, edits and releases.

### CAT-B3: The Release dialog for toolsets and site extensions is shown as a Publish form
- **Severity:** Medium   - **Status:** CONFIRMED
- **Where:** `src/renderer/components/catalog-publish/CatalogPublishCoordinator.ts:20` (no `action` in the state);
  `CatalogPublishDialogView.ts:56,60,99`
- **Trigger -> result:** Open Release. There is no release-notes field, although the guide describes one, so the tag always
  gets the default message. A repository list is shown instead. Choosing another repository reloads the files, but submit
  still releases to the original one (`record.sourceKey`, line 153).
- **Why it happens:** The view reads `state.action ?? "publish"`. The board model sets `action`; this coordinator never does.
- **Fix:** Set `action: options.action` in the initial state and make `action` required in `CatalogPublishState`, so the
  compiler finds the next omission.

### CAT-B4: A Git board whose entry left the catalog cannot be uninstalled, deleted or renamed
- **Severity:** Medium   - **Status:** CONFIRMED
- **Where:** `src/main/board-catalog/board-checkout.ts:118-119,184-189`;
  `src/renderer/api/boards/board-lifecycle.ts:86-91,142-149`
- **Trigger -> result:** The repository owner removes a board from `catalog.json`. After the next refresh the user presses
  Uninstall and gets "This board is not present in the last successful catalog result." The folder stays. Rename is
  rolled back with the same error. Status and Discard also fail.
- **Why it happens:** `location()` needs the board's path from the last result, and `dropIndex` uses `location()` although it
  needs only the source key and the root. `delete()` calls `dropGitBoardIndex` before it removes the folder, in the same
  `try`. Toolsets and extensions do not have this problem because their record stores `path`.
- **Fix:** `dropIndex` computes the index location from the source key and root alone. Store the catalog `path` in the board
  install record, as the other kinds do, for status and discard.

### CAT-B5: One unreadable `refresh.json` disables every repository and makes the hub retry without end
- **Severity:** Medium   - **Status:** CONFIRMED
- **Where:** `src/main/board-catalog/result-store.ts:81-87`; `refresh-flow.ts:49`; `catalog-service.ts:53-56`;
  `src/renderer/api/catalog/on-demand-catalog.ts:36-41`; `ToolsetCatalogSurface.ts:25,82`;
  `CatalogSearchView.ts:157,184-190,215`
- **Trigger -> result:** One source's cached result fails validation: a damaged file, a read error such as a file lock, or
  an error code written by a newer version before a downgrade. The source list then fails for **all** sources, so Search,
  Repositories and all update checks stop. Refresh cannot repair it. While the Tools or Search tab is open, the renderer
  repeats the failing call in a loop.
- **Why it happens:** `load` throws on `invalid`. `listBoardCatalogSources` loads all results in one `Promise.all`, and
  `refresh` loads the old result before it fetches. In the renderer a failed load ends with `state.update(...)`, and
  `TOneState` notifies on every update, even without a change. The subscribers answer by calling `load()` again.
- **Fix:** The file is a cache: treat `invalid` as empty, log it, and let the next refresh rewrite it. In `OnDemandCatalog`
  store the failure in the state and do not reload from a notification.

### CAT-B6: Changing the site extensions folder leaves catalog extensions stuck
- **Severity:** Medium   - **Status:** CONFIRMED
- **Where:** `src/renderer/api/site-extension-catalog-install.ts:84,232-236`; `catalog-install-service.ts:89-101`;
  `src/renderer/api/site-extension-management.ts:56,79-85`
- **Trigger -> result:** The user has catalog extensions in folder A and sets `site-extensions.path` to B.
  (a) A is left in place: Search shows "Installed" but the browser does not see the extension, install into B is refused,
  and update fails with "Catalog folder is not an authorized mapped root."
  (b) A is copied to B: Remove deletes B's copy, then fails on the record that still points to A, on every retry.
  (c) A is moved to B: the record is dropped, the extension becomes a local one, and it cannot be updated or reinstalled.
- **Why it happens:** Records store an absolute root and are not bound to the configured folder. Main accepts only the
  currently bound folder. Trust handles the change (`bindFolder` drops all grants); installs do not.
- **Fix:** Store extension records relative to the bound folder: id, commit and tree, with the root derived. When the
  folder changes, keep records whose folder exists under the new root and rebuild their index.

### CAT-B7: A secrets file named `.ENV` is published by default on Windows
- **Severity:** Medium (privacy)   - **Status:** CONFIRMED
- **Where:** `src/main/catalog/catalog-publish-kinds.ts:14-16,20-23,32-35`; `src/shared/catalog/catalog-publish.ts:58-61`
- **Trigger -> result:** A toolset folder has `.ENV` or `.Env`. On Windows `loadDotEnv` reads it as `.env`, so it works as
  the secrets file. The publish review shows it ticked, and it is pushed unless the user notices.
- **Why it happens:** Every check uses `segment.startsWith(".env")`, which is case-sensitive, so neither the default exclusion
  nor the "never published" refusal applies. The install-side check for the same file does ignore case on Windows
  (`toolset-checkout-policy.ts:13-14`).
- **Fix:** Compare lower-cased segments in one shared rule (CAT-6) for all three kinds.

### CAT-B8: Installing or updating one item fetches every enabled repository again and waits for the slowest
- **Severity:** Medium   - **Status:** CONFIRMED
- **Where:** `src/main/catalog/catalog-install-service.ts:143`; `on-demand-catalog-service.ts:28-57`;
  `toolset-catalog-updates.ts:54`; `site-extension-catalog-updates.ts:78`
- **Trigger -> result:** With one unreachable repository in the list, installing from a healthy one can wait up to the 120 s
  fetch limit. An update does this twice: the renderer refreshes all sources, then main does.
- **Why it happens:** `resolve()` calls `load(kind)`, which has no per-source form, and main keeps no snapshot.
- **Fix:** Add `loadSource(kind, sourceKey)` and use it in `resolve`; use it for the renderer's re-check before an update too.

### CAT-B9: A failed update cannot be rolled back when offline or after a publish
- **Severity:** Medium   - **Status:** CONFIRMED
- **Where:** `site-extension-catalog-updates.ts:64-69,103`; `toolset-catalog-updates.ts:33-38,78`;
  `catalog-install-service.ts:54-56,156-163`
- **Trigger -> result:** The new version of an extension adds a host that another extension already owns.
  `validateInstalled` reports a conflict and the update must go back. If the record came from Publish (a branch ref),
  the rollback fails with "The selected catalog branch changed": new files stay with the old record. The same happens for
  any record when the network is down.
- **Why it happens:** Rollback calls the public `switchCatalogItem`, which resolves the old ref through the live catalog. For a
  branch it needs the branch tip to equal the old commit, but a newer release has moved the tip.
- **Fix:** Main already has the old tree and its pin. Give it a `restore(commit, tree)` step that uses only local objects, or do
  validation inside the switch transaction in main (CAT-1).

### CAT-B10: Install records can be lost when two writes overlap
- **Severity:** Medium   - **Status:** PLAUSIBLE
- **Where:** `src/renderer/api/catalog/catalog-install-registry.ts:25-45,51-101`; `catalog-adoption-store.ts:57-70`
- **Trigger -> result:** Two windows, or one install and one background call such as `setLastNotified`, change the same
  registry at the same time. One record disappears. The folder is then a "foreign folder": it is never updated and a
  new install is refused.
- **Why it happens:** Each method loads the file, changes the list and saves it, with awaits in between and no queue. `load()`
  itself also saves when it prunes. Windows do not tell each other about changes. **Not established:** how often two writes
  really overlap; the window is a few milliseconds.
- **Fix:** At least one `SerialQueue` per store. The full fix is one main-owned store (CAT-1).

### CAT-B11: A toolset name conflict blocks all toolset catalog actions, including the one that would solve it
- **Severity:** Low   - **Status:** CONFIRMED
- **Where:** `src/renderer/api/tools/toolset-catalog-install.ts:75-80`
- **Trigger -> result:** The user renames their own, earlier registered toolset to the name of an installed catalog toolset.
  Listing, update, uninstall, publish and repository removal then all throw "name conflict".
- **Why it happens:** `loadToolsetCatalogInstalls` is used as a plain read everywhere, but it also enforces this rule.
- **Fix:** Check the conflict only before install and after an update. `registeredTools` already marks the shadowed one.

### CAT-B12: "Open pull request" does nothing after publishing a toolset or site extension
- **Severity:** Low   - **Status:** CONFIRMED
- **Where:** `CatalogPublishCoordinator.ts:41-76`; `CatalogPublishDialogView.ts:124`
- **Trigger -> result:** Publish as a pull request, then press the link button: nothing happens. The address is in the text.
- **Why it happens:** The policy does not set the optional `openExternal`; the view calls `policy.openExternal?.()`.
- **Fix:** The view can call `openExternal` from `shell-calls.ts` itself; it is the same for all kinds.

### CAT-B13: An old adoption record blocks publishing the item from another folder
- **Severity:** Low   - **Status:** CONFIRMED
- **Where:** `catalog-publish-kind-service.ts:137-141`; `toolset-catalog-install.ts:122-124`;
  `site-extension-catalog-install.ts:161-164`
- **Trigger -> result:** Publish from `D:\a\x`, remove the repository, add it again later, move the folder to `D:\b\x`, publish:
  "already mapped from another local folder". No action in the app clears it.
- **Why it happens:** Removing a source detaches the renderer records only. `catalog-adoptions.json` keeps its entry, and the
  source key is the same after adding the repository again.
- **Fix:** Remove a source's adoption records in `CatalogService.removeSource`. Ignore an adoption whose root is gone.

### CAT-B14: Retrying a release after a failed link reports "already released"
- **Severity:** Low   - **Status:** CONFIRMED
- **Where:** `src/main/catalog/catalog-release.ts:171-188` (all three kinds)
- **Trigger -> result:** The release is pushed, then the catalog refresh fails (network). Before the user retries, somebody pushes
  another item to the same branch. The retry ends with a tag conflict, so the folder is never linked to its own
  release. The message told the user to retry.
- **Why it happens:** For an unchanged folder the flow uses the branch **tip** as the release commit. The existing tag points to
  the real release commit, which is no longer the tip.
- **Fix:** If the tag exists and its item tree equals `snapshot.tree`, treat it as landed and link to the tag's commit.

### CAT-B15: A failed ZIP install or update of a board leaves a half-finished state
- **Severity:** Low   - **Status:** CONFIRMED
- **Where:** `src/renderer/api/boards/board-install.ts:59-68` and `165-174`
- **Trigger -> result:** (a) Extraction fails part-way (disk full, a locked file): the partial folder stays, and the next try says
  "Target folder already exists". (b) After an update swap, deleting the `.old-*` folder fails: the new files are in place,
  the user sees "install failed", the record keeps the old version, and the `.old-*` folder stays for ever.
- **Why it happens:** (a) Only the "no manifest" case removes the folder. (b) `removeDir(backupDir)` runs before `recordUpdate`.
- **Fix:** (a) Extract to a staging folder and rename, as `installVersion` does. (b) Record first, then delete the backup as
  best effort.

### CAT-B16: A disk error during a board download is an uncaught exception in main
- **Severity:** Low   - **Status:** CONFIRMED
- **Where:** `src/main/board-download-service.ts:43`
- **Trigger -> result:** The disk is full or the scratch file cannot be opened. The download call rejects correctly, but the write
  stream also emits `error`. No listener is attached and `src/main` has no `uncaughtException` handler.
- **Fix:** Use `pipeline()` from `node:stream/promises`, or attach an `error` listener.

### CAT-B17: Items from a disabled repository show a hex key as their source name
- **Severity:** Low   - **Status:** CONFIRMED
- **Where:** `catalog-update-coordinator.ts:24`; `ToolsetCatalogSurface.ts:42`; `SiteExtensionsTab.ts:238`
- **Trigger -> result:** Disable a repository: its installed items read "Installed from 3fa9c1…".
- **Why it happens:** Names come from the loaded results, and disabled sources are not loaded.
- **Fix:** Read the name from `catalogSources.getSources()`, which lists disabled sources too.

## Refactorings

### CAT-1: One main-owned install record and transaction for toolsets and site extensions
- **Priority:** P1   - **Effort:** L
- **Where:** `catalog-adoption-store.ts`, `catalog-install-service.ts`, `catalog-publish-kind-service.ts`;
  `api/catalog/catalog-install-registry.ts`, `catalog-install-coordinator.ts`, `catalog-update-coordinator.ts`,
  `catalog-removal-coordinator.ts`
- **Problem:** "Item X from source S is installed at R, at commit C" is stored in main and in the renderer, by different
  steps. Main cannot answer "is this folder ours?" for an installed item, so it guesses from the path. Every operation
  crosses IPC several times and needs a hand-written rollback. A crash between main's checkout and the renderer's
  record leaves a folder that can never be installed again.
- **Refactor:** `CatalogInstallStore` in `src/main/catalog/` (a `JsonFileStore` behind a `SerialQueue`) holds one record per
  kind and id and replaces the adoption store. `CatalogInstallService` writes the record inside the same lock as the
  checkout, and offers `install`, `update`, `uninstall`, `restore`, `detachSource`. The renderer reads it through
  `MainSnapshotMirror`, as board trust and extension trust do. Move the old renderer files in once.
- **Payoff:** Removes the cause of B1, B2, B9, B10 and B13. All windows see the same installs.
- **Risk / contracts:** Two files need a one-time migration. Deleting the folder and toolset trust are still renderer work, so
  uninstall keeps one step outside main until toolset trust moves too (PLAT-7 step 4). Boards can follow later.

### CAT-2: One lifecycle class for catalog items instead of two copied flows
- **Priority:** P1   - **Effort:** M
- **Where:** `toolset-catalog-install.ts` (198 lines), `toolset-catalog-updates.ts`, `toolset-catalog-management.ts`,
  `toolset-catalog.ts`; `site-extension-catalog-install.ts` (273), `-updates.ts`, `site-extension-catalog.ts`;
  `catalog-install-kinds.ts`, `catalog-publish-actions.ts`
- **Problem:** Record type, record validation, migration, state mirror, publish recording, publish guard, source detach,
  update flow and rollback exist twice with small accidental differences. B1 is one of them (`onStale` with and without a
  catch). The shared "coordinators" hold only the order of the calls, so each copy still has all the logic.
- **Refactor:** `CatalogItemLifecycle` in `src/renderer/api/catalog/`, with one instance per kind and a small
  `CatalogItemKind` policy that has only the real differences: install parent, confirmation text, check of the installed
  item, trust grant and revoke, and list refresh. The two `*-catalog.ts` facades become the two instances.
- **Payoff:** A fourth kind, or Discard for all kinds, is one change. An install can be followed in 2 files, not 8.
- **Risk / contracts:** Keep the `tools.catalog.*` and site-extension call paths and `data-name` values. Do this together with
  CAT-1, or the class is built around rollback code that CAT-1 deletes.

### CAT-3: Replace the callback policies of publish and release with a concrete workspace class
- **Priority:** P2   - **Effort:** M
- **Where:** `catalog-publish.ts:74-96`, `catalog-release.ts:24-32,100-122`, `catalog-publish-kind-service.ts:153-214,248-321`,
  `board-release.ts:107-151`, `board-publish.ts:67-94`, `board-tree-builder.ts`, `board-remote-update.ts`
- **Problem:** The flows take policy objects with 21 and 21 functions, plus 7 for planning. Boards and kinds fill them
  almost line for line the same (compare `board-release.ts:122-143` with `catalog-publish-kind-service.ts:293-314`).
  `BoardTreeBuilder` is 10 methods that only rename `boardId` to `id`. The reader sees generics, not behavior.
- **Refactor:** `CatalogItemWorkspace` (repo, root, index, pin, id, path, source) owns tip, tree, commit, push, tag, link and
  manifest writing for every kind. The kind gives only: descriptor, manifest validation, review rules, error map, and
  "refresh and find my path". `publish` and `release` become plain functions over a workspace.
- **Payoff:** About 400 lines of forwarding go away. A fix in the release flow is made once and can be read top-down.
- **Risk / contracts:** Board error codes and messages must stay the same (`knownGitBoardErrorMessage`). The board index digest
  and omission marking are board-only and stay in the board kind.

### CAT-4: One publish dialog model
- **Priority:** P2   - **Effort:** M
- **Where:** `CatalogPublishModel.ts:77-100`, `CatalogPublishCoordinator.ts`, `BoardPublishDialog.ts`, `BoardPublishModel.ts`
- **Problem:** `CatalogPublishModel` is about 20 one-line forwards to its policy. The policy has about 35 members, many
  optional, and the two optional ones that a kind forgot are B3 and B12. The two state owners each write open, select source, identity
  retry, pull-request retry and next patch version.
- **Refactor:** Delete `CatalogPublishModel`. Keep one `CatalogPublishDialogModel` that owns the state and these actions, with a
  small injected `operations` object (list files, submit) and a text table per kind. Make all members required.
- **Payoff:** Missing behavior becomes a compile error. The board and kind dialogs cannot drift.
- **Risk / contracts:** The `data-name` values differ per kind and UI tests use them. The board guard (`BoardOperationGuard`)
  stays an injected lock.

### CAT-5: Put neutral code in neutral places with neutral names
- **Priority:** P2   - **Effort:** M (mechanical)
- **Where:** `src/main/board-catalog/{catalog-service,source-registry,catalog-operation-queue,board-branch-ref}.ts`;
  `src/shared/board/{catalog-source,catalog-error}.ts`; `src/renderer/api/boards/board-catalog-sources.ts`;
  the IPC names `listBoardCatalogSources` and `eBoardCatalogSourcesChanged`
- **Problem:** `boardCatalogService` owns the repositories of **all** kinds and also the board results.
  `main/catalog` imports `main/board-catalog` 9 times and is imported back 14 times, so neither folder is the lower layer.
  There are two files called `catalog-repository.ts`, each with a class `CatalogRepository`. A fresh agent who looks for "who
  owns repositories" finds a board service.
- **Refactor:** Split `CatalogService` into `CatalogSourceService` (registry, phases, add, remove, enable, move; in
  `main/catalog/`) and `BoardCatalogResults` (refresh, last result, resolve release; stays in `board-catalog/`). Move the
  queue, source and error modules to `catalog/`. Rename `prepareBoardBranch` and `BoardCatalogSourceEntry`. Add an import
  zone: `main/catalog` must not import `main/board-catalog`.
- **Payoff:** Clear direction: git, then catalog, then boards. The zone keeps it that way.
- **Risk / contracts:** File names on disk (`board-sources/`, `board-catalog-sources.json`) must stay.

### CAT-6: One publish exclusion rule
- **Priority:** P2   - **Effort:** S
- **Where:** `src/shared/catalog/catalog-publish.ts:9-12,58-61`; `src/main/catalog/catalog-publish-kinds.ts:14-38`
- **Problem:** The same list of patterns is written three times and the same predicate three times, with different handling
  of `.git`. None ignores case (B7).
- **Refactor:** Keep the list and `isDefaultCatalogPublishExcluded` in `shared/catalog`, both compare lower-cased. The two kind
  policies use them. `isSecretPath` is a second named rule next to it, also used by `toolset-checkout-policy.ts`.
- **Payoff:** Fixes B7 for boards, toolsets and extensions in one place.
- **Risk / contracts:** None on the wire.

### CAT-7: Use the kind descriptor instead of `kind === "toolset"`
- **Priority:** P3   - **Effort:** S
- **Where:** 52 comparisons in 14 files, for example `CatalogPublishCoordinator.ts` (9) and
  `catalog-publish-kind-service.ts` (7); `catalog-install-kinds.ts:46-77`
- **Problem:** The descriptor exists, but labels ("toolset" / "site extension"), catalog parsing, manifest checks and texts are
  chosen by hand at each site. Its `installParent` and `registration` fields are read only to compare a constant with
  itself, and boards say `not-implemented`.
- **Refactor:** Add `label` and `validateManifest` to the descriptor, and a `catalogKinds` record keyed by id. Delete
  `installParent`, `registration` and `DeferredCatalogInstallSlot`. Do it as part of CAT-2 and CAT-3.
- **Payoff:** A new kind is found by the compiler, not by searching for string comparisons.
- **Risk / contracts:** None.

### CAT-8: Give toolsets and site extensions the missing Discard action
- **Priority:** P3   - **Effort:** S after CAT-1
- **Where:** `catalog-install-service.ts`; `board-checkout.ts:84-96` as the model
- **Problem:** A local change blocks updates, and the only way out is to remove the item, which deletes the folder and, for a
  toolset, its `.env`.
- **Refactor:** Move `discard` from `BoardCheckoutService` to `CatalogCheckoutService` and show it where the "local changes" error
  appears.
- **Payoff:** The same behavior for all kinds, and no lost secrets.
- **Risk / contracts:** Needs a confirmation dialog and new translated text.

## Small items

- `catalog-install-service.ts:89`: the fallback adds `data` twice (`getDataFolder()` already ends with it). It is reached
  only when no folder was ever bound.
- `catalog-publish-kinds.ts:77`: `readCatalogPublishReleaseVersion` has no caller.
- `catalog-removal-coordinator.ts:24`: `catalogInstallRemoval` is a second name for `removeCatalogItem`.
- `OnDemandCatalogEntry.tagCommits` is filled (`on-demand-catalog-service.ts:103`) but nothing outside boards reads it.
- `CatalogAdoptionRecord` stores version, ref, commit and tree; only `root` and `path` are ever read.
- `on-demand-catalog-service.ts:35-36` detects a disabled source by comparing the error text. Use a coded error.
- `catalog-adoption-store.ts:54,61,69` compares roots with `toLowerCase()`, also on Linux. Use `resolvedPathCompareKey`.
- `insertCatalogEntry` throws a plain object, not an `Error`; only the board wrapper converts it.
- `catalog-install-service.ts:37,58` passes `{ enabled: false }`, but `resolve` loads enabled sources only, so a disabled
  source fails with "The selected release changed". It also differs from the policy at `catalog-service.ts:58-67`.
- `catalog-checkout.ts:38-40`: the target folder is created before the `try`. If creating the index folder fails, an empty
  folder stays and blocks the next install.
- `board-install-registry.ts:113` says "insert or replace-by-id … re-installing to a new dir moves it"; the shared registry
  throws for an existing id. The file header (lines 11-12) has the same old text.
- `board-install.ts:26-32`, `published-boards-service.ts:56-69` and `board-catalog-sources.ts:46-49` have doc comments that sit
  above the wrong function. `BoardInfoEditorModel.ts:246,251-252` has comments for fields that moved away.
- `published-boards-service.ts:235,292`: `net.fetch` has no timeout, so a hanging host keeps `publishedBoards.load()` waiting.
- `board-download-service.ts`: the declared `size` is used for progress only; a longer body is written in full before the
  checksum fails.
- Every load, refresh and publish runs `git fsck --connectivity-only` (`catalog-repository.ts:244`). Opening Tools, Site
  extensions and Search runs it several times for each repository. Once per session and clone is enough.
- `toolset-catalog-install.ts:131-132` reuses `tools.noRequestRules` and `tools.noFetchHosts` as "None" for tools and variables,
  and many toolset errors use `tools.siteExtensionActionFailed`. Give them neutral keys.
- `CatalogSearchView.ts:279-431`: `render` is 153 lines; the empty state (359-429) can be its own view.
- `ToolsetCatalogSurface.load` has no guard after `dispose` and is called without a catch, so its errors are never shown.
- `architecture/key-files.md:33` still describes "deferred install/registration slots".
