# EPIC-226: Git catalog engine

## Status

**Status:** Completed (2026-12-06)
**Created:** 2026-12-06

## Overview

The engine behind git board catalogs: a source registry, one blob-less `catalog.git` clone per source, and a refresh
that reads `catalog.json`, the `<id>-v<semver>` release tags and each release's `board-manifest.json` in two or three
round trips. `persephone-boards` is the default source and gets its `catalog.json`. This is epic 2 of the
[git board catalogs roadmap](../reviews/git-board-catalogs-roadmap.md) (sections 2-4, 7 and 8 change 1); epic 3 builds
install, update and switch on it. Origin: [US-2288](../tasks/US-2288-built-in-git-board-catalogs/README.md). Uses the
catalog-role git from [EPIC-225](EPIC-225.md) (`catalogGit()` in `src/main/git-binary.ts`).

## Goals

- `persephone-boards` writes and commits `catalog.json` (`{ schemaVersion: 1, boards: [{ id, path }] }`) next to
  `boards-manifest.json`; the releases, ZIPs and `boards-manifest.json` stay exactly as they are.
- The catalog format rules live in `src/shared/board/` (refactoring guardrail 2): `catalog.json` validation, strict tag
  parsing (`<id>-v<semver>` only for listed ids, so `foo` never claims `foo-v2-v1.0.0`), semver order with pre-releases,
  the source URL rules and the default source.
- A main-process catalog service keeps `<userData>/data/board-sources/<sourceKey>/catalog.git` (bare, `--filter=blob:none`,
  single branch, full history; never `--filter=tree:0`) and refreshes it per roadmap section 4: fetch the branch and
  tags, read `catalog.json` at the tip, list each board's releases, fetch every missing release manifest in one request
  by object id, refuse releases whose manifest is missing or whose version differs from the tag, and report tags that
  moved or were deleted since the previous refresh.
- The zip install path (`published-boards-service.ts`, Board Info, the install flow) keeps working unchanged.

## Decisions

Made by the agent running this epic (the user delegates such decisions); the roadmap links here.

1. **Nothing user-facing in this epic.** The refresh result is not shown anywhere and does not replace the 24-hour
   `boards-manifest.json` cache yet: a list of git releases nobody can install would only add a second, unused source of
   truth to Board Info and the installer. Epic 3 switches the published-boards list to the git refresh in the same
   release that can install from it. The service is reachable from main-process code and from the ai-vision main-script
   context (diagnostics, the way `publishedBoardsService` already is), which is also how the epic is verified.
2. **Refresh on demand only in this epic; no background schedule yet.** A daily background clone that no feature reads
   costs every user network and disk for nothing if this branch ships before epic 3. Epic 3 adds the startup/daily
   schedule together with its first consumer. The per-source result is persisted, so epic 3 can read the last refresh
   without network.
3. **Every release's manifest is validated, not just the newest.** Board Info's Version list (epic 3) needs to know
   which releases are valid, and falling back past a bad newest release would otherwise need more round trips. Blobs
   stay in `catalog.git` once fetched, so after the first refresh only new tags cost anything, and the fetch is still one
   batched request (about 160 small manifests for `persephone-boards` on the first refresh).
4. **Moved and deleted tags are reported against the previous refresh**, from a persisted tag-to-commit map, because
   fetch with `+refs/tags/*:refs/tags/*` moves tags silently (roadmap, "Moved tag"). Comparing an installed board's
   recorded commit is epic 3's job (zip installs have no recorded commit yet); the engine gives it a resolver from
   `(source, id, version)` to the tag's commit.
5. **Source URLs: `https://` and ssh forms only.** `file:`, `ext::` and any other transport are refused by the shared
   validator: `ext::` runs a command, and a catalog URL will later come from the user (epic 4). Embedded credentials are
   refused, not stripped, so a token never lands in the registry file.
6. **Lazy fetch is off for refresh commands only.** `GIT_NO_LAZY_FETCH=1` keeps a forgotten object from turning into one
   request per blob. It is a per-command option of `catalogGit()`, not a blanket setting, because epic 3's
   `read-tree -u` relies on git's batched prefetch of missing blobs.

## Linked Tasks

