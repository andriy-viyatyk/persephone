# US-2511: One runner for working-copy Git, and changes that hit only the named files

Epic: [EPIC-265](../../epics/EPIC-265.md). Findings MAIN-2 (runner, mutations) and MAIN-B2 in
[01-main-services.md](../../reviews/code-review-2026-12-21/01-main-services.md). Both still exist in the code.

## Goal

A Git command that failed is never reported as done. Stage, unstage, reset and commit touch exactly the files the user
named. No command waits for an answer that nobody can give.

## Differences from the epic design

All measured with Git 2.55 and simple-git 4.0.2.

1. **The discard guard also checks untracked paths.** `git clean -f -- n` where `n` is now a folder deletes every
   untracked file in it, none of them named.
2. **Links and junctions need their own rules.** Git for Windows follows a junction. `checkout` of a file whose place
   holds a junction **empties the target folder**, also when the junction is inside a folder at that place. `checkout`
   below a junction writes outside the repository, `clean` below it deletes there.
3. **The guard also refuses unmerged paths and paths that are not in the index.** Then discard can run `reset`
   (intent-to-add only), `clean`, `checkout`. `checkout` goes last because it runs the post-checkout hook and returns
   the hook's exit code.
4. **Stage uses `add -u` where a folder stands at a path.** `git add -- ff` (deleted file `ff`, folder `ff/`) also
   stages every file in the folder. `add -u -- ff` stages the deletion only, and still updates a submodule.
5. **Conflicts are read after every pull, also a successful one.** A pull with autostash whose changes conflict on
   re-apply exits 0 and leaves unmerged files.
6. **`switchTo` a remote branch checks first and runs one command.** A fallback after `switch -c` is wrong: a failing
   post-checkout hook also gives exit 1 after the branch was created.
7. **`createBranch` refuses a name that starts with "-"** (`git branch -D <ref>` is a delete).

## Background

- `src/main/git-service.ts`: all operations on `workingCopyGit` (`src/main/git-binary.ts`). `mutation()` wraps stage,
  discard, commit, switch and createBranch. After this task the file keeps the reads only (US-2512 moves them).
- simple-git's default error rule needs a non-zero exit code **and** stderr. A quiet hook, "nothing to commit" and a
  merge conflict (text on stdout) resolve as success.
- simple-git wraps a foreign `Error` thrown by a plugin into a new `GitError` with the message `"Error: …"`; extra
  fields are lost. So the exit code is captured in a closure, not attached to the thrown object.
- `GIT_EDITOR` and `GIT_SEQUENCE_EDITOR` are rejected without `unsafe.allowUnsafeEditor`; `GIT_CONFIG_GLOBAL` without
  `unsafe.allowUnsafeConfigPaths`.
- `src/main/git/git-runner.ts` `execute()` gives the catalog runner abort, deadline and output cap.
  `git-push.ts` has `classifyPushRejection`; `git-output.ts` has `parseNulList`.
- Callers: `api/git.ts` → `GitChangesModel` (stage, unstage, reset, createBranch, commit), `GitBranchesModel` (fetch,
  push, pull), `GitTreeEditorModel` (switchTo, createBranchAt). No script API, agent member or board reaches them
  (`GitTreeEditorFacade` is read-only). Catalog and board Git use `runGit` / `catalogGit` and do not change.

## Implementation plan

### 1. `src/main/git-binary.ts`, `createGit()`

- [x] Use the runner-owned global config for working-copy Git too, so the push block of a test instance covers it.
- [x] Allow the editor variables for working-copy instances.

```ts
// before
const testGlobalConfig = catalog ? getTestGitConfigGlobal() : undefined;
// after
const testGlobalConfig = getTestGitConfigGlobal();
// ... with the other allowEnvironment / unsafe lines
if (!catalog) {
    allowEnvironment.push("GIT_EDITOR", "GIT_SEQUENCE_EDITOR");
    unsafe.allowUnsafeEditor = true;
}
if (testGlobalConfig) unsafe.allowUnsafeConfigPaths = true;
```

- [x] `workingCopyGit()`: call `git.env("GIT_TERMINAL_PROMPT", "0")` before returning (covers the remaining reads).
- [x] Fix the comment that names `git-service.ts`.

### 2. `src/main/git/git-runner.ts` (owner of: what a failure is, environment, deadline, path arguments)

- [x] `execute()` takes the instance factory instead of calling `catalogGit` itself. Shared: abort controller, deadline,
  error wrapping. The output handler (cap and error tail) is installed only for a finite cap:

