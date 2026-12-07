# EPIC-229: Publish and release boards from Persephone

## Status

**Status:** Completed (2026-12-07)
**Created:** 2026-12-07

## Overview

A user (or an agent) who built a board can publish it to a git board catalog from Persephone, push later changes and
release versions, without moving the folder and without a git install. The board's own folder is mapped with its own
index, a commit is built with plumbing commands that replace only the board's path on the branch tip, and the folder
becomes a git board in place: trust, grants, storage and the `board://` origin stay as they are. This is epic 5 of the
[git board catalogs roadmap](../reviews/git-board-catalogs-roadmap.md) (section 6, with sections 3 and 5a). Origin:
[US-2288](../tasks/US-2288-built-in-git-board-catalogs/README.md). Builds on [EPIC-225](EPIC-225.md) (`catalogGit()`),
[EPIC-226](EPIC-226.md) (`boardCatalogService`, catalog rules), [EPIC-227](EPIC-227.md) (`BoardCheckoutService`, the
per-root index and pin ref, registry git fields, Board Info's source section) and [EPIC-228](EPIC-228.md) (the
`persephone-boards` workflow releases any `<id>-v<semver>` tag pushed without a GitHub release).

## Goals

- **Publish** a local board to a registered catalog source: propose `boards/<id>`, check the id and path are free,
  review the folder's files with an exclude list, build one commit that adds the folder and its `catalog.json` entry,
  push it. The folder becomes a git board in place.
- **Push** a git board's local changes to its branch, and **Release** a version: bump `board-manifest.json`, commit,
  push the commit and the tag `<id>-v<version>` in one `git push --atomic`.
- **Rebuild and retry:** a push rejected because the branch moved is rebuilt on the new tip and retried once; if the
  new tip changed the board's path too, stop and show both sides.
- **Protected branches:** push a branch and open a pull request through the GitHub REST API; after the merge, Release
  tags the merged commit.
- All of it on Board Info, with UIKit dialogs, i18n text and a script facade for agents.

## Decisions

Made by the agent running this epic (the user delegates such decisions); the roadmap links here.

1. **Board Info is the entry point.** It is the board's own page and already holds the git source section (status,
   versions, local changes). **Publish** shows for a local board (no `installedBoards.json` entry); **Push** and
   **Release** show for a git board. A zip install is not offered Publish: it already belongs to a catalog. The same
   three actions are methods on the Board Info script facade, because boards are mostly agent-authored and the agent
   that built a board is the one most likely to publish it.
2. **Publish targets the source's own branch.** Another branch is used only as a pull-request branch. Reason: the
   catalog result and the checkout engine know a board through `catalog.json` on the source's branch; a board that
   lives only on another branch could not be installed, updated or switched. A team that works on another branch
   registers it as its own source (epic 4). **Push and Release** target the board's current branch when it is on one
   (EPIC-227 branch switch), otherwise the source's branch.
3. **Owners.** Shared rules in `src/shared/board/board-publish.ts` (exclude list, path proposal and checks,
   `catalog.json` entry edit, manifest version bump, push-rejection classification, pull-request branch name). Main:
   a new `BoardPublishService` in `src/main/board-catalog/board-publish.ts` (commit build, push, retry, tag) and
   `src/main/board-catalog/host-pull-request.ts` (credential lookup and the GitHub call). The bounded git runner that
   `BoardCheckoutService` keeps private moves to a shared helper both services use, so `board-checkout.ts` shrinks. The
   renderer's registry write lives in a new `src/renderer/api/boards/board-git-publish.ts`; Board Info gets its own
   model and view files (`BoardInfoEditorModel.ts` and `BoardInfoEditorView.ts` must not grow). Typed RPCs through the
   existing board handlers; no new protocol code.
4. **The rebuild rule.** A commit replaces only `<path>` (and, for Publish, the `catalog.json` entry) on the branch
   tip. The base is the commit the board is on (its pin ref). If the tip's tree at `<path>` differs from the base's,
   someone else changed this board. When none of their files is one changed here, Persephone brings their changes into
   the folder first (two-tree `read-tree -u -m <base> <tip>`, which keeps local edits and refuses on any overlap),
   moves the pin to the tip and builds on it. Otherwise it stops with a `conflict` result listing the files changed on
   the catalog since the base and the files changed here, and changes nothing. Reason, found in testing: the
   `persephone-boards` workflow rewrites `boards/<id>/versions-manifest.json` after every release, so a "any remote
   change is a conflict" rule would stop every Push that follows a release. Publish's conflict is "the path or id is
   now taken".
