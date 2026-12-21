> Part of the [2026-12-21 code review](../code-review-2026-12-21.md). Reviewed at commit `0bdca988`; line numbers drift, so search by symbol when they no longer match.

# 10 UIKit and the application shell

## Summary

**Verdict: Mixed.** The base is good. The layer above it (focus, dialogs, dropdowns) has no owner for its shared rules,
and that is where the bugs are.

What is good, and should stay as it is:
- `VanillaView`, `KeyedList`, `SubtreeSwap` and `fillSlot` give one clear lifecycle. Listener, observer and timer
  cleanup is consistently owned; I found no leaked global listener in this area.
- The virtual list core (`PooledRowHost`, `ListShellArms`, `createRepaintTracker`) landed as planned in 2026-11 and
  works. Empty, one-row and resize cases are handled, and scrolling after a row-set change is explicit.
- `Tree` is split well (`TreeKeyboardHandler`, `TreeDndModel`, `tree-expansion-map`). `TreeModel.ts` is long but one
  job.
- `api/shell/`, `theme/` and `components/page-manager/` are small and clear.

The three biggest problems:
1. **Nobody owns focus for overlays.** Dialogs, menus and popovers each save and restore focus themselves, in six
   places, with different rules. Results: confirmation dialogs get no keyboard focus at all (UI-B1), global shortcuts
   work behind a modal (UI-B2), and focus is lost or stolen when surfaces overlap (UI-B9, UI-B10).
2. **Every dialog is written by hand.** 14 views in `ui/dialogs/` repeat the same 60 to 90 lines. The copies have
   already drifted: four dialogs blank their own default title (UI-B4) and four treat Enter on Cancel as OK (UI-B3).
3. **The documents teach the removed stack and do not cover dialogs.** `uikit/CLAUDE.md` rules 1-3 show React components
   as the correct form, and no page says how to add a dialog.

**Key question.** *New sidebar panel:* yes, from `secondary-views.md` section 11 plus one example. *New dialog:* no. The
agent must discover a 6-step path by reading. See "Can a fresh agent build it?" below.

## Coverage

- **Read in full:** `uikit/shared/` (except `highlight.ts`, `create-contents-element.ts`, `toggled-icon-button.ts`),
  `Popover`, `Dialog`, `Menu`, `Select`, `Autocomplete`, `PathInput`, `TagsInput`, `Tree` (views, models, keyboard,
  drag), `ListBox`, `MultiListBox`, `Textarea`, `attach-tooltip.ts`, `Splitter`, `CategoryList`, `AlertsBar`,
  `progressModel.ts`; all of `api/dialogs/` and `api/shell/`; `api/ui.ts`; most of `ui/dialogs/`, `ui/tabs/`,
  `ui/sidebar/`, `ui/app/`; `components/page-manager/`; `core/state/model.ts`, `core/utils/scheduling.ts`.
- **Read in part:** `MultiSelectView` (by diff against `SelectView`), `Input`, `Notification`, `ProgressOverlay`,
  `CollapsiblePanelStack`, `SplitButton`, `RadioGroup`, `Toolbar`, `cell-tooltip.ts`, `HeaderQuickSettingsPopover.ts`,
  `TrustBoardDialogView.ts`, `custom-theme.ts`, `uikit/CLAUDE.md`, the three standards pages. Callers were read where a
  finding needs them.
- **Not opened:** `Minimap`, `ImageViewport`, `Panel/panel-style.ts`, `Tag`, `Label`, `Breadcrumb`, `DateInput`,
  `Slider`, `DataGridView`, story files, most CSS, theme palettes, `icons.ts`.
- Nothing was run in the app. The bugs come from reading code; one was also checked with a small simulation (UI-B12).

## Bugs

### UI-B1: Confirmation dialogs never take keyboard focus
- **Severity:** High - **Status:** CONFIRMED
- **Where:** `src/renderer/uikit/Dialog/DialogView.ts:181`; affected callers `ConfirmationDialogView.ts:47`,
  `NamespaceCollisionDialogView.ts:63`, `RegisterToolsetDialogView.ts:66`, `TorInfoDialogView.ts`,
  `TreeTransferConflictDialogView.ts`, `components/catalog-publish/CatalogPublishDialogView.ts`
- **Trigger -> result:** Edit a file and press Ctrl+W. The "Unsaved changes" dialog opens, but focus stays in Monaco.
  Escape, Tab and Enter do not reach the dialog, and typed keys, Enter included, change the document behind the modal.