```ts
async function execute<T>(open: (abort: AbortSignal) => Promise<SimpleGit>,
    limits: Pick<GitRunOptions, "deadlineMs" | "maxOutputBytes">, binary: boolean,
    invoke: (git: SimpleGit) => Promise<T>): Promise<T>
// inside: const git = await open(controller.signal);
//         if (limit !== Number.POSITIVE_INFINITY) git.outputHandler(/* as today */);
```

  `runGit`, `runGitInDirectory` and `runGitCatFileBinary` pass a factory with today's `catalogGit(...)` call
  (`indexFile`, `noLazyFetch`, `abort`, `input`). Their behavior does not change.
- [x] Add:

```ts
export const GIT_NETWORK_DEADLINE_MS = 30 * 60_000;

export class GitFailure extends Error {
    constructor(message: string, readonly exitCode: number | undefined) { super(message); }
}

export interface WorkingCopyOptions {
    /** false: a read (GIT_OPTIONAL_LOCKS=0). true: may change the repository (no editor). */
    mutating: boolean;
    /** fetch, pull, push only. */
    network?: boolean;
}

export async function runWorkingCopy(dir: string, args: string[], options: WorkingCopyOptions): Promise<string> {
    let result: { exitCode: number | null; stdOut: Buffer[]; stdErr: Buffer[] } | undefined;
    let signal: AbortSignal | undefined;
    try {
        return await execute(async (abort) => {
            signal = abort;
            const git = await workingCopyGit(dir, {
                abort,
                completion: { onClose: true, onExit: 2000 },
                errors: (error, taskResult) => {
                    result = taskResult;
                    return taskResult.exitCode === 0 ? error : Buffer.from("git failed");
                },
            });
            if (options.mutating) { git.env("GIT_EDITOR", ":"); git.env("GIT_SEQUENCE_EDITOR", ":"); }
            else git.env("GIT_OPTIONAL_LOCKS", "0");
            return git;
        }, { maxOutputBytes: Number.POSITIVE_INFINITY, ...(options.network ? { deadlineMs: GIT_NETWORK_DEADLINE_MS } : {}) },
        false, (git) => git.raw(args));
    } catch (error) {
        if (signal?.aborted) throw new GitFailure(/* deadline text */, undefined);
        const exitCode = typeof result?.exitCode === "number" ? result.exitCode : undefined;
        const output = result ? outputText(result.stdErr, result.stdOut) : "";
        throw new GitFailure(output || (result ? silentText(args, exitCode) : errMessage(error)), exitCode);
    }
}
```

  - `outputText`: stderr then stdout, UTF-8; in each line keep only the text after the last `\r` (a final `\r` is
    removed first); trim; keep the last 64 KiB.
  - `silentText`: `git <command> failed with exit code <n>.` (no code: `git <command> failed.`). `<command>` is the first
    argument after the global options (`-c x` counts two, other `-…` one).
  - Deadline text: `git <command> did not finish within 30 minutes and was stopped. A file .git/index.lock may be left behind.`
  - No output cap: a long history or a large `git show` must not start to fail. The V8 string limit stays the cap, as
    today (US-2512 reads through this function).
- [x] Add `acceptExit(code: number, run: Promise<string>): Promise<string | undefined>`: returns `undefined` for a
  `GitFailure` with that exit code, rethrows anything else. This is how a normal "no" is accepted.
- [x] Add the one path function (also used by US-2512 for `log --follow`):

```ts
/** `--literal-pathspecs <command> -- <paths>`. Throws for a list or a name that could mean something else. */
export function withPaths(command: string[], paths: string[]): string[]
```

