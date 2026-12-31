# US-2684: The frame, from persephone-ui-kit

Epic: [EPIC-293](../../epics/EPIC-293.md). Status: implemented, not reviewed.

## Goal

Persephone's pages get the kit's rounded panels on a dark ground. Splitters, side panels, toolbars and the tabs of the browser page are the kit's.
`Splitter`, `CollapsiblePanelStack` and `Toolbar` in `uikit/` are gone.

## How a page is built

- `page-slot` is the ground, with the distances around and between the panels: the side panels, their splitter, and the editor.
- **An editor is one panel by default** (`page-editor-container`), with its toolbar at the top and its status bar at the bottom. It does nothing for that.
- **An editor with panels of its own** sets `data-page-ground` on its root; `Pages.css` then leaves the ground to it. These are: browser, Git Tree, Tools & Editors,
  About, Settings, MCP Inspector, Mneme.
- `surface: true` of `createPanelElement` makes a panel of the kit. Without it, it is only a box for layout, as before.
- `EditorToolbarView` is the kit's small toolbar. Too narrow, it takes a second row; before, its end was cut off.

## What became of each

| Where | Now |
|-------|-----|
| Side panels | `PanelStack`. A panel's view says what stands in its header (`SidePanelHeaderHost.show`), and no longer puts nodes into it |
| 17 splitters | `Splitter`. It sizes the panel itself, and tells it only at the end of a drag |
| Two grouped pages | `GroupSplitter`, Persephone's own in the kit's look: pages are placed by coordinates and never moved in the document, because their webviews would reload |
| Tabs of the browser page | `TabList` |
| Page tabs | stay Persephone's own, as rounded tabs on the ground |
| Menu bar, bookmarks drawer | panels on the ground, above the page |

## Behaviour that changed

- A splitter works with the keyboard too, and a double click brings back the first size.
- A splitter always leaves room for the other side; the limits that each view calculated are gone.
- Browser tabs: arrow keys, Delete closes, Ctrl+Up and Ctrl+Down move, the middle mouse button closes. The line at the edge joins tabs that belong
  together, and a single tab has none.
- The status bar of Tools & Editors is only there while it says something.
- Repaired: while a splitter is dragged, webviews and iframes don't take the mouse, so it can be dragged across a web page.

## Changed in the kit for it

`Splitter` works in and beside wrappers with `display: contents`; `TabList.itemOf(event)`; the page about building a page said that the container of a splitter has no gap.

## Checks

- `npm run typecheck`, the strict gate, import cycles, ESLint for the changed files, type check and all unit tests of the kit.
- Tried in a running Persephone, in three themes: text with the Explorer, grid, links with their side panels and script panel, Tools & Editors with the search, About, Settings, MCP
  Inspector connected, Git Tree, Git diff, REST Client board, grouped pages, comparing, a page pinned at the right, menu bar, bookmarks, browser tabs (new, close, menu, moved, narrow and wide).
  Splitters dragged with the mouse: grouped pages, side panels, pinned links, tags, browser tabs, menu bar.
- **Not tried:** Mneme while it runs, board windows, browser session windows, Tor, permission and pop-up bars of the browser, video and image pages, archive pages, fullscreen video, a
  page that failed to load, Linux.
