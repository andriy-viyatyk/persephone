# US-2489: One owner for overlay focus

Epic: [EPIC-262](../../epics/EPIC-262.md) (its Design section is binding). Findings: UI-1, UI-B9, UI-B10 in
[10-uikit-shell.md](../../reviews/code-review-2026-12-21/10-uikit-shell.md).

## Goal

After a menu or dialog closes, the keyboard is where the user left it. It is never pulled away from a place the user
moved to, and never put in a closed or covered surface. One module owns this rule.

## Background (verified in code, not in the running app)

| Rule | Owner |
|---|---|
| Capture, release, stack of open surfaces, restore flag | `uikit/shared/focus-restore.ts` |
| A dialog is a surface; its first focus | `uikit/Dialog/DialogView.ts` |
| A menu is a surface | `MenuContentView` in `uikit/Menu/MenuView.ts` (every menu and submenu passes there) |

- `MenuModel.activate` runs `item.onClick()` **before** `onClose(true)`. A `showDialog` called synchronously by the item
  mounts while the menu is open, so the dialog captures the menu's list.
- A popup or dialog closes synchronously: `model.close` (no `canClose`) -> `onClose` -> state set -> `ModelViewSlotHost`
  disposes the view. `openMenu` closes with `view.dispose()`.
- Dispose order is children, registered disposers (in the order registered), then `onDispose`. The DOM root is removed
  after that, so `release()` still sees `document.activeElement` inside the surface. Chromium moves focus to `<body>` at
  the moment the focused element is removed.
- A submenu's floating root is in the overlay layer, not inside its parent's root. Each menu level is its own surface.
- A press in a webview or a frame: the host's `activeElement` is already that element when `dismissOverlays` closes the menu.
- Inactive pages are `display: none`, so `focus()` on an element there does nothing.

- Popovers are not surfaces. Those that lead to a dialog today: the translate popover (download consent,
  `api/translation/TranslationWorkflow.ts`) and the editor categories popover (a board row can ask to trust the board).
  Both ask after an `await`. The quick settings rows, downloads popup, Columns and CSV options, sessions and site
  permissions popovers call no `ui.confirm` / `show…Dialog` directly. No popover was found that opens a dialog
  synchronously and then restores, but `settleFocus` covers that today, so the owner keeps it as `settle()`.

### State of the two findings

- **UI-B9 as written (tree -> Rename) is already fixed.** `showAppPopupMenu` restores the tree in a microtask, and
  `DialogView.settleFocus` (after paint) takes that element in place of the removed menu list. For menus this task
  replaces both workarounds with the inheritance rule, so the case needs a guard test.
- **The same cause still loses focus where no caller keeps a copy:** Escape or a leaf click in the browser page menu,
  the search engine menu, the board "…" menu, the Settings browser profile menus and any submenu leaves focus on
  `<body>` (test 1).
- **UI-B10 as written (lower dialog cancelled under the one being typed in) is already fixed** by the covered branch of
  `DialogView.onDispose`.
- **The same cause still happens with a menu over the dialog:** `onDispose` restores without looking at where focus is, so
  a dialog that closes by itself pulls focus out of a menu opened over it (test 2).

### Known defects in the caller copies (removed with them)

- `ImageActionsToolbarView.focusedBeforeMenu` is one field shared by all its menus: opening a second menu overwrites what
  the first saved, and either close clears it.
