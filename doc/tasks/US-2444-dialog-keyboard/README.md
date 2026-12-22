# US-2444: Dialogs: keyboard focus, one Enter rule, titles, no shortcuts behind a modal

**Epic:** [EPIC-253](../../epics/EPIC-253.md) · **Findings:** UI-B1, UI-B2, UI-B3, UI-B4 in
[10-uikit-shell.md](../../reviews/code-review-2026-12-21/10-uikit-shell.md)

## Goal

A modal dialog takes the keyboard and keeps it: a quick Enter never confirms something that cannot be undone, Enter on a
button never submits the form, page shortcuts do nothing behind the dialog, and every dialog shows its title.

**Not in this task:** UI-1, UI-2 (shared focus owner, shared dialog frame), UI-B9 (menu focus loss; step 1 improves the
menu-opened dialog case as a side effect), UI-B10, UI-B8 (dropdowns staying open).

## Background (verified in code)

All four bugs exist as described.

- `DialogView.runFocusPass` returns when `!this.props.autoFocus`; `autoFocus` is documented as default `true`. Callers that
  omit it: `ConfirmationDialogView`, `NamespaceCollisionDialogView`, `RegisterToolsetDialogView`, `TorInfoDialogView`,
  `TreeTransferConflictDialogView`, `TrustBoardDialogView`, `CatalogPublishDialogView`, `TranslateTextDialogView`,
  `Dialog.story.ts`. `AddRepositoryDialogView` passes `true` and so focuses the header X today.
- The first focusable element of a `DialogContentView` is the header X. After it, in `ConfirmationDialogView`, comes the
  **affirmative** button (all callers list it first). So "default true" alone would focus Delete.
- `showAppPopupMenu` restores the old focus in a microtask chain after `popup.model.close`, and `MenuModel.activate` runs
  `item.onClick` before it closes. A focus scheduled with `afterPaint` (rAF, 100 ms fallback) runs after that restore.
- `TextChromeView.handlePageFocus` focuses the page editor 200 ms after `pages.onFocus`, and Monaco, Grid, EnvVars and board
  frames focus themselves on mount. `TextFileActionsModel.confirmRelease` calls `pages.navigation.showPage` right before it
  asks "Unsaved Changes", so these can take focus back from the dialog.
- `KeyboardService` never looks at `dialogsState`. `dialogsState` holds only modal dialogs (all `showDialog` callers); menus
  use `popperState`. `PageModel.close` and `confirmRelease` have no in-flight guard; `RendererEventsService.handleBeforeQuit`
  calls `confirmRelease` directly.
- `InputDialog.ts`, `CreateBoardDialog.ts`, `CreateBoardVarsStorageDialog.ts`, `LibrarySetupDialog.ts` submit on any
  `Enter` from any target. `EditorCategoriesPopoverView.onKeyDown` does the same for "Show all".
- `CommitDialogView`, `LibrarySetupDialogView`, `InputDialogView`, `CreateBoardDialogView` bind `state.title` and write
  `undefined` over the constructor default. No model writes `state.title` after the dialog opens.
- `Button.css` sets `outline: none` and has no focus style, so a focused button is invisible.
- Public `IInputOptions` has **no** `defaultButton` (only the internal `InputDialogProps` has).
- Keys do not reach the dialog from webviews or board frames by another path: `BrowserGuest.handleInput` acts on the guest
  only, and the board shim forwards only save and theme cycling, from a frame that cannot be focused behind the overlay.
  Nothing to change there.

## Implementation plan

