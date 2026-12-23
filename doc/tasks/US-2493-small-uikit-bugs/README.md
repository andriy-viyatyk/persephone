# US-2493: Tooltips, tags, dropdowns, row icons, toasts

Epic: [EPIC-262](../../epics/EPIC-262.md). Findings: UI-B5, B7, B8, B12, B13, B16 in
[10-uikit-shell.md](../../reviews/code-review-2026-12-21/10-uikit-shell.md). UI-5 and UI-6 are out of scope.

## Goal

A file drag out of the Explorer leaves tooltips working; a typed tag or category is not lost on Save; Tab closes a
dropdown; pooled list rows keep their icons; a toast pushed out of a full bar settles its promise; a tooltip never
opens for a control that left the document.

## Background

Checked by reading the code (2026-12-23); nothing was run.

| Bug | State in the code | Owner of the rule |
|---|---|---|
| B5 | Present. The capture `dragstart` sets `dragging`; the tree then calls `preventDefault()`, so no `dragend` comes. | `uikit/shared/tooltipRegistry.ts` |
| B7 | Present. The blur commit waits 150 ms. Also: Ctrl+Enter with a closed suggestion list saves without the typed text. | `uikit/PathInput/PathInputModel.ts` |
| B8 | Present in `Select`, `MultiSelect`, `Autocomplete`: nothing reacts to focus leaving. | new `uikit/shared/dropdown-focus.ts` |
| B12 | Present: both `ListItemView` arms compare node identity only. | `uikit/ListBox/ListItemView.ts` |
| B13 | Present: the eviction can take the new alert, and never calls `onClose()`. | `uikit/Notification/AlertsBar.ts` |
| B16 | Plausible from the code; reproduce first. | `uikit/Tooltip/attach-tooltip.ts` |

Choices made:

- **B5: fix in the registry.** A drag owner in `core/traits/dnd.ts` only knows trait drags (`setTraitDragData`);
  the registry must see every drag, so moving it there is more code. The check runs in a task, after all
  `dragstart` listeners; a real HTML5 drag is not `defaultPrevented` and keeps the flag. A real drag fires no
  `pointerdown`.
- **B5: a pending tooltip must be cancelled too.** Today a show timer that is already running is stopped only by
  the `isDragging()` check when it fires. With the flag cleared at once, a row's tooltip could open during the OS
  drag. So the attachment calls `close()` (which clears timers) on drag start, open or not.
- **B13: the new toast is drawn, errors stay.** When the three older alerts are errors or persistent, nothing is
  evicted. The bar then draws a fourth: the newest alert, when it is not an error and not persistent. It closes on
  its usual timer, and the next info, success or warning toast replaces it. No error is removed.

## Implementation plan

### 1. B5: tooltips after a cancelled drag

- [x] `src/renderer/uikit/shared/tooltipRegistry.ts`, `ensureListeners`:

```ts
// before
    const onDragStart = () => {
        if (dragging) return;
// after
    const onDragStart = (event: Event) => {
        // A later handler may cancel this drag (the tree's native file drag): then no `dragend`
        // follows. A microtask would run between two listeners, so the check needs a task.
        window.setTimeout(() => { if (event.defaultPrevented) onDragEnd(); }, 0);
        if (dragging) return;

// before
    document.addEventListener("drop", onDragEnd, true);
// after
    document.addEventListener("drop", onDragEnd, true);
    // A `dragend` that never reached the document (its source was removed mid-drag).
    document.addEventListener("pointerdown", onDragEnd, true);
```

`onDragEnd` is a `const` declared below `onDragStart`; it is initialized before any event can run.

- [x] `src/renderer/uikit/Tooltip/attach-tooltip.ts`:

```ts
// before
        if (open && tooltipRegistry.isDragging()) close();
// after
        // `close()` also cancels a pending show, when nothing is open yet.
        if (tooltipRegistry.isDragging()) close();
```

### 2. B7: commit on blur

Which gestures blur the field:

| Gesture | Today and after the change |
|---|---|
| Press on a suggestion row | No blur (`preventDefault` on `mousedown`). |
| Press on the list's padding or scrollbar | Rows do not cover it, so it can blur and commit a half-typed value. Moved to the whole list shell below. |
| Chevron | `PathInput` has none. |
| Tab with a highlighted row | `keydown` selects and prevents the Tab; no blur. |
| Tab without one | `blur`: commit at once. |
| Escape, list open | Closes the list; no blur. |
| Escape, list closed | Sets `escapeCancelled`, then `blur()`; the handler reads the flag synchronously. The draft is discarded. |
| Press outside (Save) | `pointerdown` closes the list, `mousedown` blurs and commits, `click` saves. |
| The window loses focus | `blur` fires but the field stays `document.activeElement`: nothing happens. |
| Unmount | The child `InputView` is disposed first and drops its listeners. |

