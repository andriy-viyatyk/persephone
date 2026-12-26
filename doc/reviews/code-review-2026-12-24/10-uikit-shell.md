# 10 UIKit and the application shell

## Summary

**Verdict: Good, with weak spots in the dropdowns and in keyboard access.** Clearly better than the first round
(Mixed). The two epics did what they promised: dialogs and menus have one focus owner, 17 dialogs share one frame, a
disposed child leaves its parent, and the documents now teach the code that exists.

What is good:
- `uikit/shared/focus-restore.ts` is a small class of rules with one stack. I walked dialog over dialog, menu over
  dialog, dialog from a menu item, and closing in the wrong order: each ends in the right place.
- `DialogFrameView` is safe by default (Cancel or nothing has the focus, Enter only from a text input). `showDialog`
  settles once and disposes the model, so models only need `isLive`.
- "Adding a dialog" in `component-guide.md` answers the first round's key question. `uikit/CLAUDE.md` and
  `trait-system.md` have no React samples any more.
- The tab drag between windows: main keeps one record per drag, takes window indexes from the sender, uses it once.
- No hardcoded colors in the area. No leaked global listener, timer or observer found.

The three biggest problems:
1. **A long dialog loses its title and its buttons** (UI2-B1). The new frame has no height limit and no scrolling.
2. **Dropdown rules still have no owner.** A narrowed `Select` list keeps the old highlight, so Enter does nothing or
   picks another row (UI2-B2). `PathInput` never scrolls to its highlight. Both open again when focus comes back.
3. **The keyboard work stopped at dialogs.** `Checkbox` cannot be used with the keyboard at all (UI2-B3), popovers and
   the Menu Bar do not give the focus back (UI2-B8), and most buttons show no focus (UI2-B9).

## Coverage

- **Read in full:** every changed file of the area; `uikit/`: `shared/`, `Dialog`, `Menu`, `Popover`, `Select`,
  `MultiSelect`, `MultiListBox`, `ListBox` views and models, `Tree` (model, view, row, keyboard, drag), `PathInput`,
  `TagsInput`, `Input`, `Textarea`, `DateInput`, `Slider`, `Tag`, `Label`, `Breadcrumb`, `Button`, `IconButton`,
  `SplitButton`, `Splitter`, `Toolbar`, `RadioGroup`, `SegmentedControl`, `Checkbox`, `Switch`, `SelectableRow`,
  `TruncatedText`, `HelpIcon`, `CategoryList`, `CollapsiblePanelStack`, `Notification`, `Progress`, `ProgressBar`,
  `Panel`, `Text`, `Minimap`, `ImageViewport`, `Tooltip`; `api/dialogs/`, `api/ui.ts`, `api/shell/`; `ui/dialogs/`,
  `ui/tabs/`, `ui/sidebar/`, `ui/app/`, `ui/link-menus/`; `components/page-manager/`; `theme/custom-theme*.ts`.
- **Read outside the area, where a finding needed it:** `KeyboardService.ts`, `core/state/`, `drag-model.ts`,
  `page-move.ts` (first half), `EditLinkDialogView.ts`, `CatalogPublishDialogView.ts`, `core/traits/dnd.ts`.
- **Skimmed:** `AutocompleteView`, `PageTab.css`, other component CSS (read for focus, `[hidden]`, size), the three
  standards pages, `uikit/CLAUDE.md`, `global-styles.ts`.
- **Not opened:** story files, built-in theme palettes, `icons.ts`, `icon-registry.ts`, `language-icons.ts`,
  `color-math.ts`, `tokens.ts`, `Divider`, `Dot`, `Spacer`, `Spinner`, `ThemePreview`, `Ornament`.
- Nothing was run. All bugs come from reading code and CSS.

## Fixes of the first round

| Id | Verdict | Note |
|----|---------|------|
| UI-B8 | holds | `Select`, `MultiSelect`, `Autocomplete` close by `focusLeftDropdown`. `PathInput` has one path left open: UI2-B6 |
| UI-B9 | partly | Dialogs and menus are right. Popovers and the Menu Bar still lose the focus: UI2-B8 |
| UI-B13 | partly | No toast is dropped any more, but a fourth **error** is still not drawn: UI2-B4 |
| UI-B15 | partly | The three named buttons are fixed. The "New page" arrow and every `openMenu` button still reopen: UI2-B10 |

