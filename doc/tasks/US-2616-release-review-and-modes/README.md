# US-2616: A release shows what it sends and keeps the executable mark

Epic: [EPIC-282](../../epics/EPIC-282.md). Findings: CAT2-B2, CAT2-B9 and the small item about the "exit code 1" catch
([03-catalogs-tools.md](../../reviews/code-review-2026-12-24/03-catalogs-tools.md)).

## Goal

Push and Release of every kind show the untracked files with checkboxes and the changed tracked files without them, and send
no tracked change that the user did not see. A published file keeps its executable mark, also from Windows.

## Background

All paths are under `src/`.

- **Two kinds of flow.** Boards have Publish, Push and Release (`main/board-catalog/board-publish.ts`, `board-release.ts`).
  Toolsets and site extensions have Publish and Release only (`main/catalog/catalog-publish-kind-service.ts`).
- **Review.** `CatalogPublishFileReview.list` (`main/catalog/catalog-publish-review.ts`) lists files against an empty index,
  so tracked files are listed too. Default-excluded content is an unticked row; an excluded or ignored folder is one
  collapsed row. `expandSelection` checks the ticked rows and walks ticked folders.
- **Board list.** `BoardReleaseService.listBoardPushFiles` filters the tracked files out with `listCatalogPushFiles`
  (`main/catalog/catalog-release.ts`), against `request.treeHash` (the recorded tree, not the pin that Push uses).
- **Kind list.** The Release dialog of a toolset or extension calls `CatalogPublishKindService.listFiles`, the Publish
  listing (`CatalogPublishCoordinator.loadFiles`). It lists every file.
- **Snapshot.** `CatalogTreeBuilder.snapshotFolder` (`main/catalog/catalog-tree-builder.ts`) takes **every** tracked file
  of `base:folderPath` that exists, plus the selection, plus the override keys. A missing tracked file is a deletion, or,
  when it has a skip-worktree mark, keeps its base entry (`preserved`).
- **Mode.** `buildFolderTree` uses `stat.mode & 0o111`.
- **Flows.** `releaseCatalogFolder` and `pushCatalogFolderUpdate` call `planCatalogFolderUpdate`, which snapshots, fetches the
  tip and may rebase the folder (`updateCatalogFolderToTip`, `state.base = tip`), then commit and push.
- **Publish into an existing path.** `publishCatalog` (`main/catalog/catalog-publish.ts`) builds the folder tree once and
  compares it with the tree at the path: equal and in the catalog means "link only".
- **Surfaces that return the list.** `IBoardInfoEditor.listPushFiles()` and `listPublishFiles()`
  (`BoardInfoEditorFacade.ts`, `renderer/api/types/board-info-editor.d.ts`); `boardReleaseService.listBoardPushFiles` in
  `main.script`.

## Findings

| Finding | Verdict |
|---|---|
| CAT2-B2: unticking a tracked file in a toolset Release has no effect | **Confirmed.** `loadFiles` uses the Publish listing; `snapshotFolder` adds all tracked files. The line above the list calls them untracked. |
| CAT2-B9: publishing from Windows writes mode 644 | **Confirmed.** `stat.mode & 0o111` is 0 on Windows. A repository with a 755 file: the release turns it into 644, the file counts as a local change (false conflicts after a remote change), a release without changes makes a commit, and publishing a folder equal to the repository ends in "occupied". |
| Dead catch for "exit code 1" | **Confirmed.** simple-git 4.0.2 `isTaskError` is `exitCode && stdErr.length`. `check-ignore` exits 1 with no output, so the task resolves. |
| Not in the review: a ticked folder row fails in a toolset or extension Release | **New, from the code.** `release` calls `selectCatalogPublishFiles`, which expands a folder to files. `snapshotFolder` then calls `expandSelection` again, and those files are not rows of the review ("not in the current publish review"). Boards pass `request.include` unexpanded and work. |
| Not in the review: the board list compares with the recorded tree | `listBoardPushFiles` uses `request.treeHash`, Push uses `resolveCatalogBaseCommit`. They differ after a failed link. |

