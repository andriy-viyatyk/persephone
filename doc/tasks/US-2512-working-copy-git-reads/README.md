# US-2512: Status, history and commit files from NUL lists

Epic: [EPIC-265](../../epics/EPIC-265.md) (design section "US-2512: reads"). Findings MAIN-2 (reader half), MAIN-B3 and MAIN-B4 in
[01-main-services.md](../../reviews/code-review-2026-12-21/01-main-services.md). All are present.

This plan is written for the code **after [US-2511](../US-2511-working-copy-git-runner/README.md)**.

## Goal

Status, history, refs and commit files are read from NUL-separated output. Renames keep their old path, any file name is read
correctly, and a failed read says so instead of looking empty.

## Differences from the epic design

1. **A detached HEAD would block Commit.** The status branch is now undefined when detached (today it is the text `HEAD`).
   `CommitDialogModel.submit` and `CommitDialogView` require a non-empty branch. This task relaxes both (step 7); US-2513 does not
   change the dialog.
2. **`refsKey` covers more than refs and HEAD.** `git log --all` also walks the HEADs of other worktrees, and a deepened shallow
   clone changes history without moving a ref. The key includes the worktree list and the `shallow` file.
3. **A folder that is no repository is silent only in detection.** The other reads get a root that was found before, so there a
   failure is an error.
4. **The file log needs a question before the first commit.** `git log --follow` exits 128 there (`git log --all` exits 0).
5. **Found while measuring:** `%(refname:short)` of `refs/remotes/origin/HEAD` is `origin`, so the `/HEAD` filter misses it and a
   remote branch `origin` is listed. Symbolic refs are now skipped by `%(symref)`.
6. `GitAheadBehind` gets no `error`. The `refs` read of the same panel carries the error.

## Background

- `src/main/git-service.ts` holds all reads; `status()` splits `path` on `" -> "`, but simple-git returns `from`, so `oldPath` is
  never set. `commitFiles()` runs `diff-tree` without `-z`, `-M` or a parent for merges. Every read catches everything.
- `src/renderer/api/git.ts` turns IPC failures into empty results. Handlers: `src/ipc/main/git-handlers.ts`.
- `parseNulList` is in `src/main/git/git-output.ts`.

## Wire types (`src/ipc/git-ipc.ts`)

US-2513 builds on these exact shapes. `error` is Git's plain English text; when it is set the lists are empty.

```ts
export interface GitLogOptions {
    // existing: maxCount?, skip?, file?, all?
    /** Key of the history the caller already holds, for the same request (count, file, all). */
    knownRefsKey?: string;
}
export interface GitStatusResult {
    staged: GitFileChange[];
    unstaged: GitFileChange[];
    /** Current branch, also before the first commit; undefined when detached (also during a rebase). */
    branch?: string;
    error?: string;
}
export interface GitRefs {
    // existing: current?, localBranches, remotes, remoteBranches, tags
    error?: string;
}
export interface GitLogResult {
    commits: GitCommit[];
    /** Hash of all refs and worktree HEADs, taken before the log. Whole history (`all`) only; absent on error. */
    refsKey?: string;
    /** `knownRefsKey` still holds: `commits` is empty and the caller keeps its list. */
    unchanged?: true;
    error?: string;
}
export interface GitCommitFilesResult { files: GitFileChange[]; error?: string; }
```

`GitFileChange.oldPath` gets the comment: "Old path of a rename or copy. Set on staged entries only." `GitLogOptions.file` says
"repo-relative or absolute"; change it to "Repo-relative, forward slashes" (`withPaths` refuses absolute paths).
`src/ipc/contracts/git.ts`: `gitLog` returns `Promise<GitLogResult>`, `gitCommitFiles` returns `Promise<GitCommitFilesResult>`.

## Status parsing (`working-copy-status.ts`)

Command (`mutating: false`): `status --porcelain=v2 --branch -z --untracked-files=all`.