UI-B1 to B7, B10, B11, B12, B14 and B16 hold for all callers I found. `CatalogPublish` stays off the frame on purpose
and follows the same focus rules. The "changed on disk" question (EPIC-255) focuses Cancel and Escape cancels it.

## Bugs

### UI2-B1: A dialog taller than the window loses its title and its buttons
- **Severity:** Medium - **Status:** CONFIRMED (from CSS) - **Origin:** older
- **Where:** `src/renderer/uikit/Dialog/Dialog.css:7-23`, `:52-58`; `src/renderer/uikit/Dialog/DialogFrameView.ts:82-92`
- **Trigger -> result:** An agent registers a toolset with 30 tools (one text line or more per tool,
  `RegisterToolsetDialogView.ts:73-82`), or a board with many permissions asks for trust, in a small or zoomed window.
  The dialog grows over both edges. The header, the warning and both buttons are outside the window, and nothing
  scrolls.
- **Why it happens:** `.dialog-shell` centers its child and `.dialog-content-shell` has `overflow: hidden` but no
  `max-height`. `maxHeight` is optional and no frame dialog passes it; only `CatalogPublish` does. `#root` clips the
  rest.
- **Fix:** In `Dialog.css`, limit a centered `.dialog-content-shell` to the shell's height minus a margin. Let the
  frame wrap `body` in one region that scrolls (`min-height: 0; overflow: auto`) and keep header and footer fixed.

### UI2-B2: Typing in a Select keeps the old highlight, so Enter picks another row or nothing
- **Severity:** Medium - **Status:** CONFIRMED - **Origin:** older
- **Where:** `src/renderer/uikit/Select/SelectModel.ts:307-319` and `:439-442`;
  `src/renderer/uikit/MultiListBox/MultiListBoxModel.ts:122-127`
- **Trigger -> result:** In Edit Link the target is "HTML Preview" (row 5). Focus the field, type `json`. One row is
  left, nothing is highlighted, and Enter does nothing. Type `pre` with "Browser" selected (row 2): the third match is
  highlighted, and Enter picks it. Arrow Down after typing jumps to the last match.
- **Why it happens:** Opening seeds `activeIndex` with the selected row. `onInputChange` changes the filter but, while
  open, leaves `activeIndex` as it was. `nextActiveIndex` then clamps the old index to the end of the short list.
  `AutocompleteModel.onInputChange` resets it, with a comment that says why.
- **Fix:** When the query changes, set `activeIndex` to the selected row if it is still in the list, else to the first
  match. Do the same in `MultiListBoxModel.setSearchText` and in `EditorCategoriesPopoverView` (known small item).

### UI2-B3: Checkbox cannot be used with the keyboard and has no role
- **Severity:** Medium - **Status:** CONFIRMED - **Origin:** older
- **Where:** `src/renderer/uikit/Checkbox/CheckboxView.ts:38-100`; `Checkbox.css` has no focus rule
- **Trigger -> result:** Tab through Settings, "Link Script Library" or the "Apply to all" conflict dialog: the focus
  skips every checkbox and Space cannot change it. A screen reader reads plain text without "checkbox, checked".
- **Why it happens:** The root is a `<label>` without an input: no `tabindex`, no `role`, no `aria-checked`, only a
  click
  listener. `Switch` and `RadioGroup` do this right. All 12 creation sites have the problem.
- **Fix:** In `CheckboxView`: `role="checkbox"`, `aria-checked`, `aria-disabled`, `tabIndex` 0 or -1, Space toggles,
  and a
  `:focus-visible` outline. Keep the `<label>` root and `data-checked`, which tests and stylesheets use. The dialog
  focus
  trap finds it by its `tabindex`. Check `CatalogPublishDialogView.ts:87`, which puts it inside another `<label>`.

### UI2-B4: With three errors on screen, the next error is not shown
- **Severity:** Medium - **Status:** CONFIRMED - **Origin:** older, kept by the fix of UI-B13
- **Where:** `src/renderer/uikit/Notification/AlertsBar.ts:12-17` and `:65-68`
- **Trigger -> result:** Three error toasts are open (they never close by themselves). A save fails: its error is added
  to
  the list but not drawn. If a warning was visible as the fourth toast, it disappears in the same moment.