| Name | Result |
|---|---|
| empty list | throws (`clean --` alone deletes every untracked file, `reset --` alone unstages all) |
| `""`, a `.` or `..` segment (split on `/` and `\`), absolute path, contains NUL | throws `Invalid repository path: "<name>"` |
| `[ab].txt`, `-dash.txt`, `a b.txt`, `'q.txt`, `#x`, non-ASCII | passed literally (measured: add, reset, checkout, clean touch only that file) |
| `sub/` (nested repository) | passed; the one trailing slash is allowed |

  Commands that take paths here: `add`, `add -u`, `reset -q`, `checkout`, `clean -f`, `diff`, `ls-files`.

### 3. `src/main/git/working-copy-discard-guard.ts` (new; owner of: what discard may destroy)

`checkDiscard(root, tracked, untracked): Promise<{ links: string[] }>`. It throws before anything changes and runs right
before the commands. Every file-system look uses `lstat`; a link is never followed into. Names are compared exactly (on a
case-insensitive file system a case difference can only cause a refusal, never a loss).

1. Read `runWorkingCopy(root, withPaths(["ls-files", "--stage", "-z"], tracked), { mutating: false })` with
   `parseNulList`; keep the records whose path equals a tracked path. None → `"<p>" is not in the index. Refresh and try
   again.` Stage not 0 → `"<p>" is unmerged. Resolve the conflict first.`
2. For each path of both lists, check each parent prefix. Missing → stop. A real folder → next. A file or a link: allowed
   only when that prefix is in `untracked` (it is removed first); else
   `"<prefix>" stands where a folder of "<p>" belongs and was not selected.`
3. `lstat(p)`:
   - missing or a regular file → ok;
   - a link whose target is a folder (`stat` says directory) → add to `links`;
   - any other link → ok;
   - a folder, tracked with mode `160000` → ok (submodule; checkout leaves it);
   - a folder, untracked, containing `.git` → ok (nested repository; clean leaves it);
   - another folder → walk it (`readdir` with `withFileTypes`, stop at the first refusal). A link to a folder →
     refuse. A file, or a link to a file, whose path is not in `untracked` → refuse:
     `"<p>" is a folder now and holds "<q>", which was not selected.` Empty folders are fine.
- Every refusal ends with ` Nothing was reset.`

| Case | Result |
|---|---|
| Deleted `ff`, folder `ff/` with `x`, ignored `z`; `ff` selected | refused (today: folder deleted) |
| Same, all shown files selected, no ignored file, no nested repo | `clean` removes them, `checkout` restores `ff` |
| Ignored file or nested repository inside the folder | refused |
| `dir/f` deleted, file `dir` in place: only `dir/f` / both selected | refused / works |
| Junction `dir` in place of the parent | refused (status never lists the junction itself) |
| Junction at `ff`; `ff` selected | the junction is removed, its target stays, `ff` is restored |
| Junction inside folder `ff/` | refused |
| Submodule folder | allowed; nothing happens (backlog) |

### 4. `src/main/git/working-copy-mutations.ts` (new)

- [x] Move `mutation()` here. Export `stage`, `unstage`, `discard`, `commit`, `switchTo`, `createBranch`, `fetch`, `push`,
  `pull`: same signatures and wire types as today, none throws.
- [x] Every command goes through `runWorkingCopy`; changes with `{ mutating: true }`, queries with `mutating: false`.
- [x] `discard(dir, trackedPaths, untrackedPaths)`:
  1. `checkDiscard`.
  2. `fs.unlink` each of `links` (removes the link only; measured with a junction).
  3. If there are untracked paths: `diff --name-only --diff-filter=A --no-renames -z` (with paths). It lists exactly the
     intent-to-add entries; a staged new file, also an empty one, is not listed. Then `reset -q` for those only.
  4. `clean -f` for untracked paths.
  5. `checkout` for tracked paths.

  So a new file added with `git add -N` arrives in `untrackedPaths`, leaves the index and is deleted. A tracked or staged
  file that arrives there by a stale list keeps its index entry, and `clean` never deletes a file that has one
  (measured: modified, staged new, staged empty). An intent-to-add entry whose path is in `HEAD` is reset and the file
  stays.
- [x] `stage`: split the paths. `stat(p)` is a directory and `p` has no trailing slash → `add -u`; all others → `add`.
  Run each group only when it is not empty.
- [x] `switchTo`, remote: `rev-parse --verify -q refs/heads/<short>` with `acceptExit(1, …)`; then `switch <short>` or
  `switch -c <short> --track <ref>`.
- [x] `push`: remotes from `git remote` (exit 0, maybe empty); branch from `symbolic-ref -q HEAD` with `acceptExit(1, …)`,
  `refs/heads/` stripped; upstream from `for-each-ref --format=%(upstream) refs/heads/<branch>` (exit 0, empty when
  none). Add `-u` only when it is empty. `rejected` is `classifyPushRejection(message) === "moved"`.
- [x] `pull`: run the pull, keep its error if any; then `diff --name-only --diff-filter=U -z` + `parseNulList`. Any entry →
  `{ ok: false, hadConflicts: true, conflicts, error }` (`error`: the pull's message, or its stdout). A failure of this
  second read keeps the pull's own result.
- [x] `commit`: args `["-c", "user.name=…", "-c", "user.email=…", "commit", "-m", message]` (`-c` only when a field is set,
  as today). Messages starting with "-" pass (measured).

| Action | Today → new command | Accepted exit | Result and what the user sees |
|---|---|---|---|
| Stage | `add` → `add -u` / `add` (paths) | 0 | lists reload; else "Failed to stage: …" |
| Unstage | `reset`, then `rm --cached` on any error → `reset -q` (paths); works before the first commit; fallback removed | 0 | "Failed to unstage: …" |
| Reset | `checkout`, `clean` → guard, `reset -q`, `clean -f`, `checkout` (paths) | 0 | "Failed to reset: …", or the refusal |
| Commit, quiet hook | `commit` | 0 | exit 1, no output: "git commit failed with exit code 1."; no push |
| Commit, nothing staged | `commit` | 0 | exit 1: Git's "nothing to commit…" as a failure; no push |
| Commit, no identity | `commit` | 0 | exit 128: "Author identity unknown …" |
| Switch / create | `switch`, `branch` | 0 | "Failed to switch / create branch: …" |
| Switch, post-checkout hook fails | `switch` | 0 | exit is the hook's: failure with "Switched to branch …" and the hook output; the branch did change and the lists show it. A retried commit works through US-2513 (branch name compared at that moment) |
| Fetch | `fetch --prune <r>` / `--all --prune` | 0 | no remotes: exit 0, success |
| Pull, no upstream | `pull [--rebase] [--ff-only]` | 0 | exit 1: "There is no tracking information…" |
| Pull, conflict (merge or rebase, also modify/delete, non-ASCII) | same | 0 | conflicts toast with raw names |
| Pull, autostash conflict | same | exit 0 | conflicts toast |
| Pull, `pull.rebase=interactive` | same | 0 | `:` accepts the default list; the rebase completes |
| Push, moved | `push [-u] origin <b>` | 0 | `rejected`: "push rejected" message |
| Push, protected branch | same | 0 | `[remote rejected]`: "Failed to push: …" with the remote's text |
| Push, detached HEAD | `push` | 0 | exit 128: "You are not currently on a branch." |
| Any, `index.lock` present | — | 0 | Git's "Unable to create '…index.lock'" text |

### 5. Wiring and renderer

- [x] `src/main/git-service.ts`: delete the moved functions, `mutation()`, and the unused imports (`SimpleGit` type,
  `errMessage`, mutation types). The reads stay unchanged.
- [x] `src/ipc/main/git-handlers.ts`: the nine handlers call `working-copy-mutations`.
- [x] `src/renderer/api/git.ts`: a change that did not run is not `ok: true`. Add
  `const NOT_RUN = { ok: false, error: "Git is disabled or no repository is open." }`, use it for stage, unstage,
  discard, commit, switchTo, createBranch, fetch, push, pull when Git is off or there is no root (replaces
  `PUSH_FAIL` / `PULL_FAIL`). `commit` with an empty message returns `{ ok: false, error: "Empty commit message" }`.
  An empty path list stays `ok: true` (nothing was asked).
- [x] `src/ipc/git-ipc.ts`: remove `GitPushOptions.setUpstream`.
- [x] `src/renderer/components/git-tree/GitBranchesModel.ts`, `push()`: remove the `setUpstream` hint; call
  `git.push(this.repoRoot)`. Fix the doc comments here and in `api/git.ts`. (US-2513 rewrites this model; keep this.)
- [x] `doc/architecture/key-files.md`: rows for the two new files.
- [x] `assets/guides/editors/git-tree.md`, "Errors and limits": no sentence becomes wrong. Add: "Reset refuses when it would
  delete a file you did not select. A Git command that fails, also because of a hook, is reported as failed."

No catalog message changes, so no translations. Errors from main stay plain English. Every `r.error ?? "unknown error"`
caller gets a non-empty text: `??` does not catch `""`, and `runWorkingCopy` never produces it.

## Tests

New `integration-test/tests/tools/git/git-changes.test.mjs`, `requires: ["git"]`. Repositories with local config
(`user.name`, `user.email`, `commit.gpgsign=false`, `core.autocrlf=false`, `core.hooksPath=.git/hooks`), remotes are local
bare folders. Each test opens the repository (as `git-tree.test.mjs` does), shows the Changes panel, acts through the rows
(`text="<name>"`, right-click, `menus[0].click ["reset-files" | "stage-files"]`, confirm "Reset"), the Commit button and
the toolbar Pull, then checks the disk and the repository with plain Git. Put `buildRepository`-style helpers in the file.

| # | Setup and steps | Assertion | Failure on today's code |
|---|---|---|---|
| 1 | Untracked `a.txt`, `b.txt`, `[ab].txt`: Reset `[ab].txt`. Then three tracked, modified: Stage `[ab].txt` | only that file deleted / staged | `a.txt`, `b.txt` deleted / staged |
| 2 | Deleted `ff`; `ff/x`, ignored `ff/s.log`. Reset `ff` alone; then Stage `ff` alone | refusal toast, all files there; only the deletion staged | folder deleted |
| 3 | Deleted `ff`, junction `ff` → outside folder with a file (`fs.symlinkSync(…, "junction")`): Reset `ff`. Deleted `dir/f`, junction `dir`: Reset `dir/f` | outside files unchanged; `ff` restored; refusal | outside folder emptied / overwritten (Windows) |
| 4 | One unpushed commit, one staged file, pre-commit `exit 1` without output: Commit & Push | failure toast, dialog open, bare head unchanged | earlier commit is pushed |
| 5 | Another clone pushes a change to `é ї.txt`; local commit; `pull.rebase=false`; `git fetch` in setup; toolbar Pull. Then `rebase.autoStash=true` with a dirty file that conflicts: Pull | each time the conflicts toast with the name | success toast |
| 6 | `pull.rebase=interactive`, `sequence.editor` = a command that sleeps 45 s and exits 1; diverged without conflict: Pull | both commits in the log within 20 s | waits for the editor, then fails |

Not reachable from the UI: the intent-to-add and stale-list rules of `discard` (measured; US-2512's test covers the `git
add -N` reset), the "Git is off" results (the panel is hidden), the 30-minute deadline.

Existing tests do not change. Verify while writing: how the Changes panel is shown and how rows are multi-selected.

**Results (2026-12-23):** on the unfixed code all 6 tests failed for the reason in the table (test 6 was still "rebase in progress" after 20 s).
With the change all 6 pass.

## Concerns (resolved)

- **Deadline on Windows:** only `git.exe` is killed. Hooks, `ssh` and the remote helper can keep running, and `index.lock`
  can stay (measured). The result returns 2 s after the exit. Accepted as a last resort; the message says it.
- **`--literal-pathspecs` is inherited by hooks** (`GIT_LITERAL_PATHSPECS=1` in post-checkout after `checkout -- paths`).
  Accepted: a hook that only reads its arguments is not affected.
- **SSH passphrase:** `GIT_TERMINAL_PROMPT=0` does not stop `ssh` itself. Windows of credential helpers still work; the
  deadline covers a hang.
- **A file changes between guard and command:** accepted, the window is a few milliseconds.
- **Partial result:** with very many paths the first command that receives a list fails (`ENAMETOOLONG`), before any write
  in discard. A failing `add` after `add -u` leaves the deletions staged; the reload shows it.
- **Staging an untracked file `dir` that replaced a folder** also stages the deletions below `dir/`: the index cannot
  hold both.
- **Test instance:** working-copy Git now ignores the user's global config there; test repositories set local config.

## Acceptance criteria

- Quiet hook, nothing staged and every pull conflict are reported as failures; "Commit & Push" then does not push.
- Stage, unstage and reset change only the selected names, also `[ab].txt`.
- Reset never deletes or writes a file the user did not select, also through a junction.
- A pull with `pull.rebase=interactive` ends.
- Every failed result has a non-empty text. Catalog and board Git behave as before.
- `npm run typecheck` and `npm run lint` pass. New tests are run once before the fix and once after.

## Files that need no change

`src/main/git/git-push.ts`, `git-output.ts`, `git-temp-index.ts`; all callers of `runGit` / `catalogGit`;
`src/ipc/contracts/git.ts` (timeout exemptions already cover these); `GitChangesModel.ts`, `GitTreeModel.ts`,
`GitTreeEditorModel.ts`, `GitChangesView.ts`; `GitTreeEditorFacade.ts`; `test-mode/git-config.ts`;
`integration-test/run.mjs`; `src/shared/i18n/`, `assets/languages/`.

## Files Changed

| File | Change |
|---|---|
| `src/main/git-binary.ts` | editor variables, test config, no terminal prompt |
| `src/main/git/git-runner.ts` | `runWorkingCopy`, `GitFailure`, `acceptExit`, `withPaths`, shared `execute` |
| `src/main/git/working-copy-discard-guard.ts` | new |
| `src/main/git/working-copy-mutations.ts` | new |
| `src/main/git-service.ts` | mutations removed |
| `src/ipc/main/git-handlers.ts` | imports and calls |
| `src/ipc/git-ipc.ts` | `setUpstream` removed |
| `src/renderer/api/git.ts` | "did not run" results |
| `src/renderer/components/git-tree/GitBranchesModel.ts` | no `setUpstream` |
| `integration-test/tests/tools/git/git-changes.test.mjs` | new |
| `assets/guides/editors/git-tree.md`, `doc/architecture/key-files.md` | text |
