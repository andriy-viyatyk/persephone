# US-2623: Dialogs stay usable: size, focus, failure, Cancel

Epic: [EPIC-283](../../epics/EPIC-283.md). Findings: UI2-B1, B7, B13, B18 of
[10-uikit-shell.md](../../reviews/code-review-2026-12-24/10-uikit-shell.md).

## Goal

A centered dialog always shows its title and buttons, whatever the window size. Tab never leaves a dialog. A dialog whose view
fails does not block the others. Cancel works while a rename or a new file is running.

## Background (verified in the current code)

### Size (B1)

- `.dialog-shell[data-position="center"]` (`src/renderer/uikit/Dialog/Dialog.css`) is a flex row that centers one child. The
  child `.dialog-content-shell` is a flex column with `overflow: hidden` and no `max-height`. `#root` clips what sticks out.
- `DialogContentView.onMount` puts its children into `[data-part="body"]`, which is `display: contents`. The body panel and the
  frame footer are therefore direct flex items of the content shell.
- `DialogFrameView`'s constructor appends `props.body` and then the footer panel into one fragment.
- `DialogContentView.writeSizing` writes `width`, `height`, `minWidth`, `maxWidth`, `minHeight`, `maxHeight` as inline styles.
  An inline `min-width` wins over any stylesheet rule, so a dialog with `minWidth: 500` is cut in a window narrower than that.
- Popovers (`PopoverView`, `getOverlayLayer`) and tooltips are appended to `#persephone-overlay-layer`, outside the dialog.
  A scrolling dialog body cannot clip them, and floating-ui `autoUpdate` follows ancestor scroll.
- The main window has no minimum size (`src/main/windows/open-window.ts`); a browser-session window has 480 x 320.

### Tab (B7)

`DialogView.onKeyDown` (`uikit/Dialog/DialogView.ts`) is a listener on the dialog root. The Shift+Tab case tests
`active === first || !this.root.contains(active)`; `root.contains(root)` is true, so with the root focused the browser moves
to the element before the dialog. When the focused element is removed or hidden, focus falls to `<body>` and the root listener
receives no key at all: Escape and Tab are dead or leave the dialog.

### Failed view (B13)

- `showDialog` / `showPopper` (`api/dialogs/dialogs-state.ts`) append to `dialogsState` / `popperState`; `settleOnClose`
  installs `model.onClose`, which removes the entry, disposes the model and resolves the promise.
- `ModelViewSlotHost.reconcile` (`ui/dialogs/ModelViewSlotHost.ts`) has no `try`. A throw leaves the entry in the state; every
  later `reconcile` throws at the same entry before it reaches newer ones. `TOneState` rethrows asynchronously, so nobody is
  told. `isModalOpen()` stays true.
- `VanillaView.mount` disposes itself on a failure and rethrows, but does not remove the root. `createSlot` has already
  appended it, and `DialogView`'s constructor already gave it the class `dialog-shell`: a transparent layer over the window.

**Reachable today through normal script calls.** `app.ui.*` spreads the script's options into the model state:

| Script | Fails in | Why |
|---|---|---|
| `app.ui.confirm("x", { buttons: [null] })` | constructor | `normalizeDialogButton(null)` returns `null`; `frameButtons` reads `button.id` |
| `app.ui.input("x", { options: "abc" })` | constructor | `state.options.map` is not a function |
| `app.ui.confirm("x", { title: Symbol("t") })` | `mount()` | `DialogContentView.syncStructure` assigns a Symbol to `textContent` |
| `app.ui.textDialog({ text: 5 })` | `mount()`, after `DialogView` captured focus | expected from Monaco's `createModel`; not verified, confirm in step 1 |

A missing registration is not reachable by input (all view ids register at startup or in their model module). A popper view
failure is not reachable by a script argument either; both use the same host and the same fix.

### Cancel while running (B18)

