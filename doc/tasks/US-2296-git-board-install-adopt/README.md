# US-2296: Install, update and adopt boards through git (renderer)

## Goal

Integrate renderer install, update and ZIP adoption with [EPIC-227](../../epics/EPIC-227.md), preserving board roots and trust. This reviewed plan has been implemented in the renderer. US-2295 owns the main-process contract and follow-up below; US-2297 owns the new Board Info lists, status and Discard button.

## Background

1. `src/renderer/api/boards/board-install.ts` installs ZIPs at `<parent>/<id>` using `assertContained`. Its `installVersion` stages a ZIP, calls `preSwap`, stops the service, swaps folders, records the install and reloads caches. Its same-root `downloadBoard` currently bypasses lifecycle by calling `updateBoard` directly.
2. `src/renderer/api/boards/board-lifecycle.ts` owns window-local busy checks, page release and `isIdle`. `src/renderer/api/boards/busy-boards.ts` and the page router describe only this window. `src/renderer/api/boards/board-install-registry.ts` reloads `installedBoards.json` before writes; each window has its own snapshot and there is no cross-window transaction.
3. `src/renderer/api/boards/published-boards.ts` mirrors ZIP display data. `board-update-query.ts` compares ZIP versions; `board-updates.ts` calls the lifecycle. `SearchBoardsTab.ts`, `EditorsTreeView.ts` and `BoardToolbar.ts` subscribe to the ZIP catalog. `src/renderer/api/boards.ts` has script-facing download, install and update queries. `BoardInfoEditorModel.ts` chooses the install directory, correlates ZIP `eBoardInstallProgress` by `installId`, and routes version changes through lifecycle. `BoardInfoEditorView.ts` shows bytes and Cancel; `ProgressBarView` supports an indeterminate value.
4. `src/shared/board/catalog-result.ts` stores source results, releases, `newestStable` and `tagCommits`. `src/main/board-catalog/refresh-flow.ts` retains the last good result on failure. `src/main/board-catalog/source-registry.ts` derives a 16-hex key from source identity: `persephone-boards` names the default repository, not its literal key.
5. In-place file changes use the existing permission check: `BoardEditorView.preflightWebview` calls `requestBoardTrust`, which reloads `boardRegistry`. `src/ipc/main/board-handlers.ts` refreshes the trust snapshot, and `src/main/board-trust-service.ts` rereads manifests. A widening grant or added use prompts on next open; other manifest changes do not necessarily prompt.
6. `board-updates.ts` mentions a toast, but `setLastNotified` has no current callers. Do not assume that a working toast exists; all existing update surfaces and script queries must use the same decision.

## Contract from US-2295 (as implemented + follow-up)

The renderer consumes the implemented contract in `src/shared/board/board-checkout.ts` and `src/ipc/contracts/boards.ts`. The original plan text below was corrected after US-2295 landed: `listBoardCatalogSources()` is present and returns `BoardCatalogSourceEntry[]` including `isDefault`; `listGitBoardReleases()` returns typed `BoardReleaseEntry[]`, not `unknown[]`; and release `expectedCommit` is optional. The status metadata, coded errors, idempotent adoption and pin behavior are US-2295 follow-up; use those implemented definitions and do not add main-process code in US-2296.

