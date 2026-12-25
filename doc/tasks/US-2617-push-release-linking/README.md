# US-2617: Push and release end in one consistent state

Epic: [EPIC-282](../../epics/EPIC-282.md). Source: CAT2-B1, B14, B15, B16 of the
[code review of 2026-12-24](../../reviews/code-review-2026-12-24/03-catalogs-tools.md), two of its small items, and the backlog row
"Publish 'pushed but not linked' message repeats".

## Goal

Publish, Push and Release of boards and of the kinds either finish, or say once that the repository has the change and that the same button
finishes it. The retry adds no commit and no tag, and links only a commit that holds the files that were sent. One repository that fails or does
not answer does not block the others.

## Background (verified in the present code)

**Flow.** `releaseCatalogFolder` and `pushCatalogFolderUpdate` (`src/main/catalog/catalog-release.ts`) and `publishCatalog`
(`catalog-publish.ts`) are shared. The adapters are `board-catalog/board-release.ts`, `board-catalog/board-publish.ts`,
`board-catalog/board-remote-update.ts` and `catalog/catalog-publish-kind-service.ts`. All end in `linkCatalogCheckout`
(`catalog-remote-update.ts`): refresh the catalog, find the item, compare the item tree of the commit, install index and pin.

**Records.** Main writes the record of a kind inside `link`. The renderer writes the record of a board after main returns
(`recordUpdatedGitBoard`, `publishLocalGitBoard` in `api/boards/board-git-publish.ts`).

**Why a retry converges today.** The pin moves last in `installCatalogIndex`, which restores the index on failure. Publish finds an equal entry
(`existing && currentTree === folderTree`). Push finds an equal tree (`plan.kind === "same"`). Release finds its tag with an equal tree, and it
checks `existingTag !== commit` before any push, so a second tag cannot be written.

**Kinds have no Push.** Only Publish and Release.

## Findings

| Finding | Verdict | Cause and trigger |
|---------|---------|-------------------|
| B1 | Confirmed | `board-release.ts` `requireBoardPath` refuses on `state.lastError` although the last good result is kept beside it. It also blocks the retry after a failed refresh in `link`. Trigger: a refresh fails (offline at start), later Push or Release. |
| B14 | Confirmed, kinds only | `CatalogItemLifecycle.afterPublish` calls `OnDemandCatalog.refresh()`, which loads every enabled repository. `ToolsetCatalogSurface` passes an `onChanged` that calls `onDemand.load()`, which waits for the same when the cache is empty. `RepositoriesModel.refresh` does it too. Boards refresh only the one repository (`link`). |
| B15 | Confirmed | `linkCatalogCheckout` uses `target.commit` only on the default branch; elsewhere it reads the branch tip. A release retry passes the tag commit, which is then ignored. |
| B16 | Confirmed, boards only | `target()` requires `enabled: false`; `link` calls `boardCatalogResults.refreshWhileSourceLocked`, which requires `enabled: true`. Kinds refresh through `onDemandCatalogRepository`, which has no such check. |
| Suggested version | Confirmed | `CatalogPublishCoordinator.open` uses `nextPatch(record.version)`, lower than a manifest the author raised. `BoardPublishModel.open` uses `nextPatch(manifest)`: after a release that failed behind the push and wrote the manifest, a reopened dialog suggests one more version, and submitting it makes a second commit and tag. |
| Submit after "done" | Confirmed | `CatalogPublishDialogView` disables submit on busy and loading only. Affects boards and kinds. |
| Repeating message | Confirmed, boards and kinds | `publishCatalog` wraps in the inner catch and again in the outer one; `BoardPublishService.link` adds a third sentence. The kinds' `installFailed` repeats the `linkFailure` sentence. |

Found while checking, in scope:

- **F1. A release on another branch forgets the branch.** `releaseInstalledGitBoard` records `branch: undefined`. The next Push then goes to the
  default branch with the release commit as its base, and `planCatalogFolderUpdate` brings the default branch's older files into the folder
  as a "remote change". Read from the code, not run. Without this fix the commit somebody pushed to `next` is neither offered nor merged.