- `PageTabView`'s language menu restores with plain `focus()`, so `isRestoringFocus()` is false and a tooltip can pop.
- `SplitButtonView` also uses plain `focus()`.
- `BoardToolbarControls` `menuClosed` (not in the epic's list) calls plain `focus()` on its trigger after every close,
  also after a click into the board frame.

## Implementation plan

### 1. `src/renderer/uikit/shared/focus-restore.ts`

- [x] Keep `restoreFocus` and `isRestoringFocus` with the same behavior. A dialog's first focus taken again during a release
      is a restore too, so both go through one internal helper:

```ts
/** Run a programmatic focus change with `isRestoringFocus()` true. */
function asRestore(run: () => void): void {
    restoreDepth++;
    try {
        run();
    } finally {
        restoreDepth--;
    }
}

export function restoreFocus(element: HTMLElement): void {
    asRestore(() => element.focus());
}
```

- [x] Add:

```ts
export interface FocusSurface {
    /** The element that holds the surface's focus. */
    readonly root: HTMLElement;
    /** Modal dialogs only: gives the dialog its first focus. Its presence marks a dialog. */
    readonly focusFirst?: () => void;
}

export interface FocusHandle {
    /** True while a surface opened after this one is open; a covered surface must not take the focus. */
    readonly isCovered: boolean;
    /**
     * Call once, after the surface has painted: when the saved element was removed by whatever opened the surface
     * (a popover that closed), return to where that closer put the focus.
     */
    settle(): void;
    /** Call when the surface closes, while its root is still in the document. Safe to call twice. */
    release(): void;
}

interface SurfaceEntry {
    readonly surface: FocusSurface;
    /** Where focus was when the surface opened; `null` for `<body>`. */
    saved: HTMLElement | null;
    /** The open surface that `saved` lies in. */
    savedIn: SurfaceEntry | null;
}

/** Open surfaces, oldest first. */
const openSurfaces: SurfaceEntry[] = [];

/** Record where focus is before `surface` takes it. */
export function captureFocus(surface: FocusSurface): FocusHandle {
    const active = document.activeElement;
    const saved = active instanceof HTMLElement && active !== document.body ? active : null;
    const savedIn = saved
        ? [...openSurfaces].reverse().find((entry) => entry.surface.root.contains(saved)) ?? null
        : null;
    const entry: SurfaceEntry = { surface, saved, savedIn };
    openSurfaces.push(entry);
    return {
        get isCovered() {
            const index = openSurfaces.indexOf(entry);
            return index >= 0 && index < openSurfaces.length - 1;
        },
        settle: () => settleSurface(entry),
        release: () => releaseSurface(entry),
    };
}

function settleSurface(entry: SurfaceEntry): void {
    // `savedIn` targets are handed on at release; a connected target needs nothing.
    if (entry.savedIn || entry.saved?.isConnected) return;
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || active === document.body) return;
    if (openSurfaces.some((other) => other.surface.root.contains(active))) return;
    entry.saved = active;
}

function releaseSurface(entry: SurfaceEntry): void {
    const index = openSurfaces.indexOf(entry);
    if (index < 0) return;
    const covered = index < openSurfaces.length - 1;
    openSurfaces.splice(index, 1);

    // Whatever was saved inside this surface is about to vanish: hand our own target on.
    for (const other of openSurfaces) {
        if (other.savedIn !== entry) continue;
        other.saved = entry.saved;
        other.savedIn = entry.savedIn;
    }

    const active = document.activeElement;
    // The user (or a menu item) moved focus elsewhere: never touch it.
    if (active && active !== document.body && !entry.surface.root.contains(active)) return;
    if (covered) return; // the surface above owns the keyboard

    const dialog = [...openSurfaces].reverse().find((other) => other.surface.focusFirst);
    const target = entry.saved;
    const allowed = target?.isConnected && (!dialog || openSurfaces
        .slice(openSurfaces.indexOf(dialog))
        .some((other) => other.surface.root.contains(target)));
    if (target && allowed) restoreFocus(target);
    else if (dialog) asRestore(() => dialog.surface.focusFirst?.());
}
```

Update the file's top comment: the module owns capture and release for dialogs and menus. It imports nothing.

### 2. `src/renderer/uikit/Dialog/DialogView.ts`

- [x] Import `captureFocus, type FocusHandle` in place of `restoreFocus`.
- [x] Delete `openDialogs`, the `previousFocus` field and the whole `onDispose`.

```ts
// field
    private focusHandle: FocusHandle | undefined;

/** True when a surface opened after this dialog is open; the dialog must not take the focus. */
public get isCovered(): boolean {
    return this.focusHandle?.isCovered ?? false;
}

protected onMount(): void {
    // First: before the children can move focus, and first among the disposers so the content is still there.
    const focusHandle = captureFocus({ root: this.root, focusFirst: () => this.focusInitial() });
    this.focusHandle = focusHandle;
    this.own(() => focusHandle.release());

    this.applyProps(this.props);
    // … unchanged …
    // delete `openDialogs.push(this);`
    this.listen(this.root, "keydown", this.onRepeatedActivation, { capture: true });
    this.own(afterPaint(this.settleFocus));
}

private readonly settleFocus = (): void => {
    this.focusHandle?.settle(); // before any focus of our own, also with `autoFocus: false`
    if (this.props.autoFocus === false || this.isCovered) return;
    if (this.root.contains(document.activeElement)) return; // a field already has it
    this.focusInitial();
};
```

`focusInitial` is unchanged.

### 3. `src/renderer/uikit/Menu/MenuView.ts`, `MenuContentView.onMount`

- [x] Add after the two existing `own()` calls:

```ts
this.own(() => this.submenuSwap?.dispose());
this.own(() => this.keyedList?.dispose());
// After the submenu's disposer: a submenu releases before its parent, so focus walks down to the start.
const focus = captureFocus({ root: this.root });
this.own(() => focus.release());
```

The `queueMicrotask` focus stays. `attach-menu.ts` needs no change. The order matters: with the parent released first,
focus in a parent row while its submenu is open would be "covered" and end on `<body>`.

### 4. Delete the caller copies

- [x] `api/dialogs/showPopupMenu.ts`: delete the `restoreFocus` import, `previouslyFocused` with its comment, and the
      restore after `await showPopper`. `addDefaultMenus` (Paste calls `activeElement.focus()`) stays.
- [x] `ui/tabs/PageTabView.ts`: delete `focusedBeforeLanguageMenu`, its assignment in `onLanguageClick`, and the two
      `focus()` / `= null` pairs, leaving `onClose: () => { this.languageMenu = undefined; }` in both places.
- [x] `uikit/SplitButton/SplitButtonView.ts`: delete `focusedBeforeMenu` (field, `onDispose`, `onCaretClick`);
      `onMenuClose` becomes `this.menuHandle = undefined;`.
- [x] `editors/shared/ImageActionsToolbarView.ts`: delete the import, `focusedBeforeMenu` and its five uses; `onClose` is
      `() => { menu.handle = undefined; }`.
- [x] `editors/link-editor/LinkToolbarViews.ts`: delete the import, `previousFocus`, its uses in `openViewModeMenu` and
      `closeMenu`; `handleMenuClose` is `this.menu = undefined;`.
- [x] `editors/board/BoardToolbarControls.ts`: `menuClosed` becomes `this.menu = undefined;`. `focusTarget()` stays (the
      re-render focus snapshot uses it).
- [x] `uikit/Menu/Menu.story.ts`: delete `previousFocus`, `restoreFocus()` and the `disposeMenu` argument.

### 5. `ui/app/HeaderQuickSettingsPopover.ts`

It restores to its anchor on every close. A press on a focusable control still wins (focus moves on `mousedown`, after
the close), but a press inside a webview or board frame has moved focus before the close, and the anchor takes it back.
Apply the same "focus is in the closing surface or on body" test; it captures nothing, so no handle.

- [x]
```ts
// before
    this.popover.update(this.popoverProps(props));
    if (closing) restoreFocus(props.anchor);
// after
    const active = document.activeElement;
    const ownsFocus = !active || active === document.body
        || Boolean(active.closest('[data-name="header-quick-settings"]'));
    this.popover.update(this.popoverProps(props));
    if (closing && ownsFocus) restoreFocus(props.anchor);
```

### 6. Docs, one comment, checks

- [x] `doc/architecture/folder-structure.md`, the `focus-restore.ts` line:
      `# Owner of overlay focus: captureFocus/release for dialogs and menus, and the restore flag focusin consumers read`
- [x] `doc/architecture/key-files.md`, replace the "Transient-surface focus restoration" purpose cell with:
      "Overlay focus owner (`captureFocus` / `release` keeps the stack of open dialogs and menus; `restoreFocus` marks
      programmatic focus for `isRestoringFocus`)".