The focus check in `onInputBlur` is safe: `inputRef` is the `<input>` element itself (`PathInputView.onMount`
passes `InputView.inputElement`, which returns its `field`, made by `createElement("input")`). Chromium clears the
document's focused element before it dispatches `blur`, so during a `blur` caused by a click
`document.activeElement` is `<body>`, not the input. It stays the input only when the window loses focus. This is
Chromium behavior, not run here; the B7 test fails after the fix if it does not hold.

Users of `PathInput`: the category field of `EditLinkDialogView` (`setCategoryFromBlur`) and `TagsInputView`
(Edit Link tags; include and exclude tags of `MnemeRootEditorView`). None needs an edit.

- [x] `src/renderer/uikit/PathInput/PathInputModel.ts`: replace `onInputBlur`; delete `blurTimer`, its two lines
  in `dispose`, and the `Cleanup` import.

```ts
    onInputBlur = () => {
        // Commit at once: a press on Save blurs the field and clicks before any timer could run.
        // The window losing focus also fires `blur`, but the field stays the active element.
        if (this.inputRef === document.activeElement) return;
        if (this.selectionMade || this.escapeCancelled) {
            this.selectionMade = false;
            this.escapeCancelled = false;
            return;
        }
        this.state.update((s) => {
            s.open = false;
        });
        this.props.onBlur?.(this.props.value);
    };
```

- [x] Same file, `onInputKeyDown`, before `if (!open) {`:

```ts
        // Ctrl+Enter submits the host form: commit the typed text first and let the event bubble.
        if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && (!open || activeIndex == null)) {
            if (!disabled && !readOnly && value !== "") {
                this.selectionMade = true;
                this.state.update((s) => {
                    s.open = false;
                });
                this.props.onBlur?.(value);
            }
            return;
        }
```

This also lets Ctrl+Enter save from an empty field with an open list (today it does nothing there). Rename
`onRowMouseDown` to `onListMouseDown` (comment: "a press on the list keeps the focus in the input").

- [x] `src/renderer/uikit/PathInput/PathInputView.ts`, `PathSuggestionContentView`: remove the per-row
  `mousedown` listener and `mouseDownRelease` (`RowMeta`, `createRow`, `removeRow`); replace `onRowMouseDown` with
  one listener on the popover shell, which the factory has already made the content's parent:

```ts
    // in onMount
        const shell = this.root.parentElement;
        if (shell) this.listen(shell, "mousedown", this.onListMouseDown);
```

- [ ] Check by hand that the list's scrollbar can still be dragged and keeps the focus in the input.
  Checked in the test instance: a click on the scrollbar track scrolls the list and the focus stays in the input.
  A thumb drag needs a real mouse: the simulated one moves the thumb neither before nor after the change.

### 3. B8: Tab closes a dropdown

`focusin` on the document is used, not `focusout`: it needs one listener, it covers the list in the overlay layer,
and it does not fire when the window loses focus or focus falls to `<body>`, so the list stays then.

| Case | Result |
|---|---|
| Click on a list row, the `MultiSelect` search box or select-all | Focus is in the floating root, or does not move. Stays open. |
| Scrollbar, resize handle | Focus does not move. Stays open. |
| Chevron | Inside the field root. |
| Press outside | Already closed by `onDocumentPointerDown`; the new check finds `open === false`. |
| Disabled, read-only | Never opens (a read-only `MultiSelect` opens and closes the same way). |
| Focus restored into the field | The target is inside: stays open. Opening on a restored focus is existing behavior and is not changed. |

- [x] New `src/renderer/uikit/shared/dropdown-focus.ts`:

```ts
/** True when focus landed outside both a dropdown's field and its floating list. */
export function focusLeftDropdown(event: FocusEvent, field: Element, list: Element | null): boolean {
    const target = event.target;
    return target instanceof Node && !field.contains(target) && !list?.contains(target);
}
```