A non-empty output that does not end in NUL is an error (add `requireNulList` to `git-output.ts`: check, then `parseNulList`).
Split each record by single spaces for a fixed number of leading fields; the **rest** is the path, so spaces survive.

| Type | Fields before the path | Then |
|---|---|---|
| `#` | header | `# branch.head <name>`; `(detached)` → undefined. Other headers are ignored |
| `1` | 8: `1 XY sub mH mI mW hH hI` | path |
| `2` | 9: `2 XY sub mH mI mW hH hI Xscore` | path; the **next** NUL element is the old path |
| `u` | 10: `u XY sub m1 m2 m3 mW h1 h2 h3` | path |
| `?` | 1 | path (a nested repository ends in `/`, keep it) |
| `!` | 1 | skip (not requested) |
| other | | throw |

Git reports a rename that exists only in the working tree as its own `2 .R` record; an index change of the old file comes as a
separate `1` record. Measured: `MR`, `AR` and `RR` never appear as one record.

| Record | Staged | Unstaged | Today (simple-git) → visible change |
|---|---|---|---|
| `M.`, `A.`, `D.`, `T.` | X | - | same |
| `.M`, `.D`, `.T` | - | Y | same |
| `MM`, `AM`, `AD`, `DA` | X | Y | same |
| `.A` (`git add -N`) | - | `A` | same badge; reset now deletes (step 6) |
| `2 R.` | `R` + `oldPath` | - | today no `oldPath` → **added** |
| `2 RM`, `2 RD`, `2 RT` | `R` + `oldPath` | `M`/`D`/`T`, path only | today no `oldPath` |
| `2 C.` (+`M`/`D`) | `C` + `oldPath` | Y, path only | today no `oldPath` |
| `2 .R` | - | `D` old path, then `A` path | today one `R` row for the new path → **two rows** |
| `2 .C` | - | `A` path | defensive; not reproduced |
| `u` `DD AU UD UA DU AA UU` | `U` | `U` | today the two letters (`AA` shows "added") → **`U` on both** |
| `?` | - | `?` | same (also `nest/`) |
| submodule (`S...`) | as X | as Y | same (`M`) |
| `D.` plus `?` for one path | `D` | `?` | same |

Parse defensively: in type `2`, when X is `R` or `C` the old path belongs to the staged entry; otherwise it belongs to the
working-tree side (the `.R`/`.C` rows).

User options (measured on Git 2.55):

| Option | Effect on this command |
|---|---|
| `status.showUntrackedFiles=no` | none; `--untracked-files=all` wins |
| `status.relativePaths`, `core.quotePath`, `color.ui`/`color.status=always` | none; paths are root-relative, raw, uncolored |
| `status.renames=false`, `diff.renames=false`, a small `status.renameLimit` | renames arrive as `D` + `A`, as today. Respected |
| `status.renames=copies` | `2 C.` records, handled above |

Branch: normal and before the first commit `main` (as today); detached and during a rebase undefined (today `HEAD`).

## Which paths a change touches

New file `src/renderer/components/git-tree/git-change-paths.ts`, the only owner of this rule:

```ts
export type GitChangeAction = "stage" | "unstage" | "reset";
/** Repo-relative paths a change touches, without duplicates. */
export function changePaths(changes: readonly GitFileChange[], action: GitChangeAction): string[];
/** A reset removes the file: untracked ('?') or intent-to-add (unstaged 'A'). */
export function resetDeletes(change: GitFileChange): boolean;
```

| Action | Entry | Paths |
|---|---|---|
| stage | any unstaged entry | `path` |
| unstage | staged `R` | `path`, `oldPath` |
| unstage | staged `C` and all others | `path` only (the copy source has its own entry) |
| reset | unstaged `M`, `D`, `T`, `A`, `?`, `U` | `path` only, never `oldPath` |

A renamed-then-edited file therefore loses only the edit on reset. US-2511's guard refuses `U` entries ("... is unmerged. Resolve
the conflict first. Nothing was reset.").
Stage of one row of a `.R` pair stages that half; both rows together stage the rename.