`InputDialogModel.press` (`api/dialogs/InputDialog.ts`) starts with `if (this.running) return false;`. `InputDialogView`
already disables only the submit button. Escape and X call `model.close(undefined)` and work. The only `submit` users are
`createNewFile`, `createNewFolder` and `renameItem` (`components/tree-provider/item-crud-actions.ts`), and each already handles
a dialog that closed during `run`: it checks `isOpen()` before the write, refreshes the tree itself when the write finished
after the close, and `press` shows a late error as a warning toast.

### All dialogs

"Auto" = the content shell is as high as header + body + footer, with no limit.

| Dialog (view) | Body height today | Own scroll area | With this task |
|---|---|---|---|
| Confirmation | auto (message is `preWrap`, any length) | none | body scrolls, footer fixed |
| Input | auto | none | same; new error scrolled into view |
| Password | auto | none | same; new error scrolled into view |
| Open URL | auto, `minWidth` 500 | textarea, max 300 px | same; min width clamped to window |
| Commit | auto, width 520 | textarea, 120-300 px | same; textarea and body scroll nest only when the body does not fit |
| Create Board | auto, width 520 | none | body scrolls |
| Create Vars Storage | auto, width 520 | none | body scrolls |
| Library Setup | auto, 400-600 wide | none | body scrolls |
| Tree Transfer Conflict | auto | none | body scrolls |
| Namespace Collision | auto, 420-640 | none | body scrolls |
| Register Toolset | auto, one line or more per tool | none | body scrolls |
| Tor / Proxy Info | auto, 460-620 | none | body scrolls |
| Trust Board / Permissions Changed | auto, 420-640 | none (`board-permission-list.ts` sets no overflow) | body scrolls |
| Edit Link | auto, 500-700 (preview and image tiles) | none | body scrolls; popovers are in the overlay layer |
| Translate Text | auto, `minWidth` 420; Start/Cancel are in the body | none | body scrolls, the button row is sticky |
| Add Repository | auto, width 550; Add/Cancel are inside the `<form>` | none | body scrolls, the button row is sticky |
| Text dialog | fixed `width`/`height` (600 x 400, or the script's) | Monaco | height clamped; the body panel (`flex`, `overflow: hidden`) keeps filling; no scrollbar |
| Catalog / Board Publish (`CatalogPublishDialogView`, no frame) | `maxHeight: "80vh"`; the body and its buttons are **clipped** beyond that | none | body scrolls, the button row is sticky, scroll position kept over re-renders |
| Columns options, CSV options, Downloads, popup menu | poppers (`PopoverView` / `MenuView`), not dialogs | own | CSS unchanged; only the B13 fix in the host applies |

No dialog uses `position="right"` or is resizable. The new height limit applies to `data-position="center"` only.
`log-view` "dialogs" are log entries, not modal dialogs.

### Smallest window

The smallest supported window is **400 x 200 CSS px**: title, footer buttons and a strip of body are visible. Below about
header + footer + 16 px (roughly 100 px high) the footer is clipped; no minimum window size is added. A fixed `height` is
clamped by `max-height`; a fixed `width` already shrinks (flex item with `overflow: hidden`); `minWidth` is clamped by the
change in step 2; no dialog passes `minHeight`. App zoom only changes the number of CSS px in the window, and every new rule is
relative (`100%`), so nothing extra is needed.

## Implementation plan

### 1. Reproduce (before any fix)

- [x] Write `integration-test/tests/shell/dialogs/usable.test.mjs` (step 8) and run the B13 tests on the unfixed code. Record the
      failure here. If `textDialog({ text: 5 })` does not throw, drop that script; the Symbol title covers `mount()`.

### 2. Scroll region and limits (`src/renderer/uikit/Dialog/`)

- [x] `DialogContentView.ts`: export the one owner of the scroll region:

```ts
/** The part of a dialog that scrolls when the dialog is taller than the window. */
export function createDialogScrollBody(nodes: Node[]): HTMLDivElement {
    const body = document.createElement("div");
    body.dataset.part = "scroll-body";
    body.append(...nodes);
    return body;
}
```

- [x] `DialogContentView.writeSizing`: clamp the minimum width to the window:

```ts
else this.root.style.setProperty(cssProperty,
    prop === "minWidth" ? `min(${cssLength(value)}, calc(100% - 2px))` : cssLength(value));
```

- [x] `DialogFrameView` constructor:

```ts
// before
fragment.append(...(Array.isArray(props.body) ? props.body : [props.body]));
// after
fragment.append(createDialogScrollBody(Array.isArray(props.body) ? props.body : [props.body]));
```

DOM after (the footer stays a sibling, outside the scroll region):

```
.dialog-shell > span[data-part=children-slot] > .dialog-content-shell
    [data-part=header]
    [data-part=body]            (display: contents)
        [data-part=scroll-body] > body panel(s)
        footer panel
```

- [x] `Dialog.css`, inside `@layer uikit`:

```css
.dialog-shell[data-position="center"] .dialog-content-shell {
    max-height: calc(100% - 16px);   /* add to the existing rule */
}

.dialog-content-shell [data-part="scroll-body"] {
    display: flex;
    flex-direction: column;
    flex: 1 1 auto;
    min-height: 0;
    /* x stays clipped as before: a long path must not add a horizontal scrollbar. */
    overflow-x: hidden;
    overflow-y: auto;
}

/* A button row that belongs to the body stays in view. In a dialog that fits it is an ordinary row. */
.dialog-content-shell [data-part="dialog-actions"] {
    position: sticky;
    bottom: 3px;                     /* room for the focus outline */
    background-color: var(--color-bg-default, transparent);
    box-shadow: 0 3px 0 var(--color-bg-default, transparent);
}

.dialog-content-shell [data-part="scroll-body"]:has([data-part="dialog-actions"]) {
    scroll-padding-bottom: 48px;     /* a focused field is not left under the row */
}
```

Why a fitting dialog looks the same: `max-height` does not apply to it, the scroll region has its content's height (no
scrollbar), the body panels stay column flex items with the default stretch, and every body panel keeps at least 4 px of
padding around its first and last field, enough for the 2 px + 1 px outline. The sticky row is more than 3 px from the edge in
all three dialogs (padding 12 px or more), so it does not move.