- [x] `Select/SelectView.ts`, `MultiSelect/MultiSelectView.ts`, `Autocomplete/AutocompleteView.ts`, the same in
  each:

```ts
    /** The open list's root in the overlay layer, or null while closed. */
    private listRoot: HTMLDivElement | null = null;

    // in onMount
        this.listen(document, "focusin", this.handleDocumentFocusIn, { capture: true });

    private readonly handleDocumentFocusIn = (event: FocusEvent): void => {
        if (!this.model.state.get().open) return;
        if (focusLeftDropdown(event, this.root, this.listRoot)) this.model.onPopoverClose();
    };

    private readonly setListRoot = (root: HTMLDivElement | null): void => {
        this.listRoot = root;
    };

    // in popoverProps()
            onFloatingRoot: this.setListRoot,
```

`popoverProps()` is read once, at construction, and the later `setShell` calls keep the prop.

A `Select` opens on focus (`onInputFocus`), so a dialog's first focus or a restored focus that lands in a `Select`
opens its list, as today (`MultiSelect` does not open on focus; `Autocomplete` only with `openOnFocus`). The focus
is inside the field, so the new check keeps the list open. Tab then moves the focus out: the handler runs
`closePopover`, which does not call `focus()`, so nothing returns the focus to the input and the list does not
reopen. Shift+Tab back into the field opens it again, as expected.

### 4. B12: row icons

- [x] `src/renderer/uikit/ListBox/ListItemView.ts`:

```ts
// setIcon, before
            if (this.appliedIconElement === iconElement) return;
// after
            // Pooled rows share cached nodes: another row may have taken this one.
            if (this.appliedIconElement === iconElement && iconElement.parentNode === this.iconHost) return;

// setTrailing, before
            if (this.appliedTrailingElement === trailingElement) return;
// after
            if (this.appliedTrailingElement === trailingElement
                && trailingElement.parentNode === this.trailingHost) return;
```

### 5. B13: evicted toasts

- [x] `src/renderer/uikit/Notification/AlertsBar.ts`: one owner for what is drawn, next to `maxAlerts`:

```ts
/** The alerts the bar draws: the first `maxAlerts`, plus a newest info, success or warning toast behind them. */
export function visibleAlerts(alerts: AlertData[]): AlertData[] {
    const shown = alerts.slice(0, maxAlerts);
    const newest = alerts[alerts.length - 1];
    if (newest && !shown.includes(newest) && newest.type !== "error" && !newest.persistent) shown.push(newest);
    return shown;
}
```

- [x] Same file, `addAlert`:

```ts
// before
            this.state.update((s) => {
                let newAlerts = [...s.alerts, alertData];
                if (newAlerts.length > maxAlerts) {
                    const notError = newAlerts.find(
                        (a, idx) =>
                            a.type !== 'error' && !a.persistent && idx < newAlerts.length,
                    );
                    if (notError) {
                        newAlerts = newAlerts.filter((a) => a !== notError);
                    }
                }
                s.alerts = newAlerts;
            });
// after
            // Make room first. Only an older info, success or warning toast leaves, through its
            // own close, so its promise settles. With none, `visibleAlerts` draws the new one fourth.
            const { alerts } = this.state.get();
            if (alerts.length >= maxAlerts) {
                alerts.find((a) => a.type !== "error" && !a.persistent)?.onClose();
            }
            this.state.update((s) => {
                s.alerts = [...s.alerts, alertData];
            });
```

An evicted `app.ui.notify` resolves `undefined`, the same as a dismissal.

- [x] Same file, `AlertsBarView.updateAlerts`, and `alertTop`, which must sum the drawn alerts only:

```ts
// updateAlerts, before
        this.visibleAlerts = alerts.slice(0, maxAlerts);
// after (the bare name is the module function, not the field)
        this.visibleAlerts = visibleAlerts(alerts);

// alertTop, before
        let res = 42;
        if (alert !== alerts[0]) {
            const alertIndex = alerts.indexOf(alert);
            for (let i = 0; i < alertIndex; i++) {
                res += (height[alerts[i].key] ?? 40) + 8;
            }
        }
        return res;
// after
        const shown = visibleAlerts(alerts);
        const index = shown.indexOf(alert);
        let res = 42;
        for (let i = 0; i < index; i++) {
            res += (height[shown[i].key] ?? 40) + 8;
        }
        return res;
```

- [x] `src/renderer/api/ui.ts`: import `visibleAlerts` instead of `maxAlerts`.