5. **Rejected pushes are classified by git's own output.** `[rejected] (fetch first | non-fast-forward)` means the
   branch moved: fetch, rebuild, retry once, then a coded error that asks the user to try again. `[remote rejected]`
   means the server refused the update (a protected branch, a ruleset, a hook): a coded error that offers the pull
   request path. No host-specific message parsing.
6. **Release.** The user enters the version (the next patch version is suggested); it must be valid semver, above the
   board's current manifest version, and not an existing release tag. Persephone writes it into the folder's
   `board-manifest.json` by replacing only the version string (formatting kept), commits, and pushes the branch and an
   annotated tag in one `git push --atomic` (EPIC-228). The tag message is the user's release notes, or
   `<id> <version>`.
   **Tag only:** when the branch tip already holds exactly the folder's tree at that version (a merged pull request),
   Release pushes only the tag on the tip. A rejected tag whose remote tag already points at the same commit is a
   success; at another commit it is an error.
7. **Pull requests: GitHub only in this epic.** Publish, Push and Release all offer it (a team catalog's protected
   branch would otherwise block Publish entirely; after the merge, Publish again links the identical content). For an `https://github.com/<owner>/<repo>` source, Persephone pushes
   `persephone/<id>-<short hash>` and calls `POST /repos/{owner}/{repo}/pulls`. The token comes from
   `git credential fill` run through the bundled git (Git Credential Manager on Windows), held in memory for that one
   request, never logged, stored or sent to the renderer. Reason: it is the credential the push itself just used, so
   there is no second sign-in and Persephone stores no secret. Any other host, or a failed token lookup: the branch is
   still pushed and Board Info shows its name so the user opens the pull request on the host. Azure DevOps pull
   requests are part of the roadmap's Azure DevOps test task.
8. **Files.** The review lists the folder's files minus what the board's own `.gitignore` excludes (git's
   `--exclude-standard`). Files matching the default exclude list are listed unchecked: `node_modules/`, `.env*`,
   `*.log`, `data/`, `*.db`, `*.sqlite`, `*.sqlite3`, `*.db-journal`, `*.db-wal`, `*.db-shm`, `.git`. Excluded
   directories show as one row and are never walked. After publish an excluded file is an untracked file of the git
   board, as EPIC-227 already shows; Push reviews untracked files the same way (tracked changes always go in).
9. **Commit identity** comes from the user's git config. When none is set, the dialog asks for a name and email and
   Persephone writes them with `git config --global` through the bundled git, as any git client does. Reason: with the
   bundled git there may be no `git` on PATH for the user to run that command.
10. **Same id, another root:** the install registry holds one entry per id, so Publish is refused when another root
    already has an entry with the board's id. Epic 4 owns the same-id rule across sources.
11. **After a push the source is refreshed** (so the catalog result lists the board), then the board's index and pin
    ref are written and the registry entry gets `source`, `branch` (or `tag` after a release), `commit`, `treeHash`
    and `version`. Push network calls get a longer deadline than fetches, because a first push can open the Git
    Credential Manager sign-in window.
12. **The catalog path is always `boards/<id>`.** Publish proposes it and the validator refuses anything else, so the
    review has no path field to get wrong. Existing catalogs that use other folders (`apps/bar` in the test repo) are
    read as before; only new publishes are fixed to `boards/`.
13. **Commits are built without the other boards' files.** In the blob-less source clone, `read-tree --prefix` and a
    checking `write-tree` need every blob in the index. The builder adds the folder's entries with
    `update-index --index-info` under the prefix and writes the tree with `--missing-ok`; the push needs no lazy fetch
    because the remote has every other object (verified: no blob was downloaded).

## Linked Tasks

