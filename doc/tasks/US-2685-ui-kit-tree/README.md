# US-2685: Tree and Explorer, from persephone-ui-kit

Epic: [EPIC-293](../../epics/EPIC-293.md). Status: implemented, not reviewed.

## Goal

All trees of Persephone are the kit's. `uikit/Tree` and the helpers that only it used (`list-shell-arms`, `repaint-tracker`, `highlight`, `slot-tooltip`) are gone.

## What became of each

| Where | Now |
|-------|-----|
| Explorer, link categories, archive, Mneme, folders and scripts of the menu bar | `ProviderTree`, a class that extends the kit's `MultiTree`: Persephone's nodes, icons, menus and dragging. `TreeProviderView` has the search field and the messages; the model still has what is loaded, open and selected |
| Boards and tools in the side panel, tools in Tools & Editors | `RootsTree` in `components/`, with `BoardsTree` and `ToolsTree` made from it. They took the place of two views with the same code |
| Git branches and tags | a class that extends `Tree`, in `GitRefsView` |
| Contents of the settings, guides in About, Tools & Editors | classes that extend `Tree`, in their views |

The search is the tree's own. So `tree-search-filter.ts` is gone, and `ProviderTreeExpansion` only knows which folders are open.
The model asks the tree what a search shows (`TreeProviderRows.shownItems`), because a menu or a key is only for rows that the user sees.

## Behaviour that changed

- **Search in the Explorer:** the first letter already searches in all loaded folders (before: from the third on), and folders are found by their name too.
  The arrow keys and Enter work while one types.
- An open folder without content says "No items". One that can't be read says so below its name, with "Retry".
- A double click or Enter on a folder opens and closes it too. In the folders of the menu bar a double click still opens a tab.
- Letters go to the next item that begins with them. In the Explorer, Space adds an item to the selection.
- In boards, tools, Git branches and Tools & Editors one click opens a folder too.
- The selection in the Explorer survives a restart also when it lies in a folder that was open.
- Repaired: the Tools tab of Tools & Editors stood without its panel on the ground (since US-2684). The folder icon stood too high in lists.

## Changed in the kit for it

`MultiTree`, a new component in `advanced`: several items selected with Ctrl and Shift, dragged together. The basic tree got only methods to override
(`staysOpen` for the root that can't be closed, `draggedWith`, `expandedChanged`), and `onDrop` gets `items`. A tree takes the items of a folder from the page also while it
waits for them. The decisions are in `ui-kit/dev/decisions.md`.

## Checks

- `npm run typecheck`, the strict gate, import cycles, ESLint for the changed files; type check and all 2,606 unit tests of the kit, 10 of them new.
- Tried in a running Persephone: Explorer (opening, Ctrl, Shift, arrow keys, Ctrl+A, menus on one and several rows, Delete up to its question, search, collapse all, files that come and go,
  a folder that can't be read and "Retry", reload of the window, three themes), archive, link categories with a link dragged into another one (by drag events made in a script), boards, tools with a
  registered toolset, Git branches, settings, guides, Tools & Editors with its filter. Several items dragged together in the storybook.
- **Not tried:** dragging files out of the Explorer and into it (Windows does that drag), Mneme and trees of boards, folders and scripts in the menu bar, Git tags and remote branches with a
  switch, dragging an editor into a category, "Update" and "Publish" in rows, Linux.