## Commit files (`working-copy-log.ts`)

1. `rev-list --parents -n 1 <hash>` → `[hash, ...parents]`. An unknown hash exits 128 → `error`. This respects the border of a
   shallow clone (`cat-file` would name parents that are not there).
2. With a parent: `diff-tree -r -z -M --name-status <firstParent> <hash>`. Without:
   `diff-tree --no-commit-id -r -z -M --name-status --root <hash>`.
3. Parse with `requireNulList`: `status, path`, or for `R###`/`C###`: `status, oldPath, path`. Keep the first letter.

Root commit: all `A`. Merge: the changes against the first parent. Rename with edit: `R` with `oldPath`, so the Diff tab's
existing `change.oldPath ?? selectedFile` puts the old content left. Submodule: `M sub`, both diff sides stay empty (unchanged).
Shallow border: all `A`, empty left side.

## History and `refsKey` (`working-copy-log.ts`)

Only for `opts.all`; a file history never sends a known key, so it runs no key commands and returns no `refsKey`. Run these three in parallel, SHA-1 over their outputs joined with NUL (`node:crypto`):

- `for-each-ref --format=%(objectname) %(refname) %(symref)` - all refs, packed or loose, the stash, annotated tags. This format
  reads no objects, so one broken ref does not fail the file log.
- `worktree list --porcelain` - for every worktree (also in a submodule) its HEAD commit and branch or `detached`; before the
  first commit the branch name. No `-z` (needs Git 2.36).
- `rev-parse --git-path shallow`, then the content of that file (resolve against `dir`; a missing file is an empty string).

Order: **key first, then log**. A change between the two only causes one extra reload.

```ts
const refsKey = opts.all ? await readRefsKey(dir) : undefined;
if (refsKey && opts.knownRefsKey === refsKey) return { commits: [], refsKey, unchanged: true };
if (opts.file && await isUnborn(dir)) return { commits: [] };
return { commits: parseLog(await runWorkingCopy(dir, args, { mutating: false })), refsKey };
// catch: { commits: [], error: errMessage(e) }
```

`isUnborn`: `acceptExit(1, …)` on `rev-parse --verify -q HEAD` returns `undefined`. A HEAD that points to a missing object exits 0 there, so it stays an error.

Log arguments: today's, with `-z --pretty=tformat:%H%x00%P%x00%s%x00%an%x00%ae%x00%at%x00%D`, the file through `withPaths`. The only file callers
(`FileDiffEditor.initDiffDefaults` and its `fileTree`) pass `FileDiffEditor.relPath`, which is repo-relative. A file reached
through a junction outside the root gives a refused path and an `error` (today an empty list). Parse
with `requireNulList` in groups of 7; another count is an error. `FIELD_SEP` and `RECORD_SEP` go. `--follow` with literal
pathspecs was measured to work and to stop `[ab].txt` from matching `a.txt`.

`runWorkingCopy` has no output cap, so "Load all" on a large repository keeps working.

Time, synthetic repository with 20,000 commits and 2,001 refs, packed, Git 2.55 on Windows, median:

| Command | Time |
|---|---|
| key (three processes in parallel) | 70 ms |
| `log --all --topo-order`, all commits (2.6 MB) | 173 ms |
| the same, 200 commits | 72 ms |

With loose refs `for-each-ref` alone takes 160 ms. The key costs about one page of history and saves parsing, transfer and grid
work when the answer is `unchanged`.

## Failures and normal states

