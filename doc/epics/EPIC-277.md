# EPIC-277: Trees, links and Git views (code review round two)

## Status

**Status:** Completed
**Created:** 2026-12-24
**Completed:** 2026-12-24

## Overview

Roadmap item 1.4 of the [2026-12-24 code review](../reviews/code-review-2026-12-24.md) (details:
[09-editors-tools.md](../reviews/code-review-2026-12-24/09-editors-tools.md) and
[01-main-services.md](../reviews/code-review-2026-12-24/01-main-services.md)). The Explorer, link collections, file search and the Git views act on
exactly what the user sees, and show what is on the disk and in the repository now. Small findings of the two reports about the same parts, which no
roadmap line names, are done with them.

## Goals

- Delete, copy, cut and drag act only on selected rows that are shown, and the delete question names them.
- A folder that is a link is shown as a folder with a link mark. Deleting it removes the link only, and no walk loops through it.
- A drop has one target path; importing into a Mneme folder works and asks before it replaces a document.
- In a link tree only a category is a directory. Categories have one normal form. Links are imported in their order and can be dragged in a
  collection that was never saved.
- File search excludes exactly the folders that the user names, and its results can always be collapsed.
- The Git Diff shows the current "Staged" and "HEAD" text. The history does not depend on the user's Git output settings.
- Fetch, pull and push use the user's SSH and password program; no repository or board gets a new way to run a program.
- Folder view modes set in two windows are both kept.

## Linked Tasks

| Task | Title | Findings | Status |
|------|-------|----------|--------|
| [US-2577](../tasks/US-2577-tree-projection-shown-selection/README.md) | One projection of the tree; actions take only the rows that are shown | EDT2-4, B12 | Done |
| [US-2578](../tasks/US-2578-folder-links-in-trees/README.md) | Links to folders are shown as folders | EDT2-B4 (display half) | Done |
| [US-2579](../tasks/US-2579-one-drop-target-path/README.md) | One kind of target path for a drop | EDT2-2, B5 | Done |
| [US-2580](../tasks/US-2580-link-tree-categories/README.md) | Link collections: directories, categories, order, drag | EDT2-3, B7, B8, B9, B10 | Done |
| [US-2581](../tasks/US-2581-file-search-results-exclusions/README.md) | File search: collapse results, exact exclusions | EDT2-B3, MAIN2-B3 | Done |
| [US-2582](../tasks/US-2582-git-diff-follows-repository/README.md) | The Git Diff follows the repository | EDT2-B6 | Done |
| [US-2583](../tasks/US-2583-git-user-connection-settings/README.md) | Git runs with the user's connection programs and a fixed output format | MAIN2-B4, B5 | Done |
| [US-2584](../tasks/US-2584-shared-folder-view-modes/README.md) | Folder view modes are shared between windows | EDT2-B11 | Done |

## Design (binding for the tasks)

### US-2577: projection and shown selection

- `TreeProviderViewModel` gets `project(tree)` (filter and expansion) and `publish(tree, { selection })` (snapshot, state, folder watches). The rules for the
  selection are named options: keep all, keep what still exists, keep what is shown. The watch controller calls `publish(tree)` and loses its
  getters for search text, links and expansion.
- **An action takes only rows that are rendered now:** in the shown (filtered) tree *and* with every ancestor open. A row can also be hidden because
  a filter was cleared and its folder closed again. The selection itself stays, so the rows are selected again when they are shown again.
- One getter answers this for Delete, copy, cut, drag, the plural menu, rename and paste.
- **The question about several items names them**: up to five names and "and N more", as the second question already does. Two equal names are told
  apart by their folder. This holds for the bin and for direct deletes, in the tree and on the folder page.
- Delete prunes nested items with `pruneProviderItems`, as the menu and copy do.

### US-2578: links to folders

- `FileTreeProvider` follows a link (symbolic link or junction) with an asynchronous `stat`, all links of one folder at the same time and with a time limit,
  so that a link to an unreachable share does not block the window. A link to a folder is a directory item with `isLink`; a broken link, or one that
  did not answer in time, stays a file row.
- The row, the folder page and the tooltip show that it is a link.
- **Deleting the link never deletes its target**: checked for the Recycle Bin, for "Delete permanently" and for a selection that holds the link and
  rows inside it.
- Every code that walks a provider or a folder recursively is listed in the task document and judged: it does not follow links, or it cannot loop.

### US-2579: drop target

- `TreeDropTarget.importCategory` goes; imports get `target.path`, the provider's list path. `MnemeTreeProvider.list` accepts an address or a
  `mneme://` href like its other methods, because `importFiles` can be called by scripts.

### US-2580: link collections

- `linkToItem` returns `isDirectory: false`; `isLinkCategory` goes. The saved flag stays in the file and is read from the collection where it matters
  (icon, Link facade, drag into another collection).
- `normalizeCategory` in `link-collection.ts` is used by `parse` and by every mutation: trimmed, no slash at the ends, no empty part. Loading alone writes nothing.
- `addMany` keeps the order of the items.
- The drag identity is asked for at the moment of the drag: the file path of the collection, else the editor id.
- `LinkCollection` keeps top-level keys of the file that it does not know.