- **Why it happens:** `autoFocus` is documented as "Default: true" (`DialogView.ts:37`), but the code is `if
  (!this.props.autoFocus) return;`, so a caller that omits it gets no focus. Escape and the Tab trap listen on the
  dialog root (`:110`), so they need focus inside it. The React version had `autoFocus = true`; commit `f25459c2`
  (US-1007) lost it. The UI test does not see it because it sends Escape with `target:
  '[data-name="confirmation-dialog"]'` (`integration-test/tests/shell/dialogs/dialogs.test.mjs:25`).
- **Fix:** Test `autoFocus === false` instead. Two traps: the first focusable element is the header X, so focus the
  primary button or first field instead; and focus after paint (`focusAfterPaint`), because `showAppPopupMenu` restores
  focus to the old element right after the menu item opened the dialog. Remove the `target` from the UI test so it
  covers this.

### UI-B2: Global shortcuts work behind an open modal dialog
- **Severity:** Medium - **Status:** CONFIRMED
- **Where:** `src/renderer/api/internal/KeyboardService.ts:77-160`; `src/renderer/api/pages/PageModel.ts:711`
- **Trigger -> result:** With "Unsaved changes" open, press Ctrl+W again: a second identical dialog stacks on the first.
  Ctrl+Tab switches the page under the dialog, Ctrl+N adds a page.
- **Why it happens:** The document `keydown` handler never looks at `dialogsState`, `DialogView` does not stop the
  event, and `PageModel.close()` has no guard against a second call while the first waits.
- **Fix:** In `KeyboardService`, skip page and window shortcuts while `dialogsState` is not empty (keep F12). Share one
  pending promise in `PageModel.close()`.

### UI-B3: Enter on Cancel submits the dialog
- **Severity:** Medium - **Status:** CONFIRMED
- **Where:** `src/renderer/api/dialogs/InputDialog.ts:40`, `CreateBoardDialog.ts:42`,
  `CreateBoardVarsStorageDialog.ts:27`, `LibrarySetupDialog.ts:76`; the same pattern in
  `src/renderer/ui/tabs/EditorCategoriesPopoverView.ts:212`
- **Trigger -> result:** Open Rename, Tab to Cancel, press Enter: the file is renamed. In "Create board", Enter on
  Browse creates the board. In the library dialog, Enter on Cancel creates the folder, copies scripts and saves the
  setting. In the editor popover, Enter on "Show all" starts the first listed editor.
- **Why it happens:** `handleKeyDown` runs on the dialog root for every Enter and does not check what has focus.
  `preventDefault()` then also cancels the button's own click.
- **Fix:** Submit only when the event target is a single-line input. Ignore `event.isComposing`, or an IME user submits
  while choosing a character. This rule belongs in the shared dialog frame (UI-2).

### UI-B4: Four dialogs show an empty title
- **Severity:** Medium - **Status:** CONFIRMED
- **Where:** `CommitDialogView.ts:129`, `LibrarySetupDialogView.ts:137`, `InputDialogView.ts:132`,
  `CreateBoardDialogView.ts:145`
- **Trigger -> result:** Click Commit in the Git panel: the header has the icon but no "Commit" text. The same happens
  for the script library dialog from all three callers, and for `app.ui.input("...")` without a title, although
  `ui.d.ts:35` promises the default "Input".
- **Why it happens:** The constructor passes `state.title ?? t(...)`. Then `onMount` binds `state.title`, `bind()`
  applies at once, and `setTitle(undefined)` writes an empty string. `ConfirmationDialogView.ts:72` repeats the default,
  so it works.
- **Fix:** Delete the title bindings. No code changes `state.title` after the dialog opens.

### UI-B5: Dragging a file out of the Explorer tree switches off all tooltips
- **Severity:** Medium - **Status:** CONFIRMED (relies on standard browser behavior: a cancelled `dragstart` gets no
  `dragend`)
- **Where:** `src/renderer/uikit/shared/tooltipRegistry.ts:44-63`;
  `src/renderer/components/tree-provider/provider-item-controller.ts:233`
- **Trigger -> result:** Drag any local file from the Explorer tree to Windows Explorer or Teams, or cancel that drag.
  No tooltip opens anywhere in the window until a later drag ends normally.