Checked with the bundled Git 2.56.1 in a throwaway folder: a bare clone on Windows has `core.filemode=false`;
`update-index --index-info` keeps mode 100755; `update-index --chmod=+x` in a work repository commits 100755;
`check-ignore` with no match exits 1 with no output.

## Design decisions

### Data shape

The lists that scripts get today stay arrays of untracked rows. The changed files travel beside them.

```ts
// shared/catalog/catalog-publish.ts
export interface CatalogChangedFile { path: string; change: "modified" | "deleted" | "kept"; }
export interface CatalogReleaseReview { files: CatalogPublishFile[]; changed: CatalogChangedFile[]; }
export const CATALOG_REVIEW_STALE = "catalog-review-stale";
/** Changes that would be sent and were not in the reviewed list. "kept" sends nothing. */
export function unreviewedChanges(current: CatalogChangedFile[], reviewed: CatalogChangedFile[]): CatalogChangedFile[];
export function isCatalogChangedList(value: unknown): value is CatalogChangedFile[];
```

- `modified`: a tracked file whose bytes or mode differ from the base.
- `deleted`: a tracked file that is not on disk. The push removes it.
- `kept`: a tracked file that is not on disk and has a skip-worktree mark (a board adopted from a ZIP). The push keeps the
  published file.
- `CatalogTreeBuilder.reviewFolder(location, folderPath, base)` is the **one function** that gives both lists, for every kind.

### Never send what was not reviewed

- The dialog sends `reviewed: CatalogChangedFile[]` with Push and Release.
- `planCatalogFolderUpdate` compares it with the changes of the snapshot it is about to commit, before the tip is fetched and
  before any rebase. A path or a change kind that is not in `reviewed` throws `CATALOG_REVIEW_STALE`. Nothing is written,
  committed or pushed. A reviewed file that reverted is fine.
- The changes come from the same tree build that is committed, so there is no second read of the files.
- The comparison is by path and kind, not by content: the dialog shows names, so a further edit of a listed file goes.
- `reviewed` is optional. Without it nothing is compared: scripts and `main.script` keep their contract ("tracked changes
  always go"). `BoardPublishModel.runFacade` clears it, so an agent never inherits the list of an earlier dialog.
- Untracked files need no comparison: only the ticked rows go. A ticked folder row means its content at submit time, as
  today.
- The release path where the tag already holds the same tree (`snapshotTree`) pushes nothing and is not compared.

### Modes

One rule, one owner: a private `fileMode` in `CatalogTreeBuilder`.

1. `hasExecutableFileMode` (new in `shared/platform.ts`, `!isWindows`): the disk mode, as today.
2. Else, a path that exists in the compared tree: its mode (100644 or 100755).
3. Else (a new file): 100755 when the file starts with `#!`, else 100644.

The compared tree:

| Operation | Compared tree |
|---|---|
| Push, Release, review | `base:folderPath`, base = the installed pin |
| The same after a rebase | `tip:folderPath` (`state.base = tip`, the snapshot is rebuilt) |
| "Same tag exists" retry | the base of that call, as above |
| Publish, path free | none: the `#!` rule |
| Publish, path exists and the id is listed at it | the tree at the tip's path |

The manifest override gets its mode by the same rule. Preserved entries keep their base entry. `catalog.json` stays 100644.

### The manifest in a release

The manifest is tracked, so it is no longer a row. `release` of the kinds drops `selectCatalogPublishFiles` and passes
`request.include` to the flow, as boards do. The release writes the manifest itself (override key in the snapshot). Publish
keeps the rule that the selection holds the manifest.

### Secrets

No change (US-2440). Untracked `.env*` is an unticked row; ticking it is refused at submit. A tracked `.env*` file blocks
Push and Release; the refusal now also appears when the review opens, because the review builds the same tree.

### What a Push of a board shows

Untracked rows with checkboxes, then "Changed files, sent automatically" with one line per changed file and its kind, then the
message field. With no tracked changes the second block is absent.

## Implementation plan

Steps 1-4 are main and shared, 5-7 renderer. No step adds a new write to the item's folder. **All steps are done** (the guides and
the developer doc of step 7 are written at the end of the epic).