- [x] `doc/standards/component-guide.md`, replace the sentence starting "When a transient surface restores the element"
      with: "Dialogs and menus give focus back themselves through `captureFocus()` in
      [`uikit/shared/focus-restore.ts`](../../src/renderer/uikit/shared/focus-restore.ts); callers keep no copy. A new
      surface that takes the focus uses `captureFocus()`; any other restore calls `restoreFocus()` instead of
      `element.focus()`." The sentence after it about `focusin` stays.
- [x] `src/renderer/uikit/CLAUDE.md`, Rule 5: append to "On close, return focus to the element that was focused before
      the modal opened": " (`DialogView` does this through `captureFocus`; do not add a copy)".
- [x] `integration-test/tests/shell/dialogs/keyboard.test.mjs`: replace the "(UI-B9)" comment with "No live-focus check
      here: the right-click on a tab already leaves focus on the body."
- [x] `npm run typecheck`, `npm run lint` (both pass), live smoke test (done in the test instance). Check by hand: a context menu over Monaco (Escape returns
      the caret), and a menu closed by a click into a webview and into a board.

## Focus cases

T = where the user was, M = menu, S = submenu, D = dialog. "Release" means the handle's `release()`.

| Case | Order of events | Result |
|---|---|---|
| Tree menu -> Rename | M captures T. Item runs: D captures M's list (in M). M releases: D takes T; covered, no move; list removed, body. D's field focuses after paint. D releases | T |
| Same from a submenu | M(T), S(M list). D captures S list. S releases: D takes M's list (in M). M releases: D takes T. D releases | T |
| Same from an `openMenu` menu (page menu, language menu, SplitButton) | Same path; T is the clicked button | the button. Today: body unless the caller had a copy |
| Item opens a dialog after an `await` | M releases first: restores T. D captures T later | T |
| Item focuses something (Paste into an input, inline edit, new page) | M releases: focus is outside M, no move. Focus scheduled later simply happens after the restore | the item's place. Today the popup restore overrode a synchronous one |
| Escape | Root keydown closes M; release restores | T |
| Escape in a submenu | S releases to M's list; the same event reaches M's document listener; M releases | T |
| Press on another focusable control | `pointerdown` closes M, release restores T, then `mousedown` moves focus | the control |
| Press on nothing | As above; `mousedown` on a non-focusable area then moves focus to body or a focusable ancestor | where Chromium puts it (unchanged) |
| Press into a webview or board frame | Focus is on the webview/iframe when M closes; no move | webview/iframe. Today: pulled back to T |
| Right-click while a popup menu is open (also on the menu itself) | `closePopper`: old M releases to T before the new M captures | T. Today (press on the menu): body |
| Second `openMenu` on the same button | `dispose()` releases to T (or the press already closed it), new M captures | the button or T |
| Dialog opens a dialog, closed top first | D2(D1 button). D2 releases to it, then D1 to T | D1 button, then T |
| Closed bottom first | D1 releases: D2 takes T; focus not in D1, no move. D2 releases | T |
| Two dialogs in one tick | Both capture T; D1 is covered, so no first focus. D2 closes first: T is not in D1, so `D1.focusFirst`. D1 closes first: no move | upper dialog, then T |
| Covered dialog closes while the user types above | D2 takes D1's saved if it lay in D1; focus not in D1, no move | caret stays |
| Lower closes before the upper painted | As above; focus on T or body, covered, no move; D2 focuses after paint | D2 |
| Dialog over an open menu (board alert) | D captures M's list; D is on top and focuses. M closes by a press: D takes T; no move | D, then T |
| Menu over a dialog; dialog closes by itself | M(D input). D releases: M takes T; focus is in M, no move. M releases | menu, then T. Today: pulled out of the menu |
| Menu opened before the dialog's first focus | D is covered and skips. M releases: its T is not in D, so `D.focusFirst` | D |
| Select / ColumnsOptions popovers in a dialog | They are popovers, not menus: they capture nothing and this rule does not see them | unchanged |
| A popover closes after the dialog captured an element in it | `settle()` after paint: the saved element is gone, so take what the closer focused (outside every surface); body -> nothing | the closer's choice (unchanged) |
| Saved element removed | Not connected: topmost dialog's first focus, else nothing | dialog or body |
| Saved element on a hidden page (page switched under a dialog) | `focus()` does nothing | body (unchanged) |
| Saved element is Monaco's textarea | Plain `focus()`; Monaco keeps its selection | the editor |
| Saved element is a webview or board iframe | `focus()` on it; the webview `focus` event runs `dismissOverlays`, which is harmless here | the frame |
| Menu's owner view disposed while open | `handle.dispose()` releases; the saved element is restored if still connected. `LinkToolbarViews` no longer drops it | T |
| Hover out of a submenu | S releases to M's list | M's arrow keys work. Today: body |

