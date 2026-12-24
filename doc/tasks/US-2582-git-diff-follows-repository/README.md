# US-2582: The Git Diff follows the repository

Epic: [EPIC-277](../../epics/EPIC-277.md). Findings: EDT2-B6 and the small item about renamed files in
[09-editors-tools.md](../../reviews/code-review-2026-12-24/09-editors-tools.md).

## Goal

The Git Diff shows the current "Staged" and "HEAD" text after a stage, a commit or any other change of the repository.
A renamed file opened from the Git Tree compares with its old path.

## Background

Both bugs exist today.

- `editors/file-diff/FileDiffBodyModel.ts` reads a side again only when `revKey` of its selection, the repository root
  or (Unstaged) the host content changes. "staged" and "head" are names that move, so nothing reads them again.
- `FileDiffEditor.initDiffDefaults` runs on adopt, on a new root and on the panel's Refresh. It reads `hasStaged`, but
  it also **replaces** every `staged`/`head` selection with the latest commit when nothing is staged. That covers a
  restored or picked selection too (`setFrom`/`setTo` do not set `_explicitRevs`). After a stage the left side stays on
  that commit.
- `refreshPanel` calls `configureForRepo`, which sets `diffStateReady` to false. The script facade then answers
  `undefined` for `from`, `to` and `hasStaged`.
- `GitTreeEditorModel.openChangeDiff` returns early when the file is already the page's main editor.
- The Git Tree watches the **work tree root** (`repoRoot`) recursively with `DirectoryWatcher`, 500 ms, only when
  `git.enabled` is on. That covers `.git` when it is a folder. In a linked worktree or a submodule `.git` is a file and
  the index is elsewhere. A file in a subfolder is no problem: `gitRepo.root` is `--show-toplevel`.
- `git rev-parse --git-common-dir` (checked in throwaway repositories) is the folder that holds everything the diff
  reads: index, `HEAD`, refs. It is `.git` for a normal repository, `.git/modules/<name>` for a submodule and the main
  `.git` for a linked worktree, whose own index is below it (`worktrees/<name>`). From a subfolder it is relative
  (`../.git`), so it must be resolved against that folder.
- No refresh loop: all reads go through `runWorkingCopy(…, { mutating: false })`, which sets `GIT_OPTIONAL_LOCKS=0`.
  Checked: `status`, `show` and `log` leave `.git/index` unchanged.
- `MonacoDiffEditorHostView.setDiffValues` sets nothing for an unchanged text. A changed original side, or a changed
  read-only modified side, is written with `setValue`, which resets cursor and scroll. The diff editor also copies the
  scroll position of one side to the other, so a reset of the original side can move the view of the right side.
- Rename: `CommitDiffPanel.openInNewTab` and `openChangeDiff` pass no old path, so the left side is empty. In a status,
  `oldPath` is set on staged entries only. An unstaged entry of the same file needs none (the index has the new name).

## Design

1. **One owner for watching a repository:** new `api/git-repo-watch.ts`, `GitRepoWatch`, used by both editors
   (guardrail 9). It applies the `git.enabled` rule, keeps one `DirectoryWatcher` (500 ms), re-points it and disposes
   it. The caller names the folder: the Git Tree keeps `repoRoot` (it needs work-tree changes), the Git Diff passes the
   common Git folder. The Git Diff does not need the work tree: its Unstaged side follows the host content.
2. **The common Git folder comes with repository detection:** `GitRepoInfo.commonDir` (absolute). No repository means no
   `gitRepo`, so no watch.
3. **Refresh never leaves the ready state.** Only a new repository or file does. The read of `hasStaged` and the latest
   commit goes through `CoalescedRequest`, so a repository that changes all the time still gets answers. Its `apply`
   writes `hasStaged`, the default left side and `refreshCount` in one state update.
4. **A side is read again** when its read key changes: for `staged` and `head` the key holds `refreshCount`; a `commit`
   side has no counter. `unstaged` is never read again by a refresh. `LatestRequest` per side stays. `toRev` stays the
   revision key without the counter, so a refresh is an edit of the same document and not a replacement.
5. **Default left side.** A new persisted flag `fromIsDefault` (true for a new editor). `setFrom` and a `diffFrom` from a
   link set it to false. While it is true **and** `to` is `unstaged`, each apply sets `from` to `staged` when there are
   staged changes, else to the latest commit of the file (`head` when it has none). No other selection is ever changed:
   the rewrite of `staged`/`head` selections is removed.