| Read | Commands | Normal state → recognized by | Result | Any other failure |
|---|---|---|---|---|
| `detectRepo` | `rev-parse --show-toplevel`; `symbolic-ref -q --short HEAD` | no repository, bare, inside `.git`, missing folder → the command fails. Detached → `symbolic-ref` exit 1 | `null`; branch `"HEAD"` | `null` (no error channel; "dubious ownership" is silent here) |
| `status` | above | no commits, detached, rebase → exit 0 | lists | `error` |
| `refs` | three `for-each-ref` with `%(refname:short)%00%(symref)`; `remote`; `symbolic-ref -q --short HEAD` | no commits, no remotes, no tags → exit 0, empty. Detached → exit 1, `current` undefined | refs | `error` |
| `aheadBehind` | see below | detached, no upstream, upstream gone, no commits | `hasUpstream: false` | same value |
| `log` | above | no commits: whole log exit 0; file log → `isUnborn` | `[]` | `error` |
| `commitFiles` | above | root, shallow border → no parents | files | `error` |
| `show` | `show <rev>:<path>` | file not in that revision, conflicted index entry | `""` | `""` |
| `commitMessage` | `show -s --format=%B` | - | text | `""` |
| `remoteUrl` | `remote get-url` | no URL or remote | `""` | `""` |
| `getIdentity` | `config user.name` / `user.email` | unset → exit 1 | `""` | `""` |

For all reads: a deleted folder, a folder that is no longer a repository, a broken `HEAD`, "dubious ownership" and a missing Git
binary end in the `error` column; Git's text for dubious ownership contains the `safe.directory` command. A bare repository never
reaches Git Tree. In a worktree or submodule `.git` is a file; all commands above work there.

`aheadBehind`: `symbolic-ref -q HEAD` (exit 1 → no upstream); `for-each-ref
--format=%(refname)%00%(upstream)%00%(upstream:short) refs/heads/<branch>` (take the line with the exact refname; empty upstream
or no line → none); `rev-parse --verify -q <upstream>` (exit 1 → the upstream branch was deleted); then
`rev-list --left-right --count <upstream>...HEAD`. Display name: `%(upstream:short)`.

## Implementation plan

Tests first: write the file in "Tests", run it on the code before this task (after US-2511).

- [x] 1. `src/ipc/git-ipc.ts`, `src/ipc/contracts/git.ts`: the wire types above. Update the two comments that name
  `git-service.ts`.
- [x] 2. `src/main/git/git-output.ts`: `requireNulList(output)`.
- [x] 3. New `src/main/git/working-copy-status.ts`: `detectRepo`, `status` (with the parser), `refs`, `aheadBehind`,
  `remoteUrl`, `getIdentity`. New `src/main/git/working-copy-log.ts`: `log` (with `readRefsKey`, `isUnborn`,
  `parseDecorations`, `parseLog`), `show`, `commitMessage`, `commitFiles`. All use
  `runWorkingCopy(dir, args, { mutating: false })`. A normal "no" is accepted with `acceptExit(1, …)` (or by
  `GitFailure.exitCode`), never by a bare `catch` around a probe. The outer never-throw `catch` stays.
- [x] 4. `src/ipc/main/git-handlers.ts`: import the two modules; `gitProbe` calls `probeGitBinary` from `main/git-binary`.
  **Delete `src/main/git-service.ts`**. (US-2511 already fixes the comment in `git-binary.ts`.)
