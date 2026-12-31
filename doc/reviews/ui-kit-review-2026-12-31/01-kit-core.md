> Area report of the [review of 2026-12-31](../ui-kit-review-2026-12-31.md), written by one reviewer. The scripts it names were temporary and aren't in the repository.

# KCOR: the kit's package `core`

Paths without a repository are below `C:\projects\persephone-ui-kit\packages\core\src`. `P:` is `C:\projects\persephone\src\renderer`.
"Reproduced" means: the real source, bundled, in headless Chrome with real mouse and key events. The scripts are `live/t1.mjs` to `t6.mjs` beside this file
(`node live/build.mjs <abs path of live>`, then `node live/t1.mjs <abs path of live>`).

## 1. Verdict

The package is in good shape. No crash, no lost data and no leak was found: layers, focus return, dispose while open, a vanishing anchor and very large lists behave as they should, and the
code says why it does things. The faults are in the lists. The worst one is the meaning of `update({ value })`: the list takes a value that has *not* changed for a new one, so it scrolls
back, opens a closed branch again and moves the highlight. Persephone passes `value` with most updates, so users will meet this. Besides that the keyboard loses its place in three
normal cases (row deleted, button in a row clicked, list empty for a moment), and an open folder has no tooltip.

Bugs: 0 High, 4 Medium, 10 Low.

## 2. Bugs

### KCOR-B1: A list jumps back to its selected row while the user is scrolling or using something else
- **Severity:** Medium. **Certainty:** Reproduced (kit: `scrollTop` 5000 becomes 78 after `update({ value: 3 })` with the same value). The callers are Traced.
- **Where:** `components/list/ListBase.ts:293` (`if ("value" in changes) this.goToStart()`), `components/tree/Tree.ts:149` (`if ("value" in changes) this.openAround(this.value)`),
  through `components/select/Select.ts:86` also the list of an open select.
- **Cause:** "Is the key given" is used for "has it changed". `View.update` replaces the props before `onUpdate`, so nobody can compare.
- **What happens:**
  1. *Scrolls back.* `P:editors/mcp-inspector/ToolsPanel.ts:53` updates `items` and `value` with every change of the tools state, also with each letter typed into an argument.
     `P:editors/link-editor/PinnedLinksPanelView.ts:85` does it with every change of the link editor. Also `P:components/file-list/FileListView.ts:56` (files of a commit).
  2. *A closed branch opens again*, and `onExpandedChange` isn't called for it. `P:editors/settings/SettingsView.ts:400` gives items and value together.
  3. *The highlight in an open select goes back to the selected item* (a, down, down = c; after `update({ items, value })` = a). The old select kept it on purpose
     ("The highlight is kept by value: callers may rebuild their `items` array on every update", old `SelectModel.commitLoaded`).
- **How to see it:** MCP inspector with a server that has many tools: select the first one, scroll the list down, type into an argument. The list jumps back.
- **Fix:** In `ListBase`, remember the value that was last gone to and go there only when it is another one. Do the same in `Tree` before `openAround`. See B5: a value whose item isn't there
  yet must not count as done. `CategoryList` has this already (`lastValue`, `isFound`). `TabList.onUpdate` in `advanced` has the same fault (`"value" in changes` sets `hasToScroll`;
  `P:editors/browser/views/BrowserTabsPanel.ts:45` passes it always), Traced only.

### KCOR-B2: After a row is deleted, the arrow keys begin again at the top
- **Severity:** Medium. **Certainty:** Reproduced on `List`; for the Explorer Traced (`ProviderTree` uses the same `filter`).
- **Where:** `components/list/ListBase.ts:300-306` (`filter`).
- **Cause:** The keyboard's place is kept by value only. When its item is gone, `active` becomes -1, and the next arrow goes to the first row and scrolls there.
- **Lost behaviour:** The old Explorer kept an index of its own (`TreeProviderView.activeIndex`, not touched by a deletion), so the keyboard stood on the row that moved up.
- **How to see it:** Explorer, a folder with many files, go down with the arrows, Delete, confirm, arrow down: the tree jumps to its first row.
- **Fix:** In `filter()`, when the active item is gone and it isn't a new search, take the nearest usable row at the old index (`usableFrom(min(old, last), 1)`, else backwards). Let only the
  highlight move, not the selection. `ClipboardList` (`P:editors/clipboard/ClipboardSecondaryView.ts:35`) opens a row when `active` changes in `handleKey` only, so it isn't affected.

