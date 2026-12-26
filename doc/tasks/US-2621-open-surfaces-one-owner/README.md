# US-2621: Popovers, menus and the Menu Bar share one owner of open surfaces

Epic: [EPIC-283](../../epics/EPIC-283.md) (section "US-2621" of its Design is binding). Findings: UI2-1, UI2-B8, UI2-B10, UI2-B11 of
[10-uikit-shell.md](../../reviews/code-review-2026-12-24/10-uikit-shell.md), and its small items about submenu keys, `MenuView.removeRow`
and two quick `showAppPopupMenu` calls.

## Goal

Closing a popover, a menu or the Menu Bar puts the keyboard back where the user was, a second click on a button closes what the first
click opened, and one Escape closes one surface, the innermost one. No caller keeps its own copy of these rules.

## Background (verified in the current code)

- `uikit/shared/focus-restore.ts` keeps a stack (`openSurfaces`) for dialogs and menus only. `captureFocus` saves
  `document.activeElement`; `releaseSurface` restores it when focus is inside the closing root or on `<body>`, unless a newer entry is
  above (`covered`). Users: `DialogView.onMount` and `MenuContentView.onMount`. `restoreFocus` is also used by
  `HeaderQuickSettingsPopoverView.onUpdate`; `isRestoringFocus` by `attach-tooltip.ts` (`onFocusIn`).
- `PopoverView` (`uikit/Popover/PopoverView.ts`) does nothing about focus. Its floating branch (`PopoverFloatingView`) listens on
  `document` for `pointerdown` (outside press unless inside the root, a tooltip or `outsideClickIgnoreSelector`) and `keydown`
  (**every** Escape calls `onClose`, `onDocumentKeyDown`). `VanillaView.dispose` runs children first, then `own` disposers, then
  `onDispose`.
- `openMenu` (`uikit/Menu/attach-menu.ts`) returns a `MenuHandle`; its callers either `dispose()` and open again, or `update()`.
- Chromium's order for a mouse press: `pointerdown` (focus not moved yet), `mousedown`, focus change as the default action of
  `mousedown`, `focusin`, then `pointerup`, `mouseup`, `click`. So a capture-phase `pointerdown` listener on `document` sees the focus as
  it was before the press. `preventDefault()` on `mousedown` or `pointerdown` leaves the focus where it was.
- `KeyboardService.init` adds its `document` keydown listener at startup, so it runs **before** every popover listener. It sends
  `globalKeyDown`, and `BrowserShortcutTable.dispatch("global")` handles **Escape** (`closeFind` / `stopActiveGuest`) with
  `preventDefault()` whenever a browser page is focused.
- `BrowserUrlBarModel.handleUrlFocus` opens the URL suggestions on every focus of the URL field.
- Inactive page slots are `display: none` (`AppPageManagerView`), so `focus()` into a page that is no longer shown does nothing.
- av-grid 2.16.1: the cell editor `keydown` handlers `preventDefault()` Escape; its own popover (`.avg-popover`) takes Escape on
  `document` in the **capture** phase with `stopPropagation()`; Escape in the grid without an editor is not prevented.

## All users of `PopoverView`, `MenuView`, `openMenu`, app popup menus and focus restore

Focus column: "yes" = takes the focus when it opens; "on use" = only when the user moves into it; "no" = never.
"Selector" is `outsideClickIgnoreSelector`.