- **Why it happens:** `visibleAlerts` draws the first three and adds the newest one only when it is not an error and not
  persistent. `addAlert` closes the older warning first, then adds an error that is not drawn.
- **Fix:** Always draw the newest alert, whatever its type. If more than one is hidden, show the number ("2 more").

### UI2-B5: Every encrypted file uses the same salt
- **Severity:** Medium - **Status:** CONFIRMED - **Origin:** older (this file was called "clear" in the first round)
- **Where:** `src/renderer/api/shell/encryption.ts:18-39`
- **Trigger -> result:** Someone gets encrypted files of several users, or several files of one user. One table of
  passwords, computed once with the salt from the public source, tests all of them. The same password always gives the
  same key. 100,000 PBKDF2 rounds is also low today.
- **Why it happens:** The salt is a constant in the code. `assets/guides/encryption.md:82` names the algorithm and the
  rounds, not the fixed salt.
- **Fix:** Write a new version `ENC-v002:` with a random 16-byte salt before the IV and more rounds. Keep reading v001.
  `encryptionVersion` and the switch in `decryptText` are ready for it. A file moves to v002 at its next save.

### UI2-B6: The suggestion list of tag and category fields does not follow the highlight
- **Severity:** Low - **Status:** CONFIRMED - **Origin:** older
- **Where:** `src/renderer/uikit/PathInput/PathInputView.ts:103-110` and `:136-139`; `PathInputModel.ts:35-40`,
  `:135-148`
- **Trigger -> result:** (a) A tag field with more than about ten suggestions: Arrow Down moves the highlight out of the
  240 px list, and the list does not scroll. (b) Pick a tag with the mouse, click the field again, press Tab: the list
  stays open over the next field.
- **Why it happens:** (a) `scrollIntoView` uses `model.getRowRef`, but `setRowRef` is only ever called with `null`, so
  the
  map is always empty. (b) `onInputBlur` returns early while `selectionMade` is set and does not close the list; the
  click that opened it again does not clear the flag.
- **Fix:** (a) Find the row with `suggestionList.get(path)` and delete `rowRefs`, `setRowRef` and `getRowRef`. (b) Set
  `open = false` before the early return.

### UI2-B7: Shift+Tab leaves a dialog when the dialog itself has the focus
- **Severity:** Low - **Status:** CONFIRMED - **Origin:** the trap is older; the dialog gets the focus more often since
  EPIC-253 and EPIC-262
- **Where:** `src/renderer/uikit/Dialog/DialogView.ts:222-226`
- **Trigger -> result:** "Board permissions changed" opens with no button focused (by design). Press Shift+Tab: the
  focus
  goes to the page behind. Keys now change that page, and Escape does not close the dialog. The same after a failed
  Create, where the frame focuses the dialog because its button was disabled.
- **Why it happens:** The backward case tests `active === first || !root.contains(active)`. `contains` is true for the
  root
  itself, so the browser moves to the element before the dialog.
- **Fix:** Add `|| active === this.root` to the backward case.

### UI2-B8: Popovers and the Menu Bar do not give the keyboard back
- **Severity:** Low - **Status:** CONFIRMED - **Origin:** older (rest of UI-B9)
- **Where:** `src/renderer/ui/tabs/EditorCategoriesPopoverView.ts:70` with `PageTabsView.ts:365-372`;
  `src/renderer/ui/sidebar/MenuBarView.ts:187-203`; `src/renderer/uikit/Popover/PopoverView.ts:322`
- **Trigger -> result:** While typing in a document, open the "New page" list or the Menu Bar, then press Escape. The
  document does not have the caret; typing does nothing until the user clicks.
- **Why it happens:** Both take the focus. Closing removes or hides the focused element, so the focus falls to `<body>`.
  Only the quick-settings popover restores it, with its own copy of the rule (`HeaderQuickSettingsPopover.ts:292-300`).
- **Fix:** UI2-1.

