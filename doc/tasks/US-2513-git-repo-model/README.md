# US-2513: One base for the three Git models

Epic: [EPIC-265](../../epics/EPIC-265.md) (design section "US-2513: models"). Findings EDT-4, EDT-B11, EDT-B12 in
[09-editors-tools.md](../../reviews/code-review-2026-12-21/09-editors-tools.md). All are present.

This plan is written for the code **after [US-2511](../US-2511-working-copy-git-runner/README.md) and
[US-2512](../US-2512-working-copy-git-reads/README.md)**: failed mutations return `ok: false` with a
non-empty `error`; `push` no longer takes `setUpstream`; `GitStatusResult`, `GitRefs` and `GitCommitFilesResult`
have `error?`; `git.log()` returns `GitLogResult { commits; refsKey?; unchanged?: true; error? }` and takes
`knownRefsKey` (`refsKey` only for the whole history); the renderer call sites already read `.commits` and `.files`;
the catches in `api/git.ts` already return `error`; `git-change-paths.ts` owns which paths a change touches; the
commit dialog accepts an empty branch field when it opened on a detached HEAD.

## Goal

The three Git models share one base that drops overtaken answers and keeps the last lists when a read fails. A saved
file no longer throws away loaded history. A commit retry works after a failed hook.

## Differences from the epic design

1. **Watcher reloads wait, they do not supersede.** With "latest request wins" alone, a build that writes all the
   time, in a repository where one read takes longer than the 500 ms watcher interval, would drop every answer and the
   lists would never change. A watcher reload that arrives while a read runs sets one "run again" flag. Only explicit
   reloads supersede.
2. **`await reload()` also waits for the explicit reload that overtook it.** `LatestRequest.run` resolves without
   writing when overtaken; the facade's `loadMore()` and `commit()` must not return before the state is current.
3. **A failed commit-files read is retried** when the commit list is replaced or the history error changes. The
   panel's cache key is the commit hash, and an `unchanged` answer keeps the same list, so without this the Diff tab
   line would stay after the other lines are gone.
4. **Commit also gets the branch the dialog opened with.** Comparing only the field with the current branch cannot tell
   "the user named this branch" from "HEAD moved under the dialog". The second case commits nothing and says so.

## Background

- `components/git-tree/GitTreeModel.ts`, `GitBranchesModel.ts`, `GitChangesModel.ts` each repeat: root, `configure`,
  settings gate, `git.probe()`, "not installed", guarded `write`. No answer is ever dropped.
- `GitTreeModel.reload` always asks for 200 and replaces the list. `loadMore` appends with `skip`.
- `editors/git-tree/GitTreeEditorModel.ts`: `refresh()` serves the watcher, both Refresh buttons, the actions and the
  script facade. `DirectoryWatcher` passes a file name into it (ignored).
- `GitChangesView.doCommit` computes "new branch" against the branch the dialog **opened** with.
- `GitTreeView` binds `{commits, loadingMore, hasMore}` and projects only when the `commits` array identity changes.
  The states use immer, so a write that does not assign `commits` keeps the same array.
- Users of the history model: `GitTreeEditorModel.gitTree`, `FileDiffEditor.fileTree` (also the two revision pickers
  and `GitDiffRevisionsSecondaryView`), `GitTree.story.ts`.

### Grid behavior (av-grid 2.16.0, read in `av-grid.module.js` and `docs/api.md`)

- `setRows` keeps the scroll position in pixels and repaints without a teardown.
- Selection is a set of row keys and the focused cell follows its row key, so with `getRowKey` = hash a new array of
  the same commits keeps both.
- Columns are not touched unless the merged-branch width (`maxColumns`) changes; then `refitGraphColumn` keeps the
  user's widths and order (US-2468).
- New commits at the top push the old rows down by their number. The selection stays on its commit.
- With the same `commits` array, `projectRows` returns the same rows array and `DataGridView` pushes nothing.

### Load more as one full request: measured

Git 2.55, Windows, `git fast-import` repositories, median of 7 runs, app log format with `--topo-order --all`.