| File: surface | Anchor | Focus | Selector today (what it names) | Second click today | After the change |
|---|---|---|---|---|---|
| `components/pipe-status/PagePipeStatusView.ts`: stage popover | Element (`trigger`) | on use | `[data-id=...]` (the anchor) | closes | closes; selector deleted |
| `editors/file-diff/RevisionPickerView.ts`: revision popover | Element (button) | on use | `[data-id=...]` (anchor) | closes | closes; selector deleted |
| `ui/tabs/PageTabSessionsButton.ts`: sessions popover | Element (button) | on use | `[data-id=...]` (anchor) | closes | closes; selector deleted |
| `ui/app/HeaderQuickSettingsPopover.ts`: quick settings | Element (snip button) | yes (first action) | `[data-name="header-snip-button"]` (anchor) | closes | closes; selector and own restore copy deleted |
| `editors/browser/views/BrowserToolbarView.ts`: zoom popover | Element | on use | `[data-name="toolbar-page-zoom"]` (anchor) | closes | closes; selector deleted |
| same: site permissions popover | Element | on use | `[data-name="url-site-permissions"]` (anchor) | closes | closes; selector deleted |
| same: translation source popover | Element | on use | `[data-name="toolbar-translate"]` (anchor) | turns translation off and closes | same; selector deleted |
| same: search engine menu (`openSearchMenu`) | Element (chip) | yes | menu | reopens | closes (`MenuToggle`) |
| same: page "..." menu (`openPageMenu`) | Element | yes | menu | reopens | closes (`MenuToggle`) |
| `editors/browser/views/BrowserDownloadsPopup.ts` (popper), `DownloadButton.ts` | Element | on use | `[data-downloads-button]` (anchor) | closes | closes; selector and attribute deleted |
| `editors/browser/views/BrowserTabsPanel.ts`: hover preview | Element (row) | no (no `onClose`) | none | n/a | unchanged; never takes Escape |
| `editors/browser/views/UrlSuggestionsDropdown.ts` | Element (field) | no (no `onClose`) | none | n/a | unchanged; never takes Escape |
| `editors/browser/views/BrowserSiteActionsView.ts`: `showAppPopupMenu` | point; button known | yes | menu | reopens | closes (`options.anchor`) |
| `components/tree-provider/CategoryView.ts`: view mode `showAppPopupMenu` | point; button known | yes | menu | reopens | closes (`options.anchor`) |
| `editors/browser/webview-context-menu.ts`, `api/dialogs/grid-context-menu.ts`, `api/internal/GlobalEventService.ts`: context menus | point | yes | menu | n/a | unchanged, no anchor |
| `ui/dialogs/poppers/AppPopupMenuView.ts` | point (+ optional button) | yes | menu (`[data-type="menu"]`, submenus) | - | typed props, B11 |
| `editors/grid/components/CsvOptions.ts` (popper) | Element (button) | on use | none | reopens | closes (guard in `showCsvOptions`) |
| `editors/grid/components/ColumnsOptions.ts` (popper) | Element (button) | on use | `.avg-popover` (av-grid popovers; stays) | reopens; with unsaved changes opens a **second** popover | closes; with unsaved changes nothing |
| `editors/link-editor/LinkToolbarViews.ts`: view mode `openMenu` | Element | yes | menu | reopens | closes (`MenuToggle`) |
| `editors/board/BoardToolbar.ts`: "..." menu | Element | yes | menu | reopens | closes (`MenuToggle`) |
| `editors/board/BoardToolbarControls.ts`: `menu` controls | Element | yes | menu | reopens | closes (`MenuToggle`) |
| `editors/settings/sections/BrowserProfilesSection.ts`: color, permissions | Element | yes | menu | reopens | closes (`MenuToggle`) |
| `editors/shared/ImageActionsToolbarView.ts`: image menus | Element | yes | menu | reopens | closes (`MenuToggle`) |
| `uikit/SplitButton/SplitButtonView.ts` (users: `editors/board/BoardsSecondaryView.ts`, `editors/git-tree/GitTreeEditorView.ts`) | Element (caret) | yes | menu | reopens | closes (`MenuToggle`) |
| `ui/tabs/PageTabsView.ts`: New page list (`openCategoryPopover`, `EditorCategoriesPopoverView`) | Element (caret) | yes (filter) | none | reopens | closes (guard) |
| `ui/tabs/PageTabView.ts`: language menu | Element (tab icon) | yes | menu | reopens | closes (`MenuToggle`) |
| `editors/monaco/contributions/transcript/...ToolbarContributionView.ts`: `MenuView` | Element | yes | menu | reopens | closes (the anchor rule; no code) |
| `editors/monaco/contributions/translate/...ToolbarContributionView.ts`: `MenuView` | Element | yes | menu | reopens | closes (the anchor rule; no code) |
| `ui/sidebar/MenuBarView.ts` | header Menu button | yes | n/a | closes | closes, and the keyboard goes back |
| `ui/app/PagesView.ts`: right-pinned page popover (`pages.closePopover`, not a `PopoverView`) | - | - | - | - | not on the stack; its Escape yields to a closable surface |
| `api/dialogs/*`, `ui/dialogs/*`: modal dialogs (`DialogView`) | none | yes | - | - | restore rule unchanged; Escape yields to a closable surface above |
| `api/dialogs/showPopupMenu.ts` `addDefaultMenus` | - | - | - | - | see note |
| `editors/board/BoardToolbarControls.ts` `captureFocus`/`restoreFocus` | - | - | - | - | unrelated private methods (keep the caret over a toolbar re-render); unchanged |
| `uikit/Select`, `uikit/MultiSelect` | Element (field root) | no | own root (anchor) | chevron toggles | unchanged; the two selector lines deleted |
| `uikit/PathInput` | Element (input) | no | `[data-type="path-input"]` | n/a | unchanged (US-2622) |
| `uikit/Autocomplete` | - | - | - | - | unchanged; US-2622 deletes it |
| `uikit/Popover/Popover.story.ts`, `uikit/Menu/Menu.story.ts`, `uikit/DataGrid/DataGrid.story.ts` | Element | - | story option | - | unchanged |

Note on `showPopupMenu.ts`: it holds no restore rule of its own. `addDefaultMenus` records the focused field and the selection so that
"Paste" can write into it (`activeElement.focus()` before `insertText`). That is the action of a menu item, not focus restoring; it stays.
The one hand-written copy of the rule is in `HeaderQuickSettingsPopoverView.onUpdate`, and it is deleted.

## Design

### Owners

| Rule | Owner |
|---|---|
| What is open, who gets the keyboard next, who takes Escape | `uikit/shared/focus-restore.ts` |
| Outside press, anchor, Escape of a popover | `PopoverFloatingView` (`PopoverView.ts`) |
| "The second click on a menu button closes" | `uikit/Menu/MenuToggle.ts` (new); `showAppPopupMenu` for app popup menus |
| Submenu keys | `MenuModel` |

### `focus-restore.ts`

```ts
export interface FocusSurface {
    readonly root: HTMLElement;
    /** Modal dialogs only (unchanged). */
    readonly focusFirst?: () => void;
    /** The button that opened the surface. Its presence applies the "past the press" rule. */
    readonly anchor?: () => Element | undefined;
    /** Whether the surface closes on Escape now. Absent: never. */
    readonly canClose?: () => boolean;
    /** Dialogs, menus, the Menu Bar: true. A popover takes the focus only when it first moves into its root. */
    readonly takesFocus?: boolean;
}

export interface FocusHandle {
    readonly isCovered: boolean;       // a dialog, or a surface that holds the keyboard, is above
    readonly isTopClosable: boolean;   // this surface can close and no closable surface is above
    readonly isUnderClosable: boolean; // a closable surface is above
    /** `focusin` on the root; `from` is `relatedTarget`. */
    focusEntered(from: EventTarget | null): void;
    settle(): void;                    // unchanged
    release(): void;
}

export function captureFocus(surface: FocusSurface): FocusHandle;
export function hasClosableSurface(): boolean;
```

Entry: `{ surface, raw, saved, savedIn, captured }`. `captured` starts as `Boolean(takesFocus || focusFirst)`.
`hasKeyboard(entry) = entry.captured || entry.surface.root.contains(document.activeElement)` (the second half covers a window that has no
OS focus, where Chromium may deliver no `focusin`).

The press record (module level; the listeners are added once, when `typeof document !== "undefined"`):