6. **What the user sees.** Opened from the Unstaged list: "last commit → Unstaged". Stage: "Staged → Unstaged", no
   difference. Edit: only the new edit. Stage again: no difference. Commit: "new commit → Unstaged". Opened from the
   Staged list ("HEAD → Staged"): the labels stay, a stage updates the right side, after a commit both sides are equal.
7. **Renamed file.** `ILinkDiffRevision` gets `path?: string` on `head` and `commit`: the file's repository-relative
   name at that revision, when it differs.

| Entry | Left (`diffFrom`) | Right (`diffTo`) |
|-------|-------------------|------------------|
| Commit "Diff" tab, new tab | `commit` parent, `path: oldPath` | `commit`, no path |
| Staged list, renamed | `head`, `path: oldPath` | `staged`, no path |

   `head` with a `path` reads `HEAD:<current path>` first and `HEAD:<path>` only when that is empty. So after the rename
   is committed "HEAD" shows the real HEAD text and not an empty side. A `commit` with a `path` reads exactly that path.
8. **Opening the same change again** refreshes the diff. It does not switch the comparison (accepted limitation, as now).

## Implementation plan

- [x] `src/ipc/git-ipc.ts`, `GitRepoInfo`: add `commonDir: string` (absolute folder with index, HEAD and refs).
- [x] `src/main/git/working-copy-status.ts`, `detectRepo`:

```ts
const [root, commonDir] = (await read(dir, ["rev-parse", "--show-toplevel", "--git-common-dir"]))
    .split("\n").map((line) => line.trim());
if (!root || !commonDir) return null;
return { root, branch: …, commonDir: path.resolve(dir, commonDir) };
```

- [x] `editors/content-host/TextFileModel.ts`: type the `gitRepo` state field as `GitRepoInfo | null`.
- [x] New `src/renderer/api/git-repo-watch.ts`:

```ts
export class GitRepoWatch {
    constructor(onChange: () => void, label: string);
    /** Idempotent. No folder, or Git off: stops watching. */
    watch(folder: string | undefined): void;
    dispose(): void;
}
```

- [x] `editors/git-tree/GitTreeEditorModel.ts`: replace `repoWatcher`, `watchedRoot` and the body of `startWatching` with
  one `GitRepoWatch` (`watch(repoRoot || undefined)`, label "git tree"); dispose it in `dispose`.
- [x] `editors/file-diff/FileDiffEditor.ts`:
  - State: `fromIsDefault: boolean` (default true), `refreshCount: number` (default 0, not persisted).
  - Persist `fromIsDefault` in `getRestoreData`. In `applyRestoreData`, when `from` is restored:
    `cur.fromIsDefault = st.fromIsDefault ?? st.from.kind === "staged"` (old saved pages).
  - `setFrom` and `applyDiffRevisions` with a `from` set `fromIsDefault = false`. Remove `_explicitRevs`.
  - Replace `initDiffDefaults` and `_diffResolution` with a `CoalescedRequest`: the load is today's three Git calls
    (nothing without root or path); the apply does design 5, sets `refreshCount++` when `_diffStateReady` is already
    true, then sets `_diffStateReady = true`.
  - `configureForRepo`: `_diffStateReady = false`, `cancel()`, `watch(gitRepo?.commonDir)`, configure and reload
    `fileTree`, `run()`.
  - `refresh = (fromWatch = false)`: `fileTree.reloadFromWatch()` or `reload()`, then `run()`. It replaces `refreshPanel`
    (update `GitDiffRevisionsSecondaryView.ts`). The watch calls `refresh(true)`.
  - `refreshDiff(): void` calls `refresh()`.
  - `onHostExtracted`: `cancel()`, `watch(undefined)`. `dispose`: `cancel()`, dispose the watch.
- [x] `editors/file-diff/FileDiffBodyModel.ts`:
  - `revKey` includes `path` for `head` and `commit`.
  - Subscriptions use `readKey(sel, refreshCount)`: `${revKey(sel)}:${refreshCount}` for `staged`/`head`, else `revKey(sel)`.
  - `resolveSide`: `commit` reads `sel.path ?? relPath`; `head` follows design 7.
