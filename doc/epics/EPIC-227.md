# EPIC-227: Install, update and switch boards from git

## Status

**Status:** Completed (2026-12-07)
**Created:** 2026-12-06

## Overview

Boards from a git catalog are installed, updated and switched with git instead of release ZIPs. A board folder stays
where today's installs put it (`<install parent>/<boardId>`); git maps the board's repo subfolder onto it with its own
index file, so trust, storage, the `board://` origin and window state, all keyed by the root, never change. Boards
installed from the zip catalog become git boards in place, without a download. Board Info gets Version, Branch and
Commit lists. This is epic 3 of the [git board catalogs roadmap](../reviews/git-board-catalogs-roadmap.md) (sections 3,
5 and 5a). Origin: [US-2288](../tasks/US-2288-built-in-git-board-catalogs/README.md). Builds on the engine from
[EPIC-226](EPIC-226.md) (`boardCatalogService`, `src/main/board-catalog/`) and the catalog git from
[EPIC-225](EPIC-225.md) (`catalogGit()` in `src/main/git-binary.ts`).

## Goals

- **Mapped-folder checkout** (main process): install with `read-tree -u --reset <commit>:<path>`, update or switch with
  `read-tree -u -m <old tree> <new tree>` and a rollback, local-changes detection, discard, and adoption of a zip
  install by hashing only. Every command runs as
  `--git-dir=<catalog.git> --work-tree=<board root>` with `GIT_INDEX_FILE=<catalog.git>/board-index/<root key>`.
- **Install registry** (`installedBoards.json`) gains `source`, `tag`, `branch`, `commit` and `treeHash`.
- **The published-boards list installs and updates from git** for `persephone-boards`; the zip path stays as the
  fallback. Zip installs are adopted after each successful refresh (roadmap 5a).
- **A background refresh** (startup and daily), now that something reads it.
- **Board Info:** Version, Branch and Commit lists, a status line, local changes with Discard, the pinned state and
  "Back to the latest release". A switch keeps today's guarantees: busy refusal and page release, an idle re-check right
  before files change, the module service stopped, and the "Board permissions changed" check on the next open.

## Decisions

Made by the agent running this epic (the user delegates such decisions); the roadmap links here.

1. **The list keeps its display data from `boards-manifest.json`; versions and installs come from git.** For
   `persephone-boards`, names, descriptions, screenshots and sizes still come from the zip catalog, which the same
   publish script writes from the same commit. The newest version, the install and the update come from the git refresh
   whenever it lists the board with a valid release. Reason: building list entries from git manifests (screenshots are
   blobs a blob-less clone does not hold) is only needed for catalogs without `boards-manifest.json`, which arrive in
   epic 4; doing it now would rewrite the list for a source that already has it.
2. **The zip path is the fallback, chosen per board by one shared rule** (`src/shared/board/`): git when the source's
   last refresh lists the board and the target version has a valid release (manifest present and matching); zip
   otherwise (no refresh yet, refresh failed with no previous result, board missing from `catalog.json`, version not
   tagged). A git-installed board never falls back to zip for its updates: it waits for the next good refresh.
3. **Background refresh: 5 s after startup, then every 24 hours, for every registered source**, in the main process,
   next to the existing startup maintenance. Off in test mode (the integration suite pins its own catalog). Each
   window's mirror learns of a new result from a broadcast and re-reads the last result; nothing waits on the network.
4. **Adoption runs after every successful refresh, for entries with no `source`**, so a version that had no tag yet is
   retried the next day. It writes only the index file and the registry entry; the board's files are never touched.
   An adopted folder with edits keeps its edits and shows them as local changes.
5. **Open item 5 (a board folder moved or copied by hand): no re-adoption by path.** A moved folder is a new root, so it
   is already a new untrusted board with no data; its old registry entry is pruned as today, and the prune also deletes
   that root's index file. A copy is a plain local board. The index file is a cache that can always be rebuilt: when a
   git board's index is missing (catalog clone recloned, data folder cleaned), it is rebuilt from the recorded
   `treeHash` the same way adoption builds one (`read-tree` without `-u`). Reason: guessing a source for an arbitrary
   folder would be a second, weaker adoption path; the rebuild covers the cases that really happen.
