# US-2593: The toolbar's values live in `BoardFrameChrome`

Epic: [EPIC-279](../../epics/EPIC-279.md). Findings: BED-3, BED-B2 and one small item of
[14-board-editor.md](../../reviews/code-review-2026-12-24/14-board-editor.md).

## Goal

What the user typed or chose in a board's host toolbar survives an update of another control. The model item is the only copy of a control's value;
the view record only renders it.

## Background

Verified against the current code; BED-B2 and BED-3 still hold.

| Symbol | File | Role today |
|---|---|---|
| `BoardFrameChrome.setToolbar` / `updateToolbar` | `src/renderer/editors/board/model/BoardFrameChrome.ts` | Holds the items; merges patches into them |
| `mergePatch`, `normalizeToolbarControl` | `src/renderer/editors/board/chrome/board-chrome-protocol.ts` | Patch rules |
| `ToolbarControlRecord`, `BoardToolbarControls.renderCatalog` | `src/renderer/editors/board/BoardToolbarControls.ts` | One view per control |
| `ChromeBridge.toolbarSet` / `toolbarUpdate` / `sendToolbarControl` | `src/renderer/editors/board/frame/chrome-bridge.ts` | Board messages in and out |

**Cause.** `ToolbarControlRecord` writes a user change only into its own `this.descriptor`, in five places: `breadcrumbChanged`, `toggleChanged`,
`selectChanged`, `segmentedChanged`, `inputChanged` (and `clearInput`). The model keeps the value of the last `set()`. Any `update()` publishes the
model items, and `renderCatalog` gives every record its old item again. `updateDescriptor` then also sees a "changed" input value and cancels the
waiting 500 ms message.

**Controls that hold a user value:** `input` (string), `toggle` (boolean), `select`, `segmented`, `breadcrumb` (string). `button` and `menu` hold
none (a menu pick is an event; `value` is a forbidden patch field for both).

**What `mergePatch` does** (unchanged by this task): it spreads the current item and overwrites only the fields the patch has. So a patch without
`value` keeps the item's value, a patch with `value` replaces it, and a patch with new `options` keeps it. A value that no option has stays in the
item; the select shows its placeholder and the segmented control shows no selected segment; no event is sent; later options that contain the value
show it again. A patch with a wrong value type fails `normalizeToolbarControl` and is ignored as a whole, with a warning in the board log.

**A second problem that the fix would expose.** Once a keystroke changes the model, `renderCatalog` runs on each keystroke. Today it updates every
record and calls `host.append(record.root)` for all of them, which removes and inserts the focused input again. That must not happen.

**Agent-facing state.** No facade member returns a toolbar value. `getLiveToolbarElementDeclarations` returns names and places only. An agent reads
values from the host DOM, which already shows the model value. No facade or `ai-vision` change.

## Implementation plan

### 1. `chrome/board-chrome-protocol.ts`: the two placement predicates

Add after `safeId`/`isRecord` and remove the local copies in `BoardFrameChrome.ts` and `BoardToolbarControls.ts`:

```ts
/** A menu whose items go into Persephone's … menu; it has no element in the toolbar. */
export function inBoardMenu(descriptor: BoardToolbarControlDescriptor): boolean {
    return descriptor.type === "menu" && descriptor.placement === "board-menu";
}

/** A `placement: "start"` button or menu sits at the left of the toolbar, before the text slot. */
export function atStart(descriptor: BoardToolbarControlDescriptor): boolean {
    return (descriptor.type === "button" || descriptor.type === "menu") && descriptor.placement === "start";
}
```

### 2. `model/BoardFrameChrome.ts`: own the value

This class owns two rules: what a control's value is, and when the board has declared one.

a. New type, used by `BoardChromeState.toolbar`:

```ts
export interface BoardToolbarCatalog extends BoardChromeCatalog<BoardToolbarControlDescriptor> {
    /** Per control id: a stamp that changes each time the BOARD names the value (`set()`, or a patch with `value`). */
    readonly declared: ReadonlyMap<string, number>;
}
```

`declared` is a `Map`, not an object: `constructor` is a legal control id. Add `private declaration = 0;`.

b. `setToolbar`: every control of a `set()` gets a new stamp.