```ts
type GitBoardRequest = { sourceKey: string; boardId: string; root: string };
type GitBoardRecordedRequest = GitBoardRequest & { commit: string; treeHash: string };
type BoardCheckoutRef =
    | { kind: "release"; version: string; expectedCommit?: string }
    | { kind: "branch"; name: string }
    | { kind: "commit"; commit: string };
type CheckoutResult = { commit: string; treeHash: string; version: string };
type BoardCheckoutStatus = {
    modified: string[]; deleted: string[]; untracked: string[];
    commit: string; treeHash: string;
};
type BoardAdoptionResult =
    | { kind: "adopted"; tag: string; commit: string; treeHash: string;
        changes: { modified: string[]; deleted: string[]; untracked: string[] } }
    | { kind: "no-release" };
type BoardCatalogSourceEntry = { key: string; url: string; branch: string; isDefault: boolean };

installGitBoard(request: GitBoardRequest & { ref: BoardCheckoutRef }): Promise<CheckoutResult>;
switchGitBoard(request: GitBoardRecordedRequest & { ref: BoardCheckoutRef }): Promise<CheckoutResult>;
getGitBoardStatus(request: GitBoardRecordedRequest): Promise<BoardCheckoutStatus>;
discardGitBoardChanges(request: GitBoardRecordedRequest): Promise<BoardCheckoutStatus>;
adoptGitBoard(request: GitBoardRequest & { version: string }): Promise<BoardAdoptionResult>;
dropGitBoardIndex(request: GitBoardRequest): Promise<void>;
listBoardCatalogSources(): Promise<BoardCatalogSourceEntry[]>;
getBoardCatalogLastResult(sourceKey?: string): Promise<CatalogRefreshState>;
refreshBoardCatalog(sourceKey?: string): Promise<CatalogRefreshState>;
listGitBoardReleases(sourceKey: string | undefined, boardId: string): Promise<BoardReleaseEntry[]>;
listGitBoardCommits(request: GitBoardRequest): Promise<BoardCommitEntry[]>;
listGitBoardBranches(request: GitBoardRequest): Promise<BoardBranchEntry[]>;
eBoardCatalogRefreshed: EventObject<{ sourceKey: string }>;
```

- Follow-up: `getGitBoardStatus` returns the checked-out `commit` and `treeHash` from the root's installed pin. `switchGitBoard` uses that pin's commit/tree as its from-side; the supplied commit/tree are fallback for index rebuild. `adoptGitBoard` returns the same `adopted` result without rebuilding when that root's pin already points to the release commit.
- Follow-up: main checks the target manifest's `minAppVersion` before changing files. A release ref's `expectedCommit` protects against a moved tag. Add code constants to `src/shared/board/board-checkout.ts`: `BOARD_LOCAL_CHANGES` (tracked edits), `BOARD_INCOMPATIBLE` (app too old), and `BOARD_TARGET_MOVED` (tag differs from expected commit). Errors use `codedError` from `src/shared/coded-error.ts` and the existing `src/shared/wire-error.ts` transport. Renderer branches on `.code`, never message text.
- The current release-list return type is `unknown[]` in the inspected contract. US-2297 owns list UI; do not invent a list result schema in this task. The mirror uses `CatalogRefreshState` from `src/shared/board/catalog-result.ts` and the event only announces a successful refresh after persistence.

## Implementation Plan

1. [x] **Registry — `src/renderer/api/boards/board-install-registry.ts`.**
   - Add `source?`, `tag?`, `branch?`, `commit?`, `treeHash?` to `InstalledBoardEntry`. ZIP entries have none. Validate complete Git tuples, 16-hex source keys, full object IDs, branch names and release tags using existing shared helpers (`isValidCatalogBranch`, `parseCatalogReleaseTag` and US-2295 checkout helpers). Drop malformed partial Git entries with a console warning; never reinterpret them as ZIP. Keep valid legacy entries and installed manifest `version`.
   - Before update, switch, discard, uninstall or adoption record, call `load()` and re-read the entry and offer. Abort when the relevant ID, root, version or Git metadata changed. `record()` and `remove()` retain their existing reload-before-write pattern. This is a fresh-state check, not an atomic CAS.
   - During `load()` prune entries missing their manifest. For Git call `dropGitBoardIndex({ sourceKey, boardId, root })`; log a failure and still remove the stale registry entry. Use `BoardRoot` for root comparisons.

2. [x] **Catalog mirror — new `src/renderer/api/boards/board-git-catalog.ts`; startup — `src/renderer/api/app-startup.ts`.**
   - Define `load(): Promise<void>`, `get(sourceKey: string): CatalogRefreshState | undefined`, and `subscribe(listener: () => void): () => void`. Enumerate `listBoardCatalogSources()` and read `getBoardCatalogLastResult(key)` for each source. Resolve the default key by `catalogSourceIdentity(DEFAULT_CATALOG_SOURCE)`, not a hardcoded name.
   - Subscribe before the first pull to `eBoardCatalogRefreshed`; re-read that source locally on each event. Coalesce pulls per key and repeat when an event arrives during a pull so older reads cannot replace newer state. Reuse `MainSnapshotMirror` race handling where suitable. A failed refresh retains its last good result and emits no success event. Never wait for a network refresh when rendering.
   - Start in the existing non-session startup table. Each window handles the event, runs its adoption pass if it is the default source, then calls `boardInstallRegistry.load()` even when adoption finds nothing. Startup snapshot reads do not themselves imply a successful refresh.

