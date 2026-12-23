# EPIC-235: Main Git plumbing

## Status

**Status:** Completed
**Created:** 2026-12-10
**Completed:** 2026-12-10

## Overview

Roadmap item **1.2** of the [2026-12 refactoring review](../reviews/archive/refactoring-review-2026-12.md) (§3.4). Each
main-process catalog service (`catalog-repository.ts`, `board-checkout.ts`, `board-publish.ts`, `board-release.ts`,
`board-publish-review.ts`, `host-pull-request.ts`) grew its own copy of the Git plumbing: three bounded runners, five
object-id regexes with two different rules, four NUL and tree-entry parsers, ten source-key regexes, three private
board-index builders and three push-and-retry loops. The copies already disagree (`{40,64}` against `40|64` object ids;
`catalog-repository.ts` has no output cap and no `gitOutput` error tail; only one index builder keeps a backup).

This epic extracts the shared part once (guardrail 9, "extract on the second copy") and makes every catalog service
use it. It is a refactor: wire results, coded errors, persisted files and on-disk layout do not change.

Findings: CAT-3, CAT-4, CAT-5, CAT-11, and the Git version compare from CAT-12 (area report
[01](../reviews/archive/refactoring-2026-12/01-board-catalogs.md)). The other CAT findings (CAT-1, CAT-2, CAT-6..CAT-10 and the
rest of CAT-12) belong to roadmap epic 2.1 (catalog source owner) and are out of scope here.

## Goals

- One Git plumbing module, `src/main/git/`, owns how catalog code runs Git (bounded runner with output cap, deadline,
  input and error tail), parses its output (NUL lists, tree entries, batch-check rows), names temporary index files,
  and pushes with rejection classification and one retry. After this epic no file under `src/main/board-catalog/`
  imports `catalogGit` or spells an object-id regex, a NUL splitter or a tree-entry parser.
- One object-id rule (`40` or `64` hex characters) for main, renderer and shared code, and one catalog source-key
  rule, next to `catalogSourceIdentity`.
- One owner of the private board index (`board-index-store.ts`): build in a temp index, mark ZIP omissions, refresh,
  rename into place with backup and restore, move the pin. Install/adopt, recorded-index repair, publish link and
  release link all call it.
- Publish, Push and Release each become a short sequence over a shared tree builder (`board-tree-builder.ts`) and a
  shared remote-update step (`board-remote-update.ts`: push with retry, then refresh and link).
  `BoardPublishService` stops exposing builder methods that exist only for Release.
- Release manifests are validated by one shared function, used by both checkout and refresh; each blob is parsed
  once.
- `git-binary.ts` compares Git versions with `compareVersions` from `src/shared/version-utils.ts`.

## Design (shared by all tasks)

**Owners and import direction.**

- `src/main/git/` is generic. It may import `../git-binary`, `../utils` and `../../shared/*`. It never imports from
  `src/main/board-catalog/` or `src/shared/board/`. Board rules (index pins, ZIP omissions, board paths, catalog
  links, `BOARD_*` coded errors and their messages) stay in `src/main/board-catalog/` and `src/shared/board/`.
- `src/shared/git-object-id.ts` holds `isGitObjectId(value)` (`/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i`), because the
  renderer install-registry validator and `src/shared/board/board-publish.ts` need it too. Main imports it directly
  (no re-export).
- `isCatalogSourceKey(value)` / `assertCatalogSourceKey(value)` live in `src/shared/board/catalog-source.ts` next to
  `catalogSourceIdentity`; the main services and the renderer registry validator use it.

**`src/main/git/` contents** (exact file names fixed by US-2329; the temp-index and push helpers are added by the task that first uses them):

- Runner (replaces `src/main/board-catalog/catalog-git-runner.ts`): one bounded run function over `catalogGit` with a
  target that may be repo-only (no work tree, no index) or a mapped board root, options for input, deadline, output
  cap and a binary (Buffer) result for `cat-file --batch`, and the error-output helper. The fetch and push deadline
  constants move with it.
- Output parsers: NUL list, tree entry, batch-check rows, and the empty-tree ids for SHA-1 and SHA-256.
- Temp index (`src/main/git/git-temp-index.ts`, added by US-2330): `tempIndexPath(index, purpose)` returns a unique
  sibling path of `index` (`<index>.<pid>.<time>.<counter>.<purpose>`), and
  `withTempIndex(index, purpose, (tempPath) => Promise<T>)` creates the parent folder, runs the callback and removes
  the temp file in `finally` (a callback that renamed the file into place leaves nothing to remove). US-2331 uses the
  same helper for the publish tree and commit builders.
- Push: push refspecs, classify a rejection as `moved`, `refused` or `other` (the classifier moves here from
  `src/shared/board/board-publish.ts`), and a retry-once helper. The board-specific messages and the
  `BOARD_PUSH_REJECTED` code are supplied by the caller.

**Board index store** (`src/main/board-catalog/board-index-store.ts`, US-2330; replaces `board-index-location.ts`
and `board-index-omissions.ts`): `boardIndexLocation`, `resolveBoardIndexPin`, `catalogGitTarget`,
`boardIndexTarget`, `BoardIndexTarget`, `markBoardIndexOmissions`, `refreshIndex(target)` and
`installIndex(target, { commit, tree, manifestText, refresh? })` (temp index, omissions, optional stat refresh, rename
with backup/restore, pin move). US-2331's publish and release link steps call `installIndex`.

