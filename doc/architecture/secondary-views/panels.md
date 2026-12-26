# Existing sidebar panels

The panel editors and the behavior of the Clipboard, Git Tree and Git Diff panels.

## Existing Secondary Editors

| Model | Panel IDs | Pattern | Survival | Created by |
|-------|-----------|---------|----------|-----------|
| `ExplorerEditor` | `explorer` and optional `search` panels | A (separate) | Always survives navigation | `attachExplorer()` or restore |
| `BoardsPanelEditor` | `boards` | A (separate) | Always survives navigation | `ensureBoardsPanel()` / `openBoardsPanel()` (`page-explorer.ts`) or descriptor restore |
| `ClipboardPanelEditor` | `clipboard` | A (separate) | Always survives navigation | `ensureClipboardPanel()` / `openClipboardPanel()` (`page-explorer.ts`), standalone Clipboard page, or descriptor restore |
| `ArchiveEditorModel` | `["archive-tree"]` | B (mainEditor) | Survives if new editor was opened from this archive | A normal open builds the `archive-view` editor (`ArchiveEditor`) |
| `LinkEditor` (links) | `["link-category", "link-tags", "link-hostnames"]` (always all 3) | B (mainEditor) | Survives own-link navigation (`sourceId` = editor id / `link-category` / `link-tag` / `link-hostname`) **or while modified** (a dirty collection survives any navigation so unsaved work is never lost); otherwise removed on external navigation. Overrides `beforeNavigateAway` / `onMainEditorChanged`; the same `modified \|\| own-source` predicate drives `survivesNavigation` (skips the save-prompt). | `adoptHost()` sets `secondaryView = LINK_PANELS` |
| `LinkEditor` (browser bookmarks) | `["link-category", "link-tags", "link-hostnames"]` | B — hosted on `BrowserPanelHost` (not `PageModel`) | Always present while the browser page is open; sidebar is mandatory-open. | `BrowserPanelHost.attach()` — called by `BrowserEditor` during bookmarks init |
| `GitTreeEditorModel` | `["git-changes"]` (label "Git") | B (mainEditor) | **Unconditional survival** — `beforeNavigateAway()` is a no-op, so the panel stays when clicking a changed file or a ref opens its Git Diff (the editor becomes secondary-only). Sole removal path is the panel's manual "x" → `requestClose()` → `page.releaseEditor(this, { dispose: true })` (tears down the whole editor). Also a per-page navigation-singleton (`matchesNavigationTarget` / `onNavigationReuse`): re-navigating to the same repo reuses this instance instead of stacking duplicates. See [Git Tree panel](#git-tree-panel) below for behavior. | `setPage()` sets `secondaryView = ["git-changes"]` on attach (unconditionally, so a session that persisted an older multi-panel array is migrated) |
| `MnemeRootEditorModel` | `["mneme-tree"]` (label wiki) | B (mainEditor) | Survives unconditionally (empty `beforeNavigateAway`); per-root navigation singleton (`matchesNavigationTarget`); removed by the panel's "x" → `requestClose()` | `setPage()` |
| `FileDiffEditor` | `["git-diff-revisions"]` (label "File History") | B (mainEditor) | **Removed on navigation AND editor-switch** — uses the **default** `beforeNavigateAway` (clears `secondaryView`), so the "File History" panel disappears when the page navigates to another file or when the Git Diff is switched back to the Text Editor. The deliberate **opposite** of `GitTreeEditorModel`'s unconditional survival (the panel is meaningful only while its Git Diff is the main editor). | `adoptHost()` sets `secondaryView = ["git-diff-revisions"]` |
| `BoardEditorModel` (+ subclasses) | `["board-secondary:<viewId>", …]` (declared) | Board (see note) | Removed on navigation — base `beforeNavigateAway` clears the derived list; `secondaryViewDefs` is retained so a re-promoted **busy** board re-derives its panels (`onNavigationReuse()`) | Derived from `board-manifest.json` `secondaryViews` and/or `persephone.setSecondaryViews([...])` at runtime |