```ts
// before
export function listAlerts(): IAlert[] {
    return alertsBarModel.state.get().alerts.map((alert, index) => ({
        ...
        visible: index < maxAlerts,
// after
export function listAlerts(): IAlert[] {
    const all = alertsBarModel.state.get().alerts;
    const shown = visibleAlerts(all);
    return all.map((alert) => ({
        ...
        visible: shown.includes(alert),
```

- [x] `src/renderer/api/types/ui.d.ts` (`assets/editor-types/ui.d.ts` is copied by the Vite plugin):

```ts
// notify, before
     * Resolves with `"clicked"` if the user clicks the notification, or `undefined` if dismissed.
// after
     * Resolves with `"clicked"` if the user clicks the notification, or `undefined` if dismissed,
     * or if a newer toast pushed it out of the full bar.

// IAlert.visible, before
    /** Whether this alert is among the first three alerts currently rendered. */
// after
    /** Whether this alert is drawn: the first three, plus a newest non-error toast behind them. */
```

- [x] `src/renderer/scripting/ai-vision/namespaces/ui-alerts.ts`, `list` help: `"visible is true only for the first
  three rendered toasts."` becomes `"visible is true for the drawn toasts: the first three, plus a newest
  non-error toast behind them."`
- [x] `assets/guides/scripting/api/ui.md`: under `notify`, say that a pushed-out toast resolves `undefined`, and add:
  "The bar draws three toasts. Error and persistent toasts are never pushed out; behind three of them a new info,
  success or warning toast is drawn fourth." Under `alerts`, `list()`: replace the "first three ... `visible: true`"
  sentence with the same rule, and say that an evicted toast's promise resolves `undefined`.

### 6. B16: tooltip of a removed control

By the code: the show timer does not look at `trigger.isConnected`, a removed element gets no `mouseleave`, and
`computePosition` on a detached element reads an empty rectangle, so the tooltip opens near the top-left corner.
An open tooltip can also jump there when `autoUpdate` sees the trigger's size become zero. Controls that are
removed but kept alive include the tab sessions button and the `TagsInput` input slot.

- [x] **Reproduce first** (running Persephone or the test below): hover the primary button of
  `[data-name="page-tabs-add"]`; within 800 ms run
  `window.__t = document.querySelector('[data-name="page-tabs-add"] button'); window.__p = [__t.parentNode, __t.nextSibling]; __t.remove();`;
  after 1.2 s read `document.querySelector('[data-type="tooltip"]')?.getBoundingClientRect()`; restore with
  `__p[0].insertBefore(__t, __p[1])`. Repeat with the removal after the tooltip opened. Record both results here.
- [x] Only if it reproduces, `attach-tooltip.ts`:

```ts
// show timer, before
            if (disposed || options.disabled || isEmptyContent(options.content) || isSuppressed(trigger)) return;
// after
            if (disposed || !trigger.isConnected || options.disabled
                || isEmptyContent(options.content) || isSuppressed(trigger)) return;

// position(), before
        if (!root || disposed || !open) return;
// after
        if (!root || disposed || !open) return;
        // Closed through the hide timer: `position` also runs inside `autoUpdate`'s own setup.
        if (!trigger.isConnected) {
            scheduleHide();
            return;
        }
```

If it does not reproduce, change nothing, drop the B16 test and record "not reproduced".

**Reproduced** (test instance, unfixed code). Whole split button removed while hovered: before the tooltip opened,
it opened at (4, 8); after it opened, it jumped from (198, 49) to (4, 8). Removing only the primary button does
not show it for long: the caret slides under the pointer and its own tooltip ("New editor page") replaces it.

## Tests

The tests of this epic are run: each new test once on the unfixed code and once after the fix, filtered to that one
test (`npm run test:ui -- --area <module> --test "<test name>"`), never a whole area or the full suite. Write the
results in the line under each test.

### B5: add to `integration-test/tests/sidebar/explorer/explorer.test.mjs`

A real `startDrag` blocks the main process until a mouse button is released, so the test cancels the drag from an
ancestor's capture listener. The registry's listener has already run and sees it not yet cancelled, as with the
real handler; `TreeDndModel.onDragStart` then returns without starting anything.