### 3. Dialogs with buttons in the body

- [x] `editors/monaco/contributions/translate/TranslateTextDialogView.ts`: `buttons.dataset.part = "dialog-actions";`.
      In `TranslateTextDialogView.css` change `min-width: 420px` to `min-width: min(420px, 100vw - 32px)`.
- [x] `editors/tools-hub/AddRepositoryDialogView.ts`: `buttons.dataset.part = "dialog-actions";`.
- [x] `components/catalog-publish/CatalogPublishDialogView.ts`:
  - `controls.dataset.part = "dialog-actions";`
  - `children: createDialogScrollBody([body])` (keep `maxHeight: "80vh"`).
  - `render()` rebuilds the content view, which would jump to the top. Read
    `this.content?.root.querySelector('[data-part="scroll-body"]')?.scrollTop` before `clearChildren()` and assign it to the new
    scroll region **after** the focus restore.
  - When `state.error` or `state.outcome` differs from the last rendered one, call `scrollIntoView({ block: "nearest" })` on the
    error or outcome element (after restoring `scrollTop`). Keep the last values in two private fields.
- [x] `ui/dialogs/InputDialogView.ts` and `PasswordDialogView.ts`, `syncError`: `scrollIntoView({ block: "nearest" })` when the
      error element is created.

### 4. Tab and keys that fell to `<body>` (`DialogView.ts`)

Implement after US-2621, which also edits this file; re-read it first.

- [x] Backward case: `if (active === first || active === this.root || !this.root.contains(active))`.
- [x] In `onMount`, next to the root listeners:

```ts
// A focused element that is removed or hidden leaves the keyboard on <body>, outside the root's listener.
this.listen(document, "keydown", this.onStrayKeyDown);

private readonly onStrayKeyDown = (event: KeyboardEvent): void => {
    if (event.target !== document.body || event.defaultPrevented || this.isCovered) return;
    this.onKeyDown(event);
};
```

