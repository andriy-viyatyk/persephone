# Git board catalogs roadmap

**Date:** 2026-12-06 · **Status:** investigated, proposed direction; epic 1 is [EPIC-225](../epics/EPIC-225.md), epic 2 is [EPIC-226](../epics/EPIC-226.md) (completed), epic 3 is [EPIC-227](../epics/EPIC-227.md) (completed), epic 5 is [EPIC-229](../epics/EPIC-229.md) (completed), epic 6 is [EPIC-228](../epics/EPIC-228.md) (completed), epic 4 is [EPIC-230](../epics/EPIC-230.md) (completed). **All six epics are built.** What remains: the Linux test task and the Azure DevOps test task (see "Testing tasks"; not yet written), removing the zip catalog in a later release (section 8), and open items 1, 7 and 8. Comes from
[US-2288](../tasks/US-2288-built-in-git-board-catalogs/README.md), which holds the original idea and design notes.

## Goal

1. Persephone ships its own git, so the git features work with no git installed and are on by default.
2. A board catalog is a git repository plus a branch. The user can add more catalogs (for example a team catalog in
   an Azure DevOps repo) next to `persephone-boards`. A board is a folder in the repo, a release is a git tag, and
   installing a board downloads only its folder.
3. A user can publish a board to a catalog from Persephone, release later changes, and switch an installed board
   between releases, branches and commits on Board Info.

## What testing showed (2026-12-06)

Tested with git 2.55 (system) and the dugite-native git 2.56.1 build, against three hosts:

- **Azure DevOps:** a private repo of about 1,800 files, 633 commits on its main branch and a 24 MB pack, signed in
  with Microsoft Entra through Git Credential Manager. Read-only: `ls-remote`, clone and fetch only.
- **GitHub:** `persephone-boards` (public), read-only.
- **A local bare repo** standing in for a host, for everything that writes: publish, push, tags, a concurrent push.

- **A private GitHub test repo** (created for this and deleted afterwards), for the write tests on a real host,
  all run with the bundled git and an empty user config. See "Write tests on GitHub" below.

Write tests on Azure DevOps are deferred: they run when a team catalog is first set up there (see "Testing tasks").

| Check | Azure DevOps | GitHub |
|---|---|---|
| Protocol | v0 only (ignores the v2 request) | v2 |
| Partial clone (`filter`) | yes | yes |
| Fetch a commit by hash, including an untagged one | yes (works although only `allow-tip-sha1-in-want` is advertised) | yes |
| List one board's tags with `ls-remote --tags <url> 'refs/tags/<prefix>*'` | yes | yes |
| Sparse, shallow, blob-less clone of one folder at a tag | ~9 s over 3 round trips, `.git` 527 KB (full pack 24 MB) | — |
| Blob-less clone of a whole branch with history (commits and trees, no file contents) | 2.6 s, 1.2 MB | 1.1 s, 439 KB |
| Commits that touched a folder (`git log -- <path>`) in that clone | 0.09 s, no network | — |
| `--filter=tree:0` plus `git log -- <path>` | over 10 minutes, one round trip per commit: **unusable** | — |
| Fetch many files in one request by object id | 20 files in 2.7 s | 27 board manifests in 0.65 s |
| Incremental `git fetch` with nothing new | 2.6 s | — |

Round trips decide the speed on Azure DevOps: every request took about 2.5 to 3 s there, against well under 1 s on
GitHub. A design that needs one request per board does not scale on Azure DevOps. One that batches does.

Local checks (bare repo plus worktrees):

- **Per-board worktrees work.** One blob-less clone per catalog serves any number of `git worktree`s, each sparse to its
  own board folder and at its own commit. Git turns on `extensions.worktreeConfig` by itself, so each worktree keeps its
  own sparse pattern. A worktree's own `.git` is a 1 KB file. Switching a board to another commit downloads only the
  missing files (one round trip, 2.4 s on Azure DevOps). The design no longer uses worktrees: a worktree puts the board
  under `<worktree>/<path>`, a new root, while a mapped folder keeps today's root (see "Existing installs" below).
- **Non-cone sparse checkout** (`--no-cone '/boards/weekly/'`) gives just the folder. Cone mode also checks out the files
  in the repo root and in every parent folder.