6. **Uncommitted changes:** any change to a tracked file (modified or deleted) blocks a switch or update. Untracked files
   are listed but do not block; if the new release would overwrite one, git refuses and the error names it. **Discard**
   restores tracked files from the installed tree and leaves untracked files alone, because they may be data the board
   or the user put there and deleting them cannot be undone. Commit is epic 5 (publish).
7. **Pinned = on a branch or an untagged commit.** A pinned board gets no update offers and shows "Back to the latest
   release". An older release is not pinned: updates are offered again, as after today's rollback. A branch or commit
   checkout is labeled as unreleased code. Selecting a branch again moves to its current tip.
8. **Pre-releases:** update offers use the newest stable release only. Board Info's Version list shows pre-releases,
   labeled; choosing one is the opt-in.
9. **A moved tag** (the release's tag now points at another commit than the one installed) is offered as an update to
   the same version. A deleted tag leaves the installed board as it is.

10. **The pin ref is the truth for what is checked out.** Each installed root gets
    `refs/persephone/installed/<root key>` in `catalog.git`, written after every install, switch, adoption or rebuild.
    It keeps the installed commit reachable (git's gc does not see private index files, so a deleted branch or tag
    would otherwise lose its objects) and it is the "from" side of the next switch. If the app stops between the git
    step and the registry write, Board Info's status read reports the pin's commit and the registry is corrected from
    it. No journal.
11. **No cross-window registry transaction.** The git fields live in the same `installedBoards.json` as today, with the
    same reload-before-write model. Every mutating action reloads the registry and recomputes its target first.
    Adoption may run in every window: main's adoption is idempotent (same pin, same result), so a duplicate writes the
    same fields. Adoption runs against the default source only (roadmap 5a); other sources are epic 4.
12. **Main is the final check before files change**, with coded errors (`BOARD_LOCAL_CHANGES`, `BOARD_INCOMPATIBLE`,
    `BOARD_TARGET_MOVED`) that the renderer branches on: tracked edits, a target whose manifest needs a newer app, and a
    release whose tag moved between the offer and the switch. The busy/page/idle guarantee stays window-local, exactly
    as the zip path's `preSwap`.
13. **A managed rename of a git board** drops the old root's index and pin; the new root's index is rebuilt from the
    recorded commit on first use (Decision 5's rebuild rule). No migration API.

## Linked Tasks

| Task | Title | Status |
|------|-------|--------|
| [US-2295](../tasks/US-2295-git-board-checkout/README.md) | Git board checkout engine (main process) | Done |
| [US-2296](../tasks/US-2296-git-board-install-adopt/README.md) | Install, update and adopt through git (registry, published list, background refresh) | Done |
| [US-2297](../tasks/US-2297-board-info-git-lists/README.md) | Board Info: Version, Branch and Commit lists, status, discard | Done |

## Not in this epic

- Adding, removing or ordering sources in Settings; sign-in flows; list entries built from git manifests (epic 4).
- Commit, publish and release (epic 5).
- Linux and Azure DevOps checks (the roadmap's testing tasks).

## Notes

### 2026-12-06
- Epic created. Test catalog: the private test repo from EPIC-226 gained a `foo-v1.3.0` release (adds `WHATS-NEW.md`)
  and a `feature-x` branch with an untagged foo change.
- US-2295 (main): `src/main/board-catalog/board-checkout.ts` (mapped-folder install, switch with rollback, status,
  discard, adoption, index rebuild, lists), `catalog-operation-queue.ts` (per-root and per-source serialization),
  `catalog-scheduler.ts` (startup + daily refresh, off in test mode), shared types and coded errors in
  `src/shared/board/board-checkout.ts`, typed RPCs plus `eBoardCatalogRefreshed`. Plan review added the pin refs
  (Decision 10) and the blob-less refetch of a recorded commit after a reclone. The IPC endpoint now sends
  `toWireError(e)`, so any main error's string `code` reaches the renderer (needed for the coded errors).
- US-2295 live checks (dev Persephone, test catalog and `persephone-boards`): install of `foo` 1.1.0 into a fresh
  folder; a tracked edit refused the switch with `BOARD_LOCAL_CHANGES`, Discard restored it and kept an untracked
  file; switch to 1.3.0 (4.7 s), to branch `feature-x` (branch list fetched on demand, 3 s, `pb-mirror` correctly left
  out because it has no `boards/foo`), to the first commit (removed `WHATS-NEW.md`, kept the untracked file);
  `expectedCommit` mismatch refused with `BOARD_TARGET_MOVED`; files keep LF endings. Adoption of a scratch copy of a
  zip-installed `chess` 1.1.0: clean, no file written, the board's own `ui.log` reported as untracked (a board does
  write into its folder, which is why Discard keeps untracked files). Defects found and fixed: simple-git refused
  `--git-dir` without `allowUnsafeConfigPaths` (set for catalog git only, `git-binary.ts`); adoption did not create
  `board-index/`; releases were listed oldest first.
- US-2296 (renderer): registry git fields, `board-git-catalog.ts` mirror, `board-git-install.ts`,
  `board-git-adoption.ts`, `board-published-install.ts`, shared `board-offer.ts`. Live: after a refresh all 13 of the
  dev profile's zip installs were adopted in place (registry gained source/tag/commit/treeHash, no file changed);
  `app.boards.checkPublishedUpdates()` lists git updates; `downloadPublished` installs from git (latest and an older
  version, with `screenshot.png` and `versions-manifest.json`); `installPublished(id, { version })` updates in place
  through the lifecycle; a tracked edit refuses with a warning. Defects found and fixed: the mirror kept a `Map` in
  Immer state (MapSet plugin not loaded, so every refresh event failed), adoption only ran on the event (the startup
  refresh can finish before a window subscribes; it now also adopts from the last result at load) and one failing
  board stopped the loop; the offer compared versions the wrong way round (`compareVersions(current, latest)` is
  positive when `latest` is newer), so no git update was ever offered.
- US-2297 (Board Info): `BoardSourceModel.ts` and `components/BoardSourceSectionView.ts` (status line, Versions /
  Branches / Commits, local changes, Discard, Back to the latest release), with the ZIP versions and install state
  moved out to `BoardZipVersionsModel.ts` and `BoardInfoInstallModel.ts`: `BoardInfoEditorModel.ts` 868 → 786 lines,
  `BoardInfoEditorView.ts` 750 → 693. Script surface: `gitSource`, `loadGitSourceTab`, `switchGitSource`,
  `backToLatestRelease`, `discardGitChanges` on the Board Info facade. Live on a scratch git install of
  `cert-viewer`: status with a modified file, Discard (confirmation, file restored), switch to an untagged commit
  (pinned, "Unreleased code", no update offer), Back to the latest release. Defects found and fixed: the registry
  rejected an untagged-commit entry (neither tag nor branch), which made Board Info lose the git section after a
  commit switch; the Versions list did not load on open when a newer refresh discarded the first load; Codex wrote
  `BoardInfoEditorModel.ts`, `BoardInfoEditorView.ts`, `en/board.ts` and two task docs double-encoded with a BOM
  (PowerShell), repaired.
- Not verified live: the branch switch from Board Info (verified in the engine), the zip fallback when the git refresh
  has failed, two windows at once, Linux, Azure DevOps. Release notes come only from annotated tags; reading
  `WHATS-NEW.md` at a release (the `persephone-boards` tags are lightweight) is a later improvement. Board Info polish
  left: release rows render "Install this release" as a full-width button.

### 2026-12-07
- Completion: `/review` (Codex) replaced three non-null assertions on git metadata with runtime checks, no other
  findings; `/document` updated `key-files.md`, `overview.md`, `folder-structure.md`, `editors.md`, `scripting.md`;
  `/userdoc` updated the boards guides and What's New (`guides:check` passed, 142 pages). 57 new English messages
  translated into all 17 packs (`i18n:check` 1875/1875 everywhere).