- **F2. A board or item removed from `catalog.json` is still pushed.** The path comes from a cached result (boards) or the record (kinds). The push
  and the tag land, then linking fails on every retry. A removed **folder** is not recreated: `planCatalogFolderUpdate` returns a conflict when
  the tip has no tree at the path and the base has one, before anything is written.
- **F3. Release through a pull request can leave two branches.** After the branch is pushed, a failed manifest write throws. The retry builds a new
  commit and pushes a second `persephone/…` branch. `createCatalogPullRequest` itself never throws.

The review's and the epic's "the path comes from the catalog, else from the record" cannot work: `linkCatalogCheckout` needs the catalog entry, so
a board that only the record knows can be pushed but never linked (F2). The smallest alternative, used here: read `catalog.json` at the freshly
fetched default-branch tip. The cache is then not consulted at all.

## Implementation plan

### 1. `src/main/catalog/catalog-push-rules.ts` (new; owner of the rules around a push)

```ts
export type CatalogPushAction = "Publish" | "Push" | "Release";

/** The repository has the change; `step` links this folder to it. One sentence, added here and nowhere else. */
export async function finishAfterPush<T>(action: CatalogPushAction, step: () => Promise<T>): Promise<T>;
// throws new Error(`The change is in the repository, but this folder could not be linked: ${errMessage(error)} `
//     + `Press ${action} again to finish; nothing is sent twice.`, { cause: error })

/** Nothing is pushed for an item the catalog at the tip does not list. */
export function requireListedEntry<T>(entry: T | undefined): T;   // codedError(CATALOG_ENTRY_GONE, "The repository's catalog no longer lists this item. Nothing was pushed.")

/** A step after a pushed pull-request branch: its failure is reported, never thrown (a retry would push a second branch). */
export async function pullRequestWarning(step: () => Promise<void>): Promise<string | undefined>;
```

`CATALOG_ENTRY_GONE = "catalog-entry-gone"` goes into `src/shared/catalog/catalog-publish.ts`.

### 2. `catalog-release.ts`

- `releaseCatalogFolder`: in the tag recovery block and after the push, run `writeManifest` + `link` inside `finishAfterPush("Release", …)`.
- Pull-request branch of the release: `const manifestWarning = await pullRequestWarning(() => policy.writeManifest(…))`;
  `pullRequestResult(prBranch, { ...pull, ...(manifestWarning ? { manifestWarning } : {}) })`.