### UI2-B9: Most buttons show no keyboard focus
- **Severity:** Low - **Status:** CONFIRMED - **Origin:** older
- **Where:** `src/renderer/uikit/Button/Button.css:14`, `src/renderer/uikit/IconButton/IconButton.css:11`
- **Trigger -> result:** Tab through a toolbar, a sidebar or Settings: nothing shows where the focus is. Inside a dialog
  the header X has the same problem; `Dialog.css:47` covers only `[data-type="button"]`.
- **Why it happens:** Both set `outline: none` and have no `:focus-visible` rule. `Tag`, `Slider`, `Switch` and
  `HelpIcon` have one. Some editors add their own (`settings.css:116`).
- **Fix:** One `:focus-visible` rule in each of the two files, then remove the local copies.

### UI2-B10: A second click on a menu button opens the menu again
- **Severity:** Low - **Status:** CONFIRMED - **Origin:** older (UI-B15, partly fixed)
- **Where:** `src/renderer/ui/tabs/PageTabsView.ts:365-384`; `src/renderer/uikit/Menu/attach-menu.ts:19-41`
- **Trigger -> result:** Click the arrow next to "+" to open the list, click it again to close it: it closes and opens.
  The same for the browser "..." menu, the search engine menu, the board toolbar menus and every split button.
- **Why it happens:** The press on the button is an outside press and closes the popover. The click then sees "closed"
  and
  opens. EPIC-262 fixed three callers with a selector.
- **Fix:** UI2-1.

### UI2-B11: The row tooltip opens over the context menu
- **Severity:** Low - **Status:** CONFIRMED - **Origin:** older (lost when React was removed)
- **Where:** `src/renderer/ui/dialogs/poppers/AppPopupMenuView.ts:50-74`; `src/renderer/uikit/Menu/MenuView.ts:327-349`
- **Trigger -> result:** Right-click a file in the Explorer at once and hold the mouse still. After 0.8 s the path
  tooltip
  opens on top of the menu (z-index 1100 over 1000).
- **Why it happens:** The view registers the menu with `overlayRegistry` from a callback it passes as `ref`. Nothing
  reads
  `ref` any more: `MenuView` knows `onFloatingRoot`. The function lands in the rest props, and its source text is
  written
  into the DOM as a `ref` attribute. Menus from `openMenu` never register.
- **Fix:** Register in `MenuContentView.onMount`, where every menu passes, and delete `setMenuRef` and `registeredRef`.
  Type the props of `menuProps()` as `MenuProps`, so the compiler finds such a leftover.

### UI2-B12: Dropdowns open again when the focus comes back by itself
- **Severity:** Low - **Status:** CONFIRMED (relies on the browser sending `focus` when a window is activated)
- **Origin:** older for windows; more often since EPIC-262, because every menu and dialog now restores the focus
- **Where:** `src/renderer/uikit/Select/SelectModel.ts:321-327`;
  `src/renderer/uikit/PathInput/PathInputModel.ts:127-133`
- **Trigger -> result:** Pick a value in a Settings dropdown, switch to another program and back: the list opens over
  the page. The same after a context menu on the field, or when a dialog that opened from the choice closes.
- **Why it happens:** Every `focus` event opens the list. The code does not ask `isRestoringFocus()`, which exists for
  this and which only tooltips use, nor whether the window just became active.
- **Fix:** Ignore a focus event during `isRestoringFocus()` and one that follows a window `blur`. Or do as
  `MultiSelect`:
  open on click, typing and arrow keys, not on focus. The second is simpler.

### UI2-B13: One dialog view that throws blocks all dialogs of the window
- **Severity:** Low - **Status:** PLAUSIBLE (the path is traced; I know no view that throws today)
- **Origin:** older
- **Where:** `src/renderer/api/dialogs/dialogs-state.ts:48-57`; `src/renderer/ui/dialogs/ModelViewSlotHost.ts:46-63`
- **Trigger -> result:** A dialog view throws in its constructor or `mount()`, or its registration is missing. The
  caller
  waits forever, all app shortcuts stop (`isModalOpen()` stays true), and no later dialog appears until a restart.
- **Why it happens:** The state dispatch reports the error, but the entry stays in `dialogsState`. Each later
  `reconcile`
  reaches the same entry first and throws before it creates the new one. A failed `mount()` is worse to see: its root is
  already in the document, a transparent layer over the window.