### Behavior changes and why they are right

1. Menus without a caller copy now give focus back: it is where the user was.
2. A menu closed by a press into a webview or frame no longer pulls focus back: the user moved.
3. A menu item that focuses something keeps it: the item's focus is the user's intent.
4. The restore runs synchronously at close, before the caller's `onClose` or `await`.
5. A dialog closed by itself leaves focus in a menu above it.
6. A dialog covered by a menu no longer takes its first focus.

## Concerns (resolved)

- **Two menus that are not parent and child** (an `openMenu` menu with the app popup over it): if the user returns to the
  lower one and closes both by Escape, the lower releases first as "covered" and focus ends on body. Accepted: it needs
  a right-click inside a menu and then a press back into it; rule 3 is binding.
- **"A covered dialog never takes the focus, also not when its first focus is late":** `DialogView` enforces this for the
  first focus it gives. `autoFocus: false` dialogs that focus a field themselves are not changed here: US-2490 and US-2491
  move them onto the frame, whose first focus goes through `DialogView` and so respects `isCovered`. Until then a dialog
  opened later queues its focus later and wins.
- **Focus in a Select list inside a dialog when a menu opens:** the saved element is outside the dialog's root, so the
  dialog takes its first focus again. Acceptable.
- **Board toolbar menu** loses nothing without its `focus()` line: the saved element is the clicked trigger.
- **Import rules:** the new imports stay inside `uikit/` (`Dialog`, `Menu` -> `shared/focus-restore`). `focus-restore.ts`
  imports nothing, so Rule 6 and the other zones in `eslint.config.mjs` are unaffected.

