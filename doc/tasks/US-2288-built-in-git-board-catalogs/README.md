# US-2288: Built-in git and git-based board catalogs

**Status:** Completed 2026-12-07 (all six epics built). Investigated 2026-12-06. Test results, the proposed design and six proposed epics (the sixth covers `persephone-boards` and the
site) are in
[git-board-catalogs-roadmap.md](../../reviews/git-board-catalogs-roadmap.md). Where the two differ, the roadmap wins.
Epic 1 (built-in git) is [EPIC-225](../../epics/EPIC-225.md). Epic 2 (git catalog engine) is [EPIC-226](../../epics/EPIC-226.md). Epic 3 (install, update and switch from git) is [EPIC-227](../../epics/EPIC-227.md). Epic 6 (`persephone-boards` and the site) is [EPIC-228](../../epics/EPIC-228.md). Epic 5 (publish and release) is [EPIC-229](../../epics/EPIC-229.md). Epic 4 (several catalogs) is [EPIC-230](../../epics/EPIC-230.md).
It changes these notes in four places: no worktrees (git maps the board's repo subfolder straight onto today's
install folder, so the root never moves), a catalog `path` that must end in the board id, release tags in the
`<id>-v<semver>` form `persephone-boards` already uses (existing zip installs are adopted with no reinstall), and
publish turning the board's own folder into a git board in place (no board move). The next step is writing the
epic documents. Each task then needs the full investigation and plan required by
[agents-common.md](../../agents-common.md) ("Creating a new task").

## Goal

1. Ship git inside Persephone so the git features work with no git installed and can be turned on
   by default.
2. Replace the zip-based board catalog with git repositories: a catalog is a repo plus a branch, a
   board is a folder in it, and the user can add more catalogs (for example a team catalog in an
   Azure DevOps repo) next to `persephone-boards`.
3. Let a user publish a board they built to a catalog from inside Persephone, and push later
   changes from the same folder.

## Why

- Today the git features need a git install (`src/main/git-service.ts` runs the git command line
  through `simple-git`), so they cannot be on by default.
- `src/main/published-boards-service.ts` reads only
  `raw.githubusercontent.com/andriy-viyatyk/persephone-boards/<branch>/boards-manifest.json`. A team
  cannot have its own catalog.
- Publishing means building a zip and writing `archive.url/size/sha256` into the catalog and each
  board's `versions-manifest.json`. A plain repo would be simpler for board authors.

## Design notes (proposals, not decisions)

### Built-in git

