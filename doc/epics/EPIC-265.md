# EPIC-265: Working-copy Git

## Status

**Status:** Completed
**Created:** 2026-12-23
**Completed:** 2026-12-23

## Overview

Roadmap item 2.6 of the [2026-12-21 code review](../reviews/code-review-2026-12-21.md). The Git Tree reports some failed Git commands as
done, loses the old path of a renamed file, and reads non-ASCII names wrongly. Working-copy Git gets one runner that decides what a failure is
and NUL-based readers (MAIN-2), and the three renderer models get one base (EDT-4). Findings:
[01-main-services.md](../reviews/code-review-2026-12-21/01-main-services.md) MAIN-B2, B3, B4;
[09-editors-tools.md](../reviews/code-review-2026-12-21/09-editors-tools.md) EDT-B11, B12.

## Goals

- A Git command that failed is never reported as done, and a normal state (no upstream, no commits, detached HEAD) is never an error.
- Stage, unstage, reset and commit touch exactly the files the user named.
- "Git could not read this" and "there is nothing" look different. The last good lists stay.
- No command waits for an answer that nobody can give.
- A saved file does not throw away loaded history.

## Linked Tasks

| Task | Title | Findings | Status |
|------|-------|----------|--------|
| [US-2511](../tasks/US-2511-working-copy-git-runner/README.md) | One runner for working-copy Git, and changes that hit only the named files | MAIN-2 (runner, mutations), MAIN-B2 | Done |
| [US-2512](../tasks/US-2512-working-copy-git-reads/README.md) | Status, history and commit files from NUL lists | MAIN-2 (readers), MAIN-B3, B4 | Done |
| [US-2513](../tasks/US-2513-git-repo-model/README.md) | One base for the three Git models | EDT-4, EDT-B11, B12 | Done |

Order: 2511, 2512, 2513, one after the other (they share `git-ipc.ts` and `api/git.ts`). Tests are written and run on the unfixed code first.

## Reproduced (plain Git 2.55 and simple-git 4.0.2, throwaway repositories, 2026-12-23)

- MAIN-B2: a quiet pre-commit hook, nothing staged, and a pull conflict all resolve as success.
- MAIN-B3 and B4: confirmed by reading the source and with the same commands: octal names, no files for a merge, a rename as delete plus add.
- EDT-B11 and B12: confirmed by reading. Their tests are the proof.
- **Found while reproducing, same owners, in scope because they destroy files:**
  - Paths are passed as patterns. Reset of an untracked `[ab].txt` also **deletes** `a.txt` and `b.txt`; reset of a tracked one overwrites
    them; stage adds them; the file history of `[ab].txt` lists commits of `a.txt`. Names such as `[id].tsx` are common.
  - Reset of a deleted file `ff` when `ff/` is a folder now: Git deletes the folder with untracked and ignored files, even a nested repository.
  - `git pull` with `pull.rebase=interactive` in the user's configuration opens an editor that nobody sees and never ends.
- **The review's fix for MAIN-B3 is not enough.** With `f.from` on both lists, reset of a file that is renamed (staged) and edited (unstaged)
  fails: Git does not know the old path in the index any more. The old path belongs to the staged side only.

## Design (binding for the task plans)

### US-2511: runner and mutations

- `git-runner.ts` gets `runWorkingCopy(dir, args, options)` beside the catalog functions, over the same `execute`. It selects the binary with
  `workingCopyGit` and is the only caller of it. Catalog and board Git keep their behavior, also their exit-code rule.
- **Exit code:** anything but 0 is a failure (also "no exit code"). The error carries the exit code and the output. An answer that is
  a normal "no" (`rev-parse --verify -q`, an unset `config` key) is accepted by the caller by its code, never by a blanket `catch`.
  The message is stderr plus stdout without overwritten progress text; when Git said nothing it names the command and the code.
- **Environment, in one place:** no terminal prompt, for all commands; `GIT_OPTIONAL_LOCKS=0` for reads; `GIT_EDITOR` and
  `GIT_SEQUENCE_EDITOR` are `:` for changes (Git runs no editor then). Windows of a credential helper still work.
