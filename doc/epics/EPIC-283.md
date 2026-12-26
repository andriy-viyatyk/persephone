# EPIC-283: Keyboard, dropdowns, popovers (code review round two)

## Status

**Status:** Completed
**Created:** 2026-12-25
**Completed:** 2026-12-25

## Overview

Roadmap item 1.10 of the [2026-12-24 code review](../reviews/code-review-2026-12-24.md) (details:
[10-uikit-shell.md](../reviews/code-review-2026-12-24/10-uikit-shell.md)): UI2-1 and UI2-2 with all UI2 bugs except UI2-B5. Everything that opens over a page
closes predictably, gives the keyboard back, and can be used without a mouse.

**The rule of this epic:** a surface that opens has one owner that knows what is open, who opened it and who gets the keyboard next. No caller repeats that rule.

## Goals

- Closing a popover, a menu or the Menu Bar puts the caret back where the user was typing, unless the user clicked somewhere else.
- A second click on a button closes what the first click opened.
- One Escape closes one surface, the innermost one.
- A dropdown opens when the user asks for it, highlights a row that is in the list, and shows the highlighted row.
- Every control can be reached and operated with the keyboard, and shows it.
- A dialog always shows its title and buttons, and one broken dialog does not stop the others.
- A new error is always seen.

## Linked Tasks

| Task | Title | Findings | Status |
|------|-------|----------|--------|
| [US-2621](../tasks/US-2621-open-surfaces-one-owner/README.md) | Popovers, menus and the Menu Bar share one owner of open surfaces | UI2-1, UI2-B8, B10, B11 | Done |
| [US-2622](../tasks/US-2622-one-dropdown-field/README.md) | One dropdown field; `Autocomplete` is deleted | UI2-2, UI2-B2, B6, B12 | Done |
| [US-2623](../tasks/US-2623-dialogs-stay-usable/README.md) | Dialogs stay usable: size, focus, failure, Cancel | UI2-B1, B7, B13, B18 | Done |
| [US-2624](../tasks/US-2624-keyboard-controls/README.md) | Checkbox, buttons and text fields with the keyboard | UI2-B3, B9, B19 | Done |
| [US-2625](../tasks/US-2625-toasts-images-minimap/README.md) | Toasts, images and the Markdown minimap | UI2-B4, B14, B15 | Done |
| [US-2626](../tasks/US-2626-menu-bar-lists/README.md) | The lists of the Menu Bar stay current | UI2-B16, B17 | Done |

Not here: UI2-B5 (roadmap 2.3); UI2-3, UI2-4 and UI2-5 (backlog).

## Design (binding for the tasks)

### US-2621: one owner of open surfaces

- `uikit/shared/focus-restore.ts` keeps the one stack of open surfaces: dialogs, menus, popovers, the Menu Bar. Being on the stack and owning the focus are two facts:
  a popover joins when it opens, and it captures the focus only when the focus first moves into its floating root. A surface that never had the focus does not move
  it, except back past the mouse press on its own button (next rule), and does not count as "the surface above owns the keyboard".
- **Where the focus goes back:** to the element that had it, and only when the focus is still inside the closing surface or on `<body>`. When a mouse press on the
  anchor button moved the focus from a text to that button, "where it was" is the text. When the button was reached with the keyboard, it is the button. This rule
  needs the anchor, so it applies to surfaces with an `Element` anchor and to the Menu Bar; dialogs keep their present rule.
- **Escape:** the document listener of a popover acts only when its surface is the topmost one that can be closed and the event is not `defaultPrevented`; it then prevents the
  default. So a submenu closes before its menu, and a popover before its dialog, also when the focus never moved into the popover (a dialog that is covered by such a surface leaves
  Escape to it). It stays in the bubble phase, so an inline edit inside a popover can use Escape first. A surface without `onClose` never takes the key.
- The global Escape of a browser page (stop, close find) yields to an open surface that can close.
- **A held key** that closed a surface does nothing more until it is released: its repeats reach neither the editor that gets the focus nor the next surface.
- **The anchor is not outside:** a press inside an `Element` anchor does not close the popover. Selectors that only name the anchor are deleted;
  `outsideClickIgnoreSelector` stays for other surfaces (submenus, `.avg-popover`).
- **Second click closes:** one small class in `uikit/Menu/` holds the open menu of a button (`toggle(anchor, options)`, `close()`, `dispose()`), replaces the `MenuHandle`
  field with its `onClose` in all `openMenu` sites, and closes on the second press on the same anchor. A press on another anchor of the same owner opens there.
- Menus register with `overlayRegistry` in `MenuContentView.onMount`. The props of `menuProps()` in `AppPopupMenuView` are typed, `setMenuRef` and `registeredRef` go.
- Submenus: Arrow Right opens the submenu of the highlighted row and highlights its first enabled row, Arrow Left closes it and returns to the parent row, Enter on a row with a submenu does the same as
  Arrow Right, anchored to its row and not to the list. In a menu with a search box, the arrows stay with the text unless the caret cannot move that way.