**Unchanged contracts.** `BoardPushResult`, `BoardReleaseResult`, `PublishGitBoardResult`, the coded errors
(`BOARD_PUSH_REJECTED`, `BOARD_PUBLISH_CONFLICT`, `BOARD_ID_TAKEN`, `BOARD_LOCAL_CHANGES`, `BOARD_INCOMPATIBLE`,
`BOARD_TARGET_MOVED`, `BOARD_GIT_IDENTITY_MISSING`), `refresh.json`, `board-catalog-sources.json`,
`installedBoards.json`, release `error` strings, the on-disk layout `catalog.git/board-index/<sha256(root key)>`, the
ref namespaces `refs/persephone/installed/` and `refs/persephone/board-branches/`, and the "pushed but not linked,
retry with the same content" recovery path.

## Linked Tasks

| Task | Title | Findings | Status |
|------|-------|----------|--------|
| [US-2329](../tasks/US-2329-main-git-runner/README.md) | `src/main/git/` runner and output parsers; one object-id and source-key rule; every catalog service runs Git through it | CAT-3 | Done |
| [US-2330](../tasks/US-2330-board-index-store/README.md) | One private board index store (temp index, omissions, backup/restore, pin) | CAT-5 | Done |
| [US-2331](../tasks/US-2331-board-remote-update/README.md) | Tree builder and remote update; Publish, Push and Release as short sequences | CAT-4 | Done |
| [US-2332](../tasks/US-2332-release-manifest-and-git-version/README.md) | One release-manifest validator for checkout and refresh; Git version compare through `compareVersions` | CAT-11, CAT-12 (version compare) | Done |

Order: US-2329 → US-2330 → US-2331. US-2332 touches other files and can go at any point.

## Notes

### 2026-12-10
- Epic created by the roadmap autorun (Opus owner; Sonnet agents investigate and implement, per D6).
- **Decision: generic in `src/main/git/`, board rules in `src/main/board-catalog/`.** The roadmap names "runner,
  object ids, tree parsing, temp index and push-with-retry" for `main/git/`. Index pins, ZIP omissions, catalog links
  and the `BOARD_*` messages are board rules, so the board index store, the tree builder and the remote-update step
  stay in `board-catalog/` and are built on the generic pieces.
- **Decision: the object-id rule lives in `src/shared/`.** The renderer install-registry validator and
  `board-publish.ts` (shared) need it, and main cannot be imported from either. Tightening `{40,64}` to `40|64` is safe:
  Git never writes other lengths.
- **Decision: the catalog source-key rule is lowercase-only.** The renderer registry validator accepted uppercase
  (`/i`) while every main check is lowercase. Keys are always produced lowercase by `catalogSourceKey`, so no stored
  entry changes; an uppercase key was already refused by main.
- **Decision (US-2330): adopt reads its status after `installIndex`.** The status is the same value (same tree, same
  skip-worktree marks, `readStatus` refreshes first). Two failure outcomes change, both toward a consistent state: a
  failed pin move now restores the previous index instead of deleting it, and a failed status read after the install
  leaves the new index and pin in place (a retry takes adopt's fast path) instead of leaving nothing. A
  status-before-install hook on `installIndex` was rejected: one caller, and a status read fails only on an I/O or Git
  installation problem.
- **Decision (US-2331): the retry helper wraps a whole attempt.** A "moved" push needs a fresh snapshot, tip and
  commit, so `retryOnceWhenMoved` reruns the attempt and owns only the counter; the flow keeps `base`, `rebases` and
  Publish's `pushed` flag outside it. Release's two push sites keep their two "moved again" texts on one counter.
- **Decision (US-2331): Push no longer classifies errors raised after its push landed** (pull-request creation, link).
  Before, they sat inside the push `try`, so a link error whose text matched a rejection pattern could have returned
  `refused` or retried a landed push. Publish already guarded this with its `pushed` flag.
- **Decision (US-2331): two race-only source messages are gone.** "The selected catalog source is unavailable." and
  "The catalog source is not registered." were reachable only when a source was removed between two awaits; one
  `requireRegisteredSource` lookup removes the gap. The reachable message is unchanged.
- **Kept on purpose (US-2331):** Publish's "pushed but not linked" message is wrapped three times today, so its
  sentence repeats. The shipped text is kept; recorded as a backlog line.
- **Import rule enforced (closing).** `eslint.config.mjs` gains `mainGitZone`: `src/main/git/` may not import
  `src/main/board-catalog/` or `src/shared/board/` (overview.md dependency rule 14). A probe import was rejected.
- **Verified.** `npm run typecheck` (strict gate, 19 folders) and `npm run lint` pass; `npm run build-prod` passes.
  Live, on a cold dev start, against a test-only branch of a private test catalog repository: add source and refresh
  (release manifests, invalid tags ignored), install a pre-release, switch release, status with a modified and an
  untracked file, discard, drop index and adopt, status after deleting the index file (rebuilt), Push of a changed file,
  Release with a new commit and tag (atomic push), a tag-only Release, Publish of a new board and an identical
  re-publish (no push, linked); no temp-index files left in `board-index/`. The default source refreshes (27 boards,
  27 with release manifests). The test branch and tag were deleted afterwards. UI tests `boards/catalog`,
  `boards/info`, `boards/published`, `tools/git`, `editors/compare` (`--with git`): 19 passed, 1 failed — the known
  US-2324 rollback `updateAvailable` failure (catalog.test.mjs:240), unchanged.
- **Not verified live:** a push that loses a race ("moved" retry), a refused push, a Release whose push errors after
  landing (`didLand`), pull-request creation, the ZIP-omission path of `installIndex`, the backup restore after a failed
  pin move.
- **Seen, pre-existing (backlog):** installing a Git board into a folder whose parent does not exist fails with Git's
  `Invalid path` error, because every board-root command passes `--work-tree` and the install creates the folder only
  after resolving the ref. HEAD behaved the same; the app always installs under an existing boards folder.