- [x] `editors/shared/MonacoDiffEditorHostView.ts`, `setDiffValues` (it owns the models):
  - A private `applyText(model, next)`: `setEOL` when it differs, then one `model.applyEdits` over `findChangedSpan`.
  - Original side: use `applyText` instead of `setValue`.
  - Read-only modified side with `replaceModified` false: `saveViewState()`, `applyText`, `restoreViewState(view)`.
  - `replaceModified` true and the editable path stay as they are.
- [x] `editors/base/EditorModel.ts`, next to `applyDiffRevisions`: `refreshDiff?(): void;`.
- [x] `GitTreeEditorModel.openChangeDiff`:
  - In the "same file is the main editor" return: `this.page.mainEditor?.refreshDiff?.()` first.
  - Staged list: `diffFrom = { kind: "head", ...(change.oldPath ? { path: change.oldPath } : {}) }`.
- [x] `editors/git-tree/CommitDiffPanel.ts`, `openInNewTab`: add `path: change.oldPath` to the parent `diffFrom` when
  `oldPath` is set.
- [x] `src/renderer/api/types/io.link-data.d.ts` and its copy `assets/editor-types/io.link-data.d.ts`: add
  `path?: string` to `head` and `commit`, with one comment line.
- [x] Documentation: `assets/guides/editors/file-diff.md` (follows the repository; default and chosen sides; `path`),
  `doc/architecture/key-files/git.md` (`git-repo-watch.ts`).

No `window.persephone` change, so no `BOARD_BRIDGE_VERSION` bump. No new messages.

## Tests

New module `integration-test/tests/tools/git/file-diff-follows-repository.test.mjs`, all `requires: ["git"]`. It uses
`createRepository`, `writeIn`, `gitIn`, `withGitTree`, `showChanges`, `changeRowAction`, `openCommitDialog`,
`fillCommit` and `pressCommit` from `helpers.mjs`. Only local throwaway repositories. Write and run them on the unfixed
code first. A small local helper reads the original side from the DOM (`.editor.original` lines, plus `.line-delete`
lines for the inline layout).

| Test | Steps | Assertions | Fails today because |
|------|-------|------------|---------------------|
| stage, edit, stage and commit update the diff | Commit `sub/notes.txt`, change it. Open the Git Tree, click the Unstaged row. Stage in the panel. Type in the right side, stage again. Commit in the dialog. | `from.kind` goes `commit` → `staged` → `commit` (new hash). The left text is the staged, then the committed text. `from` is never undefined after the first load. The typed text is on disk or in the page. | The left side keeps the first text and `from` stays the first commit. |
| a stage outside the app keeps cursor and scroll | A file of 300 lines, committed and changed; switch to Git Diff; scroll to line 200, put the cursor there. `git add` from the test. | `from.kind` becomes `staged`. The first visible line of the right side and the cursor line are the same; typing lands there. | Nothing is read again. |
| HEAD → Staged follows a second stage | Staged change, open from the Staged list, scroll the right side. Change the file and `git add` from the test. | Right text is the new text, scroll kept, `from.kind` `head`, `to.kind` `staged`. | The right side keeps the old text. |
| a chosen commit side does not change | Pick "initial" as From, then stage and commit from the test. | `from.hash` stays; left text stays. | Passes today until the commit; it guards design 5. |
| a linked worktree is followed | `git worktree add`, open a changed file of the worktree in Git Diff, `git add` there. | `from.kind` becomes `staged`. | Nothing watches; it also fails with a watch of `<root>/.git`. |
| a refresh does not trigger itself | After a stage and the update, count `gitShow` requests (wrap `ipcRenderer.sendMessage`, as `file-diff-revisions.test.mjs` does). | The count does not grow during 2 s of `staysFor`. | Guard; passes today. |
| a staged rename compares with the old name | `git mv` and one changed line, click the Staged row. Then commit from the test. | `from.path` is the old name, left text is the old text. After the commit the left text equals the right. | The left side is empty. |
| a renamed file from a commit compares with the old name | Commit a rename with an edit. Git Tree, select the commit, "Diff" tab, menu "open-in-new-tab". | `from.path` is the old name, left text is the old text. | The left side is empty. |

Also run the existing `file-diff-revisions.test.mjs`.

Not tested: the panel's Refresh button and the refresh on a second click of the same row. The watch updates the diff
first, so a test cannot tell them apart. A submodule uses the same field as the worktree case.

## Concerns

- **Handle on the Git folder.** A recursive watch can block another program from renaming the repository's parent
  folder on Windows. The Git Tree already does this; an open Git Diff now does it too. Accepted.