## Tests

New file `integration-test/tests/shell/dialogs/focus-return.test.mjs`, in the style of `keyboard.test.mjs`: keys are
pressed with no `target`. Each new test is run once on the unfixed code and once after the fix, by name filter
(`npm run test:ui -- --test "<test name>"`), never an area; record the result under the table.

| Test | Steps | Expected | Today |
|---|---|---|---|
| Escape in the browser page menu returns to its button | Open a browser page; click `toolbar-more` (selector as in `shell/menus`); Escape | `activeElement` is inside `[data-name="toolbar-more"]`; Enter opens the menu again | fails (body) |
| A dialog that closes under a menu leaves the menu alone | `openTextPage`, click into the editor; `pages[id].editor.promptRename` with `{ dialog: true }`; right-click the dialog input; `dialogs[0].cancel` (stands for a board alert that main cancels); then Escape | after cancel, focus is in `[data-type="menu"]`; after Escape, in the page editor | fails |
| A click into a web page keeps the focus there | Browser page; right-click the URL field; `browser.click("body")`; wait for the menu to go | after a pause, `activeElement.tagName` is `WEBVIEW` | expected to fail (URL field takes it back) |
| Right-click on an open menu, then Escape | Explorer fixture; `openTreeContextMenu`; right-click `[data-name="app-popup-menu"]`; wait for the new menu; Escape | focus in `[data-type="tree-provider-view"]` | fails (body) |
| Tree menu Rename, then Cancel, keeps the tree's keyboard | Explorer fixture with two files; tree menu `rename`; Tab to Cancel, Enter; press ArrowDown | focus in the tree view and the selection moved | passes (guards the removal of both workarounds) |

