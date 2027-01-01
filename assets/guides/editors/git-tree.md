---
title: "Git Tree"
audience: both
summary: "Repository history and Git status with refs, changes, commits, panels, and navigation."
editorId: "git-tree"
---

# Git Tree

Git Tree is the repository history and status editor. It combines commit history, branches and tags,
working-tree changes, and Git actions in panels around the main view.

## How to Open

Git Integration is on by default. Click a recognized repository's
`.git` row in File Explorer. The row opens Git Tree directly; its separate **Open Git Tree** button
is no longer needed. Use the Editor switch in the page toolbar to choose **Folder View** when you
need to browse the `.git` folder's own contents, then switch back to Git Tree. Persephone includes
Git. By default, working-copy operations use a suitable system Git when available and otherwise
fall back to the bundled Git. Choose **Git for working copies** in [Settings](../screens/settings.md)
to use Automatic, System git, or Bundled git; the section shows the executable in use and its version.

## Layout

```
+---------------------------------------------------------------------+
| [Page nav] [Back][Forward] [Repository tag] [Pull] [Push] [Refresh] [Switch] |  Git toolbar: history and repository actions left; refresh and switch right
+---------------------------------------------------------------------+
| [Commit history]                                                    |  Git content below the toolbar
| [Commit] [Diff]                                                     |  bottom Git panel tabs
| [selected commit]                                                   |  details or diff below the tabs
+---------------------------------------------------------------------+
```

### User-facing label → `elements` name

- Pull → `git-tree-pull`
- Push → `git-tree-push`
- Refresh → `git-tree-refresh`
- Read error line → `git-history-error`
- Commit/Diff → `git-tree-bottom-tab-select`
- Page navigation and Editor switch → no entry: shell-owned controls
- Repository rows, commits, refs, and changed-file rows → no entry: repeated Git content

### When no repository is loaded

```
+---------------------------------------------------------------------+
| [No repository message]                                             |  no-repository state below the toolbar
+---------------------------------------------------------------------+
```

### When a commit is selected

```
+---------------------------------------------------------------------+
| [Commit history]                                                    |  upper panel, with the commit selected
| [Commit details]                                                    |  bottom panel
+---------------------------------------------------------------------+
```

### When the bottom Diff tab is selected

```
+---------------------------------------------------------------------+
| [Commit] [Diff]                                                     |  bottom Git panel tabs at the top of the panel
| [Selected commit diff]                                              |  selected commit diff below the tabs
+---------------------------------------------------------------------+
```

### When the Pull or Push menu is open

```
+---------------------------------------------------------------------+
| [Pull or Push menu]                                                 |  transient Git action menu beside the toolbar
+---------------------------------------------------------------------+
```

### Drawn controls without `elements`

- Page navigation and Editor switch — no entry: shell-owned controls are addressed by the shared chrome.
- Repository rows, commits, refs, changed-file rows, and Pull/Push menu items — no entry: repeated content or transient actions.

## History and changes

Inspect commits, branches, and tags; switch branches or commits; fetch, pull, and push; and stage,
unstage, reset, and commit files. The Changes tab separates Unstaged and Staged files and opens a
selected file in Git Diff. A file with a merge conflict shows as `!` in both lists; resolve it before you
reset it. A rename that is not staged shows as two rows: the old name deleted and the new name added.
The commit panel shows commit metadata and an inline diff of changed files.
Multiple repositories can have independent Git panels. Refresh is automatic after repository changes.
Loaded history, the selected commit and the scroll position stay; the history is read again only when
branches, tags or HEAD change, or when you press Refresh or run a Git action here.

In the Commit dialog, type another name in the branch field to create that branch and commit on it. On a
detached HEAD the field is empty; leave it empty to commit without a branch. If a commit fails after the
new branch was created, press Commit again to commit on that branch. If the branch was switched elsewhere
while the dialog was open and you did not change the field, nothing is committed.

## Remembered layout

Git Tree remembers the commit-history column widths and order, along with the height of the lower
Commit/Diff panel. These choices seed new Git Tree pages, while an existing page keeps its own
layout when you return to it.

## Agent API

After narrowing `page.editor.id` to `git-tree`, the `GitTreeEditor` facade exposes repository and
panel state. Verified elements include `git-tree-refresh`, `git-tree-bottom-tab-select`,
`git-tree-pull`, and `git-tree-push`. Git Diff and Git Integration details are in their corresponding
guides and [Settings](../screens/settings.md).

## Errors and limits

No Git features appear while Git Integration is disabled or the selected Git executable is
unavailable. Check the Git Integration status in Settings to see which executable Persephone found
and why a fallback or probe failed. A repository must be open for history and working-tree
operations; a failed pull or push leaves the repository state for inspection and reports the Git error.
A Git command that fails, also because of a hook, is reported as failed. A pull that leaves conflicts is
reported with the conflicting files. When Git cannot read the repository, a red line shows Git's message
and the last lists stay until a read succeeds. Reset changes only the selected files and refuses when it
would delete a file you did not select.

Fetch, pull and push use `GIT_SSH`, `GIT_SSH_COMMAND`, `GIT_SSH_VARIANT`, `GIT_ASKPASS` and `SSH_ASKPASS` from the environment that Persephone was started with (restart Persephone after you change one). A value that names a file by a relative path is not used, and neither is a `GIT_SSH_COMMAND` with shell operators or variables.