- **Why it happens:** The registry sets `dragging = true` in a capture `dragstart` listener. The tree then calls
  `preventDefault()` and starts a native OS drag, so no `dragend` follows, and `drop` fires only when the file lands
  back in this window. `core/traits/dnd.ts:37-52` has the same problem written down and recovers on `pointerdown`; this
  copy does not.
- **Fix:** After the capture listener sets the flag, check `event.defaultPrevented` in a `setTimeout(0)` and clear it,
  and also clear on `pointerdown`. A bubble listener would not do: `TreeDndModel` stops propagation. Better: keep one
  "drag in progress" owner in `core/traits/dnd.ts` and let the registry read it.

### UI-B6: A tab dropped on an overlapping window does nothing
- **Severity:** Medium - **Status:** CONFIRMED
- **Where:** `src/renderer/ui/tabs/PageTabView.ts:685-696` and `:709`; `src/main/drag-model.ts:16-34`
- **Trigger -> result:** Two Persephone windows overlap. Drag a tab onto the part of the second window that covers the
  first one. Nothing moves.
- **Why it happens:** The source reports the drag only if `dragend` coordinates are outside its own rectangle. Here they
  are inside, so it sends nothing. The target sends only its own index, and main drops a request without
  `sourceWindowIndex`.
- **Fix:** The drop data already holds the source window index and page. Let the target send the full request
  (`PageTabView.handleDrop` and `GlobalEventService.handleDrop`). Treat that data as untrusted, because a web page can
  set the same MIME type: main must check that the source window owns the page id.

### UI-B7: A tag typed just before Save is lost
- **Severity:** Medium - **Status:** CONFIRMED (depends on click speed)
- **Where:** `src/renderer/uikit/PathInput/PathInputModel.ts:137-155` and `:258`;
  `editors/link-editor/EditLinkDialog.ts`
- **Trigger -> result:** In Edit Link, type a tag and click Save directly. The link is saved without the tag.
- **Why it happens:** The blur commit waits 150 ms. Mouse down on Save blurs the field, the click arrives sooner,
  `save()` reads the state without the draft, the dialog closes and `dispose()` cancels the timer.
- **Fix:** Commit at once on blur. The delay exists for clicks on a suggestion row, but those rows already call
  `preventDefault()` on mouse down (`:157`), so they never blur the field.

### UI-B8: Tab leaves a dropdown open
- **Severity:** Medium - **Status:** CONFIRMED
- **Where:** `src/renderer/uikit/Select/SelectModel.ts:389-457` (no Tab or blur case);
  `Autocomplete/AutocompleteModel.ts:295`
- **Trigger -> result:** Tab through a form with several `Select` fields. Each one opens on focus and none closes, so
  the lists cover each other. An `Autocomplete` list also stays open after Tab.
- **Why it happens:** Closing depends on a pointer press outside or on Escape. Focus leaving the field closes nothing.
- **Fix:** Close when focus moves outside both the field and its popover. Put it in the shared dropdown field (UI-5).

### UI-B9: After a context-menu dialog closes, keyboard focus is lost
- **Severity:** Low - **Status:** CONFIRMED
- **Where:** `src/renderer/uikit/Dialog/DialogView.ts:98` and `:143-147`; `uikit/Menu/MenuModel.ts:202`
- **Trigger -> result:** Right-click a file in the tree, choose Rename, finish. Arrow keys no longer move in the tree.
- **Why it happens:** The menu runs `onClick` before it closes, so the dialog records the menu's own list as "previous
  focus". That element is gone when the dialog closes, and nothing else is tried.
- **Fix:** UI-1.

### UI-B10: Closing one of two dialogs takes focus from the other
- **Severity:** Low - **Status:** CONFIRMED
- **Where:** `src/renderer/uikit/Dialog/DialogView.ts:143-149`
- **Trigger -> result:** A board alert is open and a second dialog opens over it. The board reloads, so main cancels the
  alert. Focus jumps from the dialog the user is typing in to the page behind.
- **Why it happens:** `onDispose` always restores, without checking whether focus is in the dialog that closes.
- **Fix:** UI-1. Restore only when focus is inside the closing surface or on `<body>`.