```js
    test("a cancelled file row drag leaves tooltips working", async (ctx) => {
        const fixture = await openExplorerFixture(ctx, "us-2493/tooltips", { "drag.txt": "x\n" });
        const screen = ctx.app.window.screen;
        try {
            await explorerRowRefs(ctx, ["drag.txt"]);
            await screen.evaluate(`() => {
                const view = document.querySelector('[data-type="tree-provider-view"]');
                const row = [...view.querySelectorAll('[role="treeitem"]')]
                    .find((item) => item.textContent.trim().endsWith("drag.txt"));
                view.addEventListener("dragstart", (event) => event.preventDefault(), { capture: true, once: true });
                row.dispatchEvent(new DragEvent("dragstart",
                    { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() }));
            }`);
            await screen.hover('[data-name="explorer-collapse-all"]');
            await ctx.waitFor(
                (active) => active.app.window.screen.evaluate("() => Boolean(document.querySelector('[data-type=\"tooltip\"]'))"),
                Boolean, { message: "No tooltip after a cancelled drag" });
        } finally {
            // Releases the flag on unfixed code, so later tests keep their tooltips.
            await screen.evaluate("() => document.dispatchEvent(new DragEvent('dragend'))");
            await closeExplorerFixture(ctx, fixture);
        }
    }),
```

Import `explorerRowRefs`, `openExplorerFixture` and `closeExplorerFixture` as the file already does.

Result before / after the fix: failed (no tooltip after the cancelled drag) / passed.

### B7 and B8: add to `integration-test/tests/editors/links/link-operations.test.mjs`

```js
    test("Link operations: A tag typed just before Save is saved", async (ctx) => {
        let page;
        const button = { selector: '[data-name="edit-link-save"]', find: `document.querySelector('[data-name="edit-link-save"]')`, label: "Save" };
        const input = '[data-name="edit-link-tags"] input';
        const type = (text) => ctx.call("window.screen.type", [input, text], { dialog: true });
        const closed = () => ctx.waitFor((active) => evaluate(active, `() => !${button.find}`), Boolean);
        try {
            page = await openCollection(ctx, "typed-tag", [link("a", "Alpha")]);
            await rightClick(ctx, linkRow("Alpha"));
            await chooseMenuItem(ctx, "link-edit");
            await waitForElement(ctx, button);
            await type("by-mouse");
            await clickElement(ctx, button);
            await closed();

            await rightClick(ctx, linkRow("Alpha"));
            await chooseMenuItem(ctx, "link-edit");
            await waitForElement(ctx, button);
            await type("by-keys");
            await pressKey(ctx, "Escape"); // closes the suggestion list only
            await pressKey(ctx, "Control+Enter");
            await closed();

            const [saved] = (await saveAndRead(ctx, page)).links;
            ctx.expect(saved.tags).toEqual(["by-mouse", "by-keys"]);
        } finally {
            await cleanUp(ctx, page);
        }
    }),

    test("Link operations: Tab closes the target list of the link dialog", async (ctx) => {
        let page;
        const state = `() => document.querySelector('[data-name="edit-link-target"]')?.dataset.state`;
        try {
            page = await openCollection(ctx, "tab-closes", [link("a", "Alpha")]);
            await rightClick(ctx, linkRow("Alpha"));
            await chooseMenuItem(ctx, "link-edit");
            await ctx.call("window.screen.click", ['[data-name="edit-link-target"] input'], { dialog: true });
            await ctx.waitFor((active) => evaluate(active, state), (value) => value === "open");
            await pressKey(ctx, "Tab");
            await ctx.waitFor((active) => evaluate(active, state), (value) => value === "closed",
                { message: "The list stayed open after Tab" });
        } finally {
            await cleanUp(ctx, page);
        }
    }),
```

`MultiSelect` and `Autocomplete` share the code and are smoke-tested by hand.

Smoke test (Storybook, test instance, throwaway test since deleted): both stay open after clicks on the scrollbar
and, in `MultiSelect`, on a row, select-all and the search box; both close on Tab. An `Autocomplete` row click
selects and closes, as before.

Result before / after the fix (tag before Save): failed (no tag saved) / passed.

Result before / after the fix (Tab closes the target list): failed (the list stayed open) / passed, after adding
`closePendingDialog` to the test's cleanup (the test left the Edit Link dialog open).

### B12: add to `integration-test/tests/shell/menu-bar/menu-bar.test.mjs`

Cells are recycled last-in first-out, so filtering a four-row list down to one item and back hands a cell the row
whose icon node it just lost. The loop filters to every item in turn.