All paths of the trap after the change:

| Focus | Tab | Shift+Tab |
|---|---|---|
| dialog root | browser: first tabbable inside | last |
| first element | browser | last |
| last element | first | browser |
| inside, not in the list (scroll region) | browser | browser |
| `<body>` (element removed, hidden or blurred), dialog on top | first | last |
| nothing focusable (not possible today: the header X) | root | root |

How this fits [US-2621](../US-2621-open-surfaces-one-owner/README.md), which lands first:

- `isCovered` there means "a dialog, or a surface that holds the keyboard, is above". The stray handler keeps that test, so only
  the top dialog reacts, and Tab stays trapped under a popover that never had the focus.
- Escape is not decided here. US-2621 adds `if (event.key === "Escape" && this.focusHandle?.isUnderClosable) return;` as the
  first line of `onKeyDown` and passes `canClose` to `captureFocus`. The stray handler calls `onKeyDown`, so a closable popover
  above the dialog gets Escape first, also when the focus is on `<body>`.
- Held key: `focus-restore.ts` (US-2621, `spentKey`) swallows the repeats of a key that closed a surface at window capture,
  before they reach `document`, so the handler has no `event.repeat` test of its own.

### 5. A failed view (`ui/dialogs/ModelViewSlotHost.ts`)

- [x] Add `private readonly failed = new Set<K>();`.
- [x] `createSlot`: after `this.root.append(root)`, wrap `mount()`: on a throw call `nativeView.dispose()` in its own `try`,
      `root.remove()`, rethrow.
- [x] `reconcile`: drop keys from `failed` that are no longer in `dataItems`; skip a key in `failed`; put the
      lookup/create/update of one item in `try { … } catch (error) { this.fail(key, data, error); }`.
- [x] `fail`:

```ts
private fail(key: K, data: D, error: unknown): void {
    const slot = this.slots.get(key);          // update() failed on a shown view
    if (slot) {
        this.slots.delete(key);
        this.disposeSlots([slot]);
    }
    this.failed.add(key);
    // No console.error here: addAlert logs an "error" message once, and not for a hidden one.
    void alertsBarModel.addAlert(
        t("dialogs.failedToShow", { error: errMessage(error) }), "error", false, data.hiddenFromAgents);
    // Later, not now: closing writes the state this reconcile is reading, and the caller of showDialog
    // may still set up its model. `onClose`, not `close()`: `canClose` must not keep a dialog with no view.
    queueMicrotask(() => data.model.onClose?.(undefined));
}
```

- [x] `disposeSlots`: a throwing `dispose()` no longer aborts the pass. Catch per slot, `setTimeout(() => { throw error; }, 0)`
      (as `TOneState` does) only when the slot's dialog is not `hiddenFromAgents` (keep that flag on the slot), remove the root,
      continue. No toast: that dialog was closing anyway.
- [x] `reorder`: count only items that have a slot, or a skipped item shifts the positions and moves (and so blurs) a later
      dialog:

```ts
let position = 0;
for (const data of dataItems) {
    const slot = this.slots.get(this.keyFor(data));
    if (!slot) continue;
    const current = this.root.children[position++];
    if (current !== slot.root) this.root.insertBefore(slot.root, current ?? null);
}
```

- [x] `src/shared/i18n/en/dialogs.ts`: `failedToShow: { message: "A dialog could not be shown: {error}" }`.
      Every pack in `assets/languages/` gets it at completion.