- **Cost.** One refresh is up to five Git processes. Events are debounced (500 ms) and reads do not overlap. A diff in
  an inactive tab refreshes too, so it is current when shown. Accepted.
- **Git Tree in a worktree or submodule** still watches the work tree only (a script or link can open it there). Outside
  this task.
- **Old saved pages** with a commit as left side are treated as chosen. Accepted.
- **A rename between two revisions** that the user picks in File History is not followed; the history list is by the
  current path, as now.
- Git 2.23 or newer is required already; `--git-common-dir` output was checked with 2.55.

## Acceptance criteria

- [x] Stage, edit, stage, commit show the texts of design 6 without a click on Refresh.
- [x] A side picked by the user or a link is never replaced by another revision.
- [x] Typed text, cursor and scroll position survive a refresh; `diffStateReady` stays true.
- [x] A linked worktree is followed; no watch exists for a file outside a repository; closing the diff ends the watch.
- [x] A renamed file shows its old text on the left, from both entries.
- [x] `npm run typecheck`, `npm run lint` and the listed tests pass.

## Files changed

| File | Change |
|------|--------|
| `src/renderer/api/git-repo-watch.ts` | New: owner of the repository watch |
| `src/ipc/git-ipc.ts`, `src/main/git/working-copy-status.ts` | `commonDir` |
| `src/renderer/editors/content-host/TextFileModel.ts` | Type of `gitRepo` |
| `src/renderer/editors/file-diff/FileDiffEditor.ts` | Refresh, watch, default side |
| `src/renderer/editors/file-diff/FileDiffBodyModel.ts` | Read keys, old path |
| `src/renderer/editors/file-diff/GitDiffRevisionsSecondaryView.ts` | `refresh` |
| `src/renderer/editors/shared/MonacoDiffEditorHostView.ts` | Keep cursor and scroll |
| `src/renderer/editors/base/EditorModel.ts` | `refreshDiff?` |
| `src/renderer/editors/git-tree/GitTreeEditorModel.ts` | Shared watch, reopen, old path |
| `src/renderer/editors/git-tree/CommitDiffPanel.ts` | Old path |
| `src/renderer/api/types/io.link-data.d.ts`, `assets/editor-types/io.link-data.d.ts` | `path?` |
| `assets/guides/editors/file-diff.md`, `doc/architecture/key-files/git.md` | Documentation |
| `integration-test/tests/tools/git/file-diff-follows-repository.test.mjs` | New tests |

## Files that need no change

`components/git-tree/*` (`GitRepoModel`, `GitChangesModel`, `GitTreeModel` are used as they are), `api/file-watcher.ts`,
`FileDiffBodyView.ts`, `RevisionPickerView.ts`, `FileDiffEditorFacade.ts`, `file-diff-editor.d.ts`,
`shared/link-data.ts`, `api/pages/open-request.ts`, `CommitDiffPanelModel.ts`, `CompareEditor.ts`.

## Test results

Before the fix (`--area tools/git --test "Git Diff follows"`): 0 passed, 9 failed, 0 skipped.

| Test ("Git Diff follows …") | Before (failure) | After |
|------|------|------|
| stage, edit, stage and commit | left side stays on the commit | passed |
| a stage outside the app keeps cursor and scroll | left side stays on the commit | passed |
| the repository while text is typed | no read after the stage | passed |
| a second stage from the Staged list | right side keeps the old staged text | passed |
| the repository but keeps a chosen commit | `hasStaged` is not read again | passed |
| a linked worktree | left side stays on the commit | passed |
| one change with one refresh | left side stays on the commit | passed |
| a staged rename to its old name | `from.path` is undefined | passed |
| a rename from a commit to its old name | `from.path` is undefined | passed |

After the fix: 9 passed, 0 failed, 0 skipped. Existing tests run one by one, all passed: the three of
`file-diff-revisions.test.mjs` and "Git Tree reports the unstaged working change and opens it in File Diff".

## Deviations

- A test was added to the table: "the repository while text is typed". It holds the `gitShow` requests of a running
  refresh, types while the repository read and then the left side read are pending, and checks that the text stays.
- "Keeps a chosen commit" also fails on the unfixed code: it first waits for `hasStaged` to follow the stage.
- Letters in the tests go to the focused editor without a `target`, because a target clicks the editor and moves the
  cursor. The right side is clicked on its pane: the line container is taller than the window once it is scrolled.