```js
    test("Recent Files rows keep their icons while the list is filtered", async (ctx) => {
        const folder = ctx.fixture("us-2493/icons");
        const names = ["a", "b", "c", "d"].map((letter) => `us2493-icon-${letter}.txt`);
        const screen = ctx.app.window.screen;
        const filter = async (text, rows) => {
            await screen.evaluate(`() => {
                const input = document.querySelector('[data-name="file-list-search-input"] input');
                input.value = ${JSON.stringify(text)};
                input.dispatchEvent(new Event("input", { bubbles: true }));
            }`);
            const icons = await ctx.waitFor((active) => active.app.window.screen.evaluate(`() =>
                [...document.querySelectorAll('[data-name="file-list"] [data-type="list-item"]')]
                    .filter((row) => row.checkVisibility({ checkVisibilityCSS: true }))
                    .map((row) => row.querySelector('[data-part="icon"]').childElementCount)`),
                (value) => value.length === rows);
            ctx.expect(icons).toEqual(Array(rows).fill(1));
        };
        try {
            await ctx.app.fs.mkdir(folder);
            for (const name of names) {
                await ctx.app.fs.write(`${folder}/${name}`, "x\n");
                const page = await ctx.app.pages.openFile(`${folder}/${name}`);
                await ctx.app.pages.closePage(page.id);
            }
            await ctx.app.window.menuBar.open("recent-files");
            await ctx.waitFor((active) => active.app.window.screen.evaluate(
                "() => Boolean(document.querySelector('[data-name=\"file-list\"]'))"), Boolean);
            await screen.evaluate("() => document.querySelector('[data-type=\"file-list\"]').focus()");
            await screen.pressKey("Control+f");
            await filter("us2493-icon", 4);
            for (const name of names) {
                await filter(name, 1);
                await filter("us2493-icon", 4);
            }
        } finally {
            await ctx.app.window.menuBar.close();
        }
    }),
```

This depends on the pool's order. If it passes on the unfixed code, adjust the filtered item.

Result before / after the fix: failed (one row of four without its icon) / passed 8 of 8 runs after the test setup
was corrected (below); with `ListItemView.ts` reverted it fails 4 of 4 on the same assertion.

The test above was intermittent for reasons outside the fix, and its setup now differs: it waits for the four files
to reach `app.recent.files` (`recent.add` is queued and not awaited, and the list reads once, when it opens), and it
repeats Ctrl+F until the text is in (the opening menu moves the focus, and an empty search box closes on blur).

### B13: new `integration-test/tests/shell/notifications/notifications.test.mjs`

```js
import { test } from "../../../lib/context.mjs";

export default [
    test("behind three errors a new toast is drawn, and a pushed-out one resolves", async (ctx) => {
        try {
            const outcome = await ctx.script(`
                app.ui.alerts.closeAll();
                for (const name of ["e1", "e2", "e3"]) app.ui.notify(name, "error");
                const first = app.ui.notify("us2493-first", "info").then(() => "settled");
                app.ui.notify("us2493-second", "info");
                const limit = new Promise((resolve) => setTimeout(() => resolve("hung"), 2000));
                const result = await Promise.race([first, limit]);
                return JSON.stringify([result, app.ui.alerts.list().map((alert) => [alert.message, alert.visible])]);
            `);
            ctx.expect(JSON.parse(outcome)).toEqual(["settled",
                [["e1", true], ["e2", true], ["e3", true], ["us2493-second", true]]]);
            const drawn = await ctx.app.window.screen.evaluate(
                "() => [...document.querySelectorAll('[data-type=\"notification\"]')].map((toast) => toast.textContent).join('\\n')");
            ctx.expect(drawn).toContain("us2493-second");
        } finally {
            await ctx.script('app.ui.alerts.closeAll(); return "ok";');
        }
    }),
];
```

On the unfixed code the first info toast never settles. An info toast lasts 5 s, so the DOM read directly after
the script still finds the second one.

Result before / after the fix: failed (the first info toast hung) / passed.

### B16: new `integration-test/tests/shell/tooltips/tooltips.test.mjs` (only if reproduced)

