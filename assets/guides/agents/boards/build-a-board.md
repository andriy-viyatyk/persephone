---
title: "Build a board — from the wish to the finished view"
audience: agent
summary: "How to design and build a board that looks like a part of Persephone: understand the purpose, choose a layout, take persephone-ui-kit, look at it in every state, and the questions to check it."
---

# Build a board — from the wish to the finished view

A board is a tool that the user opens every day, like an editor or a file manager. It is built with
persephone-ui-kit, which Persephone itself is made of, so it looks like a part of it in every theme. What the
kit can't decide is the view: what one sees first, how much room it has, and where things stand. That is what
this page is about. How the board behaves, for example when it saves, you decide for its purpose.

For a board that exists and has its own look, keep that look, unless the user wants the new one.

## Steps

1. **Understand what it is for.** What does the user look at most, how much of it is there, and what do they do most
   often? Ask only what would change the design, and decide the rest yourself.
2. **Choose the layout.** Read [Design a view](../ui-kit/core/design.md), `guides.agents["ui-kit"].core.design`: its principles, its
   table of layouts, and where things stand. Tell the user in two or three sentences what the view will be.
3. **Make the board.** `boards.createBoard(name, dir)` has the kit's basic components. Add the packages that the layout needs:
   `boards.copyUiKit(root, { packages: ["av-grid"] })`. The answer has the `<link>` lines for `index.html` in their order.

   | Package | For |
   |---|---|
   | `core`, always there | panels, buttons, inputs, lists, trees, menus, dialogs, notifications, icons |
   | `av-grid` | tables, from a few rows to very many |
   | `dates` | fields and calendars for dates and times |
   | `advanced` | tabs, find bar, tags, path, number range, minimap, pictures that zoom |
   | `markdown-viewer` | formatted text: a document, a chat, the answer of an agent |

4. **Read before you write.** [The index of the kit](../ui-kit/core/index.md), `guides.agents["ui-kit"].core.index`, has the rules for every page and
   all components. Then read [how a page is written](../ui-kit/core/page.md) and the page of each component you take, not all of them.
   They have the exact options and examples that run. In a board the imports are paths, `./lib/ui-kit/core.js`: [details](../ui-kit/core/board.md).
5. **Build the frame first,** with the real amount of data, and look at it. Then the rest.

   - *Its data:* small values in `persephone.storage` ([services](services.md)), which needs no permission; files with `persephone.readFile` and `writeFile`
     ([files](files-and-app-access.md)), which need `"fileSystem": "board"` in the manifest for the folder of the board.
   - *Its permissions:* only what it uses. After the manifest asks for more, the next reload shows **Board permissions changed**. For a board that you are building
     for the user you accept it yourself, and say so in your report; the general hint beside an open dialog, to ask the user first, doesn't mean this case. [Why](permissions.md).
   - *Its texts:* in `lang/en.json`, as the starter has them. In a small board for one person you may write them into the page; take `languages` out of the manifest first, then the folder.
6. **Look at every state,** see below.
7. **Ask the questions** at the end of [Design a view](../ui-kit/core/design.md#look-at-it), repair what they show, and only then show it to the user.

## What only a board has

**Persephone is around it.** The page has a tab with the board's name and a toolbar above the board, and it can have a footer.

- Don't repeat the name of the board in a bar of its own. A header is there for what the user has open in it, or for controls.
- A board with one surface, such as a viewer or a drawing, puts its few controls into [Persephone's toolbar](toolbar-and-footer.md),
  `persephone.toolbar.set`, and has the whole page for the work. A board with panels has its controls there, beside what they change.
  Don't divide them between both without a reason, and never show one twice.
- Counts and progress belong into the footer, `persephone.statusBar`, or into a small toolbar at the bottom of the panel they are about. Not into both.
- `"ownPanels": true` in the manifest, which a new board has, takes away the frame around the page. A board with one surface to its edges
  leaves it out: [why](theme-and-assets.md#a-board-with-panels-of-its-own).

**It is often narrow.** The user has it beside other things, or the sidebar is open: 400 px. Decide which panel stays there, and how one gets to the other.
A sidebar view of a board is always narrow: one panel, small controls.

**It has the theme of the user,** dark or light, also when they change it while the board is open. All colours are `var(--pk-…)`. A chart or a canvas
reads them when it draws, and draws again in `persephone.onThemeChange`. The font is that of Persephone.

**It has an icon.** `icon.svg` in the folder, simple enough for 16 px, stands on its tab and in the list of boards. Give it a colour of its own that is seen on dark and on light.

## Look at it

Look at pictures, not only at the structure: `pages[pageId].editor.screenshot()`, with the board as the active page.

| | How |
|---|---|
| Much and long | fill it with a few thousand rows, a name of 80 letters, a number with nine digits; invented data, never that of the user |
| Empty, loading, error | bring each of them about, for example with a switch in the address or from `evaluate` |
| Narrow | `boards.openBoardWindow(root)` opens it in a window of its own, whose size you can change without touching the user's: `windows[i].script.execute` with `window.resizeTo(460, 760)`. Close it afterwards |
| Another theme | there too, `windows[i].script.execute` with `app.themes.preview(app.themes.fork("persephone-light"))`: it is shown in that window only and not saved. `app.themes.endPreview()` ends it |

Read the board's [error log](testing.md) at the end. It should be empty.

## Later

- **More of the kit:** `boards.copyUiKit(root, { packages: [...] })` at any time.
- **Its version:** Persephone never changes the copy of a board. `boards.getUiKit(root)` says which one it has. When it isn't that of Persephone,
  the guides here may be wrong for it: read those that `lib/ui-kit/VERSION.txt` names, or update the copy first, with `{ update: true }`, and change the board where
  the changelog says **Breaking**.
- **Something that the kit doesn't have,** such as a chart: [libraries for boards](theme-and-assets.md#libraries--assets--vendor-them-locally).
- **A component of your own:** [extending the kit](../ui-kit/core/extending.md).
