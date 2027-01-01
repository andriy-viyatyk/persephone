# EPIC-294: Fixes after the review of the move to persephone-ui-kit

## Status

**Status:** Active
**Created:** 2026-12-31
**Completed:**

## Overview

The [review of 2026-12-31](../reviews/ui-kit-review-2026-12-31.md) found 63 bugs (2 High, 21 Medium, 40 Low) and a number of refactorings, in Persephone and in the kit. This epic repairs them. It comes before the
rest of [EPIC-293](EPIC-293.md) (documents, guides, translations, UI tests, production build), because it still changes names and behaviour that those describe and test.

## Goals

- Nothing is published, committed, moved or rewritten that the user didn't ask for.
- An option that is given again without a change has no effect in any component of the kit.
- The keyboard keeps its place: after a row is deleted, a button in a row is pressed, a layer is closed.
- The kit's API is the one that boards can get a stable copy of.

## Linked Tasks

In this order. The first one is small and stands alone. The second one changes the ground of the third and fourth. The last one breaks names, so it comes after all repairs.

| Task | Title | Where | Size | Status |
|------|-------|-------|------|--------|
| [US-2689](#us-2689-nothing-is-written-by-mistake) | Nothing is written by mistake | Persephone | S | [Implemented](../tasks/US-2689-nothing-written-by-mistake/README.md) |
| [US-2690](#us-2690-kit-given-is-not-changed) | Kit: "given" is not "changed" | Kit | M | [Implemented](../tasks/US-2690-kit-given-is-not-changed/README.md) |
| [US-2691](#us-2691-kit-lists-and-trees) | Kit: lists and trees | Kit | M | [Implemented](../tasks/US-2691-kit-lists-and-trees/README.md) |
| [US-2692](#us-2692-layers-popovers-dialogs-progress) | Layers: popovers, dialogs, progress | Both | M | [Implemented](../tasks/US-2692-layers/README.md) |
| [US-2693](#us-2693-grid-filters-and-dates) | Grid, filters and dates | Both | M | [Implemented](../tasks/US-2693-grid-filters-dates/README.md) |
| [US-2694](#us-2694-content-pages) | Content pages: Markdown, pictures, diagrams, log, Mneme | Both | M | [Implemented](../tasks/US-2694-content-pages/README.md) |
| [US-2695](#us-2695-trees-settings-and-texts-of-persephone) | Trees, settings and texts of Persephone | Persephone | M | [Implemented](../tasks/US-2695-trees-settings-texts/README.md) |
| [US-2696](#us-2696-the-kits-api-before-boards-get-it) | The kit's API, before boards get it | Both | M to L | [Implemented](../tasks/US-2696-kit-api/README.md) |
| US-2697 | UI tests after the move to persephone-ui-kit, and the full run on Windows (user, 2026-12-31) | Both | L | [Implemented](../tasks/US-2697-ui-tests/README.md) |

## Design (binding for the tasks)

1. **Repair at the root.** A fault that several pages have because of the kit is repaired in the kit, not in the pages.
2. **Reproduce first.** What the review didn't confirm in the application is reproduced before it is changed. A bug that can't be reproduced is written down as such and left.
3. **A repaired bug of the kit gets a unit test in the kit** where no layout is needed (KCOR-R5). UI tests of Persephone wait for the end of EPIC-293, as decided there.
4. **What goes into the kit is general** (`ui-kit/docs/principles.md`). The kit's commit is pushed first, then Persephone's pointer.
5. Every task is shown on screen before it is committed.

## The tasks

### US-2689: Nothing is written by mistake

- **BASE-B1, CROS-B1, CROS-R2:** `DialogFrameView` alone decides what Enter does. Without `onSubmit` it does nothing, as before; Commit and Edit Link keep Ctrl+Enter, Publish its button. The kit's rule stays.
- **KGRD-B1:** after a CSV without a header was written, `GridEditor` remembers the settings under the letters that the next parse gives. Try: move, edit, switch to text and back, four times; also with a changed width and a hidden column.
- **TREE-B4** and the first half of **TREE-R3:** one named rule for the rows a key is for: when the marked row isn't among the selected ones, it is the marked row. For the folder page and the Explorer. Shift with an arrow selects in the folder page as in the tree.
- **TREE-B2:** the kit's `Tree.itemOf` gives the folder for its row "No items".
- **BASE-R1:** `view/` and `controls/` into the strict list.

### US-2690: Kit: "given" is not "changed"

- **CROS-R1, APPS-R1, KCOR-R1:** `View.update` leaves out what is `===` the present option, and doesn't call `onUpdate` when nothing is left. Chosen over a parameter with the former options, because then each author of a component has to remember it.
- With it: **KCOR-B1, CROS-B2, APPS-B3** (lists, trees, selects, tab list). `SelectBase` gives its open list only what has changed.
- **KCOR-B5:** a value whose row comes later is gone to when the row is there.
- **APPS-B4:** `Splitter` keeps a `size` that comes while it is dragged until the end.
- **APPS-B5:** `SegmentedControl` draws again only for other items.
- **CROS-R7, KCOR-B12:** `View` runs all cleanups also when one throws, runs a late one at once, and has `isMounted` and `isDisposed`; nothing disposed can be opened.
- **KCOR-R2, KCOR-R3, KADV-R4:** what else asks "is it given": `items` as a function, the double filter of `Tree`, `PathInput`.
- Before: look for callers in both repositories that count on the present behaviour, above all those that put a refused value back.

### US-2691: Kit: lists and trees

- **KCOR-B2, TREE-B3:** the keyboard stays at the place of a row that is gone. **KCOR-B3:** a button in a row doesn't take the focus from the list. **KCOR-B6:** nor does an empty or loading list.
- **KCOR-B4:** the tooltip of an open branch. **KCOR-B7:** a title that was taken away.
- **TREE-B1:** Enter in a search takes what was found. **TREE-B5:** the element at the end of a row is asked for again when it is elsewhere. **TREE-B6:** a value that comes twice doesn't end the tree; `git-refs-tree` and `EditorsTreeView` no longer make one.
- **TREE-B10:** no `text/plain` in a drag, unless asked for. **BASE-B6:** `hidden` hides every component. **KCOR-B14:** `toCsv`, `parseCsv`. **KCOR-R4:** a splitter whose panel was replaced.

### US-2692: Layers: popovers, dialogs, progress

- **APPS-R2, APPS-B1, APPS-B2:** a popover says why it was closed (by the user, the page, its end, its anchor); a popover that never had the focus doesn't give one back.
- **CROS-R8, first row:** the content of a popover may be a function that is called at each opening; `PopoverView` then no longer overrides methods of the kit.
- **BASE-B3, CROS-B4:** the menu of a split button. **BASE-B5:** the focus after a layer in the middle was closed. **KCOR-B9:** Enter in a popover of a dialog. **KCOR-B10:** a popover that refuses to close. **KCOR-B11, BASE-R4:** a menu opened at a point
  above a dialog. **KCOR-B13:** a new notification under the mouse. **KGRD-B6:** a filter whose grid is hidden.
- **BASE-R3, BASE-B2, BASE-B4, BASE-B7:** the kit's progress gets a delay and the elements beside it; one rule in `PagesView` for "lies above the pages, isn't a page"; the focus goes to the page in front at the end.
- Try in the application: agent input into a web page while a dialog is open; Tab and a click from the address bar into a real web page.

### US-2693: Grid, filters and dates

- **KGRD-B2:** columns without a name in the list of columns. **KGRD-B3:** a day filter compares the text that the cell shows. **KGRD-B4:** empty cells don't count when a column is recognized. **KGRD-B5:** one menu in tables of the log. **KGRD-B7, B8:** font of "Changed files",
  empty frame beside a question.
- **KGRD-R1:** the rows are given only when they are others. **KGRD-R3:** the filter follows the type.
- **KADV-B2:** "0,125" is no thousand. **KADV-B7:** dates before 1900 and 9999-12-31. **KADV-B8:** the day after February.
- **KGRD-R2:** ranges for numbers in CSV files. New functionality, only if the user wants it here.

### US-2694: Content pages

- **CONT-R1, CONT-B1, CONT-B2:** the handlers on `document` leave alone what is handled already.
- Markdown: **KADV-B1, CONT-B3** (emoji), **KADV-B3** (names of anchors), **KADV-B4** (empty link), **KADV-B5** (footnotes), **KADV-B6, CONT-B8** (front matter), **KADV-B9** (missing heading in the MCP Inspector), **KADV-B11** (names of elements), **CONT-B11** (heading in a closed
  section), **KADV-R1** (copies of names in the minimap), **KADV-R2, CONT-R3** (drawn twice), **KADV-R3** (a text that can't be read).
- Pictures: **CONT-B4** (Mermaid), **CONT-B7, KADV-B10** (SVG), **CONT-B6** (Ctrl+C), **CONT-B10** (names in the facade).
- **CONT-B5:** focus of the Mneme search. **CONT-B9:** height of the result in the MCP Inspector. **CONT-R2:** a view has one model for its life.

### US-2695: Trees, settings and texts of Persephone

- **TREE-R1, TREE-R2, TREE-B7:** a folder that is loaded is drawn once; `TreeItem` of the kit gets `loading` and `error` for a page that loads itself, so there is one owner. **TREE-B8:** the active file in a folder that is still loading. **TREE-B9:** "Collapse all" in a search. **TREE-R4.**
- **KCOR-B8, APPS-B7:** a refused choice goes back (language, script panel, board toolbar). **APPS-B6:** focus of the notch checkbox.
- **CROS-R6, BASE-R2, BASE-B8, CROS-B3:** the kit's texts as one typed object per package, with the three that are missing.
- **BASE-R7, APPS-R4, CROS-R9** (without CSV): small traps and dead code. The layer `components` of two stylesheets (noted in EPIC-293).
- Found in US-2690: the links list below Tags and Hostnames goes back to the selected link whenever the file changes (`LinkFilterNavigationPanelView.applyState` always calls `scrollSelected`).
- Found in US-2689: a window that ends within about two seconds after a column was moved and a cell edited loses the new column settings of a grid, but not the text.
- Found in US-2691: in the clipboard panel the editor of the shown item takes the focus from the list after a click or an arrow; after Enter on a folder of a folder page nothing has the focus.

### US-2696: The kit's API, before boards get it

- **CROS-R3:** a prefix for all CSS variables, and a check for it.
- **CROS-R4:** `name` on every item type; Persephone's ways into the kit's elements for names go.
- **CROS-R5:** "nothing selected" is `null` everywhere; `onOpenItem` in lists; the item as second argument of `onChange`; `tooltip` may be a function everywhere; `focus()` where it is missing. `ListBase`, `Floating` and `Suggestions` are exported and described.
- **APPS-R3:** the address bar uses the kit's `Suggestions`.
- **CROS-R8, other rows:** size of any icon in an icon place, frames while something is dragged, `maxRows: Infinity`, `list.focus()` for the search.
- All of it goes into the kit's `CHANGELOG.md`.

## Not planned

For the backlog when this epic closes:

- **BASE-R5:** grid and Markdown viewer out of the first load. **BASE-R6:** bundled packages not shipped a second time. Both were so before.
- **TREE-R3, second half:** the folder page on a multi-select list of the kit.
- **CONT-R4:** F3 in very long documents is slow; needs a profile first.
- **CROS-R9, CSV:** the grid and the core share one now (US-2696). Persephone still reads with `csv-parse`.
- **KCOR-R5** has no task of its own: see Design, 3.

## Notes

### 2026-12-31
- Created from the review. The tasks get their documents when their turn comes, as in EPIC-293.