### KCOR-B3: After a click on a button in a row the keyboard is dead
- **Severity:** Medium. **Certainty:** Reproduced (press: focus is on the BUTTON; after the row is drawn again: on BODY; ArrowDown does nothing).
- **Where:** `components/list/ListBase.ts:262-263` (only `event.target === this.box` counts), `:413` (buttons get `tabIndex = -1`, but a click still focuses them).
- **Cause:** The click moves the focus from the list to the button. Keys on it are ignored, and when the row is drawn again or removed, the focus falls to the page. The selected row also turns grey
  or loses its edge. The old `ListBox` and `Tree` listened on their root, so keys from inside a row worked.
- **How to see it:** Clipboard panel: click a row, click its Copy button, arrow down. Same with Edit and Delete in the list of links, the button of a namespace in the environment variables.
- **Fix:** In `ListBase.onMount`: `mousedown` on a control of a row (`button, a[href]`, not `input`) calls `preventDefault()`, and the list takes the focus when it hasn't it. The click still works.
  This is what `Menu`, `Select` and `clearButtons` do already.

### KCOR-B4: An open folder has no tooltip, not even when its name is cut off
- **Severity:** Medium. **Certainty:** Reproduced (closed branch: tooltip; the same branch open: none; also for a name that is cut off).
- **Where:** `components/tooltip/tooltip.ts:165` against `components/tree/Tree.ts:429`.
- **Cause:** `show()` gives up when the target has `aria-expanded="true"`. That is meant for a button whose popover is open, but the row of an open branch has the same attribute.
- **Who:** All trees: Explorer (path and details of the folder; its root is always open, so it never has one), guides on the About page, Git branches, boards and toolsets.
  The old `TreeItemView` had the tooltip always.
- **Fix:** Ask for both: `target.matches('[aria-haspopup][aria-expanded="true"]')`. `Floating`, `Select` and `MultiSelect` set `aria-haspopup`. `P:controls/SplitButtonView.ts` sets it too; the button in
  `P:ui/tabs/PageTabsView.ts:384` writes only `aria-expanded` and needs `aria-haspopup="dialog"` as well.

### KCOR-B5: A selected item whose row comes later isn't brought into view
- **Severity:** Low. **Certainty:** Reproduced (value 90 first, then 100 items: `scrollTop` 0, `active` -1; a tree stays closed around its value).
- **Where:** `components/list/ListBase.ts:285-296`, `components/tree/Tree.ts:146-152`.
- **Cause:** The other side of B1: only a given `value` goes to the row, new `items` don't.
- **Who:** `P:ui/sidebar/OpenTabsListView.ts:61` (the tab in front, with many tabs), `P:components/file-list/FileListView.ts:56-60` (both give the value first and the items in a second call).
- **Fix:** Together with B1: "go there when the value is another one, or wasn't found the last time".

### KCOR-B6: A list that is empty or loading for a moment loses the keyboard for good
- **Severity:** Low. **Certainty:** Reproduced (`items: []` and back, and `loading: true` and back: the focus is on BODY).
- **Where:** `components/list/list.css:42` (`display: none !important` on the box that has the focus). For the same reason `focus()` on an empty list does nothing.
- **Who:** In Persephone rare: a refresh that empties the list first; `ClipboardSecondaryView.takeListFocus` while the history is empty.
- **Fix:** Don't hide the box: let the message lie over it (`visibility` of the rows, not `display` of the box). Or, in `showState`, remember that the box had the focus and give it back when rows come.

### KCOR-B7: A tooltip that the page has taken away comes back
- **Severity:** Low. **Certainty:** Reproduced (`removeAttribute("title")` in the click handler; after the mouse has left, the old title is there again and stays).
- **Where:** `components/tooltip/tooltip.ts:220-235`.
- **Cause:** While the mouse is on an element its `title` is taken off. Removing what isn't there makes no mutation, so the kit doesn't learn of it and gives the old text back.
- **Who:** `P:components/file-search/FileSearchRowView.ts:78` (a row for a file, used again for a line, keeps the path of the file), and in the kit `dates` `DayCell.ts:75` and `DualCalendar.ts:247`.
- **Fix:** Write `title=""` instead of removing it. The browser shows nothing for it, and a removal is then seen by the observer. In `giveTitlesBack`, restore only where the attribute is still `""` and no
  mutation came. An empty title written by the page (`P:controls/DotView.ts:39`) then counts as "none" too.