| Task | Title | Status |
|------|-------|--------|
| US-2292 | `catalog.json` in `persephone-boards` (script + generated file) | Done (staged in `persephone-boards`, not pushed) |
| [US-2293](../tasks/US-2293-catalog-format-rules/README.md) | Catalog format rules and source registry | Done |
| [US-2294](../tasks/US-2294-catalog-git-refresh/README.md) | Catalog service: `catalog.git` clone and refresh | Done |

Order: US-2292 first (independent, small); the engine tasks follow.

## Not in this epic

- Installing, updating or switching a board from git, adopting zip installs, Board Info lists (epic 3).
- Adding, removing or ordering sources in Settings; sign-in flows (epic 4).
- Section 8 changes 2-5 in `persephone-boards` (epic 6).

## Notes

### 2026-12-06
- Epic created. Test catalog: private GitHub repo `andriy-viyatyk/persephone-catalog-test` with synthetic boards `foo`,
  `foo-v2` (prefix trap), `bar` (path `apps/bar`, a `bar-v1.1.0` tag on a commit whose manifest says 1.0.5), an unlisted
  `ghost` with a tag, a pre-release `foo-v1.2.0-beta.1`, an annotated tag, and malformed tags `foo-v1.0` and `foo-vX`.
  Moved and deleted tags are made during verification, after a first refresh.
- US-2292: `scripts/publish-board.mjs` writes `catalog.json` on every run (only when it changed); with nothing to
  release and a changed board list it commits `catalog.json` alone. The generated file lists all 27 boards, the same
  ids as `boards-manifest.json`.
- US-2293 (shared rules) and US-2294 (main service, `src/main/board-catalog/`) implemented. Plan review corrections:
  lightweight tags carry no release notes (`%(contents)` of a lightweight tag is the commit message), the batched blob
  fetch uses `fetch.negotiationAlgorithm=noop` (no "have" round trips), `refresh.json` keeps manifests only for the
  newest stable and pre-release (every manifest blob is local after a refresh), 16-hex source keys, `removeSource()`.
- Live verification in dev Persephone through the main-script context (`boardCatalogService`), against the test repo:
  all releases, the prefix trap, the pre-release, the annotated notes and the refused `bar-v1.1.0` came out right;
  after moving `foo-v1.1.0` and deleting `ghost-v1.0.0` on the remote, the next refresh reported both and resolved
  the moved tag to its new commit; a failed fetch (remote branch deleted) kept the previous result and recorded
  `lastError`; a corrupted `catalog.git` (`HEAD` overwritten) was recloned once; the default source reports "Branch
  "main" has no catalog.json blob at its tip." until the `persephone-boards` change is pushed; removing test sources
  deleted their folders and the default source refuses removal.
- Two defects found in verification and fixed: the tag listing used `\0\0` record framing, which an empty field (a
  lightweight tag has no peeled object) broke; and release manifests were resolved with two `ls-tree` plus one
  `cat-file` spawn per release (about 100 ms each on Windows, so ~45 s for `persephone-boards`). Now a fixed set of
  batched processes: `cat-file --batch-check` on `<commit>:<path>` for the board trees, `diff-tree --stdin -z` against
  the empty tree for each board tree's top-level entries (the blob id of a manifest missing from the partial clone
  is lost by `cat-file --batch-check`), the one `fetch --stdin`, and one `cat-file --batch` for the texts.
- Timing (GitHub): a `persephone-boards` mirror (27 boards, 156 releases, branch `pb-mirror` of the test repo) took
  8.5 s for the first refresh (clone, fetch, all manifests) and 3.3 s with nothing new; the 3-board test catalog also
  3.3 s, so the cost no longer grows with the number of releases. Most of the steady-state time is about 15 local git
  spawns plus one fetch; merging the `cat-file` checks and running `fsck --connectivity-only` only after a failed
  command are possible later savings.
- For epic 4: the source validator refuses any HTTPS username, but Azure DevOps "Clone" URLs look like
  `https://<org>@dev.azure.com/<org>/<project>/_git/<repo>`. Strip a username-only userinfo for `dev.azure.com` (or
  generally) when adding a source, rather than asking the user to edit the URL.
- Not verified: persistence across an app restart (the files are on disk and read through `JsonFileStore`), Linux, and
  Azure DevOps.