**Board secondary views** are a distinct mechanism layered on this system: a board declares zero-or-more views, each mapped to a `board-secondary:<viewId>` panel id (an id *family*, not a fixed set). Unlike the built-in editors above — where one registration serves one panel id — the registry resolves the **whole `board-secondary:*` family to one generic component** (`BoardSecondaryView`, prefix-aware `has()`/`get()`), and every panel renders over the **same** board model (so they share `persephone.state.*` and, for content-host boards, the content host). See [Board Secondary Views & Shared State](../editors/board-editor.md#board-secondary-views--shared-state) for the full model (frames, `isMain`, shared-state bridge, automation).

### Clipboard panel

The Clipboard panel is a separate Pattern A panel editor. The normal sidebar orders Explorer,
Search, Boards, then Clipboard through each editor's `panelOrder`, so click order does not change
the composition. The dedicated Clipboard page contains only the Clipboard panel editor. Legacy
Explorer descriptors with `boardsOpen`, `clipboardOpen`, or `hideExplorer` are migrated by
`migrateLegacyExplorerPanels()` into separate panel editor descriptors, including a rewrite of the
active composite panel key. The Tools & Editors registry entry is pinnable and needs only the `clipboard.history` platform feature;
opening it reuses the fixed-ID page rather than creating another tab.

`ClipboardHistoryModel` in `api/clipboard-history.ts` owns history/status state, typed clipboard
IPC calls, event subscriptions, revision and request-generation guards, and the serialized payload
open queue. The panel view owns row DOM, focus, confirmations, and panel-specific toast handling.
The AiVision clipboard node uses the same model for fresh snapshots and raw remove/clear calls but
does not start monitoring, so reading stored payloads does not enable the live listener.

It lists stored history metadata and routes a selected payload through the host page's normal
`openRawLink` pipeline, so `.txt`, `.html`, `.png`, and `.files.txt` payloads use existing editors
rather than a clipboard-specific editor. A file list is one absolute path per line in
`<id>.files.txt`; its `dropEffect` is carried by `ClipboardHistoryItem`, and earlier `.json`
payloads remain readable. The AiVision `clipboard.read(id)` contract returns file items as
`string[]`.

The selected row is persistent navigation state (`selectionStyle: "focus"`) identifying the item
shown by the host page. Rows use the shared file-icon resolver with synthetic `.txt`, `.png`, and
`.html` inputs for text, image, and HTML items; heterogeneous file lists use the resolver's generic
extensionless file icon. The preview is the row label, followed by an outlined local-calendar time
badge (`HH:mm` for today and `-Nd HH:mm` for older dates, with a matching tooltip). The badge and
per-row Copy action share one trailing slot and swap on hover or focus, so the row does not shift.

Arrow Up/Down are handled by a capture-phase listener on the panel: each changed press steps from
the selected row, selects it, and opens it through the same host route as a click. The ListBox active
index follows selection only, so hover does not open a row or leave a stale active highlight. Opens
are serialized in strict FIFO order and ignore queued work after disposal; selection claims list
focus and completed opens restore it. Home/End/Page keys and Enter remain on the ListBox's normal
keyboard path. Copy-back triggers a fresh capture, so the panel follows the copied content to the
new top row. Removal, clearing, and listener-health/restart actions remain owned by the panel view
and the main clipboard service.
When history is disabled, the panel shows the Settings affordance and suppresses Restart while
stored rows and their clear/remove/copy/navigation actions remain available. Closing the panel
clears the Clipboard panel's contribution; if this leaves an editorless page with no composed panels,
PageModel closes that sidebar-only page after the dispatch completes.

### Git Tree panel

`GitTreeEditorModel` hosts **one** panel next to the commit graph — `"git-changes"` (label "Git") — composed over focused submodels (`changes`, `branches`, plus `gitTree` for the graph), mirroring how `BrowserEditor` composes submodels. All share the editor's repo root and refresh path. The panel body is split into three segments by an in-body `SegmentedControl` (`Changes` / `Branches` / `Tags`, default `Changes`); the active segment is persisted as `gitPanelTab` in the editor descriptor so it survives navigation + restart.

The panel is assembled from a container plus three header-less segment bodies:
- `GitPanelSecondaryView` — the registered panel: owns the shared `SideBarPanelHeaderView`, the segment `SegmentedControl`, and the segment-switch wiring.
- `GitChangesView` — the `Changes` segment (working-tree status).
- `GitRefsView` — the `Branches` (`show="branches"`) and `Tags` (`show="tags"`) segments.

**Reads.** The three submodels extend `GitRepoModel` (`components/git-tree/`), which owns the settings and probe gate, drops overtaken answers and holds the error state; a subclass says only how to load and what "empty" is. A failed read keeps the last lists of the same repository and sets `error`, which each surface (Changes, Branches / Tags, history, Diff tab, Revisions) shows as one line (`git-read-error-line.ts`) until the next good read, with no toast. Normal states (no repository, no commits, detached HEAD, no upstream) are not errors. The history model remembers how much was asked for, so reload, "Load more" and "Load all" are one request for that amount; a watcher read passes the listed history's `refsKey`, and an `unchanged` answer writes nothing, so selection and scroll position stay.

**Working-copy Git (main).** Every command goes through `runWorkingCopy` (`main/git/git-runner.ts`): only exit code 0 is success, and a caller accepts a normal "no" by its code (`acceptExit`), never by a blanket `catch`. Path lists are built only by `withPaths` (literal pathspecs after `--`). Reads parse NUL-separated output; status, refs, log and commit-file results carry `error` when Git could not be read. Every command gets fixed `-c` settings for the display options that would change what the parsers read, and Git keeps the user's SSH and password programs from the environment (`connection-environment.ts`), redacted in `GitFailure`. Catalog Git keeps none of those.

**Multiple repos coexist.** Opening a second repo's `.git` creates a second `GitTreeEditorModel`, so the page shows one panel per repo (distinct composite keys — see [composite panel keys](mechanism.md#composite-panel-keys)). Each header leads with the repository name (`model.repoName`) rendered as an outlined `Tag` badge — mirroring the Git Tree editor toolbar — to disambiguate.

**Header.** Title is a static `Git (<n>)` where `<n>` is the unique changed-file count — the union of the unstaged + staged repo-relative paths, so a partially-staged file (present in both lists) is counted once; it reads plain `Git` when there are no changes. The count lives in the header (not a segment) so it stays visible while the panel is collapsed, letting the user spot which repos have changes without expanding each one. The header carries **Refresh**, the editor's sole manual **"x"** close (`requestClose()` — tears down the whole editor), and the **"Show Git Tree"** promote-to-main zone (`model.showGitTree()`). The **"AZ"** sort toggle lives in the body toolbar next to the SegmentedControl and shows only for the `Branches` / `Tags` segments.

**Commit-graph row context menu.** Right-clicking a commit row in the graph offers "Switch to Branch" and "Switch to Remote Branch" for the refs on that row, "Switch to Commit" when the row has no local branch, and **"Create branch here…"** (`createBranchAt` → name prompt → `git switch -c <name> <commit>`, creating + checking out a branch at that commit; invalid/duplicate names toast). Single-commit only — disabled on a multi-row selection.

**Visibility-aware refresh.** A `GitRepoWatch` (`api/git-repo-watch.ts`: recursive, debounced 500 ms, off without
`git.enabled`) on the repo root, set in `syncGitTree()` and disposed in `dispose()`, drives `onRepoChanged()` on any repo change — including edits, staging, commits, and checkouts (the watch covers `.git`). It and the full `refresh()` always reload `changes` (the header count needs it, also while the panel is collapsed), reload the **currently-visible** graph and refs, and mark those two stale when hidden (the watcher's reload waits for a running read and keeps an unmoved history); a stale surface reloads lazily when next revealed. Visibility is segment-aware: the `branches` submodel (shared by `Branches` and `Tags`) only when one of those segments is active. Switching segments (`setGitPanelTab`) and expanding the panel (`onPanelExpanded`) both reload the `branches` submodel if it is now shown and went stale while hidden. To keep the watch loop-free, the reads (`git status`, `git for-each-ref`) run with `GIT_OPTIONAL_LOCKS=0` (`main/git/git-runner.ts`) so they never rewrite `.git/index` and re-trigger the watcher.

#### The Git Diff follows the repository

`FileDiffEditor.refresh()` reads `hasStaged`, the commit list and the moving revisions (`staged`, `head`) again. The
History panel's Refresh, `openChangeDiff` on the diff that is already shown, and a `GitRepoWatch` on
`GitRepoInfo.commonDir` call it. That folder holds the index and refs, also for a submodule or linked worktree. A
chosen commit stays; the default left side follows the staged state while the right side is Unstaged. A `head` or `commit` side of a
renamed file carries the file's name at that revision in `RevSel.path`.

#### `Branches` / `Tags` segments (`GitRefsView`)

A refs tree built by `git-refs-tree.ts` (`buildRefsTree`) from the `GitRefs` DTO, with three fixed roots: **Branches** (local, with `/`-folder nesting), **Remotes** (one node per remote, branches nested), and **Tags** (flat). `GitRefsView` renders a subset by segment: `show="branches"` shows the Branches + Remotes roots; `show="tags"` shows the tag leaves flat.

- **Active branch** reads head-green (`REF_COLOR.head`) — icon + label — matching the graph's current-branch decoration; no selection background.
- **Ordering** is historical (most-recent-first) by default; the body-toolbar **"AZ" toggle** switches to alphabetical (persisted as `branchesAlphabetical` in the editor descriptor, shared by both ref segments). The refs read (`main/git/working-copy-status.ts`) sorts refs by committer/creator date; `buildRefsTree(refs, alphabetical)` either preserves that order (folders interleave by most-recent member) or sorts by name.
- **Hover** highlight uses the `Tree`'s controlled `activeIndex` / `onActiveChange`.
- **Click-to-reveal:** clicking a ref focuses its commit's "Comment" cell in the graph (`GitTreeModel.revealRef` via the registered `DataGridInstance` handle from `setGrid`); if the ref's tip isn't among the loaded commits, the last row is focused so "Load more / Load all" is in view. Guarded by `isTreeVisible()` (the grid is mounted only when the Git Tree is the page's main editor).
- **Switch context menu** (right-click a leaf): "Switch to Branch" (local; current branch disabled), "Switch to Remote Branch" (creates/reuses a local tracking branch), or "Switch to Tag '<name>' Commit" (detached HEAD at the tagged commit). All call `model.switchTo()`.

#### `Changes` segment (`GitChangesView`)

The working-tree view: unstaged (top) + staged (bottom) `FileGrid`s split by a `Splitter`.

- **Stage / unstage / commit.** A bar above the Staged grid carries a "Commit" button (left) + the stage/unstage arrows (right). Commit opens the modal `showCommitDialog` (`api/dialogs/CommitDialog.ts`, view `ui/dialogs/CommitDialogView.ts`) — an editable branch field, required unless HEAD is detached (red border when a required one is empty, via the UIKit `Input` `invalid` prop) + editable author Name/Email (prepopulated from git config) + message. The author identity is applied as a per-commit `-c` override (no config file is written); a second action button, **Commit & Push**, commits and then pushes.

  The dialog **drives the commit itself** and is git-agnostic: the caller injects an `onAction` callback (which calls `model.changes.commit(message, identity, branch, openedBranch)`), and the dialog gates closing on it via `TDialogModel.canClose` — staying open on failure (e.g. an invalid or duplicate branch name) for a fix-and-retry, closing only on success, with its action buttons disabled while in flight (`committing`). The model compares the field with the branch checked out at that moment: the same name commits to it (an empty one keeps a detached HEAD detached); another name creates **and checks out** that branch first (`git switch -c`, which carries the staged index). If the field was not touched and HEAD moved while the dialog was open, nothing is committed and the user is told. The dialog compares the edited value against the open-time branch (`originalBranch`) and relabels the action button **"Create Branch & Commit"** in that case (the button's action identity stays `"Commit"`).
- **Stage/unstage/reset** are also available via double-click and a right-click context menu on the file grid (`FileGrid`). `git-change-paths.ts` says which paths a change touches (only the unstage of a rename also names the old path) and which resets delete the file (`?`, unstaged `A`). `working-copy-discard-guard.ts` refuses the whole reset before anything changes when it would destroy a file the user did not select.
- **Single click opens the file's Git Diff** in the page (`openChangeDiff(change, list)`). The list the click came from picks the preselected comparison: the **Staged** list opens `Last commit (HEAD) ↔ Staged` so a fully-staged file shows real changes; the **Unstaged** list keeps the editor's default `Staged ↔ Unstaged`. The selection rides the link pipeline (`diffFrom`/`diffTo` hints) — no direct editor call.

The File Diff "File History" panel (`["git-diff-revisions"]`) shows the file's filtered commit history with synthetic Unstaged/Staged rows + per-row L/R (from/to) side-select toggles bound to the editor's single `from`/`to` state. The same `from`/`to` can be **preselected when the diff opens** via the `diffFrom`/`diffTo` link hints — e.g. opening a commit's changed file in a new tab as `previous commit ↔ selected commit`. The editor exposes `applyDiffRevisions(from, to)`, consumed once on a fresh build and a given `from` sets `fromIsDefault` to false, and `applyRepoFacts` replaces only a default left side, so an explicit selection is never overwritten.
