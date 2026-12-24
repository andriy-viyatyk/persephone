---
title: "Folder View"
audience: both
summary: "Folder and archive-directory browsing with list/tile views, navigation, and file operations."
editorId: "category-view"
---

# Folder View

Folder View browses local folders and archive directories with breadcrumbs, list/tile layouts, image
thumbnails, and file operations appropriate to the location.

## How to Open

Click a folder in File Explorer or an Archive panel. Archive folders are read-only and single-select;
local folders provide the writable operations and selection behavior. Ordinary local folders open in
Folder View and have no editor switch. A recognized `.git` or `.mneme` folder opens Git Tree or
Mneme instead; use the Editor switch in that page's toolbar to open the folder's own contents in
Folder View and switch back. If a trusted board declares a matching `folderEditorMasks` claim, the
folder's Explorer row uses that board's icon and opens the board instead; use the page toolbar's
Editor switch to move between the board and Folder View. A published folder editor appears as **+**
in that switch until you install and register it through Board Info. See [Boards — Direct-folder
boards](../boards/custom-editors.md#direct-folder-boards).

## Layout

```
+---------------------------------------------------------------------+
| [Page nav] [Back][Forward] [Breadcrumb]          [Switch]            |  toolbar: history and breadcrumb at left, switch at right
+---------------------------------------------------------------------+
| [Category tree] [folder items]                                      |  folder content below the toolbar
+---------------------------------------------------------------------+
```

### User-facing label → `elements` name

- Breadcrumb → `category-breadcrumb`
- View mode → `folder-view-mode`
- Page navigation and Editor switch → no entry: shell-owned controls
- Category tree rows, file rows, and transient selection actions → no entry: repeated content

### When the category tree is visible

```
+---------------------------------------------------------------------+
| [Category tree] [folder items]                                      |  category and item regions in the folder body
+---------------------------------------------------------------------+
```

### When the category is empty or unavailable

```
+---------------------------------------------------------------------+
| [Empty or folder error message]                                     |  empty or error state in the folder body
+---------------------------------------------------------------------+
```

### Drawn controls without `elements`

- Page navigation and Editor switch — no entry: shell-owned controls are addressed by the shared chrome.
- Tree rows, file rows, and context-menu actions — no entry: repeated content or transient actions; the breadcrumb is the stable facade control.

## Browsing and file operations

Each folder remembers its list or tile layout; a subfolder with no layout of its own uses its
nearest parent's. The choice is shared by all windows; a folder page that is already open keeps its layout. Breadcrumb navigation and image thumbnails also work for images inside archives,
such as `document.docx!word/media`. In writable local folders, a row's
context menu keeps **Cut**, **Copy**, and **Paste** together, followed by the shared edit group
**Rename**, **Delete**, **New File**, **New Folder**. Paste and new-item actions target the row's
folder; for a file row, that is its parent folder. A new name that already exists or is not valid is
refused and the dialog stays open with the reason; nothing is overwritten.

### Selecting multiple items

In local File Explorer folders, use `Ctrl`/`Shift`-click or `Ctrl+A` to select multiple items.
`Delete` removes selected items after confirmation and `Escape` clears the selection. Copy, cut, and
delete operate on the selected set, but only on rows that are shown: a row hidden by the search or a closed folder is
left alone and is selected again when it is shown. Right-click a selected row to see the set actions with item
counts; applicable context-menu actions for the row you clicked may also appear.

### Links and junctions

A junction or symbolic link to a folder is shown as a folder with a small arrow on its icon (in tile views, a badge
on the tile), and its tooltip says that it is a link. It opens like a folder, and paths stay the paths through the
link. A link whose target is missing or does not answer is shown as a file, with the same mark.

Deleting a link removes the link only, never what it points to. A file or folder that you see inside a linked folder
is the real item: deleting it deletes it in the target, and the Recycle Bin checks below are made for the place where
it really is. Changes made behind a link are not watched; refresh the tree or open the folder again to see them.

### Deleting

In local folders (Explorer, folder pages, the script library panel, menu-bar folders and the Mneme tree), **Delete**
moves files and folders to the Recycle Bin (Trash on Linux) after a question; **Cancel** has the focus.
When an item cannot go there (on Windows: a network location, a drive without a bin, a switched-off
bin, a file larger than the bin, or a name ending in a dot or space; anywhere: the system refuses,
for example because a file is in use), a second question asks whether to delete it permanently.
The question about several items names up to five of them, then "and N more"; equal names are shown with their folder.
For several items that second question is asked once and lists them. Other trees (boards,
links) delete directly after their own confirmation.
Deleting a folder permanently removes the links and junctions in it, never what they point to.

### Copying and moving

When two items in one copy or move have the same name, the first goes and the others stay where they
are. A link inside a copied folder is skipped. A message names what was left behind, and a move that
could not take everything keeps the source folder.

Every folder page below its root, including folders of archives and board trees, starts with a `..` row.
It opens the parent folder and accepts dropped items. It cannot be selected, renamed, deleted, copied or
dragged, and `Ctrl+A` leaves it out; right-clicking it shows the menu of the open folder.

### Drag and drop

Drag files from Windows Explorer or GNOME Files onto a folder row or empty folder space to copy them in. Drag a
selection out to either file manager or another application. Archive folders remain single-select and
read-only.

## Agent API

After narrowing `page.editor.id` to `category-view`, the `FolderViewEditor` facade exposes folder
state. The verified elements are `category-breadcrumb` and `folder-view-mode`; the file list and
transient selection actions are not in the current static facade inventory.

## Errors and limits

A folder that cannot be read (missing, or access denied) shows the reason and a **Retry** button instead of
an empty list.

Permissions, missing paths, and archive read-only rules limit the available file operations. A folder
is not a general content page and should be opened through Explorer or the Archive panel.
