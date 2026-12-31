# US-2682: What lies above the page, from persephone-ui-kit

Epic: [EPIC-293](../../epics/EPIC-293.md). Status: implemented, not reviewed.

## Goal

Popover, menu, tooltip, dialog, notification, progress and split button are those of the kit. They are in the browser's top layer, and the kit alone
decides what Escape and a press outside close and where the focus goes afterwards. The old classes, the overlay layer by `z-index`, the two registries and
`focus-restore.ts` are gone. They were exchanged together, because an old menu opened from a new dialog would lie behind it.

## What became of each

| Old | Now |
|-----|-----|
| `PopoverView` with `PopoverModel` | `PopoverView` extends the kit's `Popover`: a view in it that lives only while it is open. `open(at)`, `toggle(at)`, or `setOpen` for a page that keeps the state itself |
| `MenuView`, `MenuModel`, `MenuToggle`, `openMenu` | `MenuView` extends the kit's `Menu`: takes Persephone's menu items, whose icons are its own; `refresh()` |
| `attachTooltip` | the `title` of a button, or the kit's `setTooltip`; `startTooltips()` in `src/renderer/index.ts` |
| `DialogView`, `DialogContentView` | the kit's `Dialog` |
| `DialogFrameView` | the bridge between the kit's `Dialog` and Persephone's dialog models: open from mount to dispose, only the model closes it. The dialog is `element`; the root is an empty place |
| `AlertsBarView`, `AlertItemView` | the kit's `notify`; `alertsBarModel` keeps the list for scripts and agents |
| `NotificationView` | a small view for a notice that is a part of a page |
| `ProgressOverlayView`, screen lock | the kit's `showProgress` over the content of the window; `progressModel.ts` makes the header inert, but not the buttons of the window |
| `SplitButtonView` | a small view with the kit's class |
| `overlayRegistry`, `tooltipRegistry`, `focus-restore`, `overlayLayer` | the kit's layers. `shared/frame-press.ts` still reports a press inside of a browser page, a board or the HTML viewer |

The menu bar is a layer of the kit too (`addLayer`). The popovers of av-grid go into the top layer (`DataGrid/cell-tooltip.ts`) until the grid is exchanged.

## Behaviour that changed

- Notifications stand at the top right below the header, also what `ui.notifyProgress` shows. It was in the middle.
- A click beside a dialog closes none any more; three did.
- A menu closes first and then does what was chosen. It closes when the window loses the focus.
- Tooltips are above, or below where there is no room, and all come after the same time. One also comes for every `title` in the page.
- The buttons of the dialogs for translating, adding a repository and publishing are in the footer.
- Every dialog has its main action first and "Cancel" last, as in Windows (user decision; the kit does the same now). The main action is coloured, red when it deletes or overwrites: `dialogButtonVariant` in `api/dialogs/dialog-buttons.ts`. So do the footer of Edit Columns and the default buttons of `input.confirm` in the log view.
- `ui.addScreenLock()` shows a spinner.

## Changed in the kit for it

All general, each found because Persephone needed it: `onCancel` for dialog and popover; `name` for menu items and dialog buttons; the focus goes back to
the text in which the user was writing; a held Enter or Escape doesn't go on in what has the focus next; progress doesn't cover a dialog that the work
itself opened; an icon of a dialog can be an element; a tooltip leaves room for the outer one, goes away when its place scrolls and doesn't come while
dragging; exports for layers of one's own (`addLayer`, `removeLayer`, `focusToGiveBack`, `isRestoringFocus`, `keepOnTop`).

## Checked

Type check, lint, the kit's unit tests. By mouse and keyboard in a window of the profile `dev`: editor categories, language menu with search, tab menu,
quick settings, menu bar, tooltips of buttons, grid cells, files and links, notifications, the dialogs for confirming, input, password, text, commit, Open
URL, link (with select and path inside), namespace, toolset and proxy; progress with a question above it; page menu, page context menu, zoom, site
permissions, URL suggestions and tab preview above a browser page; CSV options; Edit Columns with unsaved changes and the grid's own list inside; board
menu, closed by a press in the board; Git pull menu. Light theme: tree, menu, notifications, dialog.

Not tried: creating a board, library setup, trusting a board, publishing to a catalog, adding a repository, translating a text, file conflict when moving,
voice typing, downloads list, compare of file revisions, a browser session window.
