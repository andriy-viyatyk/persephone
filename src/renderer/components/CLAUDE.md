# `src/renderer/components/`

Views and models that several places use and that need the application: `app.*`, the page model, files, file icons or IPC. Something without such a need doesn't
go here: [where UI code lives](../../../doc/standards/where-ui-code-lives.md). How views are written: [Writing UI in Persephone](../controls/CLAUDE.md).

| Folder | Holds |
|---|---|
| `catalog-publish/` | The dialog that publishes a board or toolset to a catalog, with its model |
| `file-grid/` | Files in a grid (`AVGrid`): icon, name and status, sorting, selection of ranges. For the Git "Changes" panel |
| `file-list/` | Files below each other (the kit's `List`): one click opens, search, selected path. For Recent Files and the files of a commit |
| `file-search/` | Search in the content of files, with its results |
| `git-tree/` | The commits with the graph of branches (`AVGrid`), and the Git models (`GitTreeModel`, `GitChangesModel`, `GitBranchesModel`, `GitRepoModel`) |
| `icons/` | Icons of files, languages, folders, editors and boards, and favicons |
| `page-manager/` | The pages side by side, with their splitter |
| `pipe-status/` | How loading of a page's content goes: the sign in the status bar and the page while it loads |
| `tree-provider/` | The tree of an `ITreeProvider` (`TreeProviderView`, whose rows are `ProviderTree`) and the page of one folder (`CategoryView`), with their menus, keys, clipboard and dragging |
| `RootsTree.ts` | The tree of folders with a manifest: base class of the trees of boards and toolsets |

`file-list/` and `file-grid/` are two on purpose: a header, sorting and ranges help where the user works with many files, and are in the way where a click opens one.
Both take their icons from `createFileRowIconElement`.