### KCOR-B8: A choice that was refused or failed stays in the field
- **Severity:** Low. **Certainty:** Traced.
- **Where:** `components/select/Select.ts:135-141` keeps the new value itself (decided on 2026-12-30, so that isn't the fault). Two callers don't set it back:
  - `P:editors/settings/sections/LanguageSection.ts:93` : when `applyLanguageAndReload` fails, the message comes, but the field shows the language that isn't used.
  - `P:editors/base/script-panel/ScriptPanelView.ts:306` with `ScriptPanel.ts:145` ("Keep the current script when a library entry cannot be read"): the field names script B, the editor has script A.
  - `P:editors/board/BoardToolbarControls.ts:374`: `segmentedChanged` beside it sets a refused value back, `selectChanged` doesn't.
- **Fix:** In each, `select.update({ value: <the real one> })` after the failure. The rest of the selects was looked at: they get their value back by an update, or can't refuse.

### KCOR-B9: Enter in a field of a popover presses the main button of the dialog behind it
- **Severity:** Low (no such popover found in a dialog of Persephone today). **Certainty:** Reproduced.
- **Where:** `components/dialog/Dialog.ts:282-294`.
- **Cause:** A popover that is opened in a dialog is put into the dialog element, so its keys arrive at the dialog. The target is an `<input>` with one line, and that is all the dialog asks for.
- **Fix:** In `onKeyDown`, for Enter: return when `hasLayerAbove(this)`.

### KCOR-B10: A press outside closes the popover that has just refused to close
- **Severity:** Low. **Certainty:** Reproduced (`onCancel` returned `false`, and it closed all the same, because a popover opened before it was closed by the same press).
- **Where:** `floating/layers.ts:100-106` and `components/popover/Popover.ts:52-54`.
- **Cause:** `pressed()` goes on to the layers below. The one below closes, and `removeLayer` closes all above it without asking.
- **Fix:** `closeByPress()` returns whether it has closed; `pressed()` stops at the first that hasn't.

### KCOR-B11: A menu or popover opened at a point is behind the open dialog and can't be used
- **Severity:** Low. **Certainty:** Reproduced (dialog open, focus nowhere, `menu.open({ x, y })`: it is put into BODY, a click on its item does nothing). `av-grid/src/view/FilterPopover.ts:130` already works
  around it by moving the focus first.
- **Where:** `floating/layers.ts:67-69` (`layerHost`), used in `floating/Floating.ts:91`.
- **Fix:** For a point: `near?.closest("dialog[open]") ?? topModal() ?? document.body`. For an element that isn't in the dialog keep the body. Then the workaround in the grid can go.

### KCOR-B12: A component that was disposed can still be opened, and stays
- **Severity:** Low (no caller in Persephone does it; those that wait check `isDisposed`). **Certainty:** Reproduced (`dispose()`, then `open()`: open, with a layer and a frame loop; its button no longer closes it).
- **Where:** `view.ts:15` (`disposed` is private), `floating/Floating.ts:81`, `components/dialog/Dialog.ts:74`, `components/select/SelectBase.ts:88`.
- **Fix:** `protected get isDisposed()` in `View`; the three `open` methods return at once.

### KCOR-B13: A notification that comes while the mouse is on the others goes away under the mouse
- **Severity:** Low. **Certainty:** Reproduced (a second one closed after 2 s with the mouse on the first).
- **Where:** `components/notification/Notification.ts:127` starts the time always; `Corner` (`:143`) pauses only those that are there when the mouse comes. `update` starts it again too.
- **Fix:** `Corner` keeps `isHovered`; `resume()` does nothing while it is set.

### KCOR-B14: `toCsv` throws for an invalid date, `parseCsv` breaks the first cell of a file with a byte order mark
- **Severity:** Low. **Certainty:** Reproduced (`RangeError: Invalid time value`; `\uFEFF"a,b",c` gives `"a` and `b"`).
- **Where:** `csv.ts:25`, `csv.ts:45`. Persephone's own CSV editor isn't affected (it uses `csv-parse`); boards and copying from a grid are.
- **Fix:** An invalid `Date` is an empty cell, as `NaN` is; drop a leading `\uFEFF`.

## 3. Refactoring

### KCOR-R1: Tell `onUpdate` what has really changed
- **Where:** `view.ts:33-37`; users: `ListBase`, `Tree`, `Flyout.onUpdate` (`"disabled" in changes` collapses it, also when it is the same), `TabList`, `SelectBase`.
- **Problem:** `"x" in changes` means "was given", and every component reads it as "is another one". Persephone's views give all props each time, so this will be made wrong again.
- **Proposal:** `onUpdate(changes, before)` with the props before the update, and a helper `hasChanged(changes, before, "value")`. Use it for what has an effect beyond drawing: scroll, open, collapse,
  load. A component that writes its own value into `props` (`select`, `choose`) is right with it too. New `items` stay "changed" by identity.
- **Worth:** P1 (it is the fix of B1 and half of B5). **Size:** S to M.

### KCOR-R2: `items` as a function is called again with every new function
- **Where:** `components/select/SelectBase.ts:204-211`.
- **Problem:** `update({ ...props, items: () => load() })` empties the select and loads again each time, although its page says "It is called once". Nobody in Persephone does it now.
- **Proposal:** Say in the doc comment that the same function has to be given, or, with R1, load again only for another function.
- **Worth:** P3. **Size:** S.

### KCOR-R3: A tree works out its rows twice for one update
- **Where:** `components/tree/Tree.ts:149-150`, then `ListBase.ts:287`; three times when `openAround` opens something.
- **Problem:** Double work, and `find` has effects (it begins to load). Not felt: 40,000 open items take 15 ms.
- **Proposal:** Let `Tree` say that a new filter is needed (`protected needsFilter(changes)`), and filter in one place.
- **Worth:** P3. **Size:** S.

### KCOR-R4: The splitter doesn't notice that its panel was replaced
- **Where:** `components/splitter/Splitter.ts:48,101`.
- **Problem:** It watches itself and the container. A new element beside it keeps its own size until one of them changes (Reproduced: 27 px instead of 200). In Persephone the panels stay, so nothing is wrong today.
- **Proposal:** Watch `target` with the same `ResizeObserver`, or write into `splitter.md` that the panel has to stay and only its content changes.
- **Worth:** P3. **Size:** S.

### KCOR-R5: Nothing tests the lists, the layers and the focus
- **Where:** `core` has tests only for CSV, shortcuts and the segmented control.
- **Problem:** B1 to B3, B5, B6 and B10 to B12 are contracts of the base classes, on which `advanced`, `dates`, `av-grid` and Persephone stand.
- **Proposal:** One test for each fixed bug, in `happy-dom` where no layout is needed (B1 parts 2 and 3, B2, B5, B10, B12). Scrolling and focus need a real browser; `live/cdp.mjs` is 25 lines and needs no library.
- **Worth:** P2. **Size:** S.

## 4. Checked and fine

Read completely: `view`, `label`, `search`, `typeAhead`, `shortcut`, `csv`, `texts`, `icon`, all of `floating/`, popover, menu, tooltip, dialog, `ask`, notification, all of `list/`, tree, select, multi-select, flyout, splitter, panel stack,
breadcrumb, textarea, clear buttons, segmented control, progress overlay, and the CSS of list, tree, select, menu, dialog, popover, floating.

Tried in the browser and right:
- Menu: the button opens and closes it, submenu with the keyboard, focus back on the button. Context menu of a list that is disposed meanwhile: closed, nothing left.
- Anchor removed while the popover has the focus: closed, focus back in the field from before. Select disposed while open: its list is gone.
- Select: arrows, Enter, typing and inserting text while closed, Escape, Tab; opened right after a dialog has closed. In a dialog, Escape closes only the list, the next one the dialog.
- Dialog: `onCancel` that refuses, four times Escape: stays open and keeps the focus. Enter held down on the button that opens `ask`: the question isn't answered by it.
- A click on a row that is drawn again between press and release still counts. Textarea: line break at the end.
- Speed: tree with 40,000 open items: update 15 ms, search 14 ms, select all 20 ms. List with 100,000: 2 ms.

Read and right:
- `redraw`, `update` and scrolling after `destroy` of the engine are guarded; promises of `loadItems` and of a select's items that come after the end, or after newer items, are dropped.
- Texts are written as `textContent`; `innerHTML` only for the kit's own icons. A search text is escaped before it becomes a regular expression.
- Dragging: what is dragged is forgotten also when its row has left the page. `moveItem` refuses to put a branch into itself.
- Popovers of Persephone: `setOpen`, `toggle` and `sameButton` close with a second press on the button.

Not covered: `iconData`, the CSS of button, input, choice, slider, tag, toolbar, spinner; themes; touch; the stories; whether the generated documents fit the code. `advanced`, `dates` and `av-grid` were read only where they
use `core`.