### UI-B11: Closed tabs stay in memory
- **Severity:** Medium - **Status:** CONFIRMED
- **Where:** `src/renderer/ui/tabs/PageTabsView.ts:147`, `RightPageTabsView.ts:58`; the same pattern in
  `ui/sidebar/MenuBarView.ts:338`, `ScriptLibraryPanelView.ts:115`, `PageTabView.ts:446`,
  `uikit/SegmentedControl/SegmentedControlView.ts:56`, `uikit/SplitButton/SplitButtonView.ts:140`,
  `editors/env-vars/EnvVarsBodyView.ts:204`
- **Trigger -> result:** Open and close pages for a day. Every closed tab keeps its view, its `PageModel` and its editor
  model (with whatever that model still references) until the window closes. Text file content is released separately.
- **Why it happens:** The view is registered with `this.child(view)` but removed with `view.dispose()`. Only
  `releaseChild()` takes it out of the parent's list, as the comment at `vanilla-view.ts:233-239` says.
- **Fix:** Use `releaseChild(view)` at these sites, then remove the trap itself with UI-4.

### UI-B12: File icons can go blank in virtual lists
- **Severity:** Low - **Status:** CONFIRMED (path traced; a simulation of the pool reached it in 1 of 300 random
  scrolls)
- **Where:** `src/renderer/uikit/ListBox/ListItemView.ts:213` and `:254`; cached nodes in
  `components/file-list/FileListView.ts:158` and `ui/sidebar/OpenTabsListView.ts`
- **Trigger -> result:** Scroll up and down in a long Recent Files, Open Tabs or commit file list. A row shows no icon.
- **Why it happens:** The row skips the refill when it is given the same icon node again, but another pooled row may
  have taken that node. `TreeItemView.ts:288` checks `parentNode === iconHost` for this reason; `ListItemView` does not,
  although `component-guide.md` requires it.
- **Fix:** Add the same parent check in both setters, through the shared code of UI-6.

### UI-B13: Toast messages are dropped without being shown, and their promise never settles
- **Severity:** Medium - **Status:** CONFIRMED
- **Where:** `src/renderer/uikit/Notification/AlertsBar.ts:54-66`
- **Trigger -> result:** With three error toasts on screen (errors do not close by themselves), every new info, success
  or warning toast disappears before it is shown. `await app.ui.notify(...)` on a dropped toast never returns, so a
  script hangs.
- **Why it happens:** Above three alerts the code removes the first non-error one. That can be the new one, and it is
  removed from the list without calling `onClose`, which is what resolves the promise.
- **Fix:** Close the evicted alert through its `onClose()`, and never evict the one just added.

### UI-B14: The scroll-right button is missing in board windows with many tabs
- **Severity:** Low - **Status:** CONFIRMED
- **Where:** `src/renderer/ui/tabs/PageTabsView.ts:245` with `:94`
- **Trigger -> result:** Open enough tabs in a board window to overflow the strip. An exception is reported and only the
  left scroll button appears.
- **Why it happens:** `insertBefore(scrollRight, this.addButton.root)`, but the add button is never attached in these
  windows.
- **Fix:** Insert after `this.wrapper` instead (`this.wrapper.after(...)`).

### UI-B15: The sessions button of a tab cannot close its popover
- **Severity:** Low - **Status:** CONFIRMED
- **Where:** `src/renderer/ui/tabs/PageTabSessionsButton.ts:85-105`; the same shape in
  `components/pipe-status/PagePipeStatusView.ts` and `editors/file-diff/RevisionPickerView.ts`
- **Trigger -> result:** Click the button to open the popover, click it again: it closes and opens again.
- **Why it happens:** The press closes the popover as an outside press, then the click handler sees it closed and opens
  it. Other callers avoid this by passing a CSS selector for their own button.
- **Fix:** UI-7: a press on the anchor is not an outside press.

### UI-B16: A tooltip can open at the window corner after its control is gone
- **Severity:** Low - **Status:** PLAUSIBLE
- **Where:** `src/renderer/uikit/Tooltip/attach-tooltip.ts:171-203`
- **Trigger -> result:** A control with a tooltip is detached but not disposed while hovered (for example the tab
  sessions button, `PageTabView.ts:472`). The tooltip opens or stays, positioned from an empty rectangle.
- **Why it happens:** Neither the delayed show nor `position()` checks `trigger.isConnected`, and a removed element gets
  no `mouseleave`. Not established: how often Chromium's `focusout` on removal hides it first.
- **Fix:** Check `isConnected` when the timer fires and in `position()`; close when it is false.

