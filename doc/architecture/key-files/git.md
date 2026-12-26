# Key files: Git

Git in main and the renderer: binary, plumbing, panel, tree, diff and working-copy actions. [All areas](../key-files.md).

| Purpose | Files |
|---|---|
| Fetch, SHA-256 verify, and extract the pinned dugite-native Git bundle into the local cache | `/scripts/fetch-git.mjs` |
| Git IPC types | `/src/ipc/git-ipc.ts` |
| Git binary selection and simple-git factories: system or bundled, version floor, environment, working-copy and catalog roles | `/src/main/git/git-binary.ts` |
| Working-copy Git's connection variables (`GIT_SSH*`, `GIT_ASKPASS`, `SSH_ASKPASS`): which are kept (none that runs a repository file) and their redaction in errors | `/src/main/git/connection-environment.ts` |
| Generic main Git plumbing (`runGit`, `withTempIndex`, `pushRefspecs`, output parsers); no board or catalog rules | `/src/main/git/git-output.ts`, `/src/main/git/git-temp-index.ts`, `/src/main/git/git-push.ts` |
| Git runner: `runGit` for catalogs (limits, fetch maintenance apart) and `runWorkingCopy` (only exit 0 is success, `acceptExit` for a normal "no", `withPaths` for path lists) | `/src/main/git/git-runner.ts` |
| Catalog Git command that a limit or signal can end, killing its process tree; its error codes | `/src/main/git/git-transfer.ts`, `/src/shared/git-transfer-error.ts` |
| What "Reset" may destroy (the check before discard: unselected files under a folder that stands at a file, links and junctions, unmerged paths) | `/src/main/git/working-copy-discard-guard.ts` |
| Git working-copy changes (stage, unstage, discard, commit, switch, branch, fetch, push, pull): none throws | `/src/main/git/working-copy-mutations.ts` |
| Git working-copy reads (main; status, refs, ahead/behind, identity, repository detection, and history; NUL-based parsers, none throws; every command goes through `runWorkingCopy`) | `/src/main/git/working-copy-status.ts`, `/src/main/git/working-copy-log.ts` |
| Git catalog mirror, install and adoption: `owningSourceKey`, `isSourceEnabled`, ZIP adoption, reconciliation | `/src/renderer/api/boards/board-git-catalog.ts`, `/src/renderer/api/boards/board-git-install.ts`, `/src/renderer/api/boards/board-git-adoption.ts`, `/src/renderer/api/boards/board-install-path.ts` |
| Git board error mapping (checkout and publish error codes to localized messages) | `/src/renderer/api/boards/board-git-errors.ts` |
| Git renderer API | `/src/renderer/api/git.ts` |
| Watch of one repository folder for an open Git Tree or Git Diff (`GitRepoWatch`, off with `git.enabled`) | `/src/renderer/api/git-repo-watch.ts` |
| Paths touched by stage / unstage / reset, and which resets delete a file | `/src/renderer/components/git-tree/git-change-paths.ts` |
| Git history date formatter (shared) | `/src/renderer/components/git-tree/git-date.ts` |
| Git read error line (one per Git surface) | `/src/renderer/components/git-tree/git-read-error-line.ts` |
| Git ref palette bridge | `/src/renderer/components/git-tree/git-ref-color.ts` |
| Refs-tree builder (Branches/Remotes/Tags nodes, `/`-folding, historical/alpha order) | `/src/renderer/components/git-tree/git-refs-tree.ts` |
| Git refs (branches/remotes/tags) model + fetch / push / pull / ahead-behind | `/src/renderer/components/git-tree/GitBranchesModel.ts` |
| Git changes (status) model + stage/unstage/reset/commit (+ branch, identity) | `/src/renderer/components/git-tree/GitChangesModel.ts` |
| Base of the three Git models: read gate, overtaken answers, error state, busy flags | `/src/renderer/components/git-tree/GitRepoModel.ts` |
| Git Tree model (load/paginate) | `/src/renderer/components/git-tree/GitTreeModel.ts` |
| Native Git Tree view, also used for revision selection | `/src/renderer/components/git-tree/GitTreeView.ts` |
| Git diff L/R side-select cell renderer and owner (`GitTreeView`) | `/src/renderer/components/git-tree/side-select-cell.ts` |
| Swimlane lane layout | `/src/renderer/components/git-tree/swimlane-layout.ts` |
| File diff editor and native revision/diff views | `/src/renderer/editors/file-diff/FileDiffBodyView.ts`, `/src/renderer/editors/file-diff/RevisionPickerView.ts`, `/src/renderer/editors/file-diff/FileDiffToolbarView.ts` |
| File Diff editor (single shared `fileTree` model) | `/src/renderer/editors/file-diff/FileDiffEditor.ts` |
| File-diff editor page composition (toolbar, revisions, and diff body) | `/src/renderer/editors/file-diff/FileDiffEditorView.ts` |
| Git Diff "File History" panel | `/src/renderer/editors/file-diff/GitDiffRevisionsSecondaryView.ts` |
| Git Tree "Diff" bottom panel (changed-file list + inline Monaco diff) | `/src/renderer/editors/git-tree/CommitDiffPanel.ts` |
| Commit-diff panel data loading and generation guards | `/src/renderer/editors/git-tree/CommitDiffPanelModel.ts` |
| Git Tree "Commit" bottom panel (commit metadata + message) | `/src/renderer/editors/git-tree/CommitInfoPanel.ts` |
| Git Tree layout preferences (full-mode column order/widths and bottom-panel height) | `/src/renderer/editors/git-tree/git-tree-preferences.ts` |
| Git "Changes" segment body (stage/unstage/reset + Commit button — buttons, double-click, context menu; header-less) | `/src/renderer/editors/git-tree/GitChangesView.ts` |
| Git panel secondary view: header, refresh, close, Show Git Tree, Changes, Branches and Tags segments (`gitPanelTab`) | `/src/renderer/editors/git-tree/GitPanelSecondaryView.ts` |
| Git Branches and Tags segment: refs trees, current branch, order, reveal, Switch menu | `/src/renderer/editors/git-tree/GitRefsView.ts` |
| Git Tree editor | `/src/renderer/editors/git-tree/GitTreeEditorModel.ts` |
| Git Tree editor view (toolbar + grid + bottom panel) | `/src/renderer/editors/git-tree/GitTreeEditorView.ts` |
| Git-root detection for Markdown wiki links (walk up to nearest `.git`, cached) | `/src/renderer/editors/markdown/detect-git-root.ts` |
| Git Integration settings section (binary preference and active Git status) | `/src/renderer/editors/settings/sections/GitIntegrationSection.ts` |
| Git Tree editor facade (read-mostly: bounded history, refs, changes; no repository mutation) | `/src/renderer/scripting/api-wrapper/GitTreeEditorFacade.ts` |
| Git object-id check (`isGitObjectId`) | `/src/shared/git-object-id.ts` |