- **Publishing from a sparse clone works.** A clone limited to `/boards/weekly/` and `/catalog.json` committed and
  pushed the new folder plus the catalog entry. The rest of the repo (including a 3 MB file) stayed intact in the tree
  and was never downloaded. The clone's `.git` was 106 KB.
- **Someone else pushed first:** the push was rejected, then `pull --rebase` and the push worked.
- **Tags:** annotated `<boardId>/v<semver>` tags push separately from the branch; `ls-remote` lists one board's
  releases; fetching only that board's tags (85 KB) gives the date and notes; `git show <tag>:<path>/board-manifest.json`
  reads the manifest at a release without a checkout.
- **Version order:** git's `--sort=-v:refname` puts `1.2.0-beta.1` above `1.2.0` unless `versionsort.suffix` is set.
  Persephone must sort the semver itself.
- **Lazy fetch traps:** in a partial clone, `git cat-file --batch-check` and similar commands quietly download missing
  objects, one request each. Catalog code sets `GIT_NO_LAZY_FETCH=1` (git 2.44 or later) and fetches what it needs in
  batches.

Write tests on GitHub (private repo, bundled git, 2026-12-06):

- **Publish** a new board from a sparse blob-less clone (`/boards/notes/` plus `/catalog.json`): clone 1.9 s, then
  commit, push, and an annotated `notes/v1.0.0` tag pushed separately. All passed.
- **A second developer pushed first:** `! [rejected] main -> main (fetch first)`, then `pull --rebase` and the push
  worked. The release tag went on the rebased commit.