```ts
const state = this.claim(owner);
const declared = new Map(controls.map((control) => [control.id, ++this.declaration] as const));
this.publish({ ...state, toolbar: { items: [...controls], warning, declared } });
```

c. `updateToolbar`: copy `state.toolbar.declared` and stamp only an accepted patch that names the value:

```ts
const declared = new Map(state.toolbar?.declared);
...
const next = mergePatch(items[index], patch, warning);
if (!next) continue;
items[index] = next;
if (patch.value !== undefined) declared.set(patch.id, ++this.declaration);
...
this.publish({ ...state, toolbar: { items, warning, declared } });
```

d. New method. It returns `false` when the write is not accepted; the caller then sends nothing to the board.

```ts
/** A user change. The item is the value; `declared` does not change. */
setControlValue(owner: BoardChromeOwner, id: string, value: boolean | string): boolean {
    const state = this.state.get();
    if (!sameOwner(state.owner, owner) || !state.toolbar) return false;
    const index = state.toolbar.items.findIndex((control) => control.id === id);
    const item = state.toolbar.items[index];
    if (!item || item.type === "button" || item.type === "menu"
        || typeof value !== (item.type === "toggle" ? "boolean" : "string")) return false;
    if (item.value === value) return true;
    const items = [...state.toolbar.items];
    items[index] = { ...item, value } as BoardToolbarControlDescriptor;
    this.publish({ ...state, toolbar: { ...state.toolbar, items } });
    return true;
}
```

Only the changed item gets a new identity; the other items stay the same objects (step 3 depends on this).

### 3. `BoardToolbarControls.ts`: the record renders the item

a. The record gets one more constructor argument, `write: (id: string, value: boolean | string) => boolean`, and a field
`declared: number | undefined` (initial value from the catalog). User handlers no longer assign `descriptor`: only the constructor
and `updateDescriptor` assign it.

b. `updateDescriptor(descriptor, declared)` replaces the value comparison that cancels the timer:

```ts
// before
if (previousDescriptor.type === "input" && descriptor.type === "input"
    && previousDescriptor.value !== descriptor.value && this.inputDebounce !== undefined) { clearTimeout(...); ... }
// after: the board named the value, so its value wins and the waiting message is dropped
if (this.declared !== declared) {
    this.declared = declared;
    this.cancelPendingInput();
}
if (descriptor === this.descriptor) return;
```

`cancelPendingInput()` is the existing `clearTimeout` plus `inputDebounce = undefined`; `clearInput` and `disposeResources` use it too.
Then `startIconResolution()` at the end of `updateDescriptor` runs only when `icon` or `options` changed identity
(`("icon" in previous ? previous.icon : undefined)` and the same for `options`), so a user change does not resolve icons again.

c. The five user handlers write first, then emit the value they were given. The write publishes synchronously and `renderCatalog` updates the view,
so the handlers no longer call `this.view.update(...)`:

```ts
private readonly toggleChanged = (value: boolean): void => {
    const { id, type } = this.descriptor;
    if (type === "toggle" && this.write(id, value)) this.emit({ id, type, value });
};
// selectChanged: the same with "select".
// segmentedChanged: keep the early return when value equals this.descriptor.value.
// breadcrumbChanged: keep the disabled check.

private readonly clearInput = (): void => {
    const { id, type } = this.descriptor;
    if (type !== "input" || this.disposed) return;
    this.cancelPendingInput();
    if (!this.write(id, "")) return;
    if (this.view instanceof InputView) this.view.inputElement.focus();
    this.emit({ id, type, value: "" });
};

private readonly inputChanged = (value: string): void => {
    const { id, type } = this.descriptor;
    if (type !== "input" || !this.write(id, value)) return;
    this.cancelPendingInput();
    this.inputDebounce = setTimeout(() => {
        this.inputDebounce = undefined;
        if (!this.disposed && this.descriptor.type === "input") {
            this.emit({ id, type: "input", value: this.descriptor.value });
        }
    }, 500);
};
```

`hadText` goes away: `updateDescriptor` shows and hides the clear button through `inputProps` (`InputView` gates the slot by node identity and
writes `field.value` only when it differs, so the caret and an IME composition are not touched).

