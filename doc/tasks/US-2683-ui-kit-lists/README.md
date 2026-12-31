# US-2683: Lists and the fields with a list, from persephone-ui-kit

Epic: [EPIC-293](../../epics/EPIC-293.md). Status: implemented, not reviewed.

## Goal

List, select, multi-select, category list, breadcrumb, path, tags and date input are the kit's classes, used directly. The nine old folders in `uikit/`
(`ListBox`, `MultiListBox`, `Select`, `MultiSelect`, `CategoryList`, `Breadcrumb`, `PathInput`, `TagsInput`, `DateInput`) and their helpers
(`dropdown-field`, `list-filter`) are gone.

## What became of each

| Where | Now |
|-------|-----|
| Folders of the menu bar | `List`: a click selects, a double click or Enter opens a tab. Dragged with the kit's own drag; `indexAfterDrop` in `uikit/shared/list-rows.ts` |
| Open tabs, recent files, files of a commit | `List` with `selectable: false`: one click opens, what is shown is marked. `FileListView` lost its model; its search is that of the list |
| Tools of the MCP inspector | `List` |
| Clipboard history | a class that extends `List`: an arrow key opens the item too |
| URL suggestions of the browser | a class that extends `List`: the URL field has the keyboard and filters |
| Links, folder view | `LinksListView` with a class that extends `List`. What is selected and what a click does stays with the owner; dragging still carries Persephone's traits |
| Pinned links | `List`, dragged into another order |
| Tags and hostnames of links | `CategoryList` |
| 17 selects, one multi-select | `Select`, `MultiSelect`; `value` is the value, no longer the item |
| Link dialog, Mneme filters | `PathInput`, `TagsInput`, `DateInput` |
| Folder view, links, board toolbar | `Breadcrumb` |

- `uikit/kit-advanced.ts` and `uikit/kit-dates.ts` bring the packages that only some editors use, with stylesheet and texts, so the start doesn't load them.
- `addListMenu` gives a list its context menu through Persephone's own one, to which scripts add items.
- `SelectableRowView` stays, for rows with content of their own (environment variables, repositories), in the kit's colours.

## Behaviour that changed

- The arrow keys work in every list, also in links and in the folder view: Enter opens, Space selects.
- The row under the mouse isn't the row of the keyboard any more: in the URL suggestions Enter takes the row that the arrows have reached.
- Tags are suggested as a whole ("release:1.0"), not only their first part.
- A breadcrumb without enough room puts its first parts into a menu; before, they were cut off.
- The date field is typed part by part and has a calendar.
- The pin in a link row stands at the right edge, its buttons before it.
- A select in the toolbar of a board is 180 px wide; it took all the room before.
- Repaired: the tags in the tooltip of a link had lost their look with US-2681, and now show at once what was clicked.

## Changed in the kit for it

All general: `itemOf(event)` of a list; `tooltip` of an item may be a function; `pick(index, event)` for classes that extend a list; several separators in a
breadcrumb; the methods to override are documented in `extending.md`.

## Checks

- `npm run typecheck`, ESLint for the changed files, all unit tests of the kit.
- Tried in a running Persephone: menu bar (its folders dragged too), recent files with search and menu, open tabs, links (rows, keyboard, menu, tooltip, tags, hostnames, pinned links
  dragged), link dialog, folder view, settings, script panel, log view, MCP inspector, URL suggestions, files of a commit, board toolbar, look of the Mneme filters.
- **Not tried:** clipboard history (off in the test profile), Mneme filters with a running Mneme, dragging files in the
  folder view, the multi-select of a board setting, publishing, translating a text or a page, repositories.