- **Multi-line release notes** (`git tag -a -F <file>`) come back with `%(contents:subject)` and `%(contents:body)`.
- **Hotfix:** a tag on a commit of an unmerged branch (`hotfix/notes`) pushes and lists like any other release.
- **One board's releases without a clone:** `ls-remote --tags <url> 'refs/tags/notes/*'`. A probe repo fetched only that
  board's tags with `--filter=blob:none` in 1.7 s, then read the notes and each release's manifest version.
- **Version mismatch is detectable:** a `notes/v1.2.0-beta.1` tag landed by mistake on a commit whose manifest says
  `1.1.1`. Reading the manifest at the tag shows that without a checkout, and Persephone must refuse such a release.
- **Install and update:** a bare blob-less clone of `main` plus all tags (1.7 s + 1.7 s, 138 KB). A sparse worktree
  added from it at `notes/v1.1.0` (1.6 s), then moved in place to `notes/v1.1.1` (1.6 s). A worktree works from a
  bare clone, so `catalog.git` needs no working tree of its own.
- **Moved tag:** GitHub accepted a force-pushed `notes/v1.1.1` pointing at another commit (no rules on the repo).
  Comparing the installed commit with `ls-remote` shows the move. A fetch with `+refs/tags/*:refs/tags/*` updates
  the local tag **silently** (`t [tag update]`), so the refresh code must compare each installed board's recorded
  commit with the tag's new target. It can't rely on fetch errors.
- **Deleted tag:** `git push origin :refs/tags/...` removed it. `git fetch --prune --prune-tags` removed it locally.
- **Not tested:** whether a protected branch blocks a tag push. GitHub's free plan refuses rulesets and branch
  protection on private repos ("Upgrade to GitHub Pro or make this repository public"). GitHub documents that branch
  rules apply to branches only, and tags need their own ruleset (`target: tag`).

Existing installs and a board folder that is not a worktree (`persephone-boards` on GitHub, system git, 2026-12-06):

- **`persephone-boards` already tags every release.** `scripts/publish-board.mjs` creates a GitHub release
  `<id>-v<semver>` for each board version, and `gh` creates the tag (158 lightweight tags today). Each tag points at a
  commit whose `boards/<id>/board-manifest.json` has that version (checked on three boards).
- **A zip install matches its tag.** The `chess-v1.2.1` release ZIP extracted into a plain folder was compared with
  the tree `chess-v1.2.1:boards/chess`. Persephone gives the board its own index file (`GIT_INDEX_FILE`), runs
  `git --git-dir=catalog.git --work-tree=<board root> read-tree <tree>` (no `-u`, so nothing is written) and then
  `update-index --refresh`. The result was clean except for the two files the ZIP leaves out (`screenshot.png`,
  `versions-manifest.json`, marked `--skip-worktree`). The comparison hashes the local files, so it downloads nothing.
- **Git can map a repo subfolder to the root of any folder.** `read-tree` accepts a tree object, so `<tag>:boards/chess`
  lands at the root of the board folder, not under `boards/chess/`. That is what worktrees can't do. Blob-less clone
  of `persephone-boards` plus all tags: 1 s, 575 KB.
- **In-place update:** `read-tree -u -m <old tree> <new tree>` moved the same folder from 1.2.1 to 1.2.2 (one batched
  download). A local edit to a file that 1.2.2 changes stopped it: `Entry 'board-manifest.json' not uptodate. Cannot
  merge.` and nothing changed. Note: the update cleared the `skip-worktree` marks, so `versions-manifest.json` appeared.
- **Fresh install** into an empty folder: `read-tree -u --reset todo-v1.3.1:boards/todo`, 1.2 s, one download.
- **Publish without moving the folder:** after a local edit, `write-tree` on the board's index gave the folder's tree. A
  scratch index then took the branch's tree, dropped `boards/todo`, added the folder's tree with
  `read-tree --prefix=boards/todo/`, and `write-tree` plus `commit-tree` made a commit that changes only that board. Not
  pushed. Index commands in a bare clone need some `--work-tree`, here an empty folder.

dugite-native 2.56.1 (`dugite` 3.3.3 on npm, MIT):

| Build | Download | Unpacked | Git Credential Manager |
|---|---|---|---|
| windows-x64 | 47 MB (.tar.gz), 29 MB (.lzma) | 106 MB | yes, configured as the credential helper |
| ubuntu-x64 | 67 MB / 44 MB | not measured | yes (dugite's `dependencies.json` lists it for linux-amd64; needs a credential store set on Linux) |

- The Windows build carries its own `etc/gitconfig`: `credential.helper = manager`, `useHttpPath` for dev.azure.com,
  `http.sslBackend = schannel` (the Windows certificate store, which matters behind company TLS inspection),
  `core.autocrlf = true`. It also contains git-lfs 3.8.1 and ssh.
- With an empty user config, the bundled git cloned from both hosts. It reused the Entra sign-in that system git had
  cached: both Git Credential Managers store tokens in the Windows Credential Manager. On a machine that never signed in,
  the same Git Credential Manager sign-in window opens.
- For scale: the Persephone 5.0.24 Windows installer is 196 MB and the Linux .deb 174 MB. Bundling git adds roughly
  30 MB compressed to the installer.
- **`simple-git` 4.0.2 rejects a `binary` path that contains a space** ("Invalid value supplied for custom binary")
  unless `unsafe.allowUnsafeCustomBinary` is set. Install paths such as `Program Files` or a user folder with a space
  hit this. Persephone controls the path, so setting the flag is correct, with a comment saying why.

Current Persephone code that the design must respect:

- `git.enabled` defaults to `false` and its help text says git must be on PATH (`settings-schema.ts`).
  `git-service.ts` calls `simpleGit()` with no binary.
- **Everything about a board is keyed by its root path:** trust records (`board-trust-store.ts`), the storage folder
  and capability provider id, the `board://` origin host (so the browser storage of the board page), and the window
  state (`board-root-hashes.ts`, `BoardRoot.digestInputs`). Moving a board folder makes it a new, untrusted board with
  no data.
- **The data id is the last segment of the root path** (`boardDataIdFromRoot()`), or the bundled id.
- An update today is a temp-extract plus folder swap at the **same root** (`board-install.ts` `installVersion()`), after
  an idle re-check and after stopping the board's module service.
- The install registry (`installedBoards.json`) stores `{ id, root, version, installedAt }`, one entry per catalog id.
- Persephone ships for Windows and Linux only (no macOS target in `electron-builder.yml`).

## Proposed design

### 1. Git engine

- Bundle the dugite-native build for each shipped platform (Persephone ships Windows x64 and Linux x64) under `resources/git/`,
  outside the asar, through `extraResources`. Use the `dugite` package or a small script that downloads and verifies the
  release archive at build time. Persephone only needs the binaries, not dugite's JS API.
- **Two roles, two rules:**
  - **Catalog work** (clone, fetch, install, update, publish) always uses the bundled git: a known version, so it can rely on
    git 2.44+ features (`GIT_NO_LAZY_FETCH`) and on the non-cone sparse behavior tested here.
  - **The working-copy features** (Changes view, Git Tree, Git Diff) use the system git when one is found and is
    recent enough (to define), so the user's own config, hooks and credential helpers apply. Otherwise they use the
    bundled git. A setting can force either.
- Both keep the user's global config (`~/.gitconfig`: proxy, certificates, `url.insteadOf`). Catalog commands also
  pass `-c core.hooksPath=` and `-c core.autocrlf=false`: no user hooks in managed folders, and files on disk keep the
  repo's bytes (the bundled Windows build sets `autocrlf = true`; today's ZIPs carry the repo's LF line endings).
- One module owns finding the binary and builds every `simpleGit` instance with `binary` and
  `unsafe.allowUnsafeCustomBinary`: a new `git-binary.ts` collaborator next to `git-service.ts`.
- `git.enabled` defaults to `true` once git is always available. The settings page shows which git is in use and its
  version.

### 2. Catalog format

- The repo root holds `catalog.json`: `{ "schemaVersion": 1, "boards": [{ "id": "weekly", "path": "boards/weekly" }] }`.
- **Rule: the last segment of `path` is the board id.** The board then keeps today's data id (the folder name) with no
  change to `boardDataIdFromRoot()`.
- A release is a tag `<boardId>-v<semver>` on any commit: the form `persephone-boards` has used since its first
  release, so its 158 existing tags count as releases with no retagging. Lightweight or annotated. Release notes come
  from `WHATS-NEW.md` in the board folder (it already ships in every ZIP), or from an annotated tag's message. The
  newest release is the highest semver without a pre-release part. Pre-releases (`-beta.1`) are offered only to users
  who opt in.
- A tag counts only if it is exactly `<id>-v<semver>` for an id listed in `catalog.json`. The glob
  `refs/tags/<id>-v*` also matches the tags of a board named `<id>-v2`, so Persephone parses each name strictly. (The
  write tests used `<id>/v<semver>`; nothing in git or on the hosts depends on the separator.)
- At the tagged commit, `board-manifest.json` must exist at `path` and its `version` must equal the tag's version.
  Otherwise Persephone shows an error and does not offer that release.
- Everything else (name, description, file masks, editor kind, localized text, screenshot) comes from
  `board-manifest.json` at the release commit. The catalog keeps no second copy of it.
- No `{ version, commit }` pointer in the JSON: tags covered every case in the GitHub write tests.

### 3. Local layout

```
<userData>/data/board-sources/<sourceKey>/
    catalog.git/             one blob-less clone per source: commits, trees, tags; no working tree
        board-index/<key>    one index file per installed board

<install parent>/<boardId>/  the board root, where today's installs already go; no .git inside
```

- **Mapped folders, not worktrees.** Every git command for a board passes `--git-dir=<catalog.git>`,
  `--work-tree=<board root>` and `GIT_INDEX_FILE=<its index>`, and `read-tree` puts the board's subfolder at the root of
  that folder (tested, see "Existing installs and a board folder that is not a worktree"). The board root is the same
  path a zip install uses: `<chosen parent>/<boardId>`, so its last segment is still the board id.
- `<sourceKey>` is a short hash of the normalized repo URL plus branch. `<key>` is a hash of the board root.
- The board root never moves while the board stays installed. Updates and switches rewrite files in place, so trust,
  storage, the `board://` origin and window state stay as they are.
- `catalog.git` is a bare clone (`--bare --filter=blob:none --single-branch`) of the catalog branch, with full history.
  That is 1.2 MB for 633 commits of a real Azure DevOps repo and 575 KB for `persephone-boards`. Never use
  `--filter=tree:0`.
- The trade-off: there is no `.git` in the board folder, so plain `git status` there shows nothing. A developer who
  wants their own git tools on a catalog board clones the catalog repo. Persephone's Board Info shows local changes.
- Index commands in a bare clone need some `--work-tree` even when they write no files (`update-index`, `ls-files`,
  publish). Use the board root, or an empty folder for publish.

### 4. Refresh (background, once a day and on demand)

1. `git fetch` the catalog branch and `refs/tags/*` into `catalog.git` (one round trip; tags arrive with their commits
   and trees).
2. Read `catalog.json` at the branch tip and pick the newest release tag of each listed board (local).
3. Fetch every needed `board-manifest.json` blob in **one** request by object id (one round trip).
4. For each installed board, compare the recorded commit with its tag's target. The step-1 fetch moves local tags
   without an error.

That is two or three round trips per catalog whatever the number of boards: about 8 s on Azure DevOps, under 2 s on
GitHub. The result replaces today's 24-hour `electronStore` cache of `boards-manifest.json`. A tag that moved since
install (same name, different commit) is shown as a change and runs the permissions check; a deleted tag leaves the
installed board as it is.

**Built in [EPIC-226](../epics/EPIC-226.md)** (`src/shared/board/catalog-*.ts`, `src/main/board-catalog/`). What
changed against the plan above: step 2 needs its own request when `catalog.json` changed (its blob must be read before
the manifest paths are known), so a refresh is a fetch plus up to two batched blob fetches, both with
`fetch.negotiationAlgorithm=noop`; every release's manifest is fetched and checked once, not only the newest; the
result does not replace the `boards-manifest.json` cache until epic 3 can install from it, and there is no background
schedule yet (refresh on demand); moved and deleted tags are reported against the previous refresh. Measured on a
`persephone-boards` mirror: 8.5 s for the first refresh, 3.3 s when nothing changed, independent of the number of
releases. Decisions and reasons are in the epic.

### 5. Install, update, switch

- **Install:** create the empty board root, then `read-tree -u --reset <commit>:<path>` with the board's index (one
  round trip for the board's files). Record `{ source, id, root, tag, commit, treeHash, installedAt }` in the install
  registry. `treeHash` is `git rev-parse <commit>:<path>`, and git verifies every object by its hash, which replaces
  the archive `sha256`.
- **Update or switch:** the same idle re-check and module-service stop as today, then
  `read-tree -u -m <old tree> <new tree>`. It changes only the files that differ and refuses, writing nothing, when a
  local edit touches one of them. If it fails midway, run it back the other way: the old objects are local. This
  replaces the folder swap for git boards. The zip path stays for zip catalogs.
- **What gets installed:** the whole board folder from git, including `screenshot.png` and `versions-manifest.json`,
  which today's ZIPs leave out. They are small and the board ignores them. An exclude list would need its
  `skip-worktree` marks set again after every `read-tree -m`, which clears them.
- **Local changes:** `update-index --refresh`, `diff-files` and `ls-files --others` against the board's index.
- **Board Info:**
  - Version: the board's tags, newest first, with date and notes (local after a refresh).
  - Branch: remote branches whose tree has `<path>`. The branch heads are fetched only when the user opens this list,
    because the source clone is single-branch.
  - Commit: `git log -- <path>` on the current branch (local).
  - Status line: "release 1.4.0", "branch feature-x at a1b2c3d" or "commit a1b2c3d", plus uncommitted changes.
- A board off the release line is pinned: no update offers and a "Back to the latest release" action. Every switch goes
  through the "Board permissions changed" check, and a branch or untagged commit is labeled as unreleased code.
- Uncommitted changes block a switch until the user commits or discards them.

**Built in [EPIC-227](../epics/EPIC-227.md)** (sections 5 and 5a; `src/main/board-catalog/board-checkout.ts`, the
renderer `board-git-*.ts` collaborators, Board Info's `BoardSourceModel`). What changed against the plan above: each
installed root also gets a pin ref (`refs/persephone/installed/<key>`) that keeps its commit reachable and is the
"from" side of the next switch; Discard keeps untracked files (boards write files such as `ui.log` into their own
folder); the published list keeps its display data from `boards-manifest.json`; a background refresh runs at startup
and daily. Release notes show only for annotated tags; reading `WHATS-NEW.md` at a release is left for later.

### 5a. Boards installed before the switch (no reinstall)

A board installed from the zip catalog becomes a git board where it is, with no download and no change to its root:

1. After the first git refresh of `persephone-boards`, take each `installedBoards.json` entry that has no `source`.
2. Its release tag is `<id>-v<version>` (the registry already stores the version). Resolve the commit and the tree
   `<commit>:boards/<id>` locally.
3. `read-tree <tree>` into a new index for that root (no `-u`, so no file is written), mark the files that today's ZIPs
   leave out as `--skip-worktree`, then `update-index --refresh`. This hashes the local files and downloads nothing.
4. Record `source`, `tag`, `commit` and `treeHash` on the entry. Clean folder: the board is now an ordinary git install
   at that release. Files the user changed: it is adopted anyway, and Board Info shows them as local changes, which
   block the next update until discarded, as for any git board. No tag for the version (not expected): the entry stays
   a zip install and keeps updating through the zip path.

Trust, grants, storage, the `board://` origin and window state are keyed by the root, which does not change, so the
user sees nothing except the new Version, Branch and Commit lists on Board Info.

Older Persephone versions keep working: `publish-board.mjs` keeps creating the GitHub release with its ZIP and keeps
writing `boards-manifest.json` until a later release drops them, once most users have a git-capable Persephone. The
script also writes `catalog.json`.

### 6. Publish and release

- **Publish:** pick a source and branch, propose `boards/<id>` (`<id>` is the board's folder name, so its data id does
  not change), and check that the id and path are free. Persephone shows the folder's files for review with an exclude
  list (data, sample databases, `.env`, `node_modules`), then maps **the board's own folder** with a new index, adds the
  files, and `write-tree` gives the folder's tree. A scratch index takes the branch tip's tree, drops `<path>`, adds the
  folder's tree with `read-tree --prefix=<path>/` plus the `catalog.json` entry, and `write-tree` and `commit-tree` make
  one commit. Push it, then the tag `<id>-v<version>`, pushed separately. These are plumbing commands, so no hooks run.
- **No board move.** The folder stays where it is and becomes a git board in place, like a migrated install (5a). Trust,
  grants, storage and the `board://` origin are untouched.
- **Rebase is a rebuild:** a commit only replaces `<path>`, so when the push is rejected Persephone fetches and builds
  the same replacement on the new tip. If the new tip also changed `<path>` (someone else changed this board), it stops
  and shows both sides.
- **Push** sends work in progress. **Release** bumps the version in `board-manifest.json`, commits, pushes, then tags and
  pushes the tag. A rejected push rebuilds on the new tip and retries once, then asks the user.
- **Protected branches:** a tag push is not affected by branch policies. The commit is. For a protected branch,
  Persephone pushes a branch and opens a pull request through the host's REST API. The user merges it there. Then they
  run Release on the merged commit.

**Built in [EPIC-229](../epics/EPIC-229.md)** (`src/main/board-catalog/board-publish.ts`, `board-release.ts`,
`host-pull-request.ts`, Board Info's publish dialog and facade). What changed against the plan above: the catalog path
is always `boards/<id>`; a rebase first brings the catalog's changes to other files of the board into the folder
(two-tree `read-tree -u -m`), because the `persephone-boards` workflow rewrites `versions-manifest.json` after every
release, and only overlapping changes stop as a conflict; the release commit and tag go in one atomic push
(EPIC-228); Publish also offers a pull request; in the blob-less clone the commit is built with `update-index
--index-info` under the prefix and `write-tree --missing-ok`, never `read-tree --prefix`. Protected branches are still
untested on GitHub (open item 1): the refusal path was verified against a locked ref on a local mirror.

### 7. Several catalogs

- A source registry (sources, branch, priority, last refresh) in `src/shared/board/` plus a main-process catalog service
  that replaces `published-boards-service.ts` (refactoring guardrail 2).
- Adding a catalog is a trust decision: it can offer boards that run code. The Trust board dialog names the source;
  per-board permissions stay as they are.
- Two catalogs can list the same board id. Each gets its own root, so trust, storage and origin don't collide, but the
  data id (folder name) would be the same. The epic checks what `boardDataIdFromRoot()` keys and decides whether to
  include the source in it.
- `persephone-boards` moves to `catalog.json` plus tags. Persephone keeps reading the zip catalog until a later release
  removes it (section 8).

### 8. `persephone-boards` and the site

Two other repos depend on the catalog, and both have to keep working through the switch and after it.

**Who reads what today:**

- **The site** (`andriy-viyatyk.github.io`): `src/lib/boards.ts` fetches `boards-manifest.json` from
  `persephone-boards` main at build time. The boards list (`src/pages/boards/index.astro`), each board's page
  (`src/pages/boards/[id].astro`) and the ai-vision site index (`src/pages/ai-vision/site-index.json.ts`) use its id,
  name, description, file masks, editor name, standalone flag, minimum app version, version and screenshot name.
  `[id].astro` also shows `archive.size` as the download size. Screenshots load from `boards/<id>/<screenshot>` on
  main. `.github/workflows/deploy.yml` rebuilds on a push to the site, daily at 03:17 UTC, and on demand. A board
  published in `persephone-boards` reaches the site at the next build.
- **Older Persephone versions:** `boards-manifest.json` plus the release ZIPs.
- The VS Code extension (`vscode-persephone-boards`) does not read the catalog. Git catalogs in the extension are out
  of scope for this roadmap.

**Changes in `persephone-boards` (`scripts/publish-board.mjs`, `.github/workflows/publish-boards.yml`):**

1. **Write `catalog.json`** next to `boards-manifest.json`, from the board folders (epic 2 needs it to exist).
2. **Keep `boards-manifest.json` for good.** It becomes the summary for the site, not an install catalog. The release
   ZIPs and the `archive` field stay as long as older Persephone versions need them. When they go, the script writes a
   `size` field (the board folder's size, without the files today's ZIPs leave out) so the site keeps its size line.
3. **Release tags that Persephone pushed.** Today the script skips a board whose `<id>-v<version>` tag already exists,
   because until now only the script made tags. A board released from Persephone (epic 5) has the tag but no GitHub
   release, ZIP or `boards-manifest.json` entry, so it would be missing from the site and from older Persephone
   versions. Change the check to "a GitHub release exists for the tag", and create the release on the existing tag
   (`gh release create <tag> --verify-tag`) with the ZIP built from the tagged commit, not from main's tip.
4. **Run on tag pushes too:** add `push: tags: ['*-v*']` next to `push: branches: [main]`. The manifest commit still
   goes to main.
5. **Start the site's deploy at the end** of a run that published something:
   `gh workflow run deploy.yml --repo andriy-viyatyk/andriy-viyatyk.github.io`. It needs a fine-grained token with
   Actions write on the site repo, stored as a secret in `persephone-boards`. A release then shows on the site within
   minutes, not after the next daily build. The daily build stays as a fallback.

**Changes in the site:**

- None while `boards-manifest.json` keeps its fields.
- When the ZIPs go: `[id].astro` reads `size` instead of `archive.size`, and the `Board` type in `src/lib/boards.ts`
  makes `archive` optional.
- Optional later: a board's page lists its releases with notes from `WHATS-NEW.md`, read at build time from the tags
  (one `ls-remote` or the GitHub tags API).

**Order:** 1, 3 and 4 must be live before Persephone can release boards (epic 5 ships). 2 and 5 can land any time.
Removing the ZIPs comes last, in its own Persephone release, once most users run a git-capable Persephone.

**Built in [EPIC-228](../epics/EPIC-228.md)** (changes 2-5; change 1 in EPIC-226). What changed against the plan above:
`size` is written now (Persephone's zip reader and the site ignore it) and filled in for existing entries, so the site
can switch to it whenever the ZIPs go; the ZIP is always built from a commit, also for main-tip versions; tags are read
from the remote, never the local clone; an older version released late adds its history line but keeps the newer
`boards-manifest.json` entry; a pre-release gets a GitHub release but no manifest entry; the workflow also has a manual
trigger, for tag pushes GitHub does not report (more than three tags at once, or a tag on a commit before this change).
The site deploy needs a `SITE_DEPLOY_TOKEN` secret the user creates (steps in the epic). **For epic 5:** push the
release commit and its tag in one `git push --atomic`, or the branch run may tag the commit first and reject
Persephone's annotated tag; a rejected tag push whose tag already points at the same commit is a success.

## Proposed epics

| # | Epic | Contents | Depends on |
|---|---|---|---|
| 1 | **Built-in git** ([EPIC-225](../epics/EPIC-225.md)) | Package dugite-native for Windows and Linux; `git-binary.ts` locator; system-or-bundled rule plus setting; `simple-git` binary option; `git.enabled` on by default; settings page shows the git in use; installer size check; Linux credential store setup | — |
| 2 | **Git catalog engine** ([EPIC-226](../epics/EPIC-226.md)) | Source registry; `catalog.git` clone and refresh (sections 3–4); `catalog.json` reader and tag parsing (semver order, pre-releases); manifest batch fetch; `catalog.json` added to `persephone-boards` with the zip catalog kept | 1 |
| 3 | **Install, update and switch from git** ([EPIC-227](../epics/EPIC-227.md)) | Mapped-folder install; registry fields; in-place update with rollback; adopting zip installs (5a); Board Info Version, Branch and Commit lists; pinned state; permissions re-check on switch | 2 |
| 4 | **Several catalogs** ([EPIC-230](../epics/EPIC-230.md)) | Add, remove and order sources in Settings; Azure DevOps sign-in flow and errors; source shown in the trust dialog and Board Info; editor priority between sources; same-id rule | 2 (UI after 3) |
| 5 | **Publish and release** ([EPIC-229](../epics/EPIC-229.md)) | Publish flow with review and exclude list; the folder becomes a git board in place; Push and Release; rebuild-and-retry; pull requests for protected branches | 3, 6 |
| 6 | **`persephone-boards` and the site** ([EPIC-228](../epics/EPIC-228.md)) | Section 8: `catalog.json`; `boards-manifest.json` kept as the site summary; releases for tags Persephone pushed; workflow on tag pushes; site deploy started from the boards workflow; site reads `size` once the ZIPs go | 2 (step 1); before 5 ships (steps 3–4) |

Epic 1 is useful on its own (git features on by default) and can ship first.

## Testing tasks (after implementation)

- **Linux test task:** after epics 1–3 are implemented, a separate task on the Ubuntu VM (`persephone-vm`) checks the
  bundled Linux git: the .deb's packaging, finding the binary, the Git Credential Manager credential store, a private
  GitHub catalog, install, update and switch. It also checks Publish once epic 5 is in.
- **Azure DevOps test task:** when a team catalog is first set up in Azure DevOps, a task runs the GitHub write tests
  above against it: publish, rebase-and-retry, tag push with the "Create tag" permission, tag push past a branch policy,
  moved and deleted tags, Entra sign-in with the bundled Git Credential Manager. It fixes what differs. The read-only
  checks already passed there (see "What testing showed").

## Open items

1. **Tags and protected branches:** on GitHub, untested on a private repo for plan reasons (see "Write tests on
   GitHub"). On Azure DevOps, part of the Azure DevOps test task. The JSON `{ version, commit }` pointer fallback is
   dropped from the design: every tag operation Persephone needs works on GitHub.
2. **Minimum system git version** for the working-copy features, and whether catalog work may ever use the system git.
   **Decided (EPIC-225):** 2.23.0, the version that added `git switch`, the newest feature the working-copy code uses.
   Catalog work never uses the system git: its measured behaviors hold only for the one bundled build.
3. **Installer size:** accept about +30 MB, or download git on first use, which needs network on first use and a
   checksum list shipped in the app.
   **Decided (EPIC-225):** bundle it. Git is on by default and must work offline and behind a proxy on first launch; a
   first-use download needs its own UI, checksum list, retry path and update channel to save about 15%.
4. **Linux:** Git Credential Manager needs `credential.credentialStore` (secretservice, gpg or cache). Choose the
   default and test on the Ubuntu VM.
   **Decided (EPIC-225):** `secretservice`, written into the bundled git's own system config so a user's
   `~/.gitconfig` overrides it (encrypted desktop keyring, persists, the .deb already depends on `libsecret-1-0`).
   Still to test on the Ubuntu VM.
5. **Index files and the user's folder** (epic 3): the index lives outside the board folder, so a user who moves or
   copies a board folder by hand gets a folder git doesn't know. Treat it like a zip install that lost its registry
   entry (today's pruning), or re-adopt by root.
   **Decided (EPIC-227):** no re-adoption by path. A moved folder is a new root (already a new, untrusted board); its
   old entry is pruned and the prune drops that root's index. A missing index of a known git board is rebuilt from the
   recorded tree, which covers a recloned or cleaned catalog folder.
6. **Data id with several catalogs** (epic 4).
   **Decided (EPIC-230):** the data id stays the folder name; one installed board per id across all sources, so two
   catalogs listing the same id never share a data folder. A second copy is refused until the first is uninstalled.
7. **Big catalog repos:** full blob-less history was 1.2 MB here. A repo with tens of thousands of commits needs a
   measurement, and possibly `--shallow-since` for the source clone, so the Commit list only covers recent history.
8. The remaining questions in US-2288 (install location choice, how a catalog is added, cross-repo boards, branch list
   scope, stash).
   **Partly decided (EPIC-230):** a catalog is added in Settings (URL, branch, optional name) after a trust
   confirmation; adding from a link is not built. The other questions stay open.