3. [x] **Shared decision — new `src/shared/board/board-offer.ts`.**
   - Define `selectBoardOffer(zipEntry, sourceState, installed)` with minimal structural inputs, independent of renderer and IPC types. Return the selected install kind, release/version, minimum app version and optional update target. Reuse `parseStrictSemVer`, `compareVersions`, `isPinnedBoardRef`, `hasMovedBoardTag` and `CatalogRefreshState`.
   - For fresh installs choose the source's valid newest stable release, including its retained manifest, tag, commit and tree. Otherwise use the stable ZIP entry. ZIP remains display metadata. Use the Git manifest's `minAppVersion` for the selected Git release and `publishedBoards.isCompatible` / `getBoardCompatibility`.
   - A Git-installed board uses its recorded source and never falls back to ZIP. Branch or untagged commit is pinned; offer no update. Offer newer stable, or the installed release's moved tag when there is no newer stable. Compare the installed commit with current `tagCommits`; a deleted tag alone offers nothing. For an older moved tag, offer it even if its manifest is not retained; main performs the final compatibility check. Carry the target commit into `expectedCommit`.

4. [x] **Offer consumers — `src/renderer/api/boards/board-update-query.ts`, `board-updates.ts`, `published-boards.ts`.**
   - Make `getBoardUpdateForEntry` and `listBoardUpdatesByRoot` delegate to the shared rule. Extend `BoardUpdate` with a discriminated Git/ZIP target and target commit. `runBoardUpdate(update: BoardUpdate): Promise<boolean>` reloads the registry, recomputes the offer and aborts if it changed, then uses lifecycle.
   - `publishedBoards.listEntries()` exposes selected version and minimum separately from ZIP display metadata; add those and target commit to `detailsKey`. Apply the same decision in file/folder compatibility filters. Keep selection logic out of `published-boards.ts`.
   - In `src/renderer/editors/tools-hub/SearchBoardsTab.ts`, `EditorsTreeView.ts` and `src/renderer/editors/board/BoardToolbar.ts`, subscribe to the Git mirror as well as existing sources. Display selected version/minimum while retaining ZIP name, description, screenshot and size. Ensure Board Info also reacts to Git changes.

5. [x] **Git operations — new `src/renderer/api/boards/board-git-install.ts`; existing `board-install.ts`.**
   - Extract `assertContained(parent: string, child: string): void` into new `src/renderer/api/boards/board-install-path.ts`, used by both installers; reuse `fpJoin` and `fpIsInside`. Fresh install calls `installGitBoard({ sourceKey, boardId, root, ref: { kind: "release", version, expectedCommit } })`, reads `readBoardManifest(root)`, verifies its version against the result and records the returned commit/tree and release tag. Do not grant trust. Never delete a pre-existing folder on renderer validation failure.
   - Define `reconcileGitBoard(entry: InstalledBoardEntry): Promise<InstalledBoardEntry>` here. Call `getGitBoardStatus` with the recorded metadata; if its commit differs, reload the registry, verify the same entry, read the installed manifest version, and re-record the returned commit/tree. Recompute a release tag from the source snapshot with the shared helpers if the commit matches a known release; otherwise preserve the existing branch/commit kind. The main pin is authoritative for checked-out commit. Call reconciliation when status is requested and before a Git mutation; use the reconciled entry for the operation.
   - Keep ZIP record creation free of Git fields. Existing-root installs use lifecycle, including the `downloadBoard` same-root path; never update a Git install with ZIP.