- `showAppPopupMenu`: a second call supersedes a first one that still waits for the clipboard.

### US-2622: one dropdown field

- `Autocomplete` is deleted with its story and its lines in the documents.
- One helper that `SelectView` and `MultiSelectView` own holds the input, the chevron, the popover, the ids, "close when the focus leaves" and "what opens it". `data-type`, `data-id`,
  `aria-controls` and the element structure stay as they are. `resizable` and the ten one-line setters of `MultiListBoxView` go, if nobody but a story uses them.
- **What opens a dropdown:** a click, typing, the arrow keys, Enter, Space; not the focus alone. `PathInput` is a text field: a click, typing and the arrow keys open it, while Enter and Space
  on the closed field stay what they are. The first edit of a closed `Select` replaces the shown label. No caller needs the list open on focus today; `openList()` exists for one that does.
  `_suppressFocusOpen` goes.
- **The highlight after the query changes** is one function in `shared/`: the selected row if it is still in the list, else the first row that can be chosen, else none. `Select`,
  `MultiListBox` and `EditorCategoriesPopoverView` use it. Rows that are `disabled` or `section` are never highlighted and never chosen.
- The input names the highlighted row in `aria-activedescendant` while the list is open.

### US-2623: dialogs

- The content of a centered dialog is limited to the window minus a margin; header and footer stay, the body scrolls. A dialog that fits looks exactly as before: same size, no scrollbar, no cut focus ring.
- B13 is reproduced before it is fixed. A dialog whose view fails is removed with its root, its model closes with `undefined`, the error is reported, and all others work. The same for poppers, which use the same host.
- A running input dialog blocks only its submit button. Cancel closes it, with the same meaning as Escape has today.

### US-2624: controls

- `Checkbox`: `role`, `aria-checked`, `aria-disabled`, `tabIndex`, Space, a ring. The `<label>` root and `data-checked` stay. One press gives one change, also inside another `<label>`.
- The focus ring is one `:focus-visible` rule for each control, from theme tokens, drawn as an outline that changes no size and is not cut by its container. Mouse users see what they saw before, also after a
  click that opens and closes something. Local copies go.
- `Textarea`: the browser pastes; the text is plain and Ctrl+Z takes it back. Single-line fields still get one line. The placeholder shows again after the field is emptied, if that is really broken.

### US-2625: toasts, images, minimap

- The newest alert is always drawn. At most three toasts that stay (errors, persistent ones) are drawn at a time, as today; when there are more, the oldest of them wait and a small line says how many. When one is closed, a waiting one comes back.
- An image that is fitted to its page is fitted again when the page changes size. An image that the user zoomed or moved keeps its zoom.
- The minimap follows the size of its document, and is `inert`.

### US-2626: the Menu Bar

- Open Tabs marks the active page at once; hovering no longer rebuilds all rows.
- The handle of the right view reads the live model on each call.
- Dead code that the review names is deleted: `FolderItemView`, `compositeColorString`, `BrowserIcon`, `theme/universal-colors.ts`, and comments about code that is gone.

## Notes

### 2026-12-25

- Decisions of the review used here: none of D1 to D6 concerns this item.
- Models: Opus 5.6 owns the epic, Sonnet 5.6 subagents plan, implement and run the completion skills.
- UI2-B13 is reachable: `app.ui.confirm("x", { buttons: [null] })` from a script threw in the view and blocked every later dialog of the window. All 18 bugs existed.
- Found on the way and fixed: a board's `disabled` select option arrived enabled (bridge 1.91.0), the search box of a `MultiSelect` could not choose the highlighted row,
  a held key went on into what got the focus back.
- **Decisions made in the owner's place:** Tab no longer opens a dropdown. After a mouse press on a button, closing what it opened gives the keyboard back to the text and not to the
  button; dialogs still return to their button. At most three toasts that stay are drawn, the oldest wait, and a line says how many. A sideways swipe does not zoom an image.
- **New owners:** the stack of open surfaces in `focus-restore.ts` (`captureFocus` with `anchor`, `canClose`, `takesFocus`; `hasClosableSurface`; the held-key rule), `MenuToggle`,
  the `anchor` of `showAppPopupMenu`, `DropdownFieldView`, `highlightAfterQuery` / `canChooseRow`, `openList()`, `createDialogScrollBody` with `data-part="dialog-actions"`,
  `ModelViewSlotHost.fail`.
- **Checks at the end:** 70 UI tests by name (67 new, 1 rewritten, 2 existing), 0 failed, 0 skipped; 4 of them again with `--prod`. The full suite has
  not run on this code.
- **Not verified:** a real paste with the system clipboard and Ctrl+Z in a multi-line field; IME, dead keys and AltGr on a closed `Select`; the second click on the pipe status,
  revision and translation popovers (they use the shared rule).