d. `BoardToolbarControls`: `createRecord` passes

```ts
(id, value) => !!this.previousOwner && this.model.chrome.setControlValue(this.previousOwner, id, value)
```

`previousOwner` is the owner of the catalog that is on screen, so a view of an old frame generation can never write into a newer one.
The snapshot type uses `BoardToolbarCatalog`, and `renderCatalog` passes `snapshot.catalog?.declared.get(descriptor.id)`.

e. No needless DOM work (a keystroke now renders the catalog):
- Unchanged items return early in `updateDescriptor` (step 3b). `updateWarning` still runs for every record.
- Move a root only when it is not in its place. Replace `host.append(record.root)`; keep one index per host:

```ts
const placed = new Map<HTMLElement, number>();
// inside the loop over the records
const index = placed.get(host) ?? 0;
if (host.children[index] !== record.root) host.insertBefore(record.root, host.children[index] ?? null);
placed.set(host, index + 1);
```

  Disposed records are removed before this loop, and the three hosts contain only record roots, so the indexes match.
- `restoreFocus` acts only on what was lost: call `target.focus()` only when `!record.root.contains(document.activeElement)`, and
  `setSelectionRange` only when `selectionStart` or `selectionEnd` differ from the snapshot (a board value written into the focused input moves the
  caret to the end; the old position is restored, clamped, as today).

f. Small item: delete the unreachable line `if (this.labelElement) this.root.append(this.labelElement);` in the last (icon button) branch of the
constructor. `labelElement` exists only for a toggle. The panel wrapper around the button stays.

### 4. `BoardStatusBarItems.ts`: unused fields

Remove `button` and `icon` from `RecordView` and from the returned object, the local `icon` variable and its assignment, and the `IconRef` import.
The local `button` stays (icon update and dispose use it).

### 5. Bridge version

`window.persephone` does not change, but a board can notice the behavior. In `src/shared/board-bridge-version.ts` take the next version and add:

```ts
// <next version> keeps what the user typed or chose in a toolbar control when the board updates it without naming value; a set() or an update()
// that names value wins and drops a waiting input message; window.persephone is unchanged.
```

Add the matching paragraph to `assets/guides/agents/boards/bridge-versions.md`. No board has to raise `minBridgeVersion`.

## Behavior that stays

- A new frame (reload, navigation, loss of trust) clears the catalog; values are not persisted; a waiting input message is dropped.
- A waiting input message is not flushed before the board is asked for its edits or before the page closes. It is not flushed today either.
- A `set()` or an icon change rebuilds nothing that it did not rebuild before; `accepts()` is unchanged.

## Tests

Module `boards/toolbar/values`: `integration-test/tests/boards/toolbar/values.test.mjs`.

Written. Fixture board: `integration-test/fixtures/boards/toolbar-values/board/` (`board-manifest.json` with no permissions, `index.html`). It
declares `query`, `other` (inputs), `enabled` (toggle), `view` (select), `scope` (segmented), `path` (breadcrumb) and `refresh` (button), records
`onAction` events in `window.events`, and offers `declare()`, `patch()`, `repeat(patches)`, `pulse()` (both every 50 ms, counted in
`window.ticks`) and `stop()`.

Selectors that the implementation must keep working:

- A segment has no `title` attribute: find `button[role="radio"]` by its text.
- A select option: `[role="option"]` by its text, after a click on the control's input.
- A clipped-start breadcrumb has its segments in reverse DOM order: compare them sorted; click an ancestor by `data-index`.

The barrier for "no message was sent" is a later message of the `other` input, typed after `stop()`: its 500 ms timer starts after the first one.

## Test results

Run on the unfixed code on 2026-12-24, one module, 0 skipped.

| Test name | Result | Reason of the failure |
|---|---|---|
| toolbar: values survive an update of another control | Fails | After the patch: toggle and segment off, select `All`, breadcrumb back to `a/b`, `query` empty |
| toolbar: a waiting input message arrives while other controls update | Fails | No event at all (`[]`): the update empties the field and cancels the message |
| toolbar: typing keeps focus and caret while the board updates | Fails | The value is emptied, caret at 0 (focus stays) |
| toolbar: a patch that names value drops the waiting message | Fails | The event `query = "same"` is sent: an equal value does not cancel today |
| toolbar: set() shows the declared values again | Passes | Guard test |