- **Fix:** In `createSlot`, catch, remove the root, close the model with `undefined` and report the error.
  `component-guide.md:69` describes the hanging promise as a fact; update it.

### UI2-B14: An image does not fit again when its page changes size
- **Severity:** Low - **Status:** CONFIRMED - **Origin:** older
- **Where:** `src/renderer/uikit/ImageViewport/ImageViewportView.ts:79` and `:217`; `ImageViewportModel.ts:151`;
  `src/renderer/uikit/Minimap/MinimapView.ts:82`
- **Trigger -> result:** (a) A large image fits the page. Open the sidebar, or group the tab with another: the image is
  cut off until the next click. (b) Tilt the wheel or swipe sideways over an image: it zooms in. (c) The Markdown
  minimap
  marker is wrong after the same resize, and after images finish loading, until the next scroll.
- **Why it happens:** (a, c) Both listen to the window's `resize` only. (b) `deltaY > 0 ? out : in` treats 0 as "in".
- **Fix:** A `ResizeObserver` on the root (and on the minimap's source and content). Return when `deltaY` is 0.

### UI2-B15: The Markdown minimap is a second copy of the document for the keyboard and screen readers
- **Severity:** Low - **Status:** CONFIRMED - **Origin:** older
- **Where:** `src/renderer/uikit/Minimap/MinimapView.ts:65-78`
- **Trigger -> result:** Tab after the last link of a Markdown page: the focus goes through all links again, now in the
  tiny copy. A screen reader and a page snapshot also read everything twice.
- **Why it happens:** The mirror is a deep clone of the content. It has `pointer-events: none`, but links stay
  focusable.
- **Fix:** Set `inert` on the content container (it also hides it from assistive technology).

### UI2-B16: Open Tabs in the Menu Bar keeps the old selection
- **Severity:** Low - **Status:** CONFIRMED - **Origin:** older
- **Where:** `src/renderer/ui/sidebar/OpenTabsListView.ts:45-46` and `:88`
- **Trigger -> result:** Open the Menu Bar, Open Tabs, click another tab. The page changes, but the old row stays marked
  until the mouse moves to another row.
- **Why it happens:** `isSelected` reads the active page, but the view follows only `state.pages`. Activation changes
  `state.ordered`.
- **Fix:** Bind the active page id too and pass it as `selectionSignal`. Then hover no longer needs to rebuild all rows
  (known small item).

### UI2-B17: Ctrl+F does nothing in the Script Library right after a folder is linked
- **Severity:** Low - **Status:** CONFIRMED - **Origin:** older
- **Where:** `src/renderer/ui/sidebar/MenuBarView.ts:330-350`; `menu-bar-folder-ui.ts:215-221`
- **Trigger -> result:** Menu Bar, Script Library, link a folder, press Ctrl+F: nothing. After a change of the folder,
  the
  handle still points at the disposed tree.
- **Why it happens:** The handle is captured once, when the panel is created, and then holds no model or an old one.
- **Fix:** Let `capture` return functions that read `view.model` when they are called.

### UI2-B18: Cancel does nothing while a rename or a new file is running
- **Severity:** Low - **Status:** CONFIRMED - **Origin:** new since 2026-12-21 (EPIC-253)
- **Where:** `src/renderer/api/dialogs/InputDialog.ts:51-52`; `src/renderer/ui/dialogs/InputDialogView.ts:13-21`
- **Trigger -> result:** Rename a file on a slow network drive and press Cancel. The button looks active and does
  nothing.
  Escape and the X do close the dialog.
- **Why it happens:** `press()` returns at once while `running`, for every button.
- **Fix:** Block only the submit button. Another button closes the dialog, as `onCancel` does.

### UI2-B19: Pasted text in a Textarea cannot be undone
- **Severity:** Low - **Status:** CONFIRMED for undo, PLAUSIBLE for the carriage return - **Origin:** older
- **Where:** `src/renderer/uikit/Textarea/TextareaView.ts:258-278`
- **Trigger -> result:** Paste into a commit message, press Ctrl+Z: the paste stays. Text from Windows programs may also
  keep `\r`: `singleLine` removes only `\n`. I did not check whether Chromium already removes `\r` here.
- **Why it happens:** The handler cancels the paste and inserts a text node by hand, which the undo history does not
  see.
- **Fix:** For multi-line fields delete the handler: `contenteditable="plaintext-only"` already pastes plain text. For
  `singleLine` use `document.execCommand("insertText", false, text)` with `\r` and `\n` removed.

**Checked, no bug.** The 37 `strictNullChecks` errors in `Tree` and `ListBox`: 31 are row hosts created in `onMount` and
used after it, 5 are `dataTransfer` on real drag events, one is a boolean type. **Page groups:** `AppPageManagerView`
builds
group containers before new slots; restore and page moves group in a later update. **Virtual lists:** empty, one row,
changed row count and resize are handled.

## Refactorings

### UI2-1: Popovers and the Menu Bar join the overlay focus owner, and a popover knows its own anchor
- **Priority:** P2 - **Effort:** M
- **Where:** `uikit/Popover/PopoverView.ts`, `uikit/Menu/attach-menu.ts`, `ui/sidebar/MenuBarView.ts`,
  `ui/app/HeaderQuickSettingsPopover.ts:292-300`
- **Problem:** UI-1 covered the surfaces that opened the bugs. Popovers that take the focus have no rule, and "is my
  own button outside?" is answered by each caller with a selector (eight do, the rest forgot).
- **Refactor:** `PopoverView` calls `captureFocus` when focus first moves into its floating root, and releases on close;
  a dropdown whose input keeps the focus never captures. A press inside an `Element` anchor is not an outside press.
  `openMenu` then needs a toggle: its callers close when a handle exists. The Menu Bar captures on open. Delete the
  quick-settings copy and the selectors that only name the anchor. This takes in UI-7.
- **Payoff:** Fixes UI2-B8 and UI2-B10 for all present and future callers.
- **Risk / contracts:** Ten `openMenu` sites today either reopen or call `update()` on a second click; check each.
  `outsideClickIgnoreSelector` stays for other surfaces (submenus, `.avg-popover`).

### UI2-2: One dropdown field for `Select` and `MultiSelect`; delete `Autocomplete`
- **Priority:** P2 - **Effort:** M (the deletion alone: S)
- **Where:** `uikit/Select/`, `uikit/MultiSelect/`, `uikit/Autocomplete/` (982 lines)
- **Problem:** `Autocomplete` has no user: only its story and `storyRegistry.ts` import it. EPIC-262 still had to repeat
  its fix there. `SelectView` and `MultiSelectView` are near copies (two clones of 20 and 26 lines, plus the same
  `focusin` block added to both in this round). `resizable` is used by stories only.
- **Refactor:** First delete `Autocomplete` with its story and its lines in `uikit/CLAUDE.md` and
  `key-files/ui-theme.md`.
  Then do UI-5 for the two that remain: a helper the views own, which holds input, chevron, popover, ids, "close when
  focus leaves" and "when does focus open it". Put the highlight rule of UI2-B2 in `shared/list-filter.ts` or
  `list-navigation.ts` as one function. Remove `resizable`, and the ten one-line setters of `MultiListBoxView`.
- **Payoff:** About 1,200 lines less; UI2-B2 and UI2-B12 are fixed in one place.
- **Risk / contracts:** `data-type`, `data-id`, `aria-controls`. Leave `PathInput` separate.

### UI2-3: Split `PageTabView` (UI-8, still valid)
- **Priority:** P2 - **Effort:** M - **Where:** `src/renderer/ui/tabs/PageTabView.ts` (787 lines)
- **Problem:** Unchanged since the first round, plus the session icon. Tab menu, language menu, drag and projection are
  in
  one class, and each keystroke in a document still rebuilds the tab's SVG icons (`:280`, `:325-328`).
- **Refactor:** As in UI-8: `page-tab-menu.ts`, `PageTabLanguageButton`, `page-tab-drag.ts` next to
  `api/pages/page-tab-transfer.ts`. The view skips an equal projection.
- **Payoff:** "Add a tab menu item" touches one small file.
- **Risk / contracts:** Menu item ids are used by tests and guides.

### UI2-4: Shared icon and row slots (UI-6, smaller now)
- **Priority:** P3 - **Effort:** S
- **Where:** `uikit/shared/slots.ts`; nine call sites in eight components; `ListItemView.ts:211-274`,
  `TreeItemView.ts:263-385`
- **Problem:** `isIconName(icon) ? createIconElement(icon) : createIconPlaceholderElement()` is written nine times. The
  "same node and still mine" rule was copied from `TreeItemView` to `ListItemView` to fix UI-B12.
- **Refactor:** `iconContent(icon)` in `slots.ts`, and a small `NodeSlot` for the pooled rows. Create fixed hosts as
  `readonly` fields in the same change; that removes 31 of the 37 null errors, and `uikit/` can join the strict list
  (UI-9).
- **Payoff:** One place for the pooling rule; real nulls in shared components fail the type check.
- **Risk / contracts:** `TreeItem` detaches an empty icon host; keep that in the row.

### UI2-5: Say which props of a UIKit view can change
- **Priority:** P3 - **Effort:** M
- **Where:** `ButtonView.ts:125-137`, `TagView.ts:119-138`, `InputView.ts:206-227`, and 24 empty `*_LEGACY_KEYS` arrays
- **Problem:** Rest props are applied once, at mount. A few names are repeated by hand for updates, and the list
  differs per
  component. A changed `aria-label` on a `Button` type-checks and is ignored. The empty `LEGACY_KEYS` arrays are noise.
- **Refactor:** One helper in `dom-props.ts` that applies changed attributes on every update by comparing with the last
  applied value (listeners stay as they are). Delete the hand lists and the empty arrays.
- **Payoff:** A class of "my update did nothing" bugs goes away, and about 150 lines.
- **Risk / contracts:** `Tree` and `Select` keep rest props off the state path on purpose; the helper runs only from
  `onUpdate`.

## Open refactorings of the first round

| Id | State | Note |
|----|-------|------|
| UI-1 | done | For dialogs and menus; the rest is UI2-1 |
| UI-2 | done | 17 of 18 dialogs; field props are still written twice in most views, which is acceptable |
| UI-3 | done | Good result |
| UI-4 | done | Correct for `releaseChild` after a self-dispose too |
| UI-5 | open | Smaller once `Autocomplete` is deleted: UI2-2 |
| UI-6 | open | The bug was fixed by a second copy: UI2-4 |
| UI-7 | open | UI2-1 |
| UI-8 | open | UI2-3 |
| UI-9 | open | 37 errors, no real null; do it with UI2-4 |

## Small items

- Dead code still there: `FolderItemView` class, `rootRef` and `setRootRef` (three models), `SelectItemsResult`,
  `compositeColorString`, `BrowserIcon`, `theme/universal-colors.ts`, `PathInputModel.init()`.
- `MenuModel` has no Arrow Right / Arrow Left for submenus, and Escape in a submenu closes the whole menu: the parent's
  document listener also sees the key.
- `MenuView.removeRow` (`:246-256`) removes the raw handlers, not the guarded ones that `listen()` added. Harmless;
  delete
  the three lines.
- `PageTabsView.handleWheel` cancels the event but uses only `deltaY`: a sideways swipe over the tab strip does nothing.
- `Select` has no `aria-activedescendant` on its input, so a screen reader does not announce the highlighted row.
- `Breadcrumb` segments, clickable `Tag`s, `CategoryList` rows and the MCP / Mneme indicators work with the mouse only.
- No rule for Windows high contrast (`forced-colors`): selection is background color only, so it probably disappears.
- A `Textarea` that is emptied by hand probably shows no placeholder: the browser leaves a `<br>`, and the rule is
  `:empty`.
- `Select` moves the highlight onto `disabled` and `section` rows and would choose them. No caller passes such items.
- `SelectView.ts:325-337` and `MultiSelectView.ts:312-321` still describe refs that do not exist; `pooled-row-host.ts`
  explains two things twice (`:41-52`, `:135-143`); `index.ts:44-46` argues against a framework that is gone.
- Two quick `showAppPopupMenu` calls can still show two menus: the clipboard read is between closing and opening.
- "Hide status chrome while recording" is still coded twice, and restores the old visibility of the MCP indicator even
  if
  the server started or stopped meanwhile (`HeaderStatusIndicatorsView.ts:120-130`).
- Known and in the backlog, not repeated here: app shortcuts behind a progress overlay, a notification that hides the
  overlay, and the Edit Columns popover that outlives its page.