```ts
let press: { target: Element; before: HTMLElement; origin: HTMLElement } | undefined;

document.addEventListener("pointerdown", (event) => {
    press = undefined;
    if (event.button !== 0 || !(event.target instanceof Element)) return;
    const before = document.activeElement;
    if (!(before instanceof HTMLElement) || before === document.body) return;
    // A focus that is inside a surface this press leaves is about to vanish: go on to what that surface saved.
    let origin = before;
    for (let step = 0; step < openSurfaces.length; step++) {
        const left = [...openSurfaces].reverse().find((e) => e.surface.root.contains(origin) && !e.surface.root.contains(event.target as Node));
        if (!left?.saved) break;
        origin = left.saved;
    }
    press = { target: event.target, before, origin };
}, true);
document.addEventListener("keydown", () => { press = undefined; }, true);
```

At join, `saved = pastPress(raw, anchor)`:

- `press.origin`, when all hold: the surface has an anchor, `anchor.contains(press.target)`, `press.origin.isConnected`, `raw` is
  `null` or `anchor.contains(raw)` (the press gave the button the focus, or left `<body>`), and `raw` is not a text field
  (`input`, `textarea`, `[contenteditable]`);
- else `raw`.

So the rule needs a press on the anchor button. A press on a text field, on a tree or list row, or anywhere that is not the anchor of the
surface does not use it (context menus have no element anchor). A key press forgets it, so a button reached with the keyboard is where
the focus returns. A tab's language icon is not focusable: its press leaves `<body>` (`raw === null`), and the rule gives the editor back.

`focusEntered(from)`: when not yet `captured`: set it; if `from` is an `HTMLElement` outside the root and not `raw`, the user moved
after the surface opened, so `saved = from` (recompute `savedIn`).

`release()` (order matters):