- **Deadline** only for fetch, pull and push: 30 minutes, as a last resort. A shorter one would end large transfers and slow pre-push hooks. Other
  commands get none, because commit hooks may run tests.
- After the process exits, the output is read to its end (`completion.onExit` 2000 ms instead of 50 ms).
- **Paths** go through one function that adds `--literal-pathspecs` and `--`. No caller builds a path list by itself.
- `src/main/git/working-copy-mutations.ts` takes stage, unstage, discard, commit, switch, create branch, fetch, push, pull. They return
  the same wire types and never throw.
  - `unstage`: the `rm --cached` fallback goes. `reset` works without commits since Git 1.8.2, and a fallback after *any* failure can stage deletions.
  - `discard`: refuses a path when a folder stands at its place that holds a file the user did not name, or when a file the user did not
    name stands at the place of one of its parent folders. A submodule folder is not such a case. Nothing is reset when one path is refused.
    Links and junctions are never followed. Owner: `working-copy-discard-guard.ts`.
  - `pull`: conflicts are read from the index (`diff --name-only --diff-filter=U -z`) after every pull, not from the text.
  - `push`: `classifyPushRejection` decides; `moved` is `rejected`. The renderer no longer passes `setUpstream`: the service checks the upstream itself.
  - `switchTo` a remote branch: the fallback to the local branch runs only when that branch exists, otherwise the first error is shown.
- `api/git.ts`: a change that did not run (Git switched off, empty message) is not `ok: true`.
- A test instance uses the runner's own global Git configuration for working-copy Git too, so the push block covers it.

### US-2512: reads

- `working-copy-status.ts` (status, refs, ahead/behind, remote URL, identity, repository detection) and `working-copy-log.ts` (log, show, commit
  message, commit files). `git-service.ts` is deleted; the handlers import the modules.
- **Status:** `status --porcelain=v2 --branch -z --untracked-files=all`, own parser on `parseNulList`. A list without its final NUL is an error.
  - `oldPath` only on the staged side. A rename seen only in the working tree (`.R`, after `git add -N`) becomes `D` old and `A` new.
  - Every unmerged entry is `U` on both sides, whatever its two letters. Today `AA` shows as added, and "added" means "delete on reset" below.
  - The branch name is known before the first commit too. Detached: undefined.
- **Which paths a change touches** is one function beside the models: unstage of a rename names both paths; a copy (`C`) names only the new
  one. An unstaged `A` (from `git add -N`) counts as a new file: reset deletes it, and the question says so. Today it is emptied.
- **Commit files:** against the first parent, `diff-tree -r -z -M --name-status <hash>^1 <hash>`, or `--root` for a commit without a parent.
- **Reads say when they failed.** The results of status, refs, log and commit files get an optional `error`. Normal states give none: a folder that
  is no repository (detection), no commits, detached, no remote, no upstream. `show` stays "" when the file is not in that revision.
- **Log and refs:** the result of a whole-repository log carries `refsKey`, a hash of all refs and HEADs taken before the log. A caller that passes its known key gets
  `unchanged` instead of the commits when nothing moved. This is not derived from watched paths: `DirectoryWatcher` reports only the last path
  of a batch, and a worktree keeps its refs outside the watched folder.

### US-2513: models

- `GitRepoModel<S>` (abstract, `components/git-tree/`) owns the root, `configure`, `stale`, the settings gate, the probe, `LatestRequest`, the error
  state and `mutate(run, failureKey)`. Subclasses give `load(root)` and what "empty" is.
- **A failed read keeps the last lists of the same repository** and sets `error`. Each surface (Changes, Branches and Tags, history, Diff tab,
  Revisions) shows one line with it; it goes with the next good read. No toasts from the watcher.
- **History:** the model remembers how much was asked for (a count or "all"). Reload, load more and load all are one request for that much, so
  overlapping answers cannot mix. The watcher's refresh passes the known `refsKey`; every other refresh loads in full.