Results:

1. Escape in the browser page menu returns to its button
   - Result before / after the fix: failed (focus on body) / passed.
2. A dialog that closes under a menu leaves the menu alone
   - Result before / after the fix: failed (focus pulled out of the menu) / passed.
3. A click into a web page keeps the focus there
   - Result before / after the fix: passed / passed. The expected failure did not reproduce with the automation click, so this is a guard only.
4. Right-click on an open menu, then Escape
   - Result before / after the fix: failed (focus on body) / passed.
5. Tree menu Rename, then Cancel, keeps the tree's keyboard
   - Result before / after the fix: passed / passed.

The tests find an open menu by `[data-type="menu-list"]`: a popover loses its `data-type="menu"` on its first update
(`PopoverView.applyProps` writes `popover`, and the rest props are not reapplied).

`shell/dialogs/keyboard.test.mjs`: all 7 tests passed after the fix.

Existing tests: none should change its result. `shell/menus` (page menu Escape) and `browser/page-tools` now leave focus
on the toolbar button. `shell/dialogs/keyboard.test.mjs` needs only the comment edit above.

## Acceptance criteria

- [ ] Every case of the table holds; `DialogView` and `MenuContentView` are the only callers of `captureFocus`. (Callers verified; not every case has a test.)
- [x] No `focusedBefore…` / `previousFocus` copy is left in the files of step 4.
- [x] `isRestoringFocus()` is true during every restore; no tooltip pops when a menu closes.
- [x] Typecheck and lint pass; the live checks of step 6 are done; each new test was run before and after the fix and its result is recorded.

## Files changed

| File | Change |
|---|---|
| `src/renderer/uikit/shared/focus-restore.ts` | `captureFocus`, surface stack |
| `src/renderer/uikit/Dialog/DialogView.ts` | use the handle; own stack removed |
| `src/renderer/uikit/Menu/MenuView.ts` | menu content captures and releases |
| `src/renderer/uikit/Menu/Menu.story.ts` | copy removed |
| `src/renderer/uikit/SplitButton/SplitButtonView.ts` | copy removed |
| `src/renderer/api/dialogs/showPopupMenu.ts` | restore removed |
| `src/renderer/ui/tabs/PageTabView.ts` | copy removed |
| `src/renderer/ui/app/HeaderQuickSettingsPopover.ts` | restore only when it owns focus |
| `src/renderer/editors/shared/ImageActionsToolbarView.ts` | copy removed |
| `src/renderer/editors/link-editor/LinkToolbarViews.ts` | copy removed |
| `src/renderer/editors/board/BoardToolbarControls.ts` | forced trigger focus removed |
| `doc/architecture/folder-structure.md`, `key-files.md`, `doc/standards/component-guide.md`, `src/renderer/uikit/CLAUDE.md` | statements corrected |
| `integration-test/tests/shell/dialogs/focus-return.test.mjs` | new |
| `integration-test/tests/shell/dialogs/keyboard.test.mjs` | comment |

## Files that need no change

`uikit/Menu/attach-menu.ts`, `MenuModel.ts`, `uikit/Popover/*`, `uikit/shared/subtree-swap.ts`, `vanilla-view.ts`,
`ui/dialogs/ModelViewSlotHost.ts`, `ui/dialogs/poppers/AppPopupMenuView.ts`, `api/dialogs/dialogs-state.ts`,
`uikit/Tooltip/attach-tooltip.ts`, `ui/dialogs/TextDialogView.ts` (`isCovered` keeps its name),
the other dialog views and `core/utils/scheduling.ts` (US-2490 / US-2491), the other `openMenu` and
`showAppPopupMenu` callers, `assets/guides/` (the guides state nothing that becomes false).