6. [x] **Lifecycle and scripts — `src/renderer/api/boards/board-lifecycle.ts`, `src/renderer/api/boards.ts`.**
   - Expose `switchGitBoard(root: string, ref: BoardCheckoutRef): Promise<boolean>` and `discardGitBoardChanges(root: string): Promise<boolean>` for US-2297. Both reload and verify the entry, use the existing `release(root, "updating", false)`, stop the module service, recheck `isIdle(root)` immediately before the RPC, and use `ui.showProgress`. Discard rewrites tracked files, so it requires the same steps.
   - On successful switch, record result version/commit/tree and release tag or branch/commit kind. On successful switch or discard call `invalidateBoardDisplayText(root)`, `boardRegistry.reload()` and `customEditorRegistry.refresh()`. Handle `BOARD_LOCAL_CHANGES`, `BOARD_INCOMPATIBLE` and `BOARD_TARGET_MOVED` by code, with localized actionable messages; use `errMessage` for other errors.
   - For `delete` / `uninstall`, reload and verify the entry before mutation and call `dropGitBoardIndex` for Git entries. For managed `rename`, rename first, drop the **old** root's index/pin, then record the same Git metadata at the new root. The new index/pin rebuild lazily from recorded commit/tree; no migration API. A manually moved/copied folder is not adopted by path.
   - Route `downloadPublished`, `installPublished`, explicit-version switches and update queries through the same selection/lifecycle. Recompute after registry reload; ZIP installs record no Git fields. Preserve existing trust and script return contracts. `installPublished` currently ignores `opts.version` for a fresh interactive install; do not silently change that contract in this task.

7. [x] **Adoption — new `src/renderer/api/boards/board-git-adoption.ts`.**
   - Define `adoptDefaultSource(result: CatalogRefreshResult): Promise<void>`. After every successful **default-source** refresh, load the registry and visit entries with no source whose IDs are listed in that result. Call `adoptGitBoard({ sourceKey, boardId, root, version })`.
   - On `adopted`, reload and verify the same ID, `BoardRoot`, version and absence of source before recording source/tag/commit/tree. If already recorded with identical fields, do nothing; if changed, abort that record. `no-release` leaves ZIP unchanged and is retried on later successful refresh. The main idempotence follow-up makes duplicate same-release adoption in multiple windows harmless; adoption does not write board files or change trust.

8. [x] **Board Info and text — `src/renderer/editors/board-info/BoardInfoEditorModel.ts`, `BoardInfoEditorView.ts`, `src/shared/i18n/en/`.**
   - Route `download` and `installBoardVersion` through the common Git/ZIP dispatcher. For Git expose a distinct in-flight state and show `ProgressBarView` with undefined `value`, localized installing text and no Cancel. Keep ZIP `installId`, byte progress and `cancelBoardDownload`. Do not synthesize byte progress.
   - Add only needed English messages, including tracked changes and Board Info Discard guidance. Translation waits until epic close. Do not build US-2297's lists, status line or Discard button.

9. [x] **Verification.** `npm run typecheck` and `npm run lint` pass; no tests or test harnesses were added. [ ] The manual install and multi-window scenario matrix could not be run: the connected Persephone runtime call timed out while the dev app was running. The list, sidebar, toolbar, Board Info and script surfaces were checked by tracing their shared offer/lifecycle paths. Strict-folder null fixes are type-only unless separately recorded. No `window.persephone` change was needed.

### Before → after examples

`src/renderer/api/boards/board-update-query.ts`:

```ts
// Before
if (compareVersions(installed.version, catalogEntry.version) <= 0) return null;
// After: selectBoardOffer owns the decision; projection uses its target and compatibility.
const offer = selectBoardOffer(catalogEntry, sourceState, installed);
```

`src/renderer/api/boards/board-install-registry.ts`:

```ts
// Before
if (await isBoardFolder(entry.root)) alive.push(entry);
// After: prune even if index cleanup fails.
if (await isBoardFolder(entry.root)) alive.push(entry);
else if (entry.source) {
    try { await api.dropGitBoardIndex({ sourceKey: entry.source, boardId: entry.id, root: entry.root }); }
    catch (error) { console.warn("Failed to drop board index", error); }
}
```

`src/renderer/editors/board-info/BoardInfoEditorView.ts`:

```ts
// Before
value: status.received, max: status.total ?? entry.archive.size,
// After: the extended status projection distinguishes Git from ZIP.
value: status.kind === "installing-git" ? undefined : status.received,
max: status.kind === "installing-git" ? undefined : status.total ?? entry.archive.size,
```

## Concerns / Decisions