- `pushCatalogFolderUpdate`: both `link` calls (plan `same`, and after the push) inside `finishAfterPush("Push", …)`.
- `CatalogReleaseFlowPolicy.link` gets a last argument `checkBranchTip: boolean`: push passes `true`, release `false`.
- `writeCatalogManifestIfUnchanged` writes with `replaceExistingFile` (`src/shared/node/durable-file.ts`); the "unchanged" test moves into its
  `beforeReplace`. Failure leaves the old manifest whole. Text: `` `${label} changed while this was running and was not overwritten.` ``
  (the `action` parameter is removed with its callers' argument).

### 3. `catalog-remote-update.ts` (B15)

`CatalogLinkTarget` gets `checkBranchTip?: boolean`.

```ts
// before
const tip = onDefaultBranch ? target.commit : await policy.branchTip(source, target.branch);
…
const commit = onDefaultBranch ? target.commit : tip;
// after
const commit = target.checkBranchTip && !onDefaultBranch ? await policy.branchTip(source, target.branch) : target.commit;
if (await policy.pathTree(location, commit, itemPath) !== target.tree) throw errors.treeChanged(onDefaultBranch);
```

The tree test stays for every link: the commit of the tag must hold the released tree. `board-release.ts` `flowPolicy.link` passes the flag through
`boardRemoteUpdate.link`; the kinds' `link` passes nothing.

### 4. `catalog-publish.ts` (message once)

- Remove the `pushed` flag, the outer `try`/`catch` and the policy member `linkFailure`.
- Both `policy.link` calls (equal entry, and after the push) run inside `finishAfterPush("Publish", …)`. `pullRequestFailure` stays.
- Remove `linkCatalogPublish`. `BoardPublishService.link` calls `boardRemoteUpdate.link` directly; `notLinked` and the `identicalLink` argument go.
- Link error texts carry the detail only, in `LINK_ERRORS` of `board-release.ts` and `board-publish.ts` and in the two inline sets of
  `catalog-publish-kind-service.ts`: "The catalog could not be refreshed: …", "The catalog does not list the item at its path.",
  "The item changed on the branch after the push.", and for `installFailed` the underlying message (drop the kinds' `installFailed`).
- Kinds publish `pullRequest` policy: write the manifest through `pullRequestWarning`, and pass `manifestWarning` on in the result.
- `manifestWarning?: string` is added to the pull-request variants in `shared/board/board-publish.ts`, `shared/catalog/catalog-publish.ts` and
  `CatalogPublishResultPullRequest`.

### 5. Pre-push check of the catalog (B1, F2)

`board-release.ts`: replace `requireBoardPath`; `target(request, location)` calls it, so `reviewBoardPush` needs no fetch of its own.

```ts
/** Where the catalog at the fetched default branch keeps the board. No cached result, so a failed refresh blocks nothing. */
private async listedBoardPath(source: RegisteredCatalogSource, location: CatalogBoardLocation): Promise<string> {
    const tip = await boardCatalogRepository.preparePublishTip(source.key, source);
    const text = await boardTreeBuilder.readCatalogAtTip(location, tip);
    return requireListedEntry(text === undefined ? undefined : parseCatalog(text).boards.find((entry) => entry.id === location.boardId)).path;
}
```

Remove the `boardCatalogResults` import if unused. Offline: the fetch fails with Git's error and nothing changes.

`catalog-publish-kind-service.ts` `release`: one fetch and one catalog read at the tip (US-2618's), then
`requireListedEntry(parseEntry(…))`, then US-2618's "the item moved" refusal on the same entry. Boards follow the listed path.

### 6. Disabled repository (B16)

- `board-catalog-results.ts`: `refreshWhileSourceLocked(key, source?, options: { relink?: boolean } = {})`; `requireSource` with
  `enabled: !options.relink`. Only `board-remote-update.ts` passes `relink: true`. A source being removed stays refused.
- `catalog-source-service.ts`, comment of `requireSource`: "Relinking after a push refreshes the repository also when it is disabled; it stays
  disabled."

What takes the refreshed result of a disabled repository: `eBoardCatalogRefreshed` → `boardGitCatalog.onRefreshed` stores it in
`results[key]`. Readers stay safe without a change: `publishedBoards.getCatalog` projects enabled sources only (Search); `selectBoardOffer` gets
`sourceEnabled = false` from `board-update-query.ts`, `board-updates.ts` and `published-boards.ts` (no offer); adoption requires the enabled
default source; `RepositoriesModel.facts` and Board Info show it, as they show the old result today.

### 7. One repository after a publish (B14)

- IPC `loadOnDemandCatalogSource(kind, sourceKey)`: `ipc/contracts/boards.ts` (signature, unbounded reason "Fetches one remote repository."),
  `ipc/main/board-handlers.ts` (same kind check, then `onDemandCatalogService.loadSource`), and the renderer `api` proxy if it lists methods.
- `api/catalog/on-demand-catalog.ts` `refreshSource(sourceKey)`: return at once unless the source is registered and enabled; call main; when the
  source revision is unchanged, replace (or insert, in source order) that entry of `state.sources` and re-run `annotateCatalogDuplicates`. It
  does not change `loaded` or `loading`. When a full load is running, keep the answer in a map that `loadOnce` applies over its own.
- `CatalogPublishHost.afterPublish(sourceKey)`; `CatalogItemLifecycle.afterPublish` calls `onDemand.refreshSource(sourceKey)` (a failure is
  logged, the success text stays), then `policy.refresh()`. The coordinator passes the publish source or `record.sourceKey`.
- `ToolsetCatalogSurface`: the two `onChanged` callbacks call `this.render()`, not `this.load()`.
- `RepositoriesModel.refresh`: replace the loop over `cache.refresh()` with `cache.refreshSource(key)`. Catalog Search keeps the full `refresh()`.

### 8. Renderer

- `shared/catalog/catalog-publish.ts`: `suggestedReleaseVersion(manifestVersion, installedVersion)`: the manifest version when it is higher than
  the installed one, else the next patch of the installed one (of the manifest when there is no usable installed one).
  - `CatalogPublishCoordinator`: `loadFiles` returns the manifest version; `open` uses the function; delete `nextPatch`.
  - `BoardPublishModel.open` (release): read the entry with `requireGitEntry()` and set the version from
    `suggestedReleaseVersion(manifest, entry.version)` before the file list loads; an invalid manifest version keeps `""` and the warning.
    Delete `nextPatch`.
- `CatalogPublishDialogView`: submit is also disabled when `policy.outcomeText(state.outcome).kind` is `done` or `pull-request`.
  `refused` and `conflict` stay enabled.
- F1, `board-git-publish.ts` `releaseInstalledGitBoard`: when `before.branch` is set and differs from
  `boardGitCatalog.getSource(before.source)?.branch`, record `branch: before.branch` and no `tag` (`isValidRecord` refuses both). Else as today.
- `board-git-publish.ts`: wrap `boardInstallRegistry.recordUpdate` (in `recordUpdatedGitBoard`) and `.record` (in `publishLocalGitBoard`):
  `throw new Error(t("board.gitRemoteDoneRecordFailed", { detail: errMessage(error) }), { cause: error })`. The write is atomic; the old record stays.
- `board-git-errors.ts`: `[CATALOG_ENTRY_GONE, "board.publishEntryGone"]`. The coordinator maps the code to `tools.catalogPublishEntryGone`.
- Both `outcomeText`: a pull-request result with `manifestWarning` shows `board.publishManifestNotUpdated` as `guidance` (before the release
  guidance).

New texts:

| Key | English |
|-----|---------|
| `board.gitRemoteDoneRecordFailed` | The change is in the repository, but the installed board list could not be updated: {detail} Run the same action again to finish. |
| `board.publishEntryGone` | The repository's catalog no longer lists this board. Nothing was pushed. |
| `tools.catalogPublishEntryGone` | The repository's catalog no longer lists this item. Nothing was pushed. |
| `board.publishManifestNotUpdated` | The manifest version was not updated on this computer: {detail} Set it to {version} yourself. |

The main-process sentences stay English, as their neighbours are.

### 9. Documents (at the end of the epic)

`doc/architecture/board-catalogs.md` ("Publish, push and release"): the pre-push catalog check, linking to the tag commit, the one post-push
sentence. `doc/architecture/key-files/catalogs.md`: the new module. Delete the backlog row.

No `window.persephone` change: no `BOARD_BRIDGE_VERSION` bump.

## Failures after the push landed (after this task)

In every row the retry is the same button. "Linked" means index, pin and record.

| Flow | Step that fails | User sees | State left | Retry | No second commit or tag; right commit |
|------|-----------------|-----------|------------|-------|---------------------------------------|
| Board Publish | refresh, check, index or pin | once "in the repository… Press Publish again" | old, not linked | equal entry at the tip: links it | tree equality |
| Board Publish | record write (renderer) | `gitRemoteDoneRecordFailed` | pin set, board still local | as above, then records | tree equality |
| Board Push | refresh, check, index or pin | once "… Press Push again" | old pin and record | tree `same`: links the tip | tip holds the pushed tree |
| Board Push | record write | `gitRemoteDoneRecordFailed` | pin new, record old | `same`, or disjoint remote changes merged first | tip |
| Board Release | manifest write | once "… Press Release again" | manifest, pin, record old; commit and tag remote | tag holds the same tree: writes, links | tag commit |
| Board Release | refresh, check, index or pin | the same | manifest new, pin and record old | the same | tag commit |
| Board Release | record write | `gitRemoteDoneRecordFailed` | pin new, record old | the same | tag commit |
| Kind Release | manifest, refresh, check, index or pin, record (main) | once "… Press Release again" | as the board rows | the same | tag commit |
| Kind Publish | manifest, refresh, check, index or pin, record (index and pin are dropped) | once "… Press Publish again" | not linked | equal entry: links | tree equality |
| Release or Publish as pull request | manifest write | pull-request result with the warning; submit disabled | branch remote, manifest old | none needed | one branch |
| Any | the push answer is lost | Git's error (release asks the remote first, `didLand`) | unknown | equal entry, `same` tree or own tag | tree equality or tag commit |

Retries that stop instead of finishing, and why nothing is sent:

- The user changed the item, or unticked an untracked file in the first try and leaves it ticked now: the release reports the tag conflict.
- Somebody else changed the same item on the branch after a push that was not linked: Push reports a conflict (Release still links its tag).
- The catalog no longer lists the item: refused before anything is sent.

## Tests

New helper `integration-test/tests/helpers/board-publish.mjs`: move the dialog and Board Info steps out of
`tests/boards/catalog/publish-release.test.mjs` (which keeps its three tests and imports them). Every test uses a fixture repository and selects it
by name; all declare `requires: ["launch", "git"]`. Refresh failure after a push is injected by pushing a new tag to the bare remote and holding
`<clone>/refs/tags/<tag>.lock` (the pre-push fetches take no tags).

**New module `tests/boards/catalog/push-linking.test.mjs`**

| Name | Steps | Fails on the unfixed code |
|------|-------|---------------------------|
| US-2617 Push works after a failed refresh | publish; rename the bare remote, `boards.checkPublishedUpdates`, wait for `lastError`; rename back; edit, Push | "not present in the last successful catalog result" |
| US-2617 Release works with no catalog result | publish; delete `refresh.json`; `ctx.restartApp()`; Release | the same message |
| US-2617 a push that could not be linked says so once and Push finishes it | tag lock; Push; assert one "could not be linked", one new commit; remove lock; Push | other text; retry blocked by `lastError` |
| US-2617 Publish says once that it could not be linked | add source; tag lock; Publish; count the sentence; unlock; Publish; `rev-list --count` is 2 | the sentence appears twice |
| US-2617 a retried release on another branch links the tag commit | publish; make branch `next`; Board Info switch to `next`; hold `<pin>.lock`; Release; unlock; fixture pushes a change of a board file to `next`; Release | "target branch changed after push" on every retry |
| (same test, end) | assert record `commit` = tag commit, `branch` = `next`; Push; the folder keeps the released files and `next`'s change | the record has no branch; Push uses `main` |
| US-2617 Push and Release finish from a disabled repository | publish; row menu "Disable"; edit, Push; Release; record commit = remote tip; repository still disabled; no Search card from it | "is disabled, being removed, or is not registered" |
| US-2617 a board removed from the catalog is not pushed | publish; fixture removes the `catalog.json` entry; edit, Push | the remote tip moves |
| US-2617 a release whose record cannot be written finishes on Release again | `lockFile(installedBoards.json, "Read")`; Release; unlock; reopen, press Release without typing; one tag, one release commit, record updated | raw error without the text |
| US-2617 a release whose manifest cannot be written finishes on Release again | manifest read-only (`chmod 0o444`); Release; restore; Release | raw `EPERM` |
| US-2617 a pull-request release whose manifest cannot be written pushes one branch | tick the pull-request box (a `catalog.test` URL creates no request and uses no network); manifest read-only; Release | error instead of the result; submit enabled |

**`tests/tools/catalog/release-dialog.test.mjs`**

| Name | Steps | Fails on the unfixed code |
|------|-------|---------------------------|
| US-2617 the dialog suggests the raised manifest version and is finished after done | set manifest 1.1.0; open Release; value is 1.1.0; submit; submit button disabled | 1.0.1; enabled |
| US-2617 a toolset removed from the catalog is not released | remove the `tools-catalog.json` entry; Release | branch tip and a tag appear |
| US-2617 a toolset release that cannot write its manifest says it was pushed | manifest read-only; Release; restore; Release | raw `EPERM` |
| US-2617 an unreachable other repository does not hold the dialog or Repository Refresh | add a second fixture source; set its clone's `remote.origin.url` to a `node:net` server that accepts and never answers; Release in the first; Cancel must be enabled within 30 s; close; "Refresh" on the first row finishes within 30 s | Cancel stays disabled (fetch limit 120 s) |

In `finally` of the last test close the server and its sockets before removing the second source. The existing test "Release again after a pushed
release could not be linked finds its own tag" must pass unchanged. Run the three tests of `publish-release.test.mjs` after the helper move.

Not tested: a lost push answer (the fixture remote cannot drop only the answer); a site-extension release (the same code as the toolset).

## Test results

Run on the unfixed code (2026-12-24, dev target, `--with git`). The three existing tests of `publish-release.test.mjs` passed after the helper move.
Changes to the plan above: the "said once" tests count `could not be (linked|completed)`, because the unfixed Publish message repeats
"catalog link could not be completed" and holds "could not be linked" only once; the branch switch clicks the row's button through
`window.screen.evaluate`; the record-lock test also requires `windows` (`lockFile`).

| Test | Result | Failure text |
|---|---|---|
| Push works after a failed refresh | fails | `The board is not present in the last successful catalog result.` |
| Release works with no catalog result | fails | the same message |
| A push that could not be linked says so once | fails | no "could not be linked": `The remote operation succeeded, but catalog refresh failed: ... cannot lock ref` |
| Publish says once that it could not be linked | fails | `3` toBe `1` |
| A retried release on another branch links the tag commit | fails | `The target branch changed after push; local linking needs reconciliation.` |
| Push and Release finish from a disabled repository | fails | `Catalog source <key> is disabled, being removed, or is not registered.` |
| A board removed from the catalog is not pushed | fails | the remote tip moved |
| A release whose record cannot be written | fails | `EPERM: operation not permitted, rename ... installedBoards.json` |
| A release whose manifest cannot be written | fails | `EPERM: operation not permitted, open ... board-manifest.json` |
| A pull-request release whose manifest cannot be written | fails | `EPERM ... board-manifest.json` instead of an outcome |
| The dialog suggests the raised manifest version | fails | `"1.0.1"` toBe `"1.1.0"` |
| A toolset removed from the catalog is not released | fails | the remote tip moved |
| A toolset release that cannot write its manifest | fails | `EPERM ... tools-manifest.json` toContain "could not be linked" |
| An unreachable other repository does not hold the dialog | fails | Cancel still disabled after 30 s |

### After the fix (2026-12-25, dev target, `--with git`)

`npm run typecheck` and `npm run lint` exit 0. `push-linking.test.mjs` (10 tests) and the four `US-2617` tests of `release-dialog.test.mjs`
pass, 0 skipped. Two tests were corrected:

- "A retried release on another branch": a plain lock file of the pin is removed by the app since US-2615, so the test holds it open.
- "Push and Release finish from a disabled repository": the end waited for `catalog-search-view` and counted `catalog-search-card`, which the
  Boards tab of Search does not have. It now looks for a board card with the board's manifest name.

Existing tests run and passing: the `Board Info` tests of `boards/catalog` (6) and its `US-2616` tests (3); the `Release` (3) and
`US-2616` (7, 1 skipped: the Linux mode test) tests of `tools/catalog`, "Tools tab publishes" and "US-2615 a push". In the last run of the whole set,
"A retried release on another branch" failed once because the dev app restarted in the middle of it (an edit of `src/shared/i18n/en/board.ts`
by another agent); it passed when run again.

Added beside the plan: `manifestWarning` in `IBoardInfoMutationResult` (`api/types/board-info-editor.d.ts`). The renderer IPC proxy needed no
change.

### Review fix (FIX1, 2026-12-25)

- Push, Release and their review refuse a board that the repository moved (`CATALOG_ITEM_MOVED`, `BoardReleaseService.assertNotMoved`):
  the listed path must be the path the checkout comes from (`resolveCatalogCheckout`). The push requests carry the record's `path`;
  for an older record without one, the catalog of the checked-out commit tells it.
- The load errors of the board publish dialog are translated (`gitBoardErrorMessage`).
- Test "US-2617 a board that its repository moved is not pushed or released": failed before (raw `Needed a single revision`), passes after.

## Concerns (decided)

- **Pre-push fetch.** One more fetch of one repository per Push or Release. Accepted; it replaces a stale cache.
- **A board release on another branch keeps following it.** It then gets no release offers, as any branch checkout. On the default branch a release
  stays a release install, as today. Kinds cannot be on another branch.
- **A pull-request push whose answer is lost** can leave a second branch on retry. Accepted: rare, harmless, and it needs the network to detect.
- **Pull before push** (`updateCatalogFolderToTip`) belongs to US-2615 and is not changed here.
- **Shared places with other tasks.** US-2616: `listBoardPushFiles`, `listCatalogPushFiles`, `CatalogPublishCoordinator.loadFiles`,
  `CatalogPublishDialogView`, the file selection a retry depends on (a new file of a failed release must stay ticked by default), and
  `writeCatalogManifestIfUnchanged` (keeps the file mode). US-2618: `listedBoardPath`, the kinds' check in `release`, `linkCatalogCheckout`.
  US-2615: the catalog network calls. US-2620: the `requireSource` comment.

## Acceptance criteria

- A failed or missing refresh result blocks neither Push nor Release.
- Every post-push failure names the repository state once, and the same button finishes without a new commit or tag.
- A release is linked to its tag commit on every branch; a board on another branch stays on it.
- Push and Release from a disabled repository finish; it stays disabled and out of Search and update offers.
- Nothing is pushed for an item the catalog no longer lists.
- After a publish or release, and on Repository Refresh, only that repository is contacted.
- The Release dialog suggests the raised manifest version and cannot be submitted again after "done" or a pull request.
- `npm run typecheck`, `npm run lint`, the new tests and the named existing tests pass.

## Files changed

| File | Change |
|------|--------|
| `src/main/catalog/catalog-push-rules.ts` | new: post-push sentence, listed-entry rule, pull-request warning |
| `src/main/catalog/catalog-release.ts` | wrappers, `checkBranchTip`, atomic manifest write |
| `src/main/catalog/catalog-remote-update.ts` | tip read only for push |
| `src/main/catalog/catalog-publish.ts` | one sentence; `linkCatalogPublish` and `linkFailure` removed |
| `src/main/catalog/catalog-publish-kind-service.ts` | pre-push check, error texts, warning |
| `src/main/catalog/catalog-source-service.ts` | comment |
| `src/main/board-catalog/board-release.ts` | `listedBoardPath`, error texts, flag |
| `src/main/board-catalog/board-publish.ts` | error texts, `link` simplified |
| `src/main/board-catalog/board-remote-update.ts`, `board-catalog-results.ts` | relink of a disabled source |
| `src/shared/catalog/catalog-publish.ts`, `src/shared/board/board-publish.ts` | code, `manifestWarning`, `suggestedReleaseVersion` |
| `src/ipc/contracts/boards.ts`, `src/ipc/main/board-handlers.ts`, renderer IPC proxy | `loadOnDemandCatalogSource` |
| `src/renderer/api/catalog/on-demand-catalog.ts`, `catalog-item-lifecycle.ts` | `refreshSource` |
| `src/renderer/api/boards/board-git-publish.ts`, `board-git-errors.ts` | branch kept, record text, code text |
| `src/renderer/components/catalog-publish/` (Coordinator, DialogView, Model) | version, submit, `afterPublish(sourceKey)`, warning |
| `src/renderer/editors/board-info/BoardPublishModel.ts`, `BoardPublishDialog.ts` | version, warning |
| `src/renderer/editors/tools-hub/ToolsetCatalogSurface.ts`, `RepositoriesModel.ts` | one repository |
| `src/shared/i18n/en/board.ts`, `tools.ts` | four texts |
| `integration-test/tests/…` | helper, new module, four tests |
| `doc/architecture/board-catalogs.md`, `key-files/catalogs.md`, `doc/tasks/backlog.md` | docs |

## No change needed

`catalog-checkout.ts`, `catalog-index-store.ts` (already restores), `board-checkout.ts`, `refresh-flow.ts`, `catalog-scheduler.ts`,
`host-pull-request.ts`, `on-demand-catalog-service.ts`, `catalog-repository.ts`, `shared/board/board-offer.ts`, `published-boards.ts`,
`board-git-catalog.ts`, `SiteExtensionsTab.ts`, `CatalogSearchView.ts`, `BoardInfoEditorFacade.ts`.