- [x] 5. `src/renderer/api/git.ts`: `log` returns `GitLogResult`, `commitFiles` returns `GitCommitFilesResult`. A disabled Git
  or missing root gives the empty result without `error`. The IPC `catch` of `status`, `refs`, `log`, `commitFiles` returns the
  empty result with `error: errMessage(e)`. Fix the comment in `createBranch` that names `git-service`.
  Call sites, data only (error lines are US-2513's):
  - `components/git-tree/GitTreeModel.ts` `reload`, `loadMore`, `loadAll`: `const { commits } = await git.log(...)`.
  - `editors/file-diff/FileDiffEditor.ts` `initDiffDefaults`: use `log.commits[0]`. An error needs no handling: no commit gives
    the existing `head` fallback.
  - `editors/git-tree/CommitDiffPanelModel.ts` `loadCommit`: `.then(({ files }) => this.setFiles(files))`.
- [x] 6. New `git-change-paths.ts` and its users:
  - `editors/git-tree/GitChangesView.ts`: remove `expandPaths`; `move` uses
    `changePaths(changes, listKind === "unstaged" ? "stage" : "unstage")`. `reset` picks the question with
    `changes.some(resetDeletes)`: `git.resetUntrackedConfirmation` (it says "deleted"), else `git.resetTrackedConfirmation`.
  - `components/git-tree/GitChangesModel.ts` `resetChanges`: `untracked` = paths of `changes.filter(resetDeletes)`;
    `tracked` = `changePaths(` the other entries `, "reset")`. US-2511's `discard` already handles a `git add -N` path in
    `untrackedPaths` (reset, then clean), so main deletes only what the question called "deleted". No change in main.
- [x] 7. Detached HEAD in the commit dialog. `api/dialogs/CommitDialog.ts` `submit`:
  `!state.branch?.trim()` → `(!!state.originalBranch && !state.branch?.trim())`. `ui/dialogs/CommitDialogView.ts`: the same rule
  for `canCommit` and both `invalid:` values. `scripting/ai-vision/dialogs/commit.ts` `click` refuses an empty branch too: the same rule there. `GitChangesView.doCommit` already treats an empty name on a detached HEAD as "no
  new branch". US-2513 then refuses such a commit if HEAD is on a branch by commit time.
- [x] 8. Run the new tests again; `npm run typecheck`, `npm run lint`; live smoke test.
- [ ] Docs (by `/document` at epic completion): `doc/architecture/key-files.md` (the `git-service.ts` row: the three working-copy
  modules), `folder-structure.md`, `secondary-views.md` and `state-management.md` (each names `git-service.ts`).

## Script-facing results

`page.editor.changes` (Git Tree) and `page.panels.git.staged/unstaged` keep their shape. Values change as in the status table:
staged renames gain `oldPath`; a working-tree rename is a `D` and an `A`; conflicts are `U`. `page.panels.git.branch` is
undefined when detached (today `"HEAD"`). Commit history fields are unchanged. No `.d.ts` or facade change, and no message or
guide change.

## Tests

New `integration-test/tests/tools/git/git-reads.test.mjs`, `requires: ["git"]`, repository setup as in `git-tree.test.mjs` plus
`commit.gpgsign=false`, `core.autocrlf=false`, `core.hooksPath=.git/hooks`. Each test uses the Changes panel or the history grid
and checks the repository with plain Git. Path-safety tests come first.

| # | Setup and steps | Assertion | Fails before this task because |
|---|---|---|---|
| 1 | `git mv old new`, edit `new`. Reset the unstaged row; then unstage the staged row; stage an unrelated file and commit with Git | after reset: index still has the rename, `new` has the committed text, no `old` file. After unstage: nothing staged for `old`/`new`; the new commit still contains `old` | unstage leaves `D old` staged (the reset half guards against naming `oldPath`) |
| 2 | Merge that gives an add/add conflict `AA`. Reset the row and confirm | refusal toast "is unmerged"; file still has its conflict markers; `git ls-files -u` unchanged; the row badge is `U` | badge is `A` (the survival half guards step 6) |
| 3 | New file, `git add -N`. Reset it | dialog text contains "deleted"; file and index entry gone | the text says "restored" and the file is left empty |
| 4 | Files `ї sp [ab].txt`, `a.txt`, `b.txt`, all changed. Stage, unstage, reset the first; change it again, stage, commit; select the commit, open Diff; open the file history | only the named file changes at each step; the list shows the exact name with both diff sides; history has its commits only | the commit list shows an octal string and an empty diff |
| 5 | Root commit, a commit with rename plus edit, a `--no-ff` merge. Select each and open Diff | root and merge list their files; the rename is one row and its diff shows the old text left | merge list is empty; the rename is two files |
| 6 | Detach HEAD, stage a change, commit from the dialog with an empty branch field | a new commit, HEAD still detached; `page.panels.git.branch` is undefined | the branch is `"HEAD"` |

Existing tests: none change (`git-tree.test.mjs` reads only facade fields that stay).

No test here for `error`, `unchanged` and the other normal states: nothing shows or sends them before US-2513, whose tests cover
the error lines and the history refresh. An unknown hash, a shallow clone and "dubious ownership" cannot be reached from the UI;
check the last by hand if wanted (`GIT_TEST_ASSUME_DIFFERENT_OWNER=1`). Tests are run only for this file, before and after.

**Results (2026-12-23):** on the unfixed code all 6 tests failed for the reason in the table; the parts named as guards passed. With the change all
6 pass. Test 1 (reset half), 2 (survival half) and 4 (stage, unstage, reset) are guards there.

## Concerns (all resolved)

- **File diff of a staged rename** opened from the list still compares the new path on both sides (left empty). It does the same
  today; showing `oldPath` there is not in this epic.
- **`git add -N` on a path that `HEAD` has** (after `rm --cached`): the question says "deleted", but US-2511's reset restores
  the index entry and keeps the file. Nothing is lost.
- **A test instance** must read working-copy Git with the runner's global configuration (US-2511).
- **`log.showSignature`** could add text to the history of signed commits; unchanged from today, out of scope.
- **Git 2.23:** `--porcelain=v2`, `worktree list --porcelain` and `--git-path` are older. Not run on 2.23 here.
- **Between US-2512 and US-2513** a failed read still empties the lists, as today.

## Acceptance criteria

- [x] Unstage of a rename leaves nothing staged for either path; reset never names an old path and never deletes a conflict entry.
- [x] A commit's files are right for root, merge, rename and non-ASCII names.
- [x] `status`, `refs`, `log` and `commitFiles` carry `error` on a failure and none in every normal state of the table.
- [x] `log` returns `refsKey`, and `unchanged` for an unmoved repository.
- [x] Commit works on a detached HEAD.
- [x] `src/main/git-service.ts` is gone and nothing imports it; typecheck and lint pass.

## Files that need no change

`src/main/git/git-runner.ts`, `working-copy-mutations.ts`, `working-copy-discard-guard.ts`, `src/main/git-binary.ts` (US-2511);
`editors/file-diff/FileDiffBodyModel.ts`, `FileDiffBodyView.ts`; `editors/content-host/TextFileModel.ts`;
`editors/git-tree/CommitDiffPanel.ts`, `CommitInfoPanel.ts`, `GitTreeEditorModel.ts`, `GitRefsView.ts`;
`components/git-tree/GitBranchesModel.ts`, `git-refs-tree.ts`, `swimlane-layout.ts`, `git-status-meta.ts`;
`scripting/api-wrapper/GitTreeEditorFacade.ts`, `scripting/ai-vision/page-panels.ts`; `api/types/git-tree-editor.d.ts`;
`src/shared/i18n/en/`, `assets/languages/`, `assets/guides/`.

## Files Changed

| File | Change |
|---|---|
| `src/ipc/git-ipc.ts`, `src/ipc/contracts/git.ts` | wire types |
| `src/main/git/working-copy-status.ts`, `working-copy-log.ts` | new |
| `src/main/git/git-output.ts` | `requireNulList` |
| `src/main/git-service.ts` | deleted |
| `src/ipc/main/git-handlers.ts` | imports |
| `src/renderer/api/git.ts` | result shapes |
| `src/renderer/components/git-tree/git-change-paths.ts` | new |
| `src/renderer/components/git-tree/GitTreeModel.ts`, `GitChangesModel.ts` | result shape; reset paths |
| `src/renderer/editors/git-tree/GitChangesView.ts`, `CommitDiffPanelModel.ts` | paths, question; result shape |
| `src/renderer/editors/file-diff/FileDiffEditor.ts` | result shape |
| `src/renderer/api/dialogs/CommitDialog.ts`, `src/renderer/ui/dialogs/CommitDialogView.ts`, `src/renderer/scripting/ai-vision/dialogs/commit.ts` | empty branch when detached |
| `integration-test/tests/tools/git/git-reads.test.mjs` | new |