- An `unchanged` answer writes nothing: same array, so selection, scroll position and columns stay. The columns stay as US-2468 restored them.
- **Commit (EDT-B12):** `GitChangesModel.commit` gets the branch name from the dialog and compares it with the current branch at that moment; empty
  means a detached HEAD. After a branch was created its name is the current one, also when the commit then fails. When somebody switched the
  branch while the dialog was open, nothing is committed and the user is told.

## Changes to the design during planning

- **US-2511:** Git for Windows follows junctions: reset of a file whose place holds a junction **empties the folder it points to**, also outside the
  repository. The guard covers this. `git clean` on a path that is a folder by now deletes every untracked file in it, so untracked paths are
  checked too. Stage of a deleted file whose place is a folder now stages only the deletion. A pull whose autostash conflicts exits 0 and
  is a conflict too.
- **US-2512:** a detached HEAD has no branch name any more (it was the text "HEAD"), so the commit dialog accepts an empty branch there. The history
  key also covers the HEADs of other worktrees and the border of a shallow clone. The list of remote branches no longer shows `origin/HEAD` as a
  branch named `origin`.
- **US-2513:** a reload from the watcher waits for a running read instead of overtaking it. Otherwise a build that writes all the time could
  keep a slow repository from ever showing an answer.

## Decisions

- D8: Opus and Sonnet agents. No other decision of the review touches this epic.
- "Nothing to commit" is shown as a failure of the Commit action: the user pressed it, and "Commit & Push" must not push. It is
  no error anywhere else.
- Catalog and board Git keep the old exit-code rule (out of scope; the review only says "consider").
- MAIN-2 moves `git-service.ts` into `src/main/git/`. This is part of the refactoring, not of the folder moves of Phase 4.

## Left out (backlog)

- Push goes to `origin` even when the branch follows another remote. Some users want exactly that, so it is a decision.
- Stage or reset of very many files fails with `ENAMETOOLONG` (1,500 files on Windows). The failure is shown and nothing is changed.
- Reset of a submodule or of a nested repository does nothing and says nothing.

## Notes

### 2026-12-23

- Epic created. The code of all findings was read at commit `f6a1dcdec`; all are present.
- Tests: the user's rule for this review run (2026-12-22) replaces "agents never run the UI suite": an agent runs only the tests that a task
  created or rewrote, once before and once after the fix, never an area. Every remote in a test is a local folder.
- All plans and the whole code diff were reviewed against the source. On the old code all 16 new tests failed for the expected reason; with the change
  all 16 pass. On the production build 15 of them passed in one run; the last one failed in its setup before it reached the app's Git
  code (a dropped test connection, fixed in the test helper) and then passed on the dev build only.
- The real main modules also ran against throwaway repositories: 50 cases for changes, 85 for reads. Old and new catalog functions gave the same
  results.
- Live in the dev app: columns unchanged, 400 loaded commits stay after a saved file, the error line comes and goes in history, Changes and Revisions.
- `/review` removed two leftovers and dropped a late ahead/behind answer after a change of the repository.

## Behavior changes for the user

- A Git command that fails without a message (a hook, nothing to commit) and a pull with conflicts are shown as failures. "Commit & Push" then does
  not push.
- Reset, Stage and Unstage touch only the selected names. Reset refuses, and changes nothing, when it would destroy a file that was not selected.
- Unstage of a renamed file takes back both halves. A rename that exists only in the working tree shows as two rows. Conflicts show as `!` (a new file keeps the green `U`).
- Reset of a file added with `git add -N` deletes it, and the question says so. Before, it emptied the file.
- Commit works on a detached HEAD without a branch name. When the branch was switched while the dialog was open, nothing is committed.
- When Git cannot read the repository, a red line shows its message and the last lists stay.
- Fetch, pull and push end after 30 minutes.

## Known limits

- When a file and a folder swapped places (`ff` and `ff/x`), unstage of one also takes the other out of the index, because the index cannot hold
  both. Files on the disk do not change.
- At the deadline only `git` itself is stopped. Hooks and `ssh` can go on, and `.git/index.lock` can stay.
- After a failed "Load more" or "Load all" the next good read brings the larger amount.
- Not tested: Git 2.23 (the oldest supported version), symbolic links on Linux, the deadline, a computer without any Git.