### 1. `shared/platform.ts` and `shared/catalog/catalog-publish.ts`

- Add `export const hasExecutableFileMode = !isWindows;` with a one-line comment. It needs no `platformChecks` entry.
- Add the types, `CATALOG_REVIEW_STALE`, `unreviewedChanges`, `isCatalogChangedList`.
- `CatalogPushRequest` and `CatalogKindReleaseRequest`: add `reviewed?: CatalogChangedFile[]`.
- `assertCatalogPushRequestFields`: accept `reviewed`; refuse one that fails `isCatalogChangedList` (an array of at most
  100 000 `{ path: string, change }`).
- `shared/board/board-publish.ts`: `BoardPushRequest` gets `reviewed?` (`BoardReleaseRequest` inherits it).

### 2. `main/catalog/catalog-publish-review.ts`

Remove the dead catch and the unused `errMessage` import.

```ts
// before
], { noLazyFetch: true, input }).catch((error: unknown) => { if (/exit code 1|code 1/i.test(errMessage(error))) return ""; throw error; });
// after
], { noLazyFetch: true, input }); // Exit 1 (nothing ignored) writes no stderr, so the run resolves.
```

### 3. `main/catalog/catalog-tree-builder.ts`

- `buildFolderTree(location, files, overrides, preserved, modeTree?: string)`: read `treeModes(location, modeTree)`
  (private, `ls-tree -r -z`, name to mode) and replace `stat.mode & 0o111` with
  `await this.fileMode(fullPath, stat, modes.get(relative))`. For the `#!` test read the first two bytes only.
- Move the middle of `snapshotFolder` (selection, tracked entries, skip-worktree, deleted, preserved) into a private
  `diskSnapshot(location, include, folderPath, base, overrideKeys)`. It returns `baseTree`, `tracked` (names), `present`,
  `deleted`, `preserved`, `diskTree` = `buildFolderTree(location, present, new Map(), preserved, baseTree)` and `changed`:
  - `diff-tree -r --no-renames --name-status -z baseTree diskTree`: `M`/`T` is `modified`, `D` is `deleted`, `A` is left
    out (the ticked untracked files);
  - plus every preserved path as `kept`.
- `snapshotFolder`: the committed `tree` is `diskTree`, or, with overrides, `withTextFiles(location, diskTree, overrides)`
  (new private: `read-tree diskTree` into a temporary index, `hash-object -w --stdin`, `update-index --add --cacheinfo` with
  the mode of the entry, `write-tree --missing-ok`). `FolderSnapshot` gets `changed`. So a manifest edited after the review
  shows as `modified` although the override replaces its text. `local` is computed as today.
- Add `reviewFolder(location, folderPath, base): Promise<CatalogReleaseReview>`: `diskSnapshot` with an empty selection,
  keeping the rows it listed where `row.kind !== "file" || !tracked.has(row.path)` (one listing, not two).
- Delete `trackedPaths` here and in `BoardTreeBuilder`, and `listCatalogPushFiles` in `catalog-release.ts`: their only user
  is the board list. `BoardTreeBuilder` gets `reviewFolder`, and passes `modeTree` through `buildFolderTree`.

A failure in the review or in the snapshot (unreadable file, a tracked path that is now a folder) throws before anything
is committed. The review writes only loose objects and temporary indexes in `catalog.git`.

### 4. Flows and services

- `catalog-release.ts`, `planCatalogFolderUpdate`: `state` becomes `{ base, rebases, reviewed? }`. Directly after
  `snapshotFolder`:
  ```ts
  if (state.reviewed && unreviewedChanges(snapshot.changed, state.reviewed).length) throw codedError(CATALOG_REVIEW_STALE, "The files changed since they were reviewed.");
  ```
  The `TSnapshot & { local }` type of `snapshotFolder` gets `changed`. `releaseCatalogFolder` and
  `pushCatalogFolderUpdate` only pass `state` on.