Write the UI tests first (see [Tests](#tests)), run them on the unfixed code, record the failures here, then fix.

### 1. `src/renderer/uikit/Dialog/DialogView.ts` — first focus, stacking, held keys

- [x] Add prop `initialFocus?: () => HTMLElement | null | undefined` (add to `DialogOwnProps`, `DIALOG_OWN_KEYS`, and the
  ignored destructuring in `applyProps`). Return the dialog root to mean "no button".
- [x] Add a module-level stack `const openDialogs: DialogView[] = []` (mount order equals paint order) and a getter
  `isCovered` (true when this view is in the stack and is not last).
- [x] Delete `runFocusPass`, `focusApplied` and both calls to it (`onMount`, `onUpdate`).
- [x] At the end of `onMount`:

```ts
openDialogs.push(this);
this.listen(this.root, "keydown", this.onRepeatedActivation, { capture: true });
this.own(afterPaint(this.settleFocus)); // from ../../core/utils/scheduling
```

- [x] New members:

```ts
private readonly settleFocus = (): void => {
    const active = document.activeElement;
    // A menu item that opened this dialog leaves a removed element as "previous"; take what the menu restored.
    if (!this.previousFocus?.isConnected && active instanceof HTMLElement && active !== document.body
        && !active.closest('[data-type="dialog"]')) this.previousFocus = active;
    if (this.props.autoFocus === false || this.isCovered) return;
    if (active && this.root.contains(active)) return; // a field already has it (user or the view itself)
    this.focusInitial();
};

private focusInitial(): void {
    const target = this.props.initialFocus?.()
        ?? getFocusable(this.root).find((element) => !element.closest('.dialog-content-shell > [data-part="header"]'));
    target?.focus();
    if (!this.root.contains(document.activeElement)) this.root.focus(); // no target, or disabled
}

/** A held Enter or Space must not press a button that just received focus. */
private readonly onRepeatedActivation = (event: KeyboardEvent): void => {
    if (event.repeat && (event.key === "Enter" || event.key === " ") && event.target instanceof HTMLButtonElement) {
        event.preventDefault();
        event.stopPropagation();
    }
};
```

  The header X is excluded structurally (the header part), never by label.
- [x] Replace `onDispose`:

```ts
protected onDispose(): void {
    const previous = this.previousFocus;
    this.previousFocus = null;
    const index = openDialogs.indexOf(this);
    if (index >= 0) openDialogs.splice(index, 1);
    if (index >= 0 && index < openDialogs.length) {
        // A covered dialog closed: hand its restore target up, leave focus where it is.
        for (const above of openDialogs.slice(index)) {
            if (above.previousFocus && this.root.contains(above.previousFocus)) above.previousFocus = previous;
        }
        return;
    }
    const top = openDialogs[openDialogs.length - 1];
    if (previous && document.contains(previous) && (!top || top.root.contains(previous))) restoreFocus(previous);
    else if (top) top.focusInitial();
}
```

  This covers two dialogs mounted in the same tick (both recorded the editor as "previous").

### 2. Visible focus — `src/renderer/uikit/Dialog/Dialog.css`

- [x] Inside `@layer uikit`:

```css
/* The first focus is programmatic, so :focus-visible does not match after a mouse click. */
.dialog-shell [data-type="button"]:focus {
    outline: 2px solid var(--color-border-active, currentColor);
    outline-offset: 1px;
}
```

  Plain `:focus` avoids depending on `focus({ focusVisible: true })` support.

### 3. Confirmation initial button

- [x] `src/renderer/api/dialogs/ConfirmationDialog.ts`: add `defaultButton?: string` to `ConfirmationDialogProps` (it already
  flows through both spreads, including `ui.confirm`) and the pure rule:

```ts
/** The button that has focus when a confirmation opens; undefined means no button. */
export function initialConfirmationButton(
    buttons: readonly DialogButtonDefinition[], defaultButton?: string,
): string | undefined {
    const has = (id: string) => buttons.some((button) => button.id === id);
    if (defaultButton && has(defaultButton)) return defaultButton;
    if (has(DialogButton.cancel)) return DialogButton.cancel;
    if (has(DialogButton.no)) return DialogButton.no;
    return buttons.length === 1 ? buttons[0].id : undefined;
}
```

  Order: Cancel before No, because in a question with both, No may carry on without something. With two or more unknown
  labels and no `defaultButton`, **no button** is focused (Enter does nothing, Escape cancels, Tab reaches the buttons):
  "the last button" would focus `Delete` for `["Keep", "Delete"]`, against the epic decision that a caller who forgets gets
  the safe behavior.
- [x] `src/renderer/ui/dialogs/ConfirmationDialogView.ts`: give its `DialogView`:

```ts
initialFocus: () => {
    const { buttons = [], defaultButton } = model.state.get();
    const list = buttons as DialogButtonDefinition[];
    const id = initialConfirmationButton(list, defaultButton);
    const index = list.findIndex((button) => button.id === id);
    return (buttonsPanel.children[index] as HTMLElement | undefined) ?? dialogView.root;
},
```

- [x] `defaultButton: DialogButton.save` in `editors/content-host/TextFileActionsModel.ts` and
  `editors/board/BoardEditorModel.ts` (the "Unsaved changes" questions).
- [x] `defaultButton: t("translation.cancel")` in `api/translation/TranslationWorkflow.ts`: its button id is the translated
  label, so the rule cannot find "Cancel" in another language.

#### Every confirmation caller

Focus is Cancel unless stated. "Undo" says whether the affirmative action can be undone.

| Caller (under `src/renderer/`) | Affirmative button: what it does | Undo | Focus |
|---|---|---|---|
| `content-host/TextFileActionsModel` | Save: writes the edited page | nothing lost | **Save** |
| `editors/board/BoardEditorModel` | Save: saves the board page | nothing lost | **Save** |
| `editors/image/ImageEditor` (default Yes/Cancel) | Yes: discards annotations | no | Cancel |
| `api/pages/PageModel` restore failed (default) | Yes: discards unsaved recovery data | no | Cancel |
| `api/boards/board-lifecycle` delete board | Delete: removes the folder | no | Cancel |
| `api/boards/board-lifecycle` board open in pages | Closes those pages and continues | no | Cancel |
| `api/site-extension-catalog-install` / `-updates` | Install / Update third-party code | partly | Cancel |
| `api/site-extension-management` trust | Yes: lets the extension run on sites | partly | Cancel |
| `api/site-extension-management` remove | Delete | no | Cancel |
| `api/tools/toolset-catalog-install` / `-updates` | Install / Update third-party tools | partly | Cancel |
| `api/tools/toolset-catalog-management` (1 or 2 questions) | Delete toolset, `.env` included | no | Cancel |
| `api/translation/TranslationWorkflow` | Downloads a language model | consent | Cancel |
| `content/open-actions/browser` | Opens an external link | no | Cancel |
| `components/tree-provider/item-crud-actions`, `plural-actions` | Delete files/folders | no | Cancel |
| `components/tree-provider/tree-drop-actions` (transfer, move, copy, move-or-copy) | Move / Copy files | not reliably | Cancel |
| `components/tree-provider/tree-drop-actions` overwrite | Overwrite | no | Cancel |
| `editors/board/BoardsSecondaryView` untrust | Remove: revokes trust | partly | Cancel |
| `editors/board/BoardsSecondaryView` delete / remove missing | Delete / Remove | no | Cancel |
| `editors/board-info/BoardInfoEditorModel` | Remove (unregister) | partly | Cancel |
| `editors/board-info/BoardInfoInstallModel` | Deletes an existing folder, then installs | no | Cancel |
| `editors/board-info/BoardSourceModel` switch / discard | Switches code / discards changes | no | Cancel |
| `editors/browser/BrowserBookmarksModel` | Select or create a bookmarks file | yes | Cancel |
| `editors/browser/BrowserTestAdoptionConsent` (Yes/No) | Yes: gives an agent test access | no | **No** (by rule) |
| `editors/clipboard/ClipboardSecondaryView` remove / clear | Removes history | no | Cancel |
| `editors/env-vars/EnvVarsEditor` profile / namespace | Delete | no | Cancel |
| `editors/git-tree/GitChangesView` | Reset: discards working changes | no | Cancel |
| `editors/link-editor/LinkEditor` import limit / delete / move category | Import all / Delete / Move | no | Cancel |
| `editors/log-view/LogViewEditorView` | Clears the log | no | Cancel |
| `editors/mneme-config/MnemeConfigEditorModel.confirm` | Remove / delete actions | no | Cancel |
| `editors/settings/sections/BrowserProfilesSectionModel` delete / clear | Deletes profile / data | no | Cancel |
| `editors/settings/sections/ThemeSection` | Delete theme | no | Cancel |
| `editors/tools-hub/EditorCategoriesView` | Yes: removes a category | no | Cancel |
| `editors/tools-hub/RepositoriesModel` add / remove | Trusts / removes a repository | partly | Cancel |
| `scripting/script-library-actions` | Overwrites a script file | no | Cancel |
| `ui/dialogs/board-dialog-controller` confirm (OK/Cancel) | board's own `confirm()` | unknown | Cancel |
| `ui/dialogs/board-dialog-controller` alert (OK) | dismisses a message | yes | **OK** (only button) |
| `assets/boards/excalidraw` (`persephone.call("ui.confirm")`, Add/Cancel) | adds library items | partly | Cancel |
| scripts and boards via `ui.confirm` | unknown | unknown | by the rule |

#### Dialogs without a text field

| View | `initialFocus` | Change needed |
|---|---|---|
| `NamespaceCollisionDialogView` (Cancel, Register anyway) | Cancel | none (default picks it) |
| `RegisterToolsetDialogView` (Cancel, Register) | Cancel | none |
| `TorInfoDialogView` (Close, Reconnect) | Close | none |
| `TrustBoardDialogView` new (Cancel, Trust Board) | Cancel | none |
| `TrustBoardDialogView` permissions changed (Unregister, Accept) | no button | `initialFocus: change ? () => dialogView.root : undefined` |
| `TreeTransferConflictDialogView` (Overwrite, Keep both, Skip, Cancel) | Cancel | `initialFocus: () => buttons[3].root` (the default is the checkbox) |
| `CatalogPublishDialogView` | Cancel | `initialFocus: () => shell.root.querySelector(`[data-name="${publisher.policy.dataNames.cancel}"]`)` (the default is a Select that opens on focus) |
| `TranslateTextDialogView` (Start, Cancel) | Cancel | `initialFocus: () => cancel.root` (same reason) |

- [x] `components/catalog-publish/CatalogPublishDialogView.render`: before `clearChildren`, record
  `const hadFocus = this.root.contains(document.activeElement)`; after the existing restore block, if `hadFocus` and focus is
  no longer inside `this.root`, call `this.root.focus()` (a re-render disables or replaces the focused button and Escape
  would stop working).

#### Dialogs that set their own focus

| View | Change |
|---|---|
| `Input`, `Password`, `CreateBoard`, `CreateBoardVarsStorage`, `LibrarySetup` | none: keep `autoFocus: false` + `focusAfterPaint` (runs after `settleFocus`, a covering dialog's runs later still) |
| `OpenUrl`, `Commit`, `EditLink` | none: keep `autoFocus: false` + Textarea `autoFocus` |
| `TextDialogView` | Monaco loads late, so today keys go to the page until then. Replace `autoFocus: false` with `initialFocus: () => dialogView.root`; call `this.dialogView.mount()` **before** creating `MonacoEditorHostView`; `onMount: (host) => { if (!this.dialogView.isCovered) host.getEditor().focus(); }` |
| `AddRepositoryDialogView` | none: now focuses the URL input instead of the X |

`previousFocus` stays the element focused at mount, except for the menu case in `settleFocus`.

### 4. Pages do not take focus behind a modal

- [x] `src/renderer/api/dialogs/dialogs-state.ts`:

```ts
/** A modal dialog is open: page and window shortcuts and page autofocus stand down. */
export function isModalOpen(): boolean { return dialogsState.get().length > 0; }

/** The one rule for editor autofocus: not while the sidebar or a modal owns the keyboard. */
export function isPageAutoFocusBlocked(): boolean { return isModalOpen() || isFocusInSidebar(); }
```

  (`isFocusInSidebar` from `../../core/utils/focus-utils`; `api/` may import `core/`.)
- [x] Replace `isFocusInSidebar()` with `isPageAutoFocusBlocked()` in `editors/monaco/MonacoBodyView.onHostMount`,
  `editors/grid/GridBodyView`, `editors/env-vars/EnvVarsBodyView`, `editors/board/BoardWebview.focus` (also covers the
  delayed focus in `board-frame-composition`). Leave `api/pages/PageNavigator` as it is.
- [x] `editors/base/TextChromeView.handlePageFocus`: inside the timer, add `|| isModalOpen()` to the early return.

### 5. One Enter rule — new `src/renderer/uikit/Dialog/dialog-keys.ts`

- [ ]

```ts
const TEXT_INPUT_TYPES = new Set(["text", "password", "search", "url", "email", "tel", "number"]);

/** Enter submits a dialog only from a single-line text input. */
export function isDialogSubmitKey(event: KeyboardEvent): boolean {
    return event.key === "Enter" && !event.repeat && !event.defaultPrevented
        && !event.isComposing && event.keyCode !== 229
        && event.target instanceof HTMLInputElement && TEXT_INPUT_TYPES.has(event.target.type);
}
```

- [x] Use it in `api/dialogs/InputDialog.handleKeyDown`, `CreateBoardDialog.handleKeyDown`,
  `CreateBoardVarsStorageDialog.handleKeyDown`, `LibrarySetupDialog.handleKeyDown` (keep the folder-path condition):
  `if (e.key === "Enter")` becomes `if (isDialogSubmitKey(e))`.
- [x] `ui/dialogs/PasswordDialogView.handleInputKeyDown`: `if (!isDialogSubmitKey(event)) return;` (keep the
  `preventDefault` and its comment).
- [x] `ui/tabs/EditorCategoriesPopoverView.onKeyDown`: `else if (event.key === "Enter")` becomes
  `else if (isDialogSubmitKey(event))`. The filter input still opens the first or active row; a focused row or "Show all" is a
  native button and activates itself.

Other targets: a button clicks itself; a radio item selects itself (`RadioGroupView` handles Enter); a checkbox toggles; a
Select or PathInput list handles Enter and calls `preventDefault`. None of them submits.
Unchanged: Ctrl+Enter in `OpenUrlDialog`, `CommitDialog`, `EditLinkDialog`; `AddRepositoryDialogView` (native form submit,
its Cancel is `type="button"`); `TextDialog` (Monaco owns Enter); `EditorCategoriesView` rename input (not a dialog).

**Enter typed as a dialog appears by itself** (board `confirm()`, agent consent, external link): the safe default answers
No/Cancel, and focus moves only after the next paint. A board `prompt()` or a script `ui.input` can still be answered with
its default value by an Enter typed at that moment; no arming delay is added.

### 6. Titles

- [x] Delete the `this.bind(this.model.state, (state) => state.title, …)` block in `CommitDialogView`,
  `LibrarySetupDialogView`, `InputDialogView`, `CreateBoardDialogView`.

### 7. No shortcuts behind a modal — `src/renderer/api/internal/KeyboardService.ts`

- [x] In `handleKeyDown`: `const modal = isModalOpen();`, `if (!modal) globalKeyDown.send(e);` (its only subscriber is the
  browser page's shortcuts).
- [x] Every app shortcut keeps its `preventDefault()` and does nothing when `modal`: Alt+Left/Right, **F1** (it would open a
  page behind the dialog), Ctrl+Tab / Ctrl+Shift+Tab, Ctrl+W / Ctrl+F4, Ctrl+N / Ctrl+Shift+N, Ctrl+O, theme cycling.
  **F12 stays.** Zoom is handled in main and stays.
- [x] `handleMouseDown`: keep `preventDefault()`, call `pageHistoryControls.go` only when `!isModalOpen()`.

Ctrl+S, F5 and other page keys listen on page roots, which no longer have focus; no change. `PagesView` Escape already
respects `defaultPrevented`.

### 8. One question per page — `src/renderer/api/pages/PageModel.ts`

- [x] Rename the bodies to `runClose()` / `runConfirmRelease(reason)` and add:

```ts
private pendingClose?: Promise<boolean>;
private pendingRelease?: { readonly reason: EditorReleaseReason; readonly answer: Promise<boolean> };

close(): Promise<boolean> {
    this.pendingClose ??= this.runClose().finally(() => { this.pendingClose = undefined; });
    return this.pendingClose;
}

confirmRelease(reason: EditorReleaseReason = "normal"): Promise<boolean> {
    const pending = this.pendingRelease;
    // A pending "normal" question is the stricter one, so a quit may join it; never the reverse.
    if (pending && (pending.reason === reason || pending.reason === "normal")) return pending.answer;
    const answer: Promise<boolean> = this.runConfirmRelease(reason).finally(() => {
        if (this.pendingRelease?.answer === answer) this.pendingRelease = undefined;
    });
    this.pendingRelease = { reason, answer };
    return answer;
}
```

  `close` callers (`PagesLifecycleModel.closePage` / `closePages`, `PagesModel`) and the quit path
  (`RendererEventsService.handleBeforeQuit`, which calls `confirmRelease`) need no change.

### 9. Public typing and docs

- [x] `src/renderer/api/types/ui.d.ts`, `IConfirmOptions` (and `assets/editor-types/ui.d.ts`, the identical copy the Vite
  plugin writes):

```ts
    /**
     * Button that has keyboard focus when the dialog opens. Defaults to "Cancel", then "No", or the only button;
     * with other labels no button has focus. Name a confirming button only when what it does can be undone.
     */
    defaultButton?: string;
```

  `ai-vision/namespaces/ui.ts` and `dialogs/confirmation.ts` need no change.
- [x] `assets/guides/scripting/api/ui.md` (option and focus rule), `assets/guides/screens/dialogs.md` (keyboard: focus, Enter,
  Escape, app shortcuts off), `assets/guides/shortcuts.md` (one sentence under Application), and check
  `assets/guides/agents/scripting/the-app-object.md` (add the option only if it lists options). Run `npm run guides:check`.
- [x] `src/renderer/uikit/CLAUDE.md` Rule 5: initial focus skips the header, `initialFocus`, `isDialogSubmitKey`.

`BOARD_BRIDGE_VERSION`: **no bump**. `window.persephone` does not change; `defaultButton` is an optional argument of an
app method that an older host ignores, keeping its own behavior.

No new or changed English catalog messages.

## Tests

New module `integration-test/tests/shell/dialogs/keyboard.test.mjs`. Keys are sent with **no `target`** through
`ctx.call("window.screen.pressKey", [key], { dialog: true })`; dialog state is read with `window.screen.evaluate` on the DOM.

| Test | User actions and asserts | Fails today because |
|---|---|---|
| Ctrl+W keeps the keyboard in the dialog | open a fixture file, edit, Ctrl+W. Focus is on Save inside `confirmation-dialog`, with a visible outline, still so after 500 ms. Type `X`: content unchanged. Tab several times: focus stays inside. Ctrl+W: no `dialogs[1]`; Ctrl+N: same page count; Ctrl+Tab: same active page. `pages.closePage`: still one dialog. Escape: dialog gone, page modified. Ctrl+W, Enter: page closed, file on disk has the edit | focus stays in Monaco |
| Close from the tab menu of an inactive modified page | right-click tab → Close; after 500 ms focus is inside the dialog | page autofocus |
| A delete question focuses Cancel | Explorer: select a fixture file, press Delete → focus on Cancel; Enter: file exists. Same from the tree context menu (`openTreeContextMenu` / `chooseTreeMenuItem` from `sidebar-helpers.mjs`) | focus stays in the tree |
| Confirm buttons rule | scripts: `["Keep","Delete"]` focuses no button, Enter leaves it open; `["Go","Stop"]` with `defaultButton: "Go"`, Enter answers `Go`; on a focused button a synthetic `keydown` with `repeat: true` returns `defaultPrevented` | no focus, no option |
| Enter on Cancel does not submit; default title | script `app.ui.input("q", { value: "v" })`: title part reads `Input`; type a new value, Tab to Cancel, Enter → script gets `null` | title empty; returns `OK:…` |

- [x] `shell/dialogs/entrypoints.test.mjs`: assert the header title text of the script library and Create board dialogs in
  the DOM.
- [x] `shell/dialogs/dialogs.test.mjs`, "confirmation dialogs…": remove `target` from the Escape key press.

Verified as still valid: agents answer dialogs through `dialogs[i].click` / `cancel`, which do not use focus; the other
targeted key presses in `dialogs.test.mjs` target an element inside the dialog; `shell/shortcuts` presses keys with no dialog
open; `entrypoints` Ctrl+O opens with no dialog open; `menus`, `tabs`, `env-vars` and `sidebar/explorer` either press Escape
on popovers/menus or answer with `dialogs[0].click` / a mouse click.

Run at completion: `npm run test:ui -- --area shell,sidebar/explorer,editors/env-vars --keep-open` (add the areas for
core files, boards catalog publish, translate and browser profiles if their dialogs are touched by failures).

## Implementation results

### Before the fix (unfixed code)

| Test (`shell/dialogs`) | Failure |
|---|---|
| Ctrl+W keeps the keyboard | no focus on Save: focus stayed in the editor's `DIV` |
| Close from the tab menu of an inactive modified page | focus not inside the dialog |
| Delete question focuses Cancel | focus stayed in the tree grid |
| Confirmation buttons rule | focus on `BODY`, not on the dialog |
| Held Enter (Cancel button focused by the test, Enter sent with Electron's autorepeat flag) | the held key pressed the button and closed the dialog |
| Input dialog, Enter on Cancel | title text was empty (checked first, so the Enter step was not reached) |
| Browser page webview | focus stayed on `WEBVIEW` |
| Script library dialog opened from Settings (`entrypoints`) | title text was empty (run with the removed title binding put back) |

### After the fix

`npm run test:ui -- --area shell,sidebar/explorer`: 59 passed. `capabilities/translate`: 4 passed.
`browser/site-extensions` "publish refuses" (`--with git`): passed. `typecheck`, `lint`, `guides:check` pass.

### Verified while implementing

- **Menu, sync** (Explorer tree menu → Delete; the question opens inside `onClick`): focus is inside the dialog and returns
  to a live element on close (covered by the delete test).
- **Menu, async** (a dialog shown after the menu closed): by code trace only, the dialog mounts with the menu's restored
  element already active, the same path as a dialog with no menu.
- **Tab menu** (`Close`): focus is inside the dialog, but after Cancel it is on the body. The tab menu does this with no
  dialog at all (open it, press Escape: focus on the body), so it is menu focus loss (UI-B9), not changed here.
- **Webview:** a dialog that appears by itself takes the keyboard from a Browser page's webview with `element.focus()`;
  Escape pressed with no target closes it. No `blur()` is needed. Covered by a test.
- **Held Enter:** ignored; a fresh Enter presses the focused button.
- **Select lists:** the two dialogs with a Select (catalog publish, translate) focus Cancel and no list is visible; asserted
  in `browser/site-extensions/catalog-publish-collision` and `capabilities/translate`. The other dialog views have no
  Select, Autocomplete or PathInput as a first field.

### Differences from the plan

- The Create board dialog's callers always pass a title, so only the script library, input and (by the same code) commit
  dialogs showed an empty title; `entrypoints` asserts the script library one.
- The input dialog answers Enter on Cancel with `{ button: "Cancel", value }`, not `null`; the test expects that.
- `TextDialogView.onMount` now syncs its buttons before mounting the dialog, then creates the editor.
- An agent call `pages.closePage` made while the same page's question is already open now waits for that answer instead of
  opening a second dialog.

## User-visible changes

- Dialogs take keyboard focus and show which button has it; Escape, Tab and Enter work without clicking.
- Confirmations focus Cancel/No; "Unsaved changes" focuses Save.
- Enter submits only from a text field; Enter on Cancel or Browse does what the button says.
- App shortcuts and mouse back/forward do nothing while a dialog is open (F12 and zoom still work).
- Commit, script library, input and Create board dialogs show their titles.
- New `ui.confirm` option `defaultButton`.

## Concerns (decided)

- Arbitrary button labels get no focused button (see step 3).
- After Cancel on a question that first switched pages, focus may stay on no editor: the page autofocus was skipped while
  the dialog was open. Accepted; one click restores it.
- A webview that holds keyboard focus when a dialog appears by itself loses it to `element.focus()` (verified by test).

## Acceptance criteria

- [x] UI tests above fail before the fix for the listed reason and pass after it.
- [x] No dialog opens with focus behind it or on the header X; no destructive or trust button is focused by default.
- [x] `npm run typecheck`, `npm run lint` and `npm run guides:check` pass.

## Files changed

| File | Change |
|---|---|
| `src/renderer/uikit/Dialog/DialogView.ts`, `Dialog.css` | focus, stack, held keys, ring |
| `src/renderer/uikit/Dialog/dialog-keys.ts` (new) | `isDialogSubmitKey` |
| `src/renderer/api/dialogs/ConfirmationDialog.ts`, `dialogs-state.ts`, `InputDialog.ts`, `CreateBoardDialog.ts`, `CreateBoardVarsStorageDialog.ts`, `LibrarySetupDialog.ts` | rule, predicates, Enter |
| `src/renderer/ui/dialogs/{Confirmation,Input,Commit,LibrarySetup,CreateBoard,Password,Text,TrustBoard,TreeTransferConflict}DialogView.ts` | initial focus, titles, Enter |
| `src/renderer/components/catalog-publish/CatalogPublishDialogView.ts`, `editors/monaco/contributions/translate/TranslateTextDialogView.ts` | initial focus |
| `src/renderer/api/internal/KeyboardService.ts`, `api/pages/PageModel.ts`, `api/translation/TranslationWorkflow.ts` | shortcuts, one question, default button |
| `src/renderer/editors/{content-host/TextFileActionsModel,board/BoardEditorModel}.ts` | `defaultButton` |
| `src/renderer/editors/{monaco/MonacoBodyView,grid/GridBodyView,env-vars/EnvVarsBodyView,board/BoardWebview,base/TextChromeView}.ts` | no autofocus behind a modal |
| `src/renderer/ui/tabs/EditorCategoriesPopoverView.ts` | Enter rule |
| `src/renderer/api/types/ui.d.ts`, `assets/editor-types/ui.d.ts`, `assets/guides/…`, `uikit/CLAUDE.md` | typing and docs |
| `integration-test/tests/shell/dialogs/{keyboard (new),dialogs,entrypoints}.test.mjs`, `capabilities/translate`, `browser/site-extensions/catalog-publish-collision` | tests |

**No change needed:** `DialogContentView.ts`, `showPopupMenu.ts`, `board-dialog-controller.ts`, the `OpenUrl`, `EditLink`,
`AddRepository`, `NamespaceCollision`, `RegisterToolset`, `TorInfo` views, `RendererEventsService.ts`, main process.