| Task | Title | Status |
|------|-------|--------|
| [US-2300](../tasks/US-2300-board-publish-engine/README.md) | Publish engine: commit build, push and rebuild (main and shared) | Done |
| [US-2301](../tasks/US-2301-board-push-release/README.md) | Push, Release and pull requests (main) | Done |
| [US-2302](../tasks/US-2302-board-info-publish-ui/README.md) | Board Info: Publish, Push and Release | Done |

## Not in this epic

- Adding sources in Settings, so in production the source list holds what is registered (epic 4).
- Azure DevOps pull requests and write tests; Linux checks (the roadmap's testing tasks).
- Deleting a board from a catalog, deleting a release.

## Notes

### 2026-12-07
- Epic created. Test catalog: the private test repo `andriy-viyatyk/persephone-catalog-test` (branches `main`,
  `feature-x`, `pb-mirror`, `publish-test`), registered as a test source in the dev profile for the checks and removed
  afterwards. Nothing is pushed to `persephone-boards`.
- US-2300 (main + shared): `BoardPublishService` (`src/main/board-catalog/board-publish.ts`), shared rules in
  `src/shared/board/board-publish.ts`, the bounded git runner moved out of `board-checkout.ts` into
  `catalog-git-runner.ts` and the root key into `board-index-location.ts` (`board-checkout.ts` 482 -> 433 lines), a
  lock-aware `refreshWhileSourceLocked`, typed RPCs, renderer `board-git-publish.ts`. Live on test branches `epic229`
  and `epic229-nocat`: review list, publish with a competing commit between fetch and push (rebuilt and pushed),
  identical re-link, conflict, first `catalog.json`, `[remote rejected]` via a locked ref on a local mirror. Four
  plumbing defects fixed in verification (task doc "Verification"). `boardPublishService` added to the main-process
  script scope for agents and checks.
- US-2301 (main): `BoardReleaseService` (`board-release.ts`: Push, Release, rebase, atomic tag push),
  `host-pull-request.ts` (GitHub pull requests with the `git credential fill` token), review/omission/branch-ref
  helpers split out of `board-publish.ts` and `board-checkout.ts` (now 416 lines). Results are a union
  (`done | conflict | refused | pull-request`) because the wire error carries only `code` and `message`. Live: push,
  same-file conflict, re-link after the folder matched the tip, release with notes, same-commit tag success, a real
  pull request then a tag-only release on the merge commit, and the end-to-end chain on `publish-test` with the
  EPIC-228 workflow (publish, the workflow's own 0.1.0 release and manifest commit, Release 0.2.0 rebased over it,
  atomic push, the tag run released the annotated tag with its ZIP). Verification added the rebase (Decision 4) and
  fixed four more defects (task doc).
- US-2302 (Board Info): `BoardInfoSourceController.ts` (root-scoped source models and one operation guard shared with
  switch/discard), `BoardPublishModel.ts`, `BoardPublishDialog.ts` + view + CSS, `BoardInfoSourceAreaView.ts`;
  `BoardInfoEditorModel.ts` stays at 786 lines, `BoardInfoEditorView.ts` 693 -> 685. Facade: `listPublishFiles`,
  `publish`, `listPushFiles`, `push`, `release`. Publish also takes the pull-request option (Decision 7). Live: Publish
  dialog on a local board, facade publish (Board Info turned into the git section in place, trust kept), facade
  release. Defect found: opening Board Info of a local board hung the renderer (registry `load()` notified the
  controller's own subscription, which loaded again); fixed. A board scaffolded by `createBoard` has no manifest
  `version`; Publish now says to add one.
- Seen, not caused here: a Board Info page restored after a window restart comes back as an "Empty" tab (the source of
  the "Empty" tabs EPIC-227 left behind). Recorded for a follow-up.
- Completion: `/review` (Codex) had no findings; `/document` updated `overview.md`, `scripting.md`, `editors.md`,
  `key-files.md`; `/userdoc` updated the boards guides, the agent published-boards guide and the facade guide;
  What's New entry added by Claude. 37 new English messages translated into all 17 packs (`i18n:check` 1912/1912
  everywhere), `guides:check` passed (142 pages).
- Test state left behind: the test repo's `publish-test` branch keeps the `relcheck` board folder and its entries
  (its two releases and tags were deleted); merged pull request #1 stays in the repo history. Branches `epic229` and
  `epic229-nocat` and their tags were deleted; the dev profile's test sources were removed.