**Checked, no bug:** the 43 `strictNullChecks` errors in `uikit/` (37 in `ListBox` and `Tree`, 6 elsewhere). None is a
real null: 34 are hosts created in `onMount` and used after it, 5 are `dataTransfer` on real drag events, and 4 are
type-only (`repaint-tracker.ts`, `ListBoxView.ts:135`). UI-9 removes them. `AppPageManagerView` builds group containers
before new slots, but pages are always added and grouped in separate updates.

## Can a fresh agent build it?

**A sidebar panel: yes.** `secondary-views.md` section 11 gives all four steps in current code. Missing: a table saying
which "sidebar" is meant. The page sidebar (`secondaryViewRegistry`) and the Menu Bar
(`ui/sidebar/menu-bar-folder-ui.ts`) are separate systems, and the second has no how-to (add an id in `api/menu-bar.ts`,
then a row in `BUILTIN_FOLDER_UI`).

**A dialog: no.** The only text is a 7-line stub in `state-management.md:281`. An agent must find all of this by
reading:
1. `api/dialogs/XDialog.ts`: id symbol, state, model, `showXDialog()`.
2. `ui/dialogs/XDialogView.ts`: mount order, focus, Enter and Escape, footer buttons, CSS imports.
3. Two imports and one line in `ui/dialogs/register-dialog-views.ts`. Editor dialogs do not do this; they call
   `registerDialogView` in their own model file. Nothing says which rule applies when.
4. An adapter in `scripting/ai-vision/dialogs/` plus its row in `index.ts`, or agents see an "unknown" dialog.
5. English messages, then the language packs.
6. That `showDialog` needs a cast, and that a busy operation needs its own disposed flag.

Copying "one example" also copies UI-B3 and UI-B4.

## Refactorings

### UI-1: One owner for overlay focus
- **Priority:** P1 - **Effort:** M - **Where:** `uikit/shared/focus-restore.ts`, `DialogView.ts`,
  `showPopupMenu.ts:191-213`, `PageTabView.ts:528-556`, `SplitButtonView.ts:199-209`,
  `editors/shared/ImageActionsToolbarView.ts:173-188`
- **Problem:** Six copies of "remember, then restore". Two of them call plain `focus()`, which the component guide
  forbids.
- **Refactor:** Extend `focus-restore.ts` with `captureFocus(surface)`, returning a handle with `release()`. It keeps a
  stack. `release()` restores only when focus is inside the closing surface or on `<body>`; if the saved element
  belonged to a closed surface, it uses what that surface had saved. `DialogView`, `openMenu` and the popup menu use the
  handle.
- **Payoff:** Fixes UI-B9 and UI-B10, makes the UI-B1 fix safe, and deletes four caller copies.
- **Risk / contracts:** Tooltips read `isRestoringFocus()`; keep that call. Check menus opened over Monaco by hand.

### UI-2: `DialogFrameView` for the shared dialog scaffolding
- **Priority:** P1 - **Effort:** M - **Where:** `ui/dialogs/*View.ts`, `api/dialogs/*Dialog.ts` (3,119 lines together),
  `editors/link-editor/EditLinkDialogView.ts`, `editors/tools-hub/AddRepositoryDialogView.ts`
- **Problem:** Each view builds `DialogView`, `DialogContentView`, a body panel, a footer and a fragment, then mounts
  each child in order. Changing button lists exist four times (Commit, Text, Confirmation, Input). Each field's props
  are written twice, once in the constructor and once in `bind`. Five models carry their own `viewDisposed` flag, and
  seven views redeclare their model's type because the class is not exported.
- **Refactor:** By composition, in `uikit/Dialog/DialogFrameView.ts`: `new DialogFrameView({ name, title, icon, size,
  body, buttons, onCancel, onSubmit, initialFocus })` with `setButtons()`. It owns mounting, the footer, first focus,
  Escape, and the one Enter rule (UI-B3).
  - `ModelViewSlotHost` calls `model.dispose()` when a dialog leaves, so models use the existing `isLive`. All
    `disposeView` functions and `viewDisposed` flags go.
  - `runBusy(flag, work, errorMessage)` on `TDialogModel` replaces the busy, toast and retry block in three models.
  - `showDialog` infers its result type from the model, which removes about 15 `as Promise<...>` casts.
  - Do not build a form-schema language. Bodies stay plain DOM and views. Leave `TorInfo`, `TrustBoard` and
    `CatalogPublish` bodies alone; they only use the frame.