- `board-release.ts`:
  - `reviewBoardPush(request): Promise<CatalogReleaseReview>`: lock, `this.target(request)`, `preparePublishTip`,
    `resolveCatalogBaseCommit(...)` as Push does, `boardTreeBuilder.reviewFolder`.
  - `listBoardPushFiles` returns `(await this.reviewBoardPush(request)).files` (the `main.script` contract).
  - `push` and `release`: `state = { base, rebases: 0, reviewed: request.reviewed }`.
- `catalog-publish-kind-service.ts`:
  - `reviewRelease({ kind, id, commit })`: `catalogInstallService.onRecord` (it holds the root and source lock); `makeLocation` from the record
    (`requireDefaultPath` false); `requireSource(..., { enabled: false })`; `requireItemFolder`; `preparePublishTip`;
    `resolveCatalogIndexPin`; `builder.reviewFolder(location, record.path, pin.commit)`.
  - `release`: validate `reviewed`; delete the `selectCatalogPublishFiles` line; pass `request.include` to
    `releaseCatalogFolder`; put `reviewed` into `state`.
  - `publish`: the `buildFolderTree` policy passes the fourth argument.
- `catalog-publish.ts`:
  - Policy signature `buildFolderTree(location, files, overrides?, modeTree?)`.
  - In the retry loop, after `currentTree`:
    ```ts
    const tree = existing && currentTree && currentTree !== folderTree
        ? await policy.buildFolderTree(location, files, overrides, currentTree) : folderTree;
    if (existing && currentTree === tree) return policy.link(... tree ..., true);
    ```
    The other branches keep `folderTree`. `board-publish.ts` passes the argument in its policy.
- IPC: `ipc/contracts/boards.ts` and `ipc/main/board-handlers.ts`: `listBoardPushFiles` returns `CatalogReleaseReview` and is
  renamed `reviewBoardPush`; add `reviewCatalogRelease`; both get timeout exemptions.
- `main/mcp/ai-vision/main-services.ts`, `SCRIPT_HELP`: add `boardReleaseService.reviewBoardPush(...)`.

### 5. Renderer: models

- `renderer/api/boards/board-git-publish.ts`: `listInstalledGitBoardPushFiles` becomes `reviewInstalledGitBoardPush`.
- `components/catalog-publish/CatalogPublishModel.ts`: `CatalogPublishState.changed?`; `releaseItem` input gets `reviewed`.
- `catalog-item-lifecycle.ts`, `releaseItem`: pass `reviewed` through.
- `CatalogPublishCoordinator`:
  - `loadFiles`: a release calls `api.reviewCatalogRelease({ kind, id, commit: record.commit })` and stores `files` and
    `changed`; a publish keeps `listCatalogPublishFiles` with `changed = []`. `selectSource` clears `changed`.
  - `submit`: a release sends `reviewed: [...current.changed]`. On `CATALOG_REVIEW_STALE`: reload the review, keep unticked
    every path the user had unticked (a ticked excluded row comes back unticked), and show `board.publishReviewStale`.
- `editors/board-info/BoardPublishModel.ts`:
  - `BoardPublishState.changed`; cleared in `open` and `selectSource`; filled by `loadFiles` for `push` (Push and Release).
  - `submit`: send `reviewed: [...state.changed]` with Push and Release; `runFacade` marks the call so that
    no `reviewed` is sent (a `fromFacade` argument of `submit`, not state).
  - The stale error reloads as above (`loadFiles({ kind: "push" })`).
  - `listPushChanges()`: same guard as `listPushFiles`, returns copies of `changed`.
- `renderer/api/boards/board-git-errors.ts`: map `CATALOG_REVIEW_STALE` to `board.publishReviewStale`.
- `BoardPublishDialog.ts`, `getState`: pass `changed`.

### 6. Renderer: dialog