- **Recommended: bundle a real git binary with `dugite`** (the package GitHub Desktop uses).
  `simple-git` accepts a `binary` path, so `git-service.ts` stays as it is. Use the system git when
  it is installed (keeps the user's config, credential helpers and hooks), the bundled one
  otherwise, and offer a setting to override.
- **Rejected for the working-copy features: `isomorphic-git`.** HTTPS only (no SSH), token-only
  auth, and a known Windows problem where files show as modified under `core.autocrlf=true`
  (isomorphic-git issue #1275). It could still serve catalog downloads, but one git for both jobs is
  simpler.
- **Rejected: our own git client or libgit2 bindings** (nodegit, es-git): a large protocol and pack
  format to reimplement, or a native module to rebuild for every Electron version.
- **Azure DevOps sign-in decides a lot.** Corporate Azure DevOps orgs often restrict personal access
  tokens; real git with Git Credential Manager handles Microsoft Entra sign-in. Check whether
  dugite's Windows build includes Git Credential Manager. If it does not, Persephone supplies
  credentials through `GIT_ASKPASS` (as GitHub Desktop does), possibly from an Entra sign-in in its
  own browser.

### Catalog format

- The catalog repo has one JSON file in its root that only lists the boards:
  `{ schemaVersion, boards: [{ id, path }] }`. `path` is the board folder relative to the repo root.
- **Versions are git tags (proposed).** A release is a tag on the commit being released, named per
  board because one repo holds many boards: `<boardId>/v<semver>`, for example
  `weekly-report/v1.4.0`. The latest release is the highest semver tag for that board. Annotated
  tags carry the date and release notes, which replaces each board's `versions-manifest.json`.
- Why tags rather than a `{ version, commit }` pointer in the JSON:
  - Release is one action (create and push a tag) with no extra commit. A pointer in the JSON can
    never name the commit it is committed in, so every release would need a second commit.
  - `git ls-remote --tags <url> "refs/tags/<boardId>/*"` lists every release with its commit
    without cloning anything. This is the update check and the Board Info version list.
  - A protected branch does not block a tag push (Azure DevOps has a separate "Create tag"
    permission), so a release does not need a pull request.
  - A tag can point at a commit on any branch.
- Keep the `{ version, commit }` pointer in the JSON as the fallback in case the investigation
  finds tags unusable (permissions, hosts).
- At a tag, the version in `board-manifest.json` must equal the tag's version; a mismatch is shown
  as an error, not installed.
- Everything else (name, file masks, editor kind, localized text, screenshot) is read from
  `board-manifest.json` at the release commit, not copied into the catalog. Today's catalog keeps a
  second copy of this metadata.
- On install, store the source, the tag, its commit and the board folder's **tree hash**.
- **Tags can be moved or deleted** (force push). If an installed release's tag now points at a
  different commit, Persephone does not update silently: it shows the change and runs the
  permissions check as for an update. A deleted tag leaves the installed board as it is.
- Git checks every object it downloads by its hash, which replaces the archive `sha256`.

### Download only the board folder (no full repo)

- A blob-less, shallow, sparse clone (`--filter=blob:none --depth 1 --sparse --no-checkout`), then
  `git fetch --depth 1 origin <commit>` and `git sparse-checkout set <path>`, downloads only the
  files of that one folder. The working tree holds only the board folder; the `.git` folder holds
  commit and tree objects for that one commit, which are small.
- Git cannot map a repo subfolder to the root of a working tree. The board ends up at
  `<worktree>/<path>/`, not at `<userData>/data/boards/<id>`.
- **One working tree per installed board, not one per catalog.** Each board can sit on its own
  branch or commit (see "Branches and versions on Board Info"), and one shared checkout would move
  every board at once. Proposal: one shared object store per catalog source, plus one
  `git worktree` per installed board, sparse to that board's path, for example
  `<userData>/data/board-sources/<sourceId>/<boardId>/<path>/`. Git refuses to check out the same
  branch in two worktrees, so installed boards that only follow releases sit on a detached commit;
  a board gets a local branch only when the user starts editing it.
- Commits and pushes work from a sparse checkout; files outside the checked-out folder are not
  touched.

### Publish from Persephone

Proposed flow:

1. The user builds a board in a local folder and chooses **Publish to catalog**.
2. They pick a catalog source and branch. Persephone proposes `boards/<id>` (or a root folder the
   catalog declares) and checks that the path and the id are free in the catalog.
3. Persephone makes a sparse clone of the catalog limited to that path, copies the board in, and
   shows the files and the diff for review (board data, sample databases or secrets must not go
   out by accident; this needs an exclude list).
4. One commit adds the board folder and its `{ id, path }` entry in the catalog JSON. Push, then
   create and push the tag `<boardId>/v<version>` on that commit.
5. The local board moves into the clone (with the user's consent) so the folder is under git. The
   existing Changes view finds the repo by walking up from the folder.
6. Later changes: **Push** sends work in progress without releasing it. **Release** bumps the
   version in `board-manifest.json`, commits, pushes, then tags that commit and pushes the tag.

Things this flow must handle:

- **Protected branches.** Azure DevOps and GitHub branches often require pull requests. Publishing
  would then push a branch and open a pull request (through the host's REST API), or the catalog
  uses an unprotected branch.
- **Someone else pushed first.** Fetch and rebase before push; with a sparse clone, git downloads
  the missing objects on demand.
- **Moving the board.** The board's data id, trust record and settings key must survive the move.

### Team work on branches

Several developers can change the same catalog board, each on their own branch:

- A developer creates a branch for the board (from Board Info or the Changes view), edits, commits
  and pushes it. Merging into the release branch happens outside Persephone (a pull request in Azure
  DevOps or GitHub). Persephone does not need a merge UI.
- After the merge, someone runs **Release** on the merged commit, which bumps the version and pushes
  the tag. Users of the catalog see only releases. Because a tag can sit on any branch, a team can
  also release from a branch (for example a hotfix) without merging first.

### Branches and versions on Board Info

Board Info already lists published versions and installs a chosen one
(`BoardInfoEditorModel.installBoardVersion()` → `boardLifecycle.installVersion()`, which waits
until the board is idle). For a git catalog board it would offer:

- **Version:** the board's tags (`<boardId>/v*`), newest first, with date and notes from the
  annotated tag. Picking one checks out the tagged commit in the board's worktree. The list needs
  no history, only `git ls-remote --tags`.
- **Branch:** the remote branches that contain the board folder. Picking one checks out the branch
  tip, so a tester can try a colleague's branch before it is merged.
- **Commit:** any commit that touched the board folder (`git log -- <path>`), for going back to a
  state that was never released.
- **Status line:** "release 1.4.0", "branch feature-x at a1b2c3d" or "commit a1b2c3d", plus local
  uncommitted changes if any.

Rules this needs:

- **History must be available for the Branch and Commit lists** (tags need none). A depth-1 clone
  has no history. Fetch the history of commits and trees but no file contents (for example `--filter=blob:none` without `--depth`, or
  `--filter=tree:0`), and download a commit's files only when it is checked out. Check the cost on
  a large Azure DevOps repo.
- **Updates.** A board on a release follows the catalog and is offered updates. A board switched to
  a branch or a non-release commit is pinned: no update offers, and a clear "back to the latest
  release" action.
- **Uncommitted changes.** Switching with local changes is blocked until the user commits or
  discards them (or Persephone stashes them; to decide).
- **Trust.** A branch or older commit can declare different permissions in `board-manifest.json`.
  Switching goes through the existing "Board permissions changed" check, as an update does today.
  Unreleased branches are code nobody released, so the switch should say that.
- **Board data.** The board's data and settings stay with the board identity, not the commit, so
  switching versions keeps them. A version that changes the data format is the board's problem, as
  it is with updates today.

### Several catalogs

- Namespace installed boards by source; two catalogs can use the same board id.
- Decide which source wins when two catalogs offer an editor for the same file mask.
- Adding a catalog is a trust decision (boards run code with permissions, EPIC-119). The Trust
  board dialog shows the board's source; per-board permissions stay as they are.
- `persephone-boards` moves to the new format. Keep the zip reader for a transition period. The
  catalog reader and source registry belong in `src/shared/board/` and the board registries
  (refactoring guardrail 2).

## Investigation plan

- Use a real Azure DevOps repo: ask the user for the path of one of their local Azure DevOps
  clones. Do not write the repo, project or organization name into this repo's documents. Only
  read from it (`ls-remote`, fetch); test pushes and publishing only in a scratch repo created for
  the purpose, never in a project repo.
- Check on Azure DevOps and GitHub: fetch of an arbitrary commit by hash, blob-less partial clone,
  sparse checkout, protocol v2, listing tags by prefix with `ls-remote`, and who may create and
  push tags (Azure DevOps "Create tag" permission, GitHub tag protection rules).
- dugite: installed size per platform, how electron-builder packages it (asar unpack), Linux
  support, whether Git Credential Manager is included, licensing.
- Azure DevOps sign-in from Persephone on a managed Windows laptop: Git Credential Manager versus
  `GIT_ASKPASS` with an Entra token.
- Which code reads the catalog and installs boards today (`published-boards-service.ts`,
  `board-download-service.ts`, the board registries in `src/shared/board/`) and what moving a board
  folder breaks (`board-data-id`, `board-root-hashes.ts`, trust records).

## Open questions

1. System git first, or always the bundled git?
2. Where installed catalog boards live, and whether the user can choose.
3. Pull request flow for protected branches: in scope for the first version or later?
4. How a user adds a catalog: URL plus branch in Settings, a link, or both.
5. Remove or keep the zip format after `persephone-boards` moves.
6. Should a catalog be able to list boards from other repos, or only its own folders?
7. Switching with uncommitted changes: block, or stash automatically?
8. Branch list on Board Info: every remote branch that contains the board folder, or only branches
   that changed it?
9. Tag naming: `<boardId>/v<semver>` as proposed, or something else? Are pre-release tags
   (`v1.5.0-beta.1`) shown, and offered as updates only to users who opt in?
10. Tags versus the JSON pointer: confirm tags work on both hosts (create/push permission, listing
    with `ls-remote`), then drop the pointer fallback.

## Acceptance criteria (draft)

- Git features work with no git installed and are on by default.
- The user can add a GitHub or Azure DevOps repo plus branch as a board catalog, including a
  private Azure DevOps repo with Entra sign-in.
- Installing a board from a git catalog downloads only that board's folder at its latest release
  tag, and a new release tag is offered as an update.
- A user can publish a local board to a catalog they can push to, then release later changes from
  the same folder.
- Board Info lets the user switch a catalog board between released versions, remote branches and
  back to the latest release; a board off the release line is not offered updates.