- **Payoff:** UI-B1, B3 and B4 become impossible to copy. A new dialog is about 40 lines. Roughly 600 lines go.
- **Risk / contracts:** `data-name` values are used by UI tests and ai-vision adapters; keep every one.

### UI-3: Write the dialog how-to and remove the React examples
- **Priority:** P1 - **Effort:** S - **Where:** `src/renderer/uikit/CLAUDE.md:103-215`,
  `doc/architecture/trait-system.md:246-395`, `doc/standards/model-view-pattern.md:781-820`,
  `doc/architecture/state-management.md:281`
- **Problem:** `uikit/CLAUDE.md` marks React function components as "CORRECT" in rules 1-3, and rule 8 says "Stay with
  plain hooks when". Its focus section spends about 60 lines on a deleted module. `trait-system.md` teaches drag and
  drop with `useRef` and `useCallback`, while the current tool is `DropTargetTracker`. Report 11 found the same in other
  pages.
- **Refactor:** Add "Adding a dialog" (the six steps above) next to section 11 of `secondary-views.md`, linked from the
  documentation map, with one short dialog as the named example. Add the two-sidebars table. Rewrite the React samples
  as `VanillaView`, or delete them where a real file shows it. Do this after UI-2, so the page describes the final
  shape.
- **Payoff:** Answers the key question with yes. Stops agents from writing code that cannot compile.
- **Risk / contracts:** Documentation only.

### UI-4: A disposed child leaves its parent by itself
- **Priority:** P2 - **Effort:** S - **Where:** `src/renderer/uikit/shared/vanilla-view.ts:101-137`, `:212-250`
- **Problem:** `child()` plus `dispose()` is a silent leak with at least eight cases (UI-B11). Nothing warns.
- **Refactor:** Let `child()` remember the owner of a `VanillaView`, and let `dispose()` remove itself from that owner's
  list. `releaseChild()` keeps its extra job of detaching the root. Children are already copied before parent disposal,
  so this is safe there.
- **Payoff:** The whole leak class goes away, in this area and in the editors.
- **Risk / contracts:** `ownedViews` must stay one owner for life. Non-`VanillaView` children keep needing
  `releaseChild`.

### UI-5: One dropdown field under `Select`, `MultiSelect` and `Autocomplete`
- **Priority:** P2 - **Effort:** M - **Where:** `Select/SelectView.ts`, `MultiSelect/MultiSelectView.ts`,
  `Autocomplete/AutocompleteView.ts`
- **Problem:** The views share the input, chevron, popover, root attributes, sync order and disposal rules;
  `MultiSelectView` is mostly `SelectView` with another list. The differences are intended: which list, whether the
  input is typed into, whether read-only opens, and where the width goes. They must change together: UI-B8 has to be
  fixed in each.
- **Refactor:** `uikit/shared/dropdown-field.ts`, a helper the three views own (not a base class). It owns the
  `InputView`, the optional chevron, the `PopoverView`, element ids, and closing when focus leaves. The view supplies
  `inputProps()`, `isOpen()` and the list factory. The models stay separate; the 2026-11 decision against a shared
  combobox state still holds.
  - Remove the `resizable` prop of `Select` and `MultiSelect`: only stories use it, and it is broken (`setOpen(false)`
    never clears the manual size, `PopoverView.ts:366`). `popoverResized` goes with it. `PopoverView.resizable` stays
    for `ColumnsOptions`.
  - Replace the ten one-line setters of `MultiListBoxView` (`:158-199`) with `update(props)`; `MultiSelect` is their
    only caller.
- **Payoff:** About 250 lines less, one place for dropdown behavior.
- **Risk / contracts:** Keep `data-type`, `data-id` and `aria-controls`. Do not merge `PathInput`; its commit rules
  differ.

### UI-6: Shared slot code for `ListItem` and `TreeItem`
- **Priority:** P2 - **Effort:** S - **Where:** `ListBox/ListItemView.ts:211-272`, `Tree/TreeItemView.ts:263-385`
- **Problem:** Both rows implement icon, label and trailing slots. A fix for a visible bug reached only one of them
  (UI-B12).
- **Refactor:** `uikit/shared/row-slots.ts` with `NodeSlot` (host plus the "same node and still mine" check) and
  `LabelSlot` (text or slot ownership). Rows keep their own layout, chevron, checkbox and default trailing icon. Do not
  merge the rows.