`CatalogPublishDialogView.render`: when `action !== "publish"` and `changed.length`, after the file rows: a heading
(`board.publishTrackedChanges`) and one row per entry with `data-name="${dataNamePrefix}changed-row"`,
`data-type="catalog-publish-changed-row"`, `data-change`, the path and the label of the kind. No checkbox. Style in
`CatalogPublishDialog.css`.

New and changed texts (`shared/i18n/en/board.ts`):

| Key | English |
|---|---|
| `board.publishLocalChanges` (changed) | `Review untracked files ({count}).` |
| `board.publishTrackedChanges` | `Changed files, sent automatically ({count})` |
| `board.publishFileModified` | `modified` |
| `board.publishFileDeleted` | `deleted` |
| `board.publishFileKept` | `not on this computer, stays as published` |
| `board.publishReviewStale` | `The files changed after this list was made. Check the list and submit again.` |

### 7. Script and agent surface

- `board-info-editor.d.ts`: `IBoardInfoChangedFile { path; change }`, `listPushChanges(): Promise<readonly IBoardInfoChangedFile[]>`.
  `listPushFiles` is unchanged.
- `BoardInfoEditorFacade.ts`: the member, its `BOARD_INFO_MEMBERS` row ("Tracked files that a Push or Release sends or
  keeps."), a `BOARD_INFO_ELEMENTS` row `board-publish-changed-row`, the summaries of `listPushFiles` and `board-info-push`.
- `assets/editor-types/board-info-editor.d.ts`: regenerated by the Vite plugin.
- Guides (`/userdoc`): `assets/guides/agents/boards/published-boards.md`, `scripting/api/page-editor-facades.md`,
  `boards/published-boards.md`, `whats-new.md`. Developer doc: `doc/architecture/board-catalogs.md`, "Publish, push and
  release".

`BOARD_BRIDGE_VERSION`: no bump. `window.persephone` does not change.

## Tests

Write them first and run them on the unfixed code. New helper step in the test files: `git -C <work> update-index
--chmod=+x <path>`, commit, push (commits mode 100755 on Windows). Read modes with `git --git-dir <bare> ls-tree`.

`integration-test/tests/tools/catalog/release-dialog.test.mjs` (uses `withPublishedToolset`; it gets an option for extra
files written before the publish):

| Test | Steps | Unfixed failure | requires |
|---|---|---|---|
| US-2616 Release lists changed tracked files without a checkbox and sends only the ticked untracked | Publish with `config.json`, `old.txt`; edit the first, delete the second, add `added.txt`; open Release | `config.json` is a checkbox row and there are no changed rows. After: untick `added.txt`, release 1.0.1; the tag has the new `config.json`, no `old.txt`, no `added.txt` | launch, git |
| US-2616 a file changed after the review is not sent until reviewed (failure in the middle) | Open Release; push a disjoint commit from the work repo; change `fixture.js` with `writeFile`; submit | It is released at once. After: stale error, no tag, branch tip unchanged, the remote's new file is **not** in the folder (no rebase ran), `fixture.js` is now listed; submit again releases | launch, git |
| US-2616 a ticked ignored folder row is released | Add `data/x.txt` (excluded by default) after publish; tick the `data` row; release | Error "not in the current publish review" | launch, git |
| US-2616 a new file with `#!` is executable, another is not | Publish with `run.sh` (`#!/bin/sh`) and `plain.txt` | `run.sh` is 100644 | launch, git, windows |
| US-2616 a release keeps the mode of the repository, also after a rebase | Publish with `tool.bin` (no `#!`); set +x in the work repo and push; change `fixture.js` locally; release | `tool.bin` is 100644 in the tag | launch, git, windows |
| US-2616 a release without local changes makes only a tag | Publish 1.0.0; set +x on a file in the work repo and push; release 1.0.0 | The branch gets a new commit. After: tip unchanged, tag on the tip, mode 100755 | launch, git, windows |
| US-2616 publishing a folder that equals the repository links it | Remote already lists the toolset with a 755 file that has no `#!`; the same bytes in a local registered toolset; Publish | "occupied with different content". After: done, tip unchanged, record written | launch, git, windows |
| US-2616 on Linux the disk mode is sent | Publish; `chmod +x` one file and `-x` another; release | Passes before and after: it guards rule 1 | launch, git, linux |

`integration-test/tests/boards/catalog/publish-release.test.mjs`:

| Test | Steps | Unfixed failure | requires |
|---|---|---|---|
| US-2616 Push shows changed, deleted and kept files | Publish a board with `versions-manifest.json`; delete it and set its skip-worktree mark with `git update-index` on the file under `catalog.git/board-index/` (the state a ZIP adoption leaves); edit `publish.txt`; open Push | No changed rows. After: `publish.txt` modified, `versions-manifest.json` kept; Push keeps the latter in the tree | launch, git |
| US-2616 Push refuses a change made after the review | Open Push; edit `publish.txt`; submit | The edit is pushed | launch, git |
| US-2616 `listPushFiles` returns untracked rows only and `listPushChanges` the tracked changes | Call both through the Board Info facade; then `push({ include: [] })` with no dialog | `listPushChanges` does not exist. The push succeeds after, without a reviewed list | launch, git |

The Linux test cannot run on the Windows development machine; run it on the Ubuntu test VM or record it as not run. Existing
tests keep passing: the ones that tick rows in a release tick `.ENV`, which stays an untracked row, and the text check
"Review untracked files (" still matches. The dead catch needs no test of its own: every publish test without ignored files
goes through the exit-1 path.

## Test results

Run on the unfixed code (2026-12-24, dev target, `--with git`). Helper steps written as described; a test writes files with Node while a dialog is
open (the test app refuses its own calls then).

| Test | Result | Failure text |
|---|---|---|
| Release lists changed tracked files without a checkbox | fails | file rows `["added.txt","config.json","fixture.js","tools-manifest.json"]` toEqual `["added.txt"]` |
| A file changed after the review is not sent until reviewed | fails | error `""` toContain "The files changed after this list was made" (released at once) |
| A ticked ignored folder row is released | fails | `Selected path "data/x.txt" is not in the current publish review.` |
| A new file with `#!` is executable | fails | `100644` toBe `100755` |
| A release keeps the mode of the repository, also after a rebase | fails | `100644` toBe `100755` |
| A release without local changes makes only a tag | fails | branch tip moved (commit id mismatch) |
| Publishing a folder that equals the repository links it | fails | `Catalog path "tools/<id>" is occupied with different content.` |
| On Linux the disk mode is sent | not run | skipped: requires Linux |
| Push shows changed, deleted and kept files | fails | changed rows `[]` toEqual `["deleted","modified","kept"]` |
| Push refuses a change made after the review | fails | `"Completed successfully."` toContain "The files changed after this list was made" |
| `listPushFiles` / `listPushChanges` | fails | `"listPushChanges" is not a member of BoardInfoEditor.` |

### After the fix (2026-12-24, dev target, `--with git`)

| Run | Result |
|---|---|
| Toolset US-2616 tests (`tools/catalog`) | 7 passed, 0 failed, 1 skipped (Linux only, not run) |
| Board US-2616 tests (`boards/catalog`) | 3 passed, 0 failed, 0 skipped |
| Existing: notes field; release again after a failed link; Tools tab publishes; US-2615 local edits; Board Info publish and release; Board Info refuses (2) | 7 passed |

"Release again after a pushed release could not be linked" was corrected: since US-2615 the app removes a ref lock that no process has open,
so the empty lock file no longer failed the link. The test now holds the file open.

`npm run typecheck` and `npm run lint` end with 0.

Review fix (FIX1): the "unticked stays unticked" rule of both reload paths is `keepUnticked` in `shared/catalog/catalog-publish.ts`.

## Concerns (decided)

- **Files already damaged** by an earlier Windows release are 644 in the repository and stay so: the tree is the source.
  The author fixes them with `git update-index --chmod=+x` in a clone, or releases from Linux.
- **A renamed executable** is a new path: without `#!` it becomes 644 on Windows.
- **A tracked symbolic link** is a plain file on Windows. It is sent as a file, as today, and is now listed as `modified`.
  A submodule entry is dropped, as today, and is now listed as `deleted`.
- **The manifest version rewrite** of a release is not a row: the version field shows it. A manifest with local edits is a
  row.
- **Review cost:** the review hashes the tracked files, as the submit already does.
- **CAT2-B1 (US-2617):** the board review now uses `target()`, so it needs the catalog path as Push does. US-2617's path
  fallback in `target()` covers both. Until then a failed refresh shows its error when the dialog opens.

## Overlap with other tasks

- **US-2617:** `board-release.ts` (`target`, `release`), `catalog-publish-kind-service.ts` (`release`),
  `CatalogPublishCoordinator.ts` (`open`, `submit`), `BoardPublishModel.ts`, `catalog-publish.ts` (`publishCatalog`).
  This task touches lists, `reviewed` and modes only. Version suggestion and "done" state stay with US-2617.
- **US-2615:** `updateCatalogFolderToTip` is not changed here.

## Acceptance criteria

- [x] Push and Release of every kind show checkboxes only for untracked rows, and a plain list of changed tracked files.
- [x] A dialog submit after a tracked file changed pushes nothing, reloads the list and keeps the unticked rows unticked.
- [x] `listPushFiles`, `listPublishFiles` and `boardReleaseService.listBoardPushFiles` still return arrays of rows.
- [x] A toolset or extension release works without the manifest in `include`, and with a ticked folder row.
- [x] From Windows, tracked files keep their mode; a new `#!` file is 100755; a release without local changes makes only a
      tag; publishing an equal folder links it.
- [x] `.env*` behaves as before.
- [x] `npm run typecheck`, `npm run lint` and the new tests pass; skipped tests are recorded.

## Files changed

| File (under `src/` unless stated) | Change |
|---|---|
| `shared/platform.ts` | `hasExecutableFileMode` |
| `shared/catalog/catalog-publish.ts` | Review types, stale code, `reviewed` |
| `shared/board/board-publish.ts` | `reviewed` on Push and Release |
| `main/catalog/catalog-publish-review.ts` | Dead catch |
| `main/catalog/catalog-tree-builder.ts` | Modes, `diskSnapshot`, `reviewFolder` |
| `main/catalog/catalog-release.ts` | Reviewed check, `listCatalogPushFiles` removed |
| `main/catalog/catalog-publish.ts` | Modes of the existing tree |
| `main/catalog/catalog-publish-kind-service.ts` | `reviewRelease`, release selection |
| `main/board-catalog/board-release.ts`, `board-tree-builder.ts`, `board-publish.ts` | Board adapters |
| `ipc/contracts/boards.ts`, `ipc/main/board-handlers.ts` | Review calls |
| `main/mcp/ai-vision/main-services.ts` | Help text |
| `renderer/api/boards/board-git-publish.ts`, `board-git-errors.ts` | Review call, error text |
| `renderer/api/catalog/catalog-item-lifecycle.ts` | `reviewed` |
| `renderer/components/catalog-publish/` (Model, Coordinator, DialogView, css) | Changed list, stale reload |
| `renderer/editors/board-info/BoardPublishModel.ts`, `BoardPublishDialog.ts` | The same for boards |
| `renderer/scripting/api-wrapper/BoardInfoEditorFacade.ts`, `renderer/api/types/board-info-editor.d.ts`, `assets/editor-types/board-info-editor.d.ts` (repo root) | `listPushChanges` |
| `shared/i18n/en/board.ts` | Texts |
| `integration-test/tests/tools/catalog/release-dialog.test.mjs`, `boards/catalog/publish-release.test.mjs` (repo root) | Tests |

## Files that need no change

`main/git/*`, `catalog-checkout.ts` (its `status` ignores modes on Windows through `core.filemode=false`),
`catalog-index-store.ts`, `board-index-store.ts`, `catalog-remote-update.ts`, `board-remote-update.ts`,
`catalog-install-service.ts`, `toolset-checkout-policy.ts`, `CatalogPublishDialog.ts`.