What the caller and the user get: the promise resolves `undefined` once, the model is disposed, `isModalOpen()` follows the
state, and one toast reports it. `AlertsBarModel.addAlert` also writes the message to the console, once, and for a
`hiddenFromAgents` dialog neither logs it nor shows its text to agents (the error can hold the dialog's content). A failure before `DialogView` mounted never moved the focus;
one after it releases the focus handle while the root is still in the document, so focus returns where it was.

`undefined` is the same answer as Escape for every caller: `ui.confirm/input/password/textDialog` return `null` to scripts; the
board prompt answers "not accepted"; Namespace, Register Toolset, Create Vars Storage and Trust Board require `=== true` (fail
closed); "Permissions changed" takes the board off its page, as closing it does; Tree Transfer Conflict throws "cancelled";
Commit, Edit Link, Open URL, Library Setup, Create Board, Publish do nothing; poppers just go.

### 6. Cancel while running (`api/dialogs/InputDialog.ts`)

```ts
// before
if (this.running) return false;
// after: only the submit button waits for the running work. Any other button cancels, as Escape does.
if (this.running) return buttonId === this.state.get().submit?.button ? false : this.close(undefined);
```

- Cancel, Escape and X: the dialog closes with `undefined` at once. The running operation is not aborted. If it has not written
  yet, `isOpen()` is false and it stops; if it has, it finishes and refreshes the tree. A later error is a warning toast.
- Enter in the input while running presses the default button, which is the submit button: ignored.
- The agent adapter (`scripting/ai-vision/dialogs/input.ts`) calls `press`, so it follows without a change.

### 7. Documents

- [x] `doc/standards/component-guide.md`, "Register the view": replace "opening the dialog throws "No native dialog view
      registered", and its promise never settles." with "opening the dialog shows a "could not be shown" toast and its promise
      resolves `undefined`, as after Escape. The same when the view throws." Add to the "View" point: the frame scrolls `body`
      when the window is small; a button row inside `body` gets `data-part="dialog-actions"`.

### 8. Tests

New file `integration-test/tests/shell/dialogs/usable.test.mjs`, with the helpers of `keyboard.test.mjs` (`dom`, `press`,
`focusState`) and `shell-helpers.mjs`. Real keys through `window.screen.pressKey` without a target, real mouse through
`window.screen.click`. No clipboard, no native dialog. A test that resizes saves `outerWidth`/`outerHeight`, calls
`ctx.app.window.moveToDisplay("primary", { maximize: false, fullscreen: false })` and `window.resizeTo` (as
`core/startup/startup.test.mjs` does), and restores the size in `finally`. Geometry is checked with `getBoundingClientRect`
and `elementFromPoint`, because a click alone may succeed by scrolling `#root`.

| Test | Steps and expectation | On today's code |
|---|---|---|
| A long confirmation keeps its title and buttons in the window | `ui.confirm` with 200 lines; header and both buttons are inside the viewport and hit-testable; `scroll-body` has `scrollHeight > clientHeight`; click Cancel | header top is negative, buttons below the window |
| A tall text dialog keeps its buttons in the window | `ui.textDialog({ height: 2000 })`; header and OK inside the viewport | both outside |
| A dialog wider than a narrow window stays inside it | window 420 x 300, `Control+O`; header X and Open inside the viewport | cut on both sides (`minWidth` 500) |
| A dialog that fits has no scrollbar | a short confirm and an input dialog; `scrollHeight === clientHeight`, `scrollWidth === clientWidth` | fails only for lack of `scroll-body`; a guard for the change |
| Shift+Tab from the dialog itself stays in the dialog | `ui.confirm` with `["Keep","Delete"]` (no button focused); `Shift+Tab`; focus is on Delete | focus leaves the dialog |
| A dialog keeps its keys after the focus falls to the body | `document.activeElement.blur()`; `Tab` focuses inside; blur again; `Escape` closes, the script gets `null` | Escape does nothing |
| A dialog view that fails in its constructor does not block the next dialog | script: `confirm` with `buttons: [null]`, then a second titled confirm; the second appears alone, answers, content is `null,…`; one toast in `ui.alerts`; no leftover `.dialog-shell` | the second dialog never appears |
| A dialog view that fails while mounting leaves no layer over the window | the same with `title: Symbol("t")` and `textDialog({ text: 5 })`; also `elementFromPoint` on the tab strip is not a dialog | transparent shell stays, second dialog never appears |
| After a failed dialog the caret is still in the editor and shortcuts work (covers focus and `isModalOpen()`) | an armed script (as the webview test in `keyboard.test.mjs`) waits until the focus is in a text page's editor, then calls `textDialog({ text: 5 })` (else `title: Symbol("t")`); after the toast: `document.activeElement` is inside that editor, a typed character reaches the content, `Control+N` adds a page | focus is not in the editor or the key is lost, and `Control+N` adds nothing (`isModalOpen()` stays true) |
| Cancel closes an input dialog while its work runs | `app.ui.input` with `submit: { button: "Rename", run: () => new Promise((r) => { window.__finish = r; }) }`; click Rename; wait until it is disabled; press Enter (nothing happens); click Cancel; dialog gone, content `<cancelled>`; call `__finish()` in `finally` | Cancel does nothing |

The slow work is a stand-in passed through the normal `ui.input` call: a real rename cannot be made slow reliably (a local
rename returns at once or fails at once, and the suite has no slow file share).

No existing test expectation changes. Run only the new tests:
`npm run test:ui -- --area shell/dialogs/usable`; this module is all new. After step 3 run one existing publish test that
clicks inside the publish dialog only if `--with git` is available, else smoke it by hand.

### 9. Check

- [x] `npm run typecheck`, `npm run lint`.
- [ ] Smoke: Trust Board, Edit Link (open the Category and Target dropdowns, clear the image with the keyboard, then Escape),
      Commit, a text dialog, board Publish with many files (tick a file far down: the list does not jump), in a normal and a
      small window, one dark and one light theme.

## Test results

New module file `integration-test/tests/shell/dialogs/usable.test.mjs` (module `shell/dialogs`; run with
`--area shell/dialogs --test "US-2623:"`). "Before" is the unfixed code. The three tests marked * were run alone there,
because a failed dialog of an earlier test leaves its layer over the window.

| Test (names start with "US-2623: ") | Before | After |
|---|---|---|
| A long confirmation keeps its title and buttons in the window | failed: header outside | passed |
| A tall text dialog keeps its buttons in the window | failed: header outside | passed |
| A dialog wider than a narrow window stays inside it * | failed: close button cut | passed |
| A dialog that fits has no scrollbar | failed: no scroll region (guard) | passed |
| Shift+Tab from the dialog itself stays in the dialog | failed: focus left the dialog | passed |
| A dialog keeps its keys after the focus falls to the body | failed: Escape did nothing | passed |
| A dialog view that fails in its constructor does not block the next dialog | failed: second dialog never appeared | passed |
| A dialog view that fails while mounting leaves no layer over the window | failed: second dialog never appeared | passed (`textDialog({ text: 5 })` does throw) |
| After a failed dialog the caret is still in the editor and shortcuts work * | failed: no toast | passed |
| Cancel closes an input dialog while its work runs * | failed: Cancel did nothing | passed |

The narrow-window test checks X and Cancel: Open is disabled while the field is empty, so a hit test does not find it.

Existing tests run after the change, one each: "Board Info publish and release preserve catalog behavior"
(`boards/catalog`, `--with git`) and "Monaco Translate creates a translated text page" (`capabilities/translate`): passed.
`npm run typecheck` and `npm run lint`: exit 0.

A fitting dialog is unchanged: confirmation, input, password, text dialog (Monaco), Open URL (textarea), Edit Link and
Trust Board were measured before and after in the same window (1170 x 912) in `persephone` and `persephone-light`:
every element has the same position and size, and the 14 screenshots are pixel-identical.

Small window (temporary test, removed): Trust Board, Add Repository, Publish with 45 files (ticking a file keeps the
scroll position; a submit error is scrolled into view above the buttons), text dialog (Monaco follows the resize both
ways), Edit Link (Target list opens, every Tab stop is visible, Escape closes) and Translate keep title and buttons
reachable. Not checked (so the smoke step and the first criterion stay open): a window of exactly 400 x 200 (smallest used:
420 x 240), the Commit dialog and the other unnamed dialogs in a small window, clearing the Edit Link image with the
keyboard, and a failing dialog raised by a private page (by code
only: the toast is added with `hiddenFromAgents`, which logs nothing, and a dispose error is not rethrown).

## Concerns / Open questions

All resolved.

- **The design's "the body scrolls" is not enough for three dialogs** (Translate, Add Repository, Publish): their buttons are
  in the body. Moving them into the frame footer would break Add Repository's form submit and change their spacing, so their
  button row is sticky.
- **"Its model closes with `undefined`"** must go through `onClose`, not `close()`, or `canClose` (Commit) could keep it.
- A scroll region without focusable children (Register Toolset with many tools) becomes a Tab stop in Chromium, so the keyboard
  can scroll it. It is kept.
- For US-2624: `CatalogPublishDialogView` restores focus by `data-name`, and all file checkboxes share one, so once a checkbox
  can hold the focus, a toggle moves it to the first one. US-2624 should restore by name and index.
- For US-2621: step 4 depends on its `isCovered`, its Escape line and its held-key rule.

## Acceptance criteria

- [ ] In a 400 x 200 or larger window every dialog shows its title, close button and buttons.
- [x] A dialog that fits has the same size as before, no scrollbar and no cut focus ring.
- [x] Tab and Shift+Tab never leave a dialog; Escape works after the focused element disappeared.
- [x] A view that throws in its constructor, `mount()` or `update()` is removed, its promise resolves `undefined`, a toast
      reports it, and other dialogs work.
- [x] Cancel closes a running rename / new file / new folder dialog; a second submit is still ignored.
- [x] The new tests pass; typecheck and lint pass.

## Files changed

| File | Change |
|---|---|
| `src/renderer/uikit/Dialog/Dialog.css` | height limit, scroll region, sticky action row |
| `src/renderer/uikit/Dialog/DialogContentView.ts` | `createDialogScrollBody`, clamped `minWidth` |
| `src/renderer/uikit/Dialog/DialogFrameView.ts` | wraps `body` in the scroll region |
| `src/renderer/uikit/Dialog/DialogView.ts` | Shift+Tab from the root, keys from `<body>` |
| `src/renderer/ui/dialogs/ModelViewSlotHost.ts` | failed views, dispose errors, reorder |
| `src/renderer/api/dialogs/InputDialog.ts` | Cancel while running |
| `src/renderer/ui/dialogs/InputDialogView.ts`, `PasswordDialogView.ts` | error scrolled into view |
| `src/renderer/components/catalog-publish/CatalogPublishDialogView.ts` | scroll region, action row, scroll position |
| `src/renderer/editors/monaco/contributions/translate/TranslateTextDialogView.ts`, `.css` | action row, narrow window |
| `src/renderer/editors/tools-hub/AddRepositoryDialogView.ts` | action row |
| `src/shared/i18n/en/dialogs.ts`, `assets/languages/*.lang.json` (packs at completion) | `failedToShow` |
| `doc/standards/component-guide.md` | registration failure, scroll region |
| `integration-test/tests/shell/dialogs/usable.test.mjs` | new |

No change needed: `dialogs-state.ts`, `dialog-types.ts`, `core/state/model.ts`, `focus-restore.ts` (US-2621's),
`item-crud-actions.ts`, `api/ui.ts`, the agent adapters in `scripting/ai-vision/dialogs/`, `DialogsView.ts`, `PoppersView.ts`,
the other dialog views, the popper views, user guides.

## Risks

- A text dialog relies on the body panel shrinking inside the scroll region (`overflow: hidden` gives it `min-height: 0`); check
  that Monaco fills the fixed height and follows a window resize.
- US-2624 adds focus outlines: the 4 px padding under the last field of some bodies leaves 1 px spare.
- US-2621 edits `DialogView` first; the stray-key handler must agree with its Escape owner rule.