```js
import { test } from "../../../lib/context.mjs";

export default [
    test("a control removed while hovered shows no tooltip", async (ctx) => {
        const screen = ctx.app.window.screen;
        const button = '[data-name="page-tabs-add"] button';
        try {
            await screen.hover(button);
            await screen.evaluate(`() => {
                const element = document.querySelector('${button}');
                window.__us2493 = { element, parent: element.parentNode, next: element.nextSibling };
                element.remove();
            }`);
            // Longer than the 800 ms show delay: this checks that nothing happens.
            const shown = await ctx.script(
                'await new Promise((resolve) => setTimeout(resolve, 1500)); '
                + 'return String(Boolean(document.querySelector(\'[data-type="tooltip"]\')));');
            ctx.expect(shown).toBe("false");
        } finally {
            await screen.evaluate(`() => {
                const saved = window.__us2493;
                if (saved) saved.parent.insertBefore(saved.element, saved.next);
                delete window.__us2493;
            }`);
        }
    }),
];
```

Result before / after the fix: failed ("a tooltip is open") / passed. The test above was changed: the selector is
`[data-name="page-tabs-add"] > button` (the other one matched two buttons) and the whole split button is removed.

## Concerns (resolved, accepted limits)

1. B7: a tag committed on the press can make the tag field wrap and move Save before the release. The click is
   then lost, the dialog stays open with the tag added, and nothing is lost.
2. B7: plain Enter with a closed list still does not commit; Tab, Save and Ctrl+Enter do.
3. B8: focus moving into an iframe or webview raises no `focusin` here; a press inside one already closes the list.
4. B13: the fourth toast leaves early when a newer one replaces it. It is not an error, and its promise settles.
5. B13: a new persistent or error toast behind three errors or persistent toasts is still not drawn until one of
   them is closed. These stay until closed, so none is lost.

## Acceptance criteria

- [ ] After a file drag out of the Explorer (or a cancelled one), tooltips open; none opens during the drag.
  (Cancelled drag tested; a real drag out of the window was not tried.)
- [ ] A tag or category typed just before Save or Ctrl+Enter is saved; Escape still discards a draft.
  (Tags tested with Save and Ctrl+Enter; the category field and Escape discard were not tried.)
- [x] Tab closes `Select`, `MultiSelect` and `Autocomplete`; clicks inside their lists work as before.
  (Tab: tested on the link dialog target list, `MultiSelect`, `Autocomplete`.)
- [x] Filtering Recent Files leaves no row without its icon.
- [x] Behind three errors a new info, success or warning toast is drawn (in the DOM, not only listed).
- [x] `app.ui.notify` of an evicted toast resolves; three errors remain.
- [x] Each new test was run by filter before and after the fix, and its result line is filled in.
- [x] B16 is recorded as reproduced and fixed, or as not reproduced.
- [x] `npm run typecheck`, `npm run lint`, `npm run guides:check` pass; live smoke test done.

## Files changed

| File | Change |
|---|---|
| `src/renderer/uikit/shared/tooltipRegistry.ts` | release the flag for a cancelled or lost drag |
| `src/renderer/uikit/Tooltip/attach-tooltip.ts` | cancel a pending show on drag; B16 if reproduced |
| `src/renderer/uikit/PathInput/PathInputModel.ts`, `PathInputView.ts` | commit on blur and Ctrl+Enter; list keeps focus |
| `src/renderer/uikit/shared/dropdown-focus.ts` | new |
| `src/renderer/uikit/Select/SelectView.ts`, `MultiSelect/MultiSelectView.ts`, `Autocomplete/AutocompleteView.ts` | close on focus leave |
| `src/renderer/uikit/ListBox/ListItemView.ts` | parent check |
| `src/renderer/uikit/Notification/AlertsBar.ts` | `visibleAlerts`; evict through `onClose` |
| `src/renderer/api/ui.ts`, `src/renderer/scripting/ai-vision/namespaces/ui-alerts.ts` | `visible` follows the drawn list |
| `src/renderer/api/types/ui.d.ts`, `assets/editor-types/ui.d.ts`, `assets/guides/scripting/api/ui.md` | eviction result, drawn toasts |
| `integration-test/tests/...` | tests above |

**No change:** `core/traits/dnd.ts`, `provider-item-controller.ts`, `TreeDndModel.ts`, `TagsInputView.ts`,
`EditLinkDialog.ts`, `EditLinkDialogView.ts`, `MnemeRootEditorView.ts`, `SelectModel.ts`, `MultiSelectModel.ts`,
`AutocompleteModel.ts`, `PopoverView.ts`, `focus-restore.ts`, `DialogView.ts`, `TreeItemView.ts`,
`AlertItemView.ts`.

**English UI strings:** none.