- **Payoff:** The pooling rule is code instead of a comment.
- **Risk / contracts:** Attach rules differ (`TreeItem` detaches an empty icon host); keep that in the row.

### UI-7: `PopoverView` and `openMenu` handle their own anchor
- **Priority:** P2 - **Effort:** S - **Where:** `Popover/PopoverView.ts:312`, `Menu/attach-menu.ts:19`
- **Problem:** Six callers pass a CSS selector for their own button, three forgot (UI-B15).
- **Refactor:** Treat a press inside an `Element` anchor as inside. Keep `outsideClickIgnoreSelector` for other
  surfaces. Give `openMenu` the focus handle of UI-1.
- **Payoff:** Fixes UI-B15 for all current and future callers and removes the selectors.
- **Risk / contracts:** Callers of `openMenu` must close on a second click, because the press no longer does. Check the
  11 sites.

### UI-8: Split `PageTabView` by job
- **Priority:** P2 - **Effort:** M - **Where:** `src/renderer/ui/tabs/PageTabView.ts` (782 lines)
- **Problem:** One view holds the editor-state projection, the context menu, the language menu, cross-window drag and
  icons. The subscription at `:280` has no selector, and `applyEditorProjection` does not compare, so each keystroke in
  a text page updates every button and rebuilds the tab's SVG icons.
- **Refactor:** `page-tab-menu.ts` (`buildPageTabMenu(page, mode)`, using the existing `tabMenuAvailability`),
  `PageTabLanguageButton` (shaped like `PageTabSessionsButton`), `page-tab-drag.ts` (fixes UI-B6 in one place). The view
  keeps the projection and skips equal ones.
- **Payoff:** A request such as "add a tab menu item" touches one small file; less work per keystroke.
- **Risk / contracts:** Menu item ids are used by tests and guides.

### UI-9: Put `uikit/` under the strict null check
- **Priority:** P3 - **Effort:** S - **Where:** `ListItemView.ts:41-44`, `TreeItemView.ts`, `TreeDndModel.ts:70-99`,
  `repaint-tracker.ts:29`, `scripts/typecheck-strict.mjs:7`
- **Problem:** 43 false errors keep the most reused folder out of the check.
- **Refactor:** Create fixed hosts as `readonly` field initializers, as `CheckboxView` does. Return early when
  `dataTransfer` is null. Then add `src/renderer/uikit` to the strict list.
- **Payoff:** New real nulls in shared components fail the type check.
- **Risk / contracts:** None at run time.

## Small items

- Dead code: `FolderItemView` class (`ui/sidebar/FolderItemView.ts:145`; keep `createFolderItemRecord` and rename the
  file), `rootRef` and `setRootRef` in three dropdown models, `SelectItemsResult`, `compositeColorString`,
  `BrowserIcon`, `theme/universal-colors.ts`, `PathInputModel.init()`.
- Tree rows whose children are not loaded yet do not expand on drag hover (`TreeDndModel.ts:159` checks `hasChildren`
  only).
- `notifyProgress()` hides a running blocking overlay for its two seconds (`ProgressOverlayView.ts:47`).
- `EditorCategoriesPopoverView`: `activeIndex` survives a filter change, so the first Arrow Down lands in the middle;
  the list is built twice on open.
- `ModelViewSlotHost.ts:100`: if `dispose()` throws, the root stays and its transparent layer blocks the window. Remove
  it in `finally`.
- `OpenTabsListView` rebuilds all rows and icons on every hover; its `items === items` check is never true.
- `showAppPopupMenu` awaits the clipboard between closing the old menu and opening the new one, so two fast calls can
  show two menus.
- "Hide status chrome while recording" is coded twice (`RecordingControlsView.ts:37`,
  `HeaderStatusIndicatorsView.ts:120`); one attribute on the app root plus CSS would do.
- `DialogView` sets no `role="dialog"` or `aria-modal`.
- Orphan doc comments left by the React removal: `SelectView.ts:310-322` describes refs that no longer exist;
  `pooled-row-host.ts:41-52` and `:135-143` say the same thing twice.
- `actionButtonLabel` (`CommitDialog.ts:84`) returns English text that the view compares against to translate; return a
  key.
- Naming: `api/dialogs/OpenFileCommands.ts` and `grid-context-menu.ts` are not dialogs.