| Commits in repository | Request | Time | Output |
|---|---|---|---|
| any | `git --version` (process start) | 46 ms | |
| 450 | log 200 / 400 / all | 46 / 49 / 46 ms | 37 / 75 / 84 KB |
| 10,000 | log 200 / 400 / 1,000 / all | 102 / 100 / 105 / 142 ms | 38 / 75 / 188 KB / 1.9 MB |
| 10,000 | log 200 `--skip=200` (today's Load more) | 107 ms | 38 KB |

Renderer side for 10,000 commits (Node 24): structured clone 23 ms, `toCommitRows` + `maxColumnCount` 6 ms.
A full request instead of an append costs about the same time and is acceptable. It also removes the duplicate or
missing rows that `skip` gives when commits arrive between two pages. `--topo-order` makes the 200-commit answer a
prefix of the 400-commit answer.

## Design

### `components/git-tree/GitRepoModel.ts` (new, owner of all read rules)

```ts
export interface GitRepoState { loading: boolean; gitOk: boolean; error?: string; }
export type GitRead<S> = { error: string } | { apply: (state: S) => void };

export abstract class GitRepoModel<S extends GitRepoState> extends TModel<S> {
    protected repoRoot: string | undefined;
    private _stale = false;
    private readonly requests = new LatestRequest();
    private inFlight: Promise<void> | undefined;   // newest started read
    private explicit: Promise<void> = Promise.resolve(); // newest non-watcher read
    private again = false;                          // a watcher reload is waiting

    constructor(defaults: S);
    get stale(): boolean;
    markStale(): void;
    configure(repoRoot: string | undefined): void;      // same root: no-op, else retarget
    protected retarget(repoRoot: string | undefined): void;
    reload = (): Promise<void>;                          // explicit; resolves when settled
    reloadFromWatch(): void;                             // queues behind a running read
    protected report(result: GitMutationResult, failureKey: GitFailureKey): boolean; // toast when !ok
    protected async mutate(run: () => Promise<GitMutationResult>, failureKey: GitFailureKey): Promise<boolean>;
    protected write(recipe: (state: S) => void): void;   // no-op after dispose
    dispose(): void;                                     // isLive=false, requests.cancel(), again=false

    protected abstract load(root: string, fromWatch: boolean): Promise<GitRead<S>>;
    protected abstract clear(state: S): void;            // what "empty" is
    protected settle(state: S): void {}                  // subclass busy flags of a read
}
export type GitFailureKey = "menus.failStage" | "menus.failUnstage" | "menus.failReset"
    | "menus.failCreateBranch" | "menus.failCommit" | "menus.failFetch";
```

The read, the only place with the gate:

```ts
private start(fromWatch: boolean): Promise<void> {
    this.again = false;                 // this read is newer than any queued change
    this._stale = false;
    const run = this.read(fromWatch).finally(() => {
        if (this.inFlight !== run) return;
        this.inFlight = undefined;
        if (this.again && this.isLive) void this.start(true);
    });
    this.inFlight = run;
    if (!fromWatch) this.explicit = run;
    return run;
}
private read(fromWatch: boolean): Promise<void> {
    return this.requests.run<GitRead<S> | { gitOff: boolean }>(async () => {
        const root = this.repoRoot;
        const enabled = settings.get("git.enabled");
        if (!enabled || !root) return { gitOff: !enabled };
        this.write((s) => { s.loading = true; });      // runs before the first await
        const probe = await git.probe();
        if (!probe.installed) return { gitOff: true };
        return this.load(root, fromWatch);
    }, (answer) => this.write((s) => {
        if ("gitOff" in answer) { s.gitOk = !answer.gitOff; this.clear(s); s.error = undefined; }
        else if ("error" in answer) { s.gitOk = true; s.error = answer.error; } // lists stay
        else { s.gitOk = true; answer.apply(s); s.error = undefined; }
        s.loading = false;
        this.settle(s);
    }), (e) => this.write((s) => { s.error = errMessage(e); s.loading = false; this.settle(s); }));
}
private async settled(): Promise<void> {          // used by reload()
    let seen: Promise<void>;
    do { seen = this.explicit; await seen; } while (seen !== this.explicit);
}
```

`reload` = `start(false); return this.settled();`. `reloadFromWatch` = `if (this.inFlight) this.again = true; else
void this.start(true);`. `retarget` = set root, `_stale = false`, `requests.cancel()`, `inFlight = undefined`,
`again = false`, write `clear(s); s.error = undefined; s.loading = false; settle(s)`.
`mutate` = `const r = await run(); const ok = this.report(r, key); await this.reload(); return ok;`.
`report` = when `!r.ok`, `ui.notify(t(key, { error: r.error || "unknown error" }), "error")` (same texts as today).

**What callers of `await reload()` may rely on:** the state comes from a read that started at or after the call, or
the model was retargeted or disposed. It may be an error state (`error` set, older lists). It never rejects.

### State: field, writer, when

| Field | Model | Written by |
|---|---|---|
| `loading` | all | true: a read that passed the gate. false: the newest read's answer or error; `retarget` |
| `gitOk` | all | newest answer; false for Git off or not installed |
| `error` | all | set: newest read failed. cleared: next good answer (also `unchanged`), Git off, `retarget` |
| `commits`, `hasMore` | history | answer that is not `unchanged`; `clear` |
| `loadingMore` | history | true: `loadMore`, `loadAll`. false: `settle` (any answer, error, retarget) |
| `unstaged`, `staged`, `branch` | changes | good status answer; `clear` |
| `refs` | branches | good refs answer; `clear` |
| `aheadBehind` | branches | newest of full reload and `reloadAheadBehind`; `clear` |
| `fetching`, `pushing`, `pulling` | branches | the action, set before and cleared in `finally` |

### Cases

| Case | Result |
|---|---|
| Git Integration off / Git not installed | `gitOk` false, lists empty, no error line, "unavailable" text as today |
| Root changes during a request | `requests.cancel()`: old answer dropped, flags already reset by `retarget` |
| Two explicit reloads overlap | first answer dropped; the second writes and ends all flags |
| Watcher reload during any read | one follow-up read after it |
| Reload during Load more / Load all | the reload asks for the same amount (`requested`), supersedes, ends `loadingMore` |
| Read fails, earlier data | lists, selection and scroll stay; one error line |
| Read fails, no data | empty lists plus the error line |
| Dispose during a request | cancelled, nothing written |

Normal states show **no** line, because US-2512 sends no `error` for them: folder that is no repository (detection),
repository without commits, detached HEAD, no remote, no upstream, file absent in a revision, Git off or missing.
`git.aheadBehind` has no error field: its failure still reads as "no upstream". `branches.load` therefore does not
write `aheadBehind` when `refs.error` is set.

### `GitTreeModel`: one request "commits up to N, or all"

```ts
private requested: number | "all";               // set in the constructor, after pageSize
private applied: { amount: number | "all"; refsKey: string } | undefined;

constructor(opts) { super(...); this.pageSize = opts?.pageSize ?? GIT_TREE_PAGE; this.requested = this.pageSize; }
configure(repoRoot, file?) { if (same root && same file) return; this.file = file; this.retarget(repoRoot); }
retarget(root)  { this.requested = this.pageSize; this.loaded = false; super.retarget(root); }
clear(s)        { s.commits = []; s.hasMore = false; this.applied = undefined; }
settle(s)       { s.loadingMore = false; }

protected async load(root, fromWatch) {
    const amount = this.requested;
    const known = fromWatch && this.applied?.amount === amount ? this.applied.refsKey : undefined;
    const r = await git.log(root, { maxCount: amount === "all" ? 0 : amount,
        file: this.file, all: !this.file, knownRefsKey: known });
    if (r.error) return { error: r.error };
    return { apply: (s) => {
        if (r.unchanged) return;                       // same array: grid untouched
        s.commits = r.commits;
        s.hasMore = amount !== "all" && r.commits.length === amount;
        this.applied = r.refsKey ? { amount, refsKey: r.refsKey } : undefined;
    } };
}
loadMore() { if (!repoRoot || loadingMore || requested === "all") return;
             requested = commits.length + pageSize; write(loadingMore = true); await reload(); }
loadAll()  { if (!repoRoot || loadingMore) return; requested = "all"; write(loadingMore = true); await reload(); }
ensureLoaded() { if (this.loaded && !state.error) return; this.loaded = true; await this.reload(); }
```

**Initialization order:** field initializers run after `super()`, and `pageSize` is assigned in the constructor body,
so no initializer may read it. The other initializers (base: `_stale`, `requests`, `inFlight`, `explicit`, `again`;
`abTicket`) read no other field, and no base constructor calls `clear`, `settle` or `load`.

The known key is sent only when the applied list was read for the
amount asked now (the target cannot differ: `retarget` drops `applied`). So a watcher reload that overtakes Load more
reads in full. `requested` never shrinks for one target; `loadMore` computes it from the applied length, so repeated
failures do not grow it. `revealRef`, `setGrid` and `dispose` (also clears `grid`) stay. `stale` moves to the base.
Only the watcher passes `fromWatch`: toolbar and panel Refresh, actions, promote-back and the facade load in full.

### `GitChangesModel`

`load` = `git.status(root)`; error, or `apply` of `unstaged`, `staged`, `branch`. `clear` empties all three.

- `stagePaths`, `unstagePaths`, `resetChanges`: keep their guards and path building and become
  `await this.mutate(() => git.…, "menus.fail…")`. Which paths a change touches stays owned by `git-change-paths.ts`
  (US-2512): `changePaths` and `resetDeletes`; `resetChanges` puts the `resetDeletes` entries into `untrackedPaths`.
- `commit(message, identity, branch: string, openedBranch: string | undefined): Promise<boolean>`:

```ts
const root = this.repoRoot;
if (!root || !message.trim()) return false;
const now = await git.status(root);                       // the branch at this moment
if (now.error) { this.report({ ok: false, error: now.error }, "menus.failCommit"); await this.reload(); return false; }
const wanted = branch.trim();
const current = now.branch ?? "";                         // "" = detached HEAD
if (wanted !== current) {
    if (wanted === (openedBranch ?? "")) {                // field untouched: HEAD moved under the dialog
        void ui.notify(t("git.branchChanged", { branch: now.branch ?? "detached HEAD" }), "error");
        await this.reload();
        return false;
    }
    const created = await git.createBranch(root, wanted, undefined, true);
    if (!this.report(created, "menus.failCreateBranch")) { await this.reload(); return false; }
}
return this.mutate(() => git.commit(root, message, identity), "menus.failCommit");
```

| Opened on → field / repository now | Result |
|---|---|
| `main` → `main`, now `main` | commit on `main` |
| `main` → `topic`, now `main` | create `topic`, commit on it |
| `main` → name of another existing branch | "Failed to create branch: …already exists", nothing committed |
| detached → empty, still detached | commit on the detached HEAD |
| detached → empty, now on `main` | `git.branchChanged` (`main`), nothing committed |
| detached → a new name | create it, commit |
| repository without commits, name unchanged / changed | commit / `switch -c` works on an unborn branch (measured) |
| `main` → `main` untouched, somebody switched to `dev` | `git.branchChanged` (`dev`), **nothing on `dev`** |
| `main` → `main` untouched, HEAD detached meanwhile | `git.branchChanged` ("detached HEAD"), nothing committed |
| pre-commit hook fails after `topic` was created; retry | field `topic` = current `topic`: no create, commit |
| post-checkout hook exits 1 (branch created and checked out, measured) | first try: create failure; retry commits on it |
| Nothing to commit | `ok: false` (US-2511), dialog stays, no push |

**After `git.branchChanged`** the dialog stays open with the message kept. On a branch, the user types that branch's
name (field = current: commit) or cancels. When HEAD is detached now and the dialog opened on a branch, the field
cannot be empty: cancel and press Commit again, which opens the detached form.

Commit & Push keeps `if (!committed) return false;` before `branches.push()`: no push without a commit. A failed push
after a commit still closes the dialog and toasts, as today.

In `GitChangesView.doCommit` delete the `newBranch` computation and pass `result.branch` and the `branch` it read
before opening the dialog.

### `GitBranchesModel`

- `load`: `Promise.all([git.refs, git.aheadBehind])`. Take `const ticket = ++this.abTicket` before the calls. Apply
  `refs`; write `aheadBehind` only if `ticket === this.abTicket`.
- `reloadAheadBehind`: same ticket counter, so an older answer never replaces a newer one from either path. Keeps the
  "skip while fetching, pushing, pulling" rule. It does not touch `loading` or `error`.
- `clear`: `EMPTY_REFS` and `{ ahead: 0, behind: 0, hasUpstream: false }` (today `aheadBehind` is never reset).
  `retarget` leaves `fetching` / `pushing` / `pulling` to their `finally`.
- `fetch` = `try { await this.mutate(() => git.fetch(root), "menus.failFetch") } finally`.
- `push` and `pull` keep their own bodies and messages (`menus.pushRejected`, `menus.failedToPush`,
  `menus.pullConflicts`, `menus.failPull`, success summary) and end with `await this.reload()`.

### Which sequences use `mutate`

| Sequence | Uses | Why not |
|---|---|---|
| stage, unstage, reset, commit, fetch | `mutate` | |
| create branch inside commit | `report` | reload only when it failed |
| push, pull | own | other messages (rejected, conflicts, success) |
| `switchTo`, `createBranchAt` | own, unchanged | in the editor model, not a `GitRepoModel`; other message or a dialog; reload is the editor-wide `refresh()` |

### `GitTreeEditorModel`: two entries

```ts
refresh = (): void => this.reloadSurfaces(false);               // buttons, actions, facade, promote-back
private onRepoChanged = (): void => this.reloadSurfaces(true);  // the DirectoryWatcher callback
```

`reloadSurfaces(fromWatch)` keeps today's visibility rules and calls `reload()` or `reloadFromWatch()` on
`gitTree`, `changes`, `branches`. `branches.reloadAheadBehind()` is called only when the tree is visible **and** the
refs segment is not (today both run `git.aheadBehind` then). `loadMoreForFacade` is unchanged.

### One watcher refresh, processes (probe is cached, no process)

Counts with an upstream, using US-2512's commands: key = 3 (`for-each-ref`, `worktree list`, `rev-parse --git-path`),
ahead/behind = 4 (today 2), refs = 5.

| | Tree visible, Changes segment | Tree visible, Branches/Tags segment |
|---|---|---|
| Before this task | key, `log --all`, status, ahead/behind | the same, plus refs, plus ahead/behind again |
| After, history unchanged | key, status, ahead/behind | key, status, refs, ahead/behind once |
| After, history moved | the line above plus one log for the loaded amount | the same plus one log |

With "Load all" on 10,000 commits a saved file no longer transfers 1.9 MB of log. Tree hidden: no log, as today.
No path-based split of the watcher (design: the watcher reports only the last path of a batch).

### The error line

New `components/git-tree/git-read-error-line.ts` (same shape as `load-more-footer.ts`), used by every surface:
`createGitReadErrorLine(name)` returns `{ element, set(error: string | undefined) }`. `set` puts
`t("git.readFailed", { error })` into the text and `title`, or hides the element. It imports `./GitTree.css`:

```css
.git-read-error { flex-shrink: 0; min-width: 0; padding: 2px 8px; font-size: 12px; color: var(--color-error-text);
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.git-read-error[hidden] { display: none; }
```

Several lines and long texts are one line with an ellipsis; the tooltip has the full text. Hidden takes no space.

| Surface | Source | data-name | Place |
|---|---|---|---|
| History | `gitTree.error` | `git-history-error` | `GitTreeEditorView`, appended at mount right after the page toolbar (before body and bottom panel) |
| Changes | `changes.error` | `git-changes-error` | top of `GitChangesView`, above the lists |
| Branches, Tags | `branches.error` | `git-refs-error` | top of `GitRefsView` |
| Diff tab | `CommitDiffPanelState.error` | `git-commit-diff-error` | in the diff area, **instead of** "No file changes in this commit." |
| Revisions panel | `fileTree.error` | `git-revisions-error` | top of `GitDiffRevisionsSecondaryView`, above the tree |

The revision picker popover gets no line: the Revisions panel beside it shows the same model. A good read removes the
line. No toast is added for reads.

## Implementation plan

- [x] New `components/git-tree/GitRepoModel.ts` as above, using `core/utils/latest-request.ts`; export it and
      `GitRepoState` from `index.ts`.
- [x] `GitTreeModel.ts`, `GitChangesModel.ts`, `GitBranchesModel.ts`: extend it; delete their `repoRoot`,
      `configure` (except history's), stale fields, `reload`, `write`; their states extend `GitRepoState`.
- [x] `editors/git-tree/GitTreeEditorModel.ts`: two entries, watcher callback, `reloadSurfaces`.
- [x] `editors/git-tree/GitChangesView.ts`: `commit` call with both branches (keep US-2512's `changePaths` and
      `resetDeletes` use); error line (add `error` to the bound selector).
- [x] New `git-read-error-line.ts`, CSS in `GitTree.css`; wire `GitTreeEditorView.ts` (add `error` to
      `selectGitTreeSurface`, set before the early returns) and `GitRefsView.ts` (add `error` to the selector).
- [x] `CommitDiffPanelModel.ts`: state `error?`; `setFiles(files, error)`; `loadCommit(repoRoot, commit, retry)`
      ignores an equal `filesKey` only when `!(retry && state.error)`. `CommitDiffPanel.ts`: the history
      subscription selects `{ commits, error }` (today `commits`) and passes `retry: true`, so an `unchanged` answer
      that only clears the history error also reads the files again; `onUpdate` passes false; `showDiffPlaceholder` shows the line; re-run on `error` changes
      (add it to the bound selector).
- [x] `editors/file-diff/GitDiffRevisionsSecondaryView.ts`: error line bound to `fileTree.state.error`.
- [x] `scripting/api-wrapper/GitTreeEditorFacade.ts`: add `git-history-error` to `GIT_TREE_ELEMENTS`.
      `scripting/ai-vision/page-panels.ts`: add `git-changes-error`, `git-refs-error` to the git panel element list.
- [x] `src/shared/i18n/en/git.ts`: `readFailed: { message: "Git could not read the repository: {error}", note:
      "{error} is Git's own output." }` and `branchChanged: { message: "The current branch is now {branch}. Check the
      branch in the dialog and commit again.", note: "{branch} is a branch name or the Git term 'detached HEAD'." }`.
- [x] Add `git.readFailed` and `git.branchChanged` to all 17 packs in `assets/languages/`; `npm run i18n:check`.
- [x] `assets/guides/editors/git-tree.md` (US-2511 also adds to it); `npm run guides:check`.
- [x] `doc/architecture/key-files.md`: rows for `GitRepoModel.ts` and `git-read-error-line.ts`.
- [x] `npm run typecheck`, `npm run lint`; live smoke test. The four tests in `git-models.test.mjs` passed (4/4); the Revisions error line was not checked live.

## Tests

In `integration-test/tests/tools/git/git-models.test.mjs` (helpers in `helpers.mjs`). New repositories set local
`commit.gpgsign=false`, `core.autocrlf=false`, `core.hooksPath=.git/hooks`. 450 commits are written with
`git fast-import` (about 170 ms), with a tag on commit 100. Write and run them on the unfixed code first.
No existing test changes; US-2512's detached-commit test (empty field, still detached) must keep passing.

1. **A branch switched while the dialog is open** (touches another branch, first). Setup: one commit on `main`, one
   staged change. Steps: open Git Tree, press Commit, type a message, `git switch -c other` outside, press the
   dialog's Commit. Assert: the error says "The current branch is now other"; `git rev-list --count other` and `main`
   unchanged; the file still staged; dialog open. Then type `other` in the branch field and press Commit: the commit
   is on `other`. Old code: the first press commits on `other`.
2. **Loaded history stays.** Setup: 450 commits. Steps: click Load more (`[data-action="load-more"]`), wait for
   `loadedCommitCount` 400; reveal the tag and click the row `c 100`; note the first visible row; write `new.txt`;
   wait until `panels.git.unstaged` contains it **and** `git-tree-refresh` is enabled again (the watcher sets
   `loading` before it asks for status, so both reads are over). Assert: 400 loaded, `selectedCommit.subject` still
   `c 100`, same first visible row. Then click Load all, `git commit --allow-empty -m outside` without pressing
   Refresh; wait for `commits[0].subject === "outside"`. Assert: 451 loaded, selection kept. Old code: 200 loaded
   and no selected commit after the write.
3. **Retry after a failed hook.** Setup: staged change, `.git/hooks/pre-commit` with `exit 1`. Steps: Commit with
   branch `topic`; dialog stays; delete the hook; press Commit again. Assert: dialog closes, `git log -1 topic` has
   the message, `main` unchanged. Old code: "a branch named 'topic' already exists".
4. **Unreadable is not empty.** Setup: a repository without commits, then one with a commit, detached HEAD and no
   remote; open each and assert no `*-error` line is visible. Steps: append `[broken` to `.git/config`. Assert: the
   history and Changes lines show "Git could not read the repository", the old commit is still listed; open Branches:
   line there too; select the commit and the Diff tab (its files were never read): line, not "No file changes".
   Restore the config and do not press Refresh (the watcher answer is `unchanged`): every line, the Diff tab's
   included, goes and the files are listed. Old code: no line, and the lists are empty.

No test reaches: the superseding order of two reads and a dispose during a read (timing inside one process; the
paths are exercised by tests 2 and 3), Git not installed (needs a machine without bundled Git). The Revisions line
uses the same helper and is checked in the live smoke test.

## Guide changes (`assets/guides/editors/git-tree.md`)

- "Refresh is automatic after repository changes." → add: "Loaded history, the selected commit and the scroll
  position stay; the history is read again only when branches, tags or HEAD change, or when you press Refresh."
- "Errors and limits": add "When Git cannot read the repository, a red line shows Git's message and the last lists
  stay until a read succeeds."
- After "stage, unstage, reset, and commit files.": add "If a commit fails after a new branch was created, press
  Commit again; it commits on that branch. If the branch was switched elsewhere while the dialog was open and you did not change the branch field, nothing is
  committed."
- "User-facing label → `elements` name": add "Read error line → `git-history-error`".

**Results (2026-12-23):** on the unfixed code all 4 tests failed for the named reason. With the change all 4 pass.

## Concerns (resolved)

- **Label after a failed commit.** The dialog still says "Create branch & commit" on the retry, because it compares
  with the branch it opened on, also after typing the current branch's name (`git.branchChanged`). The behavior is
  right. The dialog's label rule stays unchanged.
- **Detached HEAD moved** to another commit while the dialog was open: both states read as detached, so the commit
  goes on the current HEAD. Git's own behavior; not detected.
- **Switched elsewhere and a new name typed.** The new branch starts at the current HEAD, as today.
- **A hung read** (reads have no deadline) holds back watcher reloads until a Refresh supersedes it. The panel
  Refresh stays usable.
- **Upstream change only** (config, no ref moved) gives `unchanged`; ahead/behind is read on every refresh anyway.
- **Empty repository:** the body still swaps to "Loading history…" on each refresh, as today.
- **Ownership:** read rules in `GitRepoModel`; history amount and `refsKey` use in `GitTreeModel`; commit branch rule
  in `GitChangesModel.commit`; error drawing in `git-read-error-line.ts`.

## Acceptance criteria

- [ ] Loaded history, selection and scroll position survive a saved file; a commit from outside appears.
- [ ] Refresh, actions and the facade's `refresh()` read in full; `commits`, `hasMore`, `loadMore` behave as documented.
- [ ] No older answer replaces a newer one; no busy flag stays set.
- [ ] A commit never lands on a branch the dialog did not show or name, and says when HEAD moved; retry after a failed hook works.
- [ ] A failed read shows one line per surface and keeps the lists; normal states show none.
- [ ] `loading`/`configure`/probe logic exists once.

## Files that need no change

`components/git-tree/GitTreeView.ts`, `swimlane-layout.ts`, `load-more-footer.ts`, `GitTree.story.ts`;
`editors/git-tree/GitPanelSecondaryView.ts`, `CommitInfoPanel.ts`; `editors/file-diff/FileDiffEditor.ts`,
`RevisionPickerView.ts`; `api/file-watcher.ts`; `core/utils/latest-request.ts`; `core/state/model.ts`;
`api/dialogs/CommitDialog.ts`, `ui/dialogs/CommitDialogView.ts` (US-2512 relaxes them); `api/git.ts`;
`components/git-tree/git-change-paths.ts`; main process (`src/main/git/*`) and `src/ipc/`.

## Files Changed

| File | Change |
|---|---|
| `src/renderer/components/git-tree/GitRepoModel.ts` | new base |
| `src/renderer/components/git-tree/git-read-error-line.ts` | new |
| `src/renderer/components/git-tree/{GitTreeModel,GitChangesModel,GitBranchesModel,index}.ts`, `GitTree.css` | use base; history amount; commit rule; CSS |
| `src/renderer/editors/git-tree/{GitTreeEditorModel,GitTreeEditorView,GitChangesView,GitRefsView,CommitDiffPanel,CommitDiffPanelModel}.ts` | two refresh entries; error lines; commit call |
| `src/renderer/editors/file-diff/GitDiffRevisionsSecondaryView.ts` | error line |
| `src/renderer/scripting/api-wrapper/GitTreeEditorFacade.ts`, `scripting/ai-vision/page-panels.ts` | element names |
| `src/shared/i18n/en/git.ts`, `assets/languages/*` (17) | `git.readFailed`, `git.branchChanged` |
| `assets/guides/editors/git-tree.md`, `doc/architecture/key-files.md` | sentences above; two rows |
| `integration-test/tests/tools/git/git-models.test.mjs` | 4 tests |