After the fix on 2026-12-24 (bridge version 1.83.0): `--area boards/toolbar --test "toolbar"`, 5 passed, 0 failed,
0 skipped. `npm run typecheck` and `npm run lint` pass.

Implemented as written; no deviation.

## Concerns and decisions

- **A patch that names the current text still cancels the waiting message** (stamp, not value comparison). Reason: the epic rule "a patch that names
  `value` wins"; the board already knows that value. Today such a message is still sent.
- **A stamp map in the catalog, not the debounce timer in the model.** The model stays free of timers; the record stays the owner of the delay.
- **A value outside the options is kept**, not corrected and not reported: it is the board's catalog, and the value returns with the option.
- **Disabling an input with a waiting message** no longer cancels the message: the patch does not name the value. The user typed it while the
  control was enabled.
- **`toolbar.control` carries no frame generation** (unlike `statusBar.action`). Not needed: retiring a frame publishes an empty catalog, which
  disposes the records and their timers synchronously. No change.
- **Messages:** no new or changed English message.
- **Published boards** (`persephone-boards/boards`, read only): `toolbar.set`/`update` is used by audio-player, cert-viewer, claude-agent, notebook,
  terminal, theme-editor and torrent-viewer. None relies on an update resetting another control. audio-player (catalog button label) and notebook
  (Add note `disabled`) patch other controls while a search box holds text, so both gain from the fix.
- **Races:** no new `await`; the write is synchronous and checks the owner. No `require`.

## Documents (text written at the end of the epic)

- `assets/guides/agents/boards/toolbar-and-footer.md`: at "Values are host-owned": `update()` without `value` keeps the user's value; `set()` and a
  patch with `value` win and drop a waiting input message; a value outside the options is kept.
- `assets/guides/boards/board-ui.md`: one sentence that typed and chosen values survive updates of the toolbar.
- `assets/guides/agents/boards/bridge-versions.md`: the version paragraph (step 5).
- `assets/guides/whats-new.md`: bug fix line.
- `doc/architecture/boards.md` (toolbar paragraph): the model item is the value, the view renders it.
- `doc/architecture/key-files/boards-editor.md`: the two toolbar rows name the value owner.

## Acceptance criteria

- [x] An `update()` of one control leaves every other control's user value on screen and in the model.
- [x] A waiting input message reaches the board although other controls are updated.
- [x] A `set()`, and a patch that names `value`, win and cancel the waiting message.
- [x] Focus, caret and selection in a toolbar input do not move while the user types or the board updates other controls; no root is re-inserted
      when the order did not change.
- [x] `inBoardMenu` and `atStart` exist once; the two dead items are gone.
- [x] `BOARD_BRIDGE_VERSION` raised with its history line and guide paragraph.
- [x] `npm run typecheck` and `npm run lint` pass; the new tests pass with 0 skipped.

## Files changed

| File | Change |
|---|---|
| `src/renderer/editors/board/chrome/board-chrome-protocol.ts` | `inBoardMenu`, `atStart` |
| `src/renderer/editors/board/model/BoardFrameChrome.ts` | `setControlValue`, `declared` stamps |
| `src/renderer/editors/board/BoardToolbarControls.ts` | Record renders the item; no needless DOM moves; dead line |
| `src/renderer/editors/board/BoardStatusBarItems.ts` | Unused fields |
| `src/shared/board-bridge-version.ts` | Next version |
| `integration-test/tests/boards/toolbar/values.test.mjs` | New |
| `integration-test/fixtures/boards/toolbar-values/board/` | New fixture board |
| Guides and doc pages above | At the end of the epic |

## Files that need no change

`frame/chrome-bridge.ts`, `frame/board-frame-composition.ts`, `BoardWebview.ts`, `BoardEditorView.ts`, `BoardToolbar.ts` (it binds only the toolbar
text), `board-shim/chrome-api.ts`, `ipc/board-bridge/ui-catalog.ts` and `frame-protocol.ts`, `scripting/api-wrapper/BoardEditorFacade.ts`, the
UIKit controls, the language packs.