1. **Registry and adoption:** reload/recheck and idempotent adoption in every window; no transaction, leader or broadcast. Reason: this accepts today's ZIP registry consistency model. Refresh events reload each window after adoption; concurrent read/write is not an atomic CAS.
2. **Interrupted checkout:** reconcile status against main's installed pin; no journal. Reason: the pin supplies the checked-out commit/tree and existing registry writes can be retried.
3. **Lifecycle scope:** window-local busy refusal, page release, service stop and idle check immediately before RPC; no app-wide gate. Reason: this matches the ZIP `preSwap` guarantee and accepts reopening or activity in another window during an in-flight RPC as a limitation.
4. **Sources and compatibility:** US-2295 supplies source enumeration and enforces target compatibility before writes. Reason: the newest stable manifest suffices for normal offers; older moved tags can be offered and checked by main.
5. **Errors and ref races:** US-2295 supplies the three coded errors and expected commit on release refs. Reason: callers can show useful guidance and reject stale targets without parsing text.
6. **Rename and cleanup:** managed rename drops the old index and lazily rebuilds at the new root; prune logs cleanup failure and still removes the record. Reason: the index is a rebuildable cache and an orphaned index for a missing root is harmless.
7. **Invalid registry state:** warn and drop partial Git tuples. Reason: malformed metadata must not turn a Git checkout into a ZIP entry.
8. **Common lifecycle:** scripts and UI re-read state and use the same operation entry points; ZIP records never gain Git fields. Reason: updates must agree across surfaces and retain the correct source.

Discard restores tracked paths, including a replacement created at a formerly deleted tracked path; separate untracked paths survive. This follows the US-2295 Git behavior and should be communicated by US-2297's UI.

## Acceptance Criteria

- [x] One shared rule selects stable Git/ZIP installs and updates, handles pins and moved/deleted tags, and uses the selected Git manifest for newest-stable compatibility. Main rejects incompatible older targets before writes.
- [x] Registry validates Git fields, preserves ZIP entries, reloads and rechecks before mutations, and prunes stale entries even when index cleanup fails. Managed rename, delete and prune drop the appropriate index.
- [x] Each window mirrors source results and reloads its registry after refresh; default-source adoption is idempotent, retries `no-release` and never changes board files or trust.
- [x] Status reconciles differing commit/tree from main's pin. Git switch/discard use the existing window-local lifecycle and coded errors; update actions recompute offers after reload.
- [x] List, sidebar, toolbar, Board Info and scripts agree; Git progress is indeterminate and not falsely cancellable. The existing permission prompt runs on next open when required.
- [x] Import zones and board-rule ownership are preserved; no new protocol, bridge change, tests or test harnesses. Typecheck and lint pass after implementation.

## Files Changed

| Path | Planned change |
|---|---|
| `src/shared/board/board-offer.ts` | Shared install/update selection. |
| `src/renderer/api/boards/board-git-catalog.ts`, `board-git-adoption.ts`, `board-git-install.ts`, `board-published-install.ts` | Mirror, adoption, checkout/reconciliation and script install collaborators. |
| `src/renderer/api/boards/board-install-registry.ts`, `board-install.ts`, `board-install-path.ts`, `board-lifecycle.ts` | Registry fields, containment, lifecycle, prune/rename/delete cleanup. |
| `src/renderer/api/boards/board-update-query.ts`, `board-updates.ts`, `published-boards.ts` | Shared offer projection and routing. |
| `src/renderer/api/app-startup.ts`, `src/renderer/api/boards.ts` | Mirror startup and script API routing. |
| `src/renderer/editors/tools-hub/SearchBoardsTab.ts`, `EditorsTreeView.ts`, `src/renderer/editors/board/BoardToolbar.ts`, `src/renderer/api/boards/board-editor-source.ts` | Reactive Git offers, selected version and compatibility filters. |
| `src/renderer/editors/board-info/BoardInfoEditorModel.ts`, `BoardInfoEditorView.ts`, `src/renderer/api/types/board-info-editor.d.ts`, `assets/editor-types/board-info-editor.d.ts`, `src/shared/i18n/en/` | Install dispatch, progress and English messages. |
| `src/renderer/api/boards/request-board-trust.ts`, `published-board-display-text.ts`, `busy-boards.ts` | No changes expected; reuse existing helpers. |
| `src/ipc/renderer/api.ts`, `src/shared/board-bridge-version.ts`, main-process files | No changes in this task; US-2295 owns its documented contract and follow-up. |
| `doc/active-work.md`, `doc/epics/EPIC-227.md` | No changes. |