### US-2581: file search

- The result rows stay outside reactive state everywhere; `ExplorerEditorModel` keeps them in its plain field. Collapsed files are a `Set` in the model, not a flag on
  the row. What is saved with the page stays as it is.
- A simple exclude name is compared with whole folder names only. Enter cancels the waiting search, so it runs once.
- The walk does not follow links; a test with a link to a parent folder proves it.

### US-2582: Git Diff

- `FileDiffEditor.refresh()` reads `hasStaged` again and raises a counter; a side whose kind is `staged` or `head` resolves again. It is called by the panel's
  Refresh, by a watch of the repository's Git folder and by opening the same change again. The watch has one owner with the one that the Git Tree has.
- A side with a chosen commit does not change. Text typed into the right side is never replaced by a refresh.
- A renamed file opened from a commit in a new tab compares with its old path.

### US-2583: Git process

- Working-copy Git keeps a short named list from Persephone's own environment: `GIT_SSH`, `GIT_SSH_COMMAND`, `GIT_SSH_VARIANT`, `GIT_ASKPASS`,
  `SSH_ASKPASS`. Everything else that is dropped today stays dropped, and catalog Git keeps the full filter.
- **Why this opens no new way:** the values come only from the environment in which the user started Persephone, never from a repository, a board or a
  setting. `GIT_SSH_COMMAND` and `GIT_ASKPASS` win over the repository's `core.sshCommand` and `core.askPass`; `GIT_SSH` and `SSH_ASKPASS` lose against them,
  as the default `ssh` does today. So a repository's configuration never gets more influence than now.
  A program or file given as a relative path with a folder in it would be looked up in the repository: such a value is dropped.
  The task document checks each variable, and `simple-git` gets a permission only for a variable that is really set.
- No value of these variables goes into a log or an error text.
- Output settings of the user (`log.showSignature` and any other that is shown to break a parser) are fixed in one place in the runner. `parseLog` refuses a
  hash that is none.

### US-2584: folder view modes

- `folderViewMode.json` moves to `WatchedDataFile`; a change is a `commit` on the file's current content. A failed write is reported.

## Order

Planning at the same time. Implementation: US-2581, US-2583 and US-2584 (separate files) first; then US-2577, US-2579 and US-2578 one after the other
(`TreeProviderViewModel`, `FileTreeProvider`); US-2580 after US-2579; US-2582 beside them.

## Notes

### 2026-12-24

- No decision D1-D6 of the review applies here.

### Changes to the design during planning

- **US-2577:** a rebuild and a collapse keep selected rows of open folders and ignore the filter; else a rebuild during a search would drop the selection.
- **US-2578:** the Recycle Bin checks judged the path as written. Now they also judge where the item really is, because a tree can open a folder behind a link.
- **US-2580:** lists and tiles drag the saved link, so one function (`linkAsItem`) turns a saved link into the item that trees and drags see. A dragged link to
  a folder stays one link; before, the folder behind it was scanned.
- **US-2582:** the Git Diff watches the common Git folder, so linked worktrees and submodules work. Only the default left side follows the repository.
- **US-2583:** two more Git settings broke the history (`log.showRoot`, `i18n.logOutputEncoding`) and are fixed in the same place.
- **US-2584:** `commit` alone does not protect two windows that save at the same moment; the window lock is held around it.

### Result

- All bugs still existed and were reproduced by the new tests on the unfixed code, for the expected reason (EDT2-B4: only its display half was open).
- **Found and fixed on the way:** a drop of two equal names, or of a link whose title has a slash, replaced a Mneme document without a question; "Search in
  Folder" for a second folder searched the old one; choosing the current view mode again on a drive root deleted it; an item behind a link was judged by
  the drive of the link, so the Recycle Bin could delete it at once; `ssh -F` with a relative file name would have loaded a repository's file.
- **Found in the review of the code:** switching between revisions with the same text kept an undo history that did not fit any more; the Search panel listened
  to its first Explorer only.
- **Found by the production run:** a plain `require("original-fs")` breaks the production build. One module loads it now, and a lint rule refuses the plain form.
- Small items done with it: a cut in Windows clears the clipboard only when it still holds the cut files; a new root is listed once; a failed probe of the
  system Git is tried again; unknown keys of a `.link.json` stay; tiles without a mark have no empty badge.
- **Decisions made in the owner's place:** a `GIT_SSH_COMMAND` with shell operators, variables or patterns is not used, as before; an exclude name ignores case on
  Windows and may end with a slash; a saved link to a folder stays one link when it is dragged to another collection; pasting with only hidden rows
  selected goes into the root; a folder page that is open keeps its mode when another window chooses one.
- **Not checked:** Linux; pull and push with the user's programs (same path as fetch); a link to a dead share or to another drive; a directory symbolic link
  (needs administrator rights); two saves of a view mode at the same instant; the clipboard after a long cut (the user was working).
- Known limits are in the [backlog](../tasks/backlog.md#follow-ups-from-epic-277-trees-links-and-git-views).