1. Remove the entry; hand `saved`/`savedIn` on to entries whose `savedIn` is this one (today's code).
2. Return if `!captured && !root.contains(activeElement)` (**a surface that never had the focus never moves it**).
3. "Still ours" = active is `null`/`<body>`, or inside the root, or (`press` exists, `root.contains(press.before)`,
   `active.contains(press.target)` and `active` is not a text field: the second press on the opener moved the focus from us to it).
   Otherwise return.
4. Return if a surface above has the keyboard.
5. The dialog rule and `restoreFocus(target)` as today.

A press outside a surface restores too, as menus do today: the surface closes on `pointerdown`, before the browser moves the focus, and
what was pressed then decides. The restored element sees `isRestoringFocus()`.

### `PopoverView`

- New own props (in `PopoverOwnProps` / `PopoverViewOwnProps` and `POPOVER_OWN_KEYS`, stripped in `applyProps`):
  `anchor?: Element` (a popover placed at a point that a button opened) and `takesFocus?: boolean`.
- `anchorElement()` = `props.anchor ?? (props.elementRef instanceof Element ? props.elementRef : undefined)`.
- `PopoverFloatingView.onMount`, **before** `contentView(...)` is mounted (quick settings focuses a row inside `onMount`):
  `this.surface = captureFocus({ root: this.root, anchor: () => this.anchorElement(), canClose: () => Boolean(this.props.onClose), takesFocus: this.props.takesFocus })`
  and `this.listen(this.root, "focusin", (e) => this.surface?.focusEntered(e.relatedTarget))`.
- Override `dispose()`: `this.surface?.release(); super.dispose();`, so the release runs while the root and its content are in place.
- `onDocumentPointerDown`, before → after:

```ts
if (ignoreSelector && target?.closest(ignoreSelector)) return;
this.props.onClose?.();
// after
if (ignoreSelector && target?.closest(ignoreSelector)) return;
if (target && this.anchorElement()?.contains(target)) return;  // the anchor is not outside
this.props.onClose?.();
```

- `onDocumentKeyDown`:

```ts
if (event.key !== "Escape" || event.defaultPrevented || !this.surface?.isTopClosable) return;
event.preventDefault();
this.props.onClose?.();
```

It stays in the bubble phase.

### `MenuView` / `MenuContentView`

- `popoverProps` adds `takesFocus: true` (and passes `anchor` through `positionProps`). `MenuProps` gets `anchor?: Element`.
- `MenuContentView.onMount`: delete the `captureFocus` block (the popover branch is the surface). Add
  `overlayRegistry.register(this.root); this.own(() => overlayRegistry.unregister(this.root));` (UI2-B11; submenus register too).
- `removeRow`: delete the three `removeEventListener` lines (the `listen()` wrappers are the registered handlers).

### `AppPopupMenuView` and `showAppPopupMenu`

- `AppPopupMenuView`: delete `registeredRef`, `setMenuRef`, the `overlayRegistry` import and `ref:`; `menuProps()` returns `MenuProps`
  and passes `anchor: this.model.anchor`.
- `ShowAppPopupMenuOptions.anchor?: Element`; `AppPopupMenuModel.anchor` (a model field, not state).
- Second call supersedes, with `LatestRequest` (`core/utils/latest-request.ts`):

```ts
const popupRequest = new LatestRequest();

export const showAppPopupMenu = async (x, y, items, options?) => {
    const open = getVisibleAppPopupMenu();
    const sameButton = options?.anchor !== undefined && (open?.model as AppPopupMenuModel | undefined)?.anchor === options.anchor;
    closePopper(showAppPopupMenuId);
    popupRequest.cancel();                       // a first call still waiting for the clipboard is dropped
    if (sameButton) return;
    ... build state and model, model.anchor = options?.anchor
    let shown: Promise<void | undefined> | undefined;
    await popupRequest.run(() => model.addDefaultMenus(), () => {
        if (options?.isCurrent && !options.isCurrent()) return;
        if (!model.state.get().items.length) return;
        shown = showPopper<void>({ viewId: showAppPopupMenuId, model, raiser: options?.raiser });
    });
    await shown;                                 // callers still await the close of the menu
};
```

- `CategoryView.onViewModeMenu` and both calls in `BrowserSiteActionsView` pass `anchor` (`event.currentTarget`, `this.button.root`).

### `MenuToggle` (new, `uikit/Menu/MenuToggle.ts`)

```ts
/** The open menu of a button. A second press on the same button closes it; another button opens there. */
export class MenuToggle {
    toggle(anchor: Element, options: MenuAttachOptions): void;
    isOpenAt(anchor: Element): boolean;       // for a menu built after an await
    update(options: MenuAttachOptions): void; // no-op when closed
    close(): void;
    dispose(): void;                          // close()
}
```

It holds `{ handle, anchor }`, wraps `options.onClose` (also in `update`) to clear them, and `toggle` is:
`const same = this.anchor === anchor && this.handle; this.close(); if (same) return; open`.

Each `MenuHandle` field below becomes `private readonly menu = new MenuToggle()`; every existing `dispose()`/`= undefined` pair becomes
`close()` or `dispose()`, and every `onClose` that only cleared the field is deleted:

| File | Change |
|---|---|
| `SplitButtonView` `onCaretClick`, `onUpdate`, `onDispose` | `toggle(caretView.root, ...)`; delete `onMenuClose` |
| `PageTabView` `onLanguageClick`, `updateLanguageMenu` | `toggle(anchor, options)`, `update` |
| `BrowserToolbarView` `openSearchMenu`, `openPageMenu`, `sync`, `onDispose` | two toggles |
| `BoardToolbar` `openBoardMenu`, state update, dispose | `toggle(this.moreButton.root, ...)` |
| `BoardToolbarControls` record `openMenu`, `updateDescriptor`, `disposeResources` | `toggle(event.currentTarget, ...)`; delete `menuClosed` |
| `LinkToolbarViews` `openViewModeMenu`, `closeMenu` | `toggle`; `closeMenu` calls `close()` |
| `BrowserProfilesSection` `openColorMenu`, `openPermissionsMenu` | `toggle`; permissions first: `if (menu.isOpenAt(anchor)) { menu.close(); return; }` before the await |
| `ImageActionsToolbarView` `MenuState.handle`, `handleMenuClick` | `MenuState.toggle: MenuToggle`; `toggle(event.currentTarget, ...)` |

### Poppers and the New page list

- `showCsvOptions`: `if (visiblePoppers().some((p) => p.viewId === showCsvOptionsId)) { closePopper(showCsvOptionsId); return; }`
  (a press on another page's button already closed the first one, so "open" means the same button).
- `showColumnsOptions`: if a popper with `showColumnsOptionsId` exists: close it only when its model is unchanged, and return either way.
  Put the "close if unchanged and alone" condition in one method on `ColumnsOptionsModel` used by both `onClose` and this guard.
- `PageTabsView.openCategoryPopover`: move `close` to a method; if the popover is open, close it and return.

### Escape in the other owners

- `DialogView`: `captureFocus({ root, focusFirst, takesFocus: true, canClose: () => Boolean(this.props.onEscape) })`; first line of
  `onKeyDown`: `if (event.key === "Escape" && this.focusHandle?.isUnderClosable) return;` (before `props.onKeyDown`, so
  `TextDialogModel.handleKeyDown` yields too).
- US-2623's stray-key handler gets the right answer from these two: with a closable popover above that never had the focus, `isCovered`
  is false, so the dialog handles Tab, and `onKeyDown`'s `isUnderClosable` line returns for Escape, which the popover then takes. (This
  supersedes the sentence in US-2623 step 4 that `isCovered` means "any surface above".)
- `PagesView.onPopoverKeyDown`: add `&& !hasClosableSurface()`.
- `BrowserShortcutTable`: the Escape row matches `event.key === "Escape" && !hasClosableSurface()`.
- `MenuBarView.onContentKeyDown`: `if (event.key === "Escape") { if (event.defaultPrevented || !this.focusHandle?.isTopClosable) return; event.preventDefault(); this.props.onClose?.(); }`
- `EditorCategoriesPopoverView.onKeyDown` and `BrowserSessionsPopoverContent` already `preventDefault()` and close: unchanged.

### Menu Bar

- `MenuBarProps.anchor?: () => Element | undefined`. `AppHeaderView.menuButton` becomes `readonly`; `MainPageView` passes
  `anchor: () => this.appHeader?.menuButton` in the constructor and in every `menuBar.update`.
- `updateOpenState`, when `changed` and closing: `this.focusHandle?.release(); this.focusHandle = undefined;` **before**
  `applyRootState()` removes `doDisplay`. When opening, before `this.content.focus()`:
  `this.focusHandle = captureFocus({ root: this.content, anchor: () => this.props.anchor?.(), takesFocus: true, canClose: () => true });`
  and `this.own(() => this.focusHandle?.release())` once in `onMount`.

### Submenu keys (`MenuModel`)

- `MenuProps` gets `highlightFirst?: boolean` and `onBack?: () => void` (set only by `submenuProps`:
  `onBack: () => this.model.onSubMenuClose(false)`).
- `MenuModel.setRowLocator((id) => this.keyedList?.get(id))`, set by the view. `MenuState` gets `subMenuByKey: boolean`, which
  `submenuProps` passes as `highlightFirst`.
- `setProps` on opening with `highlightFirst`: `hoveredId` = first prepared row that is not `disabled`.
- `onKeyDown`, new arms. In the search field the arrows belong to the text unless the caret cannot move that way (`ArrowRight` acts only
  at `selectionStart === selectionEnd === value.length`, `ArrowLeft` only at `0 === 0`; test `event.target instanceof HTMLInputElement`).
  - `ArrowRight` on a highlighted, enabled row with `items`: `preventDefault`; clear the open submenu (so it remounts), then open it
    anchored to the row, `subMenuByKey: true`.
  - `ArrowLeft` with `onBack`: `preventDefault`; `onBack()`.
  - `Enter` on a row with `items`: the same as `ArrowRight` (anchor = the row, never the list). Leaf rows as today.
  - `Escape`: `preventDefault`; if `subMenuItem` is set close only it (`onSubMenuClose(false)`), else `onClose(false)`.
- Focus returns to the parent list (or its search field) by the surface stack; `hoveredId` of the parent is kept.

### URL field

`BrowserUrlBarModel.handleUrlFocus`: when `isRestoringFocus()`, do not set `suggestionsOpen` (keep the other lines).

## One Escape press in each nesting

| Nesting | Result |
|---|---|
| Submenu in a menu | The submenu's root handler closes the submenu; the parent's document listener sees `defaultPrevented`. Focus to the parent list. Second press closes the menu |
| Menu in a dialog | The menu (focus in it) closes; the dialog does not get the key (the menu is in the overlay layer) |
| Menu in a popover | Menu closes; the popover's listener sees `defaultPrevented` |
| Select open in a popover | `SelectModel.onInputKeyDown` stops propagation: only the list closes. Next press: the popover |
| Select / MultiSelect open in a dialog | Same: list first |
| PathInput suggestions in a dialog | The input handler prevents the default; the dialog stays (as today) |
| A popover above a dialog, focus still in the dialog | The dialog yields (`isUnderClosable`); the popover, topmost closable, closes |
| Inline edit in a popover (av-grid cell editor in Edit Columns) | The editor prevents the default: only the edit is cancelled. An open av-grid dropdown takes the key in capture phase: only it closes |
| Edit Columns, no editor open | The popover closes if unchanged; with unsaved changes it keeps the key and stays |
| Menu over the Menu Bar | The menu only; the next press closes the bar |
| Search field inside the Menu Bar lists (`FileListView`, `TreeProviderView`) | The field stops propagation: search closes, the bar stays |
| Menu or popover over the right-pinned page popover | The surface only; `PagesView` yields |
| Popover on a browser page | The popover only; the browser's "stop loading / close find" yields. Next press: the browser |
| Monaco find widget open and a popover that never had the focus | Monaco prevents the default: only the widget closes |
| Tooltip open | A tooltip is not a surface: its trigger closes it, and the same press also closes the surface (accepted) |

## Where the focus ends when closing

A press outside runs in this order: document `pointerdown` (capture: press record), the target's own `pointerdown` handlers, the
popover's `document` listener (bubble phase: close and release), then `mousedown` and its focus change.

| Case | Result and why |
|---|---|
| Press on a grid cell | av-grid focuses its root in its own `pointerdown` handler (`focusRoot`), which runs before the popover's listener: the active element is outside the surface and is not touched |
| Press in Monaco or another text field | The focus is restored on `pointerdown`; `mousedown` then moves it to Monaco / the field. It ends there |
| Press on an element that takes no focus (a `Splitter`, which prevents `pointerdown`; a control that prevents `mousedown`) | The restored element keeps the focus: the caret is back |
| Press on non-focusable content that does not prevent the default | The focus is restored, then the browser's `mousedown` moves it to `<body>`, as today |
| Press inside a `webview` | No document event reaches the host; the focus is outside the root |
| A menu item focuses or opens something synchronously | The focus is outside the root at release |
| A menu item opens something later (dialog, page) | The focus goes back first; the later opener takes it, and a dialog then saves the restored element |
| Anchor or saved element left the document | `target.isConnected` is false; only a dialog below gets `focusFirst` |
| A popover that never had the focus (URL suggestions, tab preview, a zoom popover only looked at) | `captured` is false: nothing moves |
| The page changed while the surface was open | The saved element is in a `display: none` slot: `focus()` does nothing |
| A surface above holds the keyboard | `covered`, as today |

## Keys that close a surface

- Menu rows: `Enter` and `Escape` are `preventDefault`ed on keydown, so no text or command reaches the editor that gets the focus; the
  event keeps its original target, so Monaco and grid key handlers are not on its path. Only `keyup` arrives there.
- New page list: `Enter` is `preventDefault`ed (`isDialogSubmitKey`).
- Quick settings rows are native buttons: `Enter` activates on `keypress` and `Space` on `keyup`, after which nothing is inserted.
- Menus have no type-ahead, so a letter never closes one.

### The held key (`focus-restore.ts`)

A key that closes a surface and stays down must not act on what gets the focus back (a held `Enter` on a menu item would type line breaks;
a held `Escape` would close a second surface).

```ts
let downKey: string | undefined;   // event.code of the key that is down
let spentKey: string | undefined;  // its repeats are swallowed

window.addEventListener("keydown", (event) => {
    if (event.repeat && event.code === spentKey) {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
    }
    spentKey = undefined;
    downKey = event.code;
}, true);
window.addEventListener("keyup", (event) => {
    if (event.code === spentKey) spentKey = undefined;
    if (event.code === downKey) downKey = undefined;
}, true);
window.addEventListener("blur", () => { downKey = spentKey = undefined; });   // the keyup goes elsewhere
```

`release()` sets `spentKey = downKey` when the entry had the keyboard (menus, dialogs, the Menu Bar, a popover the user was in), or when
`downKey` is `Escape`, `Enter` or `NumpadEnter`. The condition keeps a suggestion popover that closes while the user holds `Backspace` or
a letter from stopping the repeats. Window capture runs before every `document` and element listener (`KeyboardService`, Monaco, the
grid), and no other renderer code listens on `window` in capture phase; `preventDefault()` also stops text insertion and button
activation. Limit: when the focus goes back into a `webview`, the repeats go to the guest process and are not stopped.

## Implementation plan

Each step ends with a green `npm run typecheck`.

- [x] 1. `uikit/shared/focus-restore.ts`: the new interface, press record, held-key rule, `captured`, `release` rules, `hasClosableSurface`; update the
      module comment. `DialogView.ts`: `takesFocus`, `canClose`, the Escape line.
- [x] 2. `PopoverModel.ts`, `PopoverView.ts`: `anchor`, `takesFocus`, the surface, anchor press, Escape. In the same step
      `MenuView.ts` (drop `captureFocus`, `takesFocus`, `overlayRegistry`, `removeRow`) and `MenuModel.ts` (`anchor`).
- [x] 3. `showPopupMenu.ts`, `AppPopupMenuView.ts`, `CategoryView.ts`, `BrowserSiteActionsView.ts`.
- [x] 4. `MenuToggle.ts` (export from `uikit/Menu/index.ts`) and the eight call sites.
- [x] 5. `CsvOptions.ts`, `ColumnsOptions.ts`, `PageTabsView.ts` guards.
- [x] 6. `MenuModel.ts` / `MenuView.ts`: submenu keys.
- [x] 7. `MenuBarView.ts`, `AppHeaderView.ts`, `MainPageView.ts`, `PagesView.ts`, `BrowserShortcutTable.ts`, `BrowserUrlBarModel.ts`.
- [x] 8. Delete selectors: `PagePipeStatusView`, `RevisionPickerView`, `PageTabSessionsButton`, `HeaderQuickSettingsPopover` (and
      `onUpdate`'s restore, `previousOpen`, the `restoreFocus` import), `BrowserToolbarView` (three), `BrowserDownloadsPopup`
      (`ignoreSelector`) with `dataset.downloadsButton` in `DownloadButton`, `SelectView`, `MultiSelectView`; fix the comment in
      `SelectModel` that names the selector.
- [x] 9. `uikit/CLAUDE.md`: one paragraph at the focus rule (a popover joins the stack by itself; give it `onClose`, `anchor`;
      use `MenuToggle` for a button menu).
- [x] 10. Tests; `npm run lint`.
- [ ] 11. Live check of the rows whose second click changes. For each: click opens, second click closes, the caret is back.
  - [ ] Toolbar: browser "..." and search engine chip; grid CSV options and Edit Columns (also with unsaved changes); link editor view
        mode; image / SVG / Mermaid image menus; transcript and translate menus of a text page.
  - [x] Tabs and header: New page list; tab language menu.
  - [x] Sidebar: a split-button caret (Boards panel).
  - [x] Dialog: a button menu inside a dialog if one exists, otherwise a context menu in a dialog field: Escape and a second click close
        only the menu.
  - [x] Board page: board "..." and a `menu` toolbar control; git tree pull caret.
  - [x] Editor and settings: folder view mode, browser site actions, Settings browser profile color and permissions menus.
  - [x] Hold `Enter` on a menu item over a text page: no line breaks. Hold `Escape` with a menu over the Menu Bar: only the menu closes.

## Tests

New file `integration-test/tests/shell/menus/open-surfaces.test.mjs`, with real CDP input through `window.screen.click`,
`window.screen.hover`, `window.screen.pressKey` / `keyDown` / `keyUp` (no `target`), all with `{ dialog: true }`, and the `focusState` pattern of
`tests/shell/dialogs/focus-return.test.mjs`. "Caret back" is proved by `waitForPageEditorFocus` and by pressing `z` and reading the page
content. Own text/JSON/grid pages under `ctx.fixture("us-2621/...")`, closed in `finally`. No clipboard, no native dialog.
Run: `npm run test:ui -- --area shell/menus --test "US-2621"`.

A real repeated key is sent from the main process with `webContents.sendInputEvent({ type: "keyDown", keyCode: "Enter",
modifiers: ["isautorepeat"] })`, as `tests/shell/dialogs/keyboard.test.mjs` does (the in-renderer input engine does not send it).

| Test name | Steps and expectation | Today |
|---|---|---|
| US-2621 Escape in the New page list gives the caret back | Click in the editor, click `[data-name="page-tabs-add"] [data-name="split-caret"]`, wait for the filter focus, Escape | focus on `<body>` |
| US-2621 Escape and a second press close the Menu Bar and give the caret back | Editor, click `[data-name="persephone-menu"]`, Escape; again, then click the button a second time | focus on `<body>` |
| US-2621 quick settings give the caret back | Editor, click `header-snip-button`, Escape; again, second click | focus on the button |
| US-2621 the press after a closed surface decides the focus | With quick settings, then a menu open, one at a time: press a grid cell (focus in the grid), press in Monaco of a grouped page, press another text field (focus ends there); press the splitter of the grouped pair (caret back in the editor) | menus pass; quick settings leaves the focus on its button |
| US-2621 a held key acts once | Text page, menu open by keyboard; send `Enter` keyDown (no keyUp) from main on an item that closes it, then two `isautorepeat` keyDowns with `char` events, then keyUp: the page content is unchanged and a new `Enter` press adds one line break. Menu over the Menu Bar: `Escape` keyDown, one `isautorepeat` keyDown, keyUp: the bar is still open | line breaks typed; the bar closes |
| US-2621 a second click closes a popover or menu | New page caret; `[data-name="tab-language"]` of the active tab; `grid-csv-options`; `grid-columns`; `folder-view-mode` in a folder page: click, open, click again, none open. On the `toolbar-values/board` fixture: `[data-name="board-toolbar-more"]` | each reopens |
| US-2621 a second click closes the browser menus | `toolbar-more` and `[data-search-engine-chip]` twice on a browser page | reopens |
| US-2621 the page menu returns to the URL field | Click the URL field, click `toolbar-more`, Escape: focus in the field, no suggestions list | focus on the button |
| US-2621 submenu keys | Explorer context menu of `data.json`, ArrowDown to "Open with", ArrowRight (first row of the submenu highlighted), ArrowLeft (parent row highlighted), ArrowRight, Escape (parent still open), Escape | ArrowRight does nothing; with a hover-opened submenu Escape closes both |
| US-2621 Enter opens the submenu beside its row | Same menu, ArrowDown to "Open with", Enter: submenu top within 30 px of the row top | anchored to the list |
| US-2621 the row tooltip stays behind the context menu | `hover` an Explorer row, right-click at once, wait 1.2 s: no `[data-type="tooltip"]` | tooltip opens |
| US-2621 two context menu calls show one menu | In `evaluate`, dispatch two `contextmenu` events in one tick on a non-input element (no clipboard read); one `app-popup-menu` | two menus |
| US-2621 Escape over the Menu Bar closes one surface | Menu Bar, right-click a folder row, Escape (bar stays), Escape | passes (guard) |

Existing tests whose expectation changes:

- `shell/dialogs/focus-return.test.mjs`, "Escape in the browser page menu returns to its button": the test clicks the button while the
  focus is in the page or the URL field, which is now where Escape returns. Change it to focus the button with `evaluate` and open with
  `Enter` (the keyboard way); the mouse way is the new URL field test.

Existing tests to run because they exercise changed code (expectation unchanged): `browser/tabs` (zoom popover + Escape, fails without
the `BrowserShortcutTable` change), `browser/downloads`, `boards/sessions` (second click on sessions), `shell/menus`,
`shell/dialogs/focus-return`, `shell/menu-bar`, `editors/grid/columns-kept`, `editors/grid/data-operations`. Run the named tests only.

The `toolbar-values` fixture has no `menu` toolbar control (checked: no `menu` type in it), so that case is in the live check only; add the
control to the fixture only if the existing `boards/toolbar` tests stay unaffected.

## Concerns (all decided)

1. **The binding Escape rule alone breaks browser pages.** The global browser shortcut prevents Escape before any popover sees it, so
   "act only when not `defaultPrevented`" would leave zoom, downloads and the other browser popovers open. Fix: the Escape row of
   `BrowserShortcutTable` yields when `hasClosableSurface()`.
2. **A popover closes on `pointerdown`, before the browser moves the focus,** so it restores on an outside press and the press then
   decides where the focus ends (the same as menus today). Suppressing the restore would leave the keyboard on `<body>` after a press on
   something that takes no focus. A restored field must not react as to a user focus (`isRestoringFocus()`, URL field). For the second
   press on the anchor the focus is already on the button, so "still ours" covers that.
3. **"The anchor is not outside" needs more callers than `openMenu`.** CSV options, Edit Columns and the New page list open
   unconditionally on click and would stack a second popover; the two button-opened app popup menus would still reopen. Handled above.
4. **A popover that never had the focus** (zoom, CSV options, Edit Columns opened with the mouse and only looked at). The first implementation left the
   keyboard on its button. Changed in the review of the epic: when the press on the button took the focus from somewhere and the focus is still on that button, it goes
   back there (`pressed`, `isOnPressedButton`). Opened with the keyboard, the button keeps it. Test: "a popover that was only looked at gives the keyboard back past its
   button" (before: fails, the focus stays on the button; after: passes).
5. `ColumnsOptions` with unsaved changes takes Escape and does nothing (it stays open, as today). Accepted.
6. A popover left open on a hidden page is still the topmost closable surface and takes one Escape. Accepted.
7. A Menu Bar action that switches to another page restores first and the page takes the focus afterwards, or the old page is already
   hidden and `focus()` does nothing. No extra rule.

## Deviations from the plan

- "Still ours" (the second press on the opener) also requires the press to be inside the surface's own `anchor`. Without it, a surface that closes on
  `click` after the user pressed another focusable element would take the focus back from what was pressed.
- `SelectModel.onInputFocus` and `PathInputModel.onInputFocus` open nothing while `isRestoringFocus()`: both open on focus, and popovers now give the
  focus back to fields.
- `BrowserSiteActionsView.runSiteAction` calls `closeAppPopupMenu()` before it shows the choices, so that a program-driven second call is not read
  as a second press on the button.

Also changed: `uikit/Select/SelectModel.ts`, `uikit/PathInput/PathInputModel.ts`.

## Test results

`npm run test:ui -- --area shell/menus --test "US-2621"`; before = the code without this task.

| Test (`US-2621 ...`) | Before | After |
|---|---|---|
| Escape in the New page list gives the caret back | failed: focus not in the editor | passed |
| Escape and a second press close the Menu Bar | failed: focus not in the editor | passed |
| quick settings give the caret back | failed: focus not in the editor | passed |
| the press after a closed surface decides the focus | failed | passed |
| a held key acts once | failed: the repeated Escape closed the Menu Bar | passed |
| a second click closes a popover or menu | failed: reopens | passed |
| a second click closes the browser menus | failed: reopens | passed |
| the page menu returns to the URL field | failed: focus on the button | passed |
| submenu keys | failed: Arrow Right does nothing | passed |
| Enter opens the submenu beside its row | failed: 273 px from its row | passed |
| the row tooltip stays behind the context menu | failed: tooltip shown | passed |
| two context menu calls show one menu | failed: two menus | passed |
| Escape over the Menu Bar closes one surface | passed (guard) | passed |

Test notes: the grid is the left page of the grouped pair (quick settings covers the right side); the language menu covers the grid's search field, so
only quick settings does that press. Showing a page focuses its editor 200 ms later (unchanged behavior), so the test waits before it starts.

Existing tests, after: `shell/dialogs` focus-return (5 tests; the page menu one rewritten to open by keyboard), `shell/menus` (2), `shell/menu-bar` (5),
`browser/tabs` page zoom presets, `browser/downloads` (2), `boards/sessions` second click, `editors/grid` (filters, Escape in a cell edit, Edit Columns,
Header CSV): all passed, 0 skipped. `npm run typecheck` and `npm run lint` passed.

## Live check

Done in the test app with a temporary script (real clicks). "Back" = the focus is on the element it was on before the first click.

| Row | Second click | Focus after |
|---|---|---|
| Browser "..." and search engine chip | closed (test) | page menu to the URL field (test) |
| Grid CSV options, Edit Columns | closed | back to where it was (Concern 4, changed after the live check) |
| Edit Columns with unsaved changes | stays one popover; Escape keeps it | - |
| Link editor view mode | closed | back |
| Image save menu; Mermaid look, layout menus | closed | back (look too, Concern 4) |
| SVG image menus | not run: the SVG view has no menu button | - |
| Transcript and translate menus of a text page | **not verified**: both buttons are hidden without a speech or translation provider (no code change; the popover anchor rule) | - |
| New page list; tab language menu | closed | back in the editor |
| Split caret in the Boards panel; git tree pull caret | closed | git: back; Boards: on the caret (nothing was focused before) |
| Context menu in a dialog field | Escape and an outside press close only the menu | dialog stays |
| Board "..." and a `menu` toolbar control | closed | back in the board |
| Browser site actions | closed | back in the URL field |
| Browser zoom popover | closed | back to where it was (Concern 4, changed after the live check) |
| Folder view mode | closed (test) | - |
| Settings profile color and permissions menus | closed | stays on or returns to where it was (nothing was focused before the permissions menu) |
| Held Enter on a menu item over a text page; held Escape over the Menu Bar | - | no line breaks; only the menu closes (test) |

Not clicked twice by hand (their behavior does not change, only the selector went): pipe stage, revision, site permissions, translation source and downloads popovers.

## Acceptance criteria

- [x] Escape or a second click closes the Menu Bar, the New page list, quick settings and every button menu, and the caret is back where the
  user was typing.
- [x] A second click on any button in the table closes what the first opened.
- [x] One Escape closes one surface; browser popovers close on Escape.
- [x] A click somewhere else keeps the focus there.
- [x] Submenus work with Arrow Right, Arrow Left, Enter and Escape; no tooltip opens over a menu; two quick calls show one menu.
- [x] No `outsideClickIgnoreSelector` names only an anchor (except `PathInput`, US-2622); no `MenuHandle` field is left outside `MenuToggle`.
- [x] `npm run typecheck`, `npm run lint`, the tests above.

## Files changed

| File (under `src/renderer/`) | Change |
|---|---|
| `uikit/shared/focus-restore.ts` | stack of all surfaces, press record |
| `uikit/Popover/PopoverView.ts`, `PopoverModel.ts` | surface, anchor, Escape |
| `uikit/Menu/MenuView.ts`, `MenuModel.ts`, `index.ts` | takesFocus, tooltips, submenu keys |
| `uikit/Menu/MenuToggle.ts` | new |
| `uikit/Dialog/DialogView.ts` | canClose, yields Escape |
| `uikit/SplitButton/SplitButtonView.ts` | `MenuToggle` |
| `uikit/Select/SelectView.ts`, `SelectModel.ts` (comment), `uikit/MultiSelect/MultiSelectView.ts` | selector lines |
| `uikit/CLAUDE.md` | rule |
| `uikit/PathInput/PathInputModel.ts`, `uikit/Select/SelectModel.ts` | no open on a restored focus |
| `api/dialogs/showPopupMenu.ts`, `ui/dialogs/poppers/AppPopupMenuView.ts` | supersede, anchor, typed props |
| `ui/sidebar/MenuBarView.ts`, `ui/app/MainPageView.ts`, `AppHeaderView.ts`, `PagesView.ts`, `HeaderQuickSettingsPopover.ts` | Menu Bar, Escape, copy deleted |
| `ui/tabs/PageTabsView.ts`, `PageTabView.ts`, `PageTabSessionsButton.ts` | toggle, selector |
| `editors/browser/BrowserShortcutTable.ts`, `BrowserUrlBarModel.ts` | Escape yields, no suggestions on restore |
| `editors/browser/views/BrowserToolbarView.ts`, `BrowserSiteActionsView.ts`, `BrowserDownloadsPopup.ts`, `DownloadButton.ts` | toggle, anchor, selectors |
| `editors/board/BoardToolbar.ts`, `BoardToolbarControls.ts` | `MenuToggle` |
| `editors/link-editor/LinkToolbarViews.ts`, `editors/settings/sections/BrowserProfilesSection.ts`, `editors/shared/ImageActionsToolbarView.ts` | `MenuToggle` |
| `editors/grid/components/CsvOptions.ts`, `ColumnsOptions.ts` | second-click guard |
| `components/tree-provider/CategoryView.ts`, `components/pipe-status/PagePipeStatusView.ts`, `editors/file-diff/RevisionPickerView.ts` | anchor, selectors |
| `integration-test/tests/shell/menus/open-surfaces.test.mjs` (new), `shell/dialogs/focus-return.test.mjs` | tests |

## Files that need no change

`uikit/Dialog/DialogFrameView.ts`, `api/dialogs/dialogs-state.ts`, `api/dialogs/TextDialog.ts`, `ui/tabs/EditorCategoriesPopoverView.ts`,
`ui/tabs/BrowserSessionsPopoverView.ts`, `uikit/Tooltip/attach-tooltip.ts`, `uikit/shared/overlayRegistry.ts`, `attach-menu.ts`,
`editors/browser/views/BrowserTabsPanel.ts`, `UrlSuggestionsDropdown.ts`, `editors/browser/webview-context-menu.ts`,
`api/dialogs/grid-context-menu.ts`, `api/internal/GlobalEventService.ts`, `api/internal/KeyboardService.ts`, the two Monaco toolbar
contributions, `uikit/PathInput/*`, `uikit/Autocomplete/*`, `Select`/`MultiSelect` models apart from the comment, the story files.
No `BOARD_BRIDGE_VERSION` change.

## Risks

- Every menu and popover gets the new restore rule; a surface that wrongly returns the focus would move typing to another place. The
  guard test and the existing focus tests cover the main paths.
- `release()` now runs before the popover's children are disposed; content that reacts to `blur` sees it while still alive.
- US-2622 edits `SelectView`/`MultiSelectView` popover props: do this task first and do not bring the selectors back.
