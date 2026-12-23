# US-2488: A disposed child leaves its parent by itself

Epic: [EPIC-262](../../epics/EPIC-262.md). Findings: UI-4 and UI-B11 in
[10-uikit-shell.md](../../reviews/code-review-2026-12-21/10-uikit-shell.md).

## Goal

A view that was claimed with `child()` and disposed no longer stays in its parent's list, so a closed tab's view
leaves the memory.

## Background

All code is in `src/renderer`. Checked on 2026-12-23.

`VanillaView` (`uikit/shared/vanilla-view.ts`) keeps claimed children in `private readonly children`. Only two things
empty it: `releaseChild()` and the parent's own `dispose()`. A child that is disposed any other way stays there, with
everything it references, until the parent is disposed. The tab strips live as long as the window.

### The leaking sites (no edit needed)

All eight call `dispose()` on a registered child and already detach its root (by hand or through `KeyedList`):

| Site | Root detached by |
|---|---|
| `ui/tabs/PageTabsView.ts` `removeTab` | `KeyedList` |
| `ui/tabs/RightPageTabsView.ts` `removeTab` | `KeyedList` |
| `ui/tabs/PageTabView.ts` `syncSoundButton` | `soundButton.root.remove()` |
| `ui/sidebar/MenuBarView.ts` `updateRightView` | `rightView?.root.remove()` |
| `ui/sidebar/ScriptLibraryPanelView.ts` `removeTree` | `treeView.root.remove()` |
| `uikit/SegmentedControl/SegmentedControlView.ts` `KeyedList.remove` | `KeyedList` |
| `uikit/SplitButton/SplitButtonView.ts` `replacePrimary` | `previous.root.remove()` |
| `editors/env-vars/EnvVarsBodyView.ts` `rowViews` `KeyedList.remove` | `KeyedList` |

### `releaseChild()` after a disposal

- No call site does `x.dispose()` and then `releaseChild(x)` in one code path.
- `releaseChild(x)` can run after `x` disposed itself through a failed mount (`mount()` calls `this.dispose()`): the
  callers that keep the reference of a `child(x).mount()` that threw, for example
  `ui/app/AsyncEditorView.ts` `showVanillaError` / `clearErrorView`. Today `x` is still listed, so its root is removed.
  After the change it is not listed, so `releaseChild()` must remember it.

**The rule is "a child that left this parent by disposing itself", not "any unregistered disposed view".** The wider
rule changes behavior in places that are a no-op today:

- `releaseChild()` inside the parent's own disposal (the list is already empty): `BrowserTabsPanel.ts`
  (`onDispose`, both views), `TorStatusOverlay.ts` `onDispose`, `UrlSuggestionsDropdown.ts` `onDispose`,
  `BrowserDownloadsPopup.ts` (cleanup that releases `buttons`).
- A second `releaseChild()` of the same view, or a release of a view this parent never owned. If the root element was
  taken over by a new view in between, it would be removed from under it.

So the parent keeps a `WeakSet` of the children that left by themselves. One `releaseChild()` detaches the root and
drops the entry, exactly as today. A `WeakSet` retains nothing. It is created lazily, in `leaveOwner()`, so that
views whose children never leave by themselves do not allocate one.

### Views that use another view's element as root

- Popover content views adopt the popover root (`super(props, host)`): `MenuContentView`, `AutocompleteContentView`,
  `EditorCategoriesPopoverView`, `ColumnsOptions.ts`, `CsvOptions.ts`, `BrowserDownloadsPopup.ts` and others.
  `PopoverView` owns them and never releases them. If one disposes, it only leaves the list; nothing removes the root.
- Wrappers such as `super(props, dialog.root)` or `super(props, pageView.root)` never call `releaseChild()` on the view
  whose root they share.

With the `WeakSet` rule, a root is removed only where today's code removes it.

### Disposal cases

| Case | Behavior after the change |
|---|---|
| Parent disposal | The list is copied and emptied first. Each child finds itself missing, records nothing, and clears its owner. Order stays "children, resources, hook". |
| A child disposes a sibling during parent disposal | The sibling is in the copy; its second `dispose()` returns early. |
| A child disposes a sibling while the parent is alive | The sibling leaves the list. Nothing iterates the live list. |
| A child's cleanup throws | It left the list before any cleanup ran. `releaseChild()` still removes the root in `finally`. |
| Disposed before mount | Leaves the list; `onDispose()` is skipped as before. |
| Fails to mount | `mount()` calls `dispose()`; the view leaves the list and the parent remembers it. |
| Claimed with `claimViewOwnership` only (`SubtreeSwap`, `TagsInputView`, `ModelPanel`, `RootsPanel`, `SearchBoardsTab`, `MarkdownBlockView`) | No owner field, no list. No change. |
| Non-`VanillaView` child (`SettingsSectionMount`, the `CategoryEditor` item view handles) | No owner field. Stays listed until `releaseChild()`. Their inner views are not claimed with `child()`. |

No class overrides `VanillaView.dispose()` (checked over all subclasses; subclasses use `onDispose()`), so every
disposal reaches the new code.

`ownedViews` is untouched: a view keeps one owner for life and can never be claimed again.

### TypeScript

`private` is per class declaration, so code in `VanillaView<P>` may read the private members of any
`VanillaView<…>`. The field is typed `VanillaView<unknown> | undefined`; `view instanceof VanillaView` narrows the
generic argument of `child()`. No `any` appears in a declaration and no cast is needed. (Typechecked.)

### Retention

The `owner` field is cleared in `dispose()`, so a disposed view that someone still references does not keep its parent
alive. While both live, child-to-parent is an ordinary cycle that the GC collects.

### Other retention paths of a closed tab view

Checked in `ui/tabs/`; after this fix none keeps a closed tab's `PageTabView`:

- `PageTabsView.tabViews` / `RightPageTabsView.tabViews`: `WeakMap` keyed by the tab element, entry deleted in `removeTab`.
- `KeyedList` records are deleted on removal.
- `PageTabsView.pageLayoutSubscriptions`: released and deleted for closed pages; the closures reference the strip and
  the page, not the tab view. `currentPages` is replaced on every render.
- `PageTabView` subscriptions: `bind`, `listen`, `own` and `ownSubscription` go with `disposers`;
  `workingUnsubscribe`, the tooltips, `languageMenu` and `editorUnsubscribe` run in `onDispose()`.
- `PageTabSessionsButton`: its popover is its child and `onDispose()` removes the popover root.
- The tab context menu items close over the view (`page-tab-open-in-new-window` calls `this.getDragData()`). Whether
  the closed popup menu keeps its items was not traced; at most it is the last right-clicked tab.

Chromium itself can keep the last clicked or hovered element for a while, so the test allows a small number of
survivors. What keeps a `PageModel` or an editor model alive is outside this task.

## Implementation plan

### 1. `src/renderer/uikit/shared/vanilla-view.ts`

- [x] Add two fields.

```ts
// before
    private readonly children: IOwnedView[] = [];

// after
    private readonly children: IOwnedView[] = [];
    /** The view that claimed this one with `child()`; cleared on dispose. */
    private owner: VanillaView<unknown> | undefined;
    /** Children that left `children` by disposing themselves; `releaseChild()` still detaches their root. */
    private departedChildren: WeakSet<IOwnedView> | undefined;
```

- [x] `dispose()`: leave the owner before any cleanup.

```ts
// before
    /**
     * Dispose children first, then this view's resources, and finally its hook.
     * Every cleanup is attempted. If more than one cleanup throws, the first
     * error is rethrown after the complete snapshot has run.
     *
     * The view releases behavior and owned resources but deliberately does not detach root. The
     * container that attached it, or a structural helper such as SubtreeSwap, owns that DOM
     * ordering operation.
     */
    dispose(): void {
        if (this.disposed) {
            return;
        }

        this.disposed = true;

        const children = this.children.slice();

// after
    /**
     * Leave the parent that claimed this view with `child()`, then dispose children first, this
     * view's resources, and finally its hook. Every cleanup is attempted. If more than one cleanup
     * throws, the first error is rethrown after the complete snapshot has run.
     *
     * The view releases behavior and owned resources but deliberately does not detach root. The
     * container that attached it, or a structural helper such as SubtreeSwap, owns that DOM
     * ordering operation.
     */
    dispose(): void {
        if (this.disposed) {
            return;
        }

        this.disposed = true;
        this.leaveOwner();

        const children = this.children.slice();
```

- [x] Add the private method next to `assertActive()`.

```ts
    /** A parent that is being disposed has already emptied its list, so nothing is recorded then. */
    private leaveOwner(): void {
        const owner = this.owner;
        if (!owner) return;
        this.owner = undefined;
        const index = owner.children.indexOf(this);
        if (index === -1) return;
        owner.children.splice(index, 1);
        (owner.departedChildren ??= new WeakSet()).add(this);
    }
```

- [x] `child()`.

```ts
// before
    /** Register one explicitly-owned child and return it for fluent setup. */
    protected child<T extends IOwnedView>(view: T): T {
        this.assertActive();
        claimViewOwnership(view);
        this.children.push(view);
        return view;
    }

// after
    /**
     * Register one explicitly-owned child and return it for fluent setup. A `VanillaView` child
     * leaves this list by itself when it is disposed. Any other owned view stays registered until
     * `releaseChild()` or until this view is disposed.
     */
    protected child<T extends IOwnedView>(view: T): T {
        this.assertActive();
        claimViewOwnership(view);
        this.children.push(view);
        if (view instanceof VanillaView) view.owner = this;
        return view;
    }
```

- [x] `releaseChild()`.

```ts
// before
    /**
     * Retire a registered child by disposing it, detaching its root, and
     * unregistering it from this parent's ownership list. `dispose()`
     * deliberately does not detach a root, so retirement is the parent's job;
     * leaving a disposed child registered would retain it until the parent
     * itself is disposed. The method is idempotent and ignores unregistered
     * children. The root and ownership entry are released even when disposal
     * throws.
     */
    protected releaseChild(child: IOwnedView): void {
        if (this.children.indexOf(child) === -1) {
            return;
        }

        try {
            child.dispose();
        } finally {
            child.root.remove();
            const index = this.children.indexOf(child);
            if (index !== -1) this.children.splice(index, 1);
        }
    }

// after
    /**
     * Retire a child: dispose it, detach its root, and unregister it. Use it when the root must
     * leave the DOM, because `dispose()` deliberately does not detach a root; it is also the only
     * way to unregister an owned view that is not a `VanillaView`. A child of this view that
     * already disposed itself still gets its root detached, once. Anything else is ignored. The
     * root and ownership entry are released even when disposal throws.
     */
    protected releaseChild(child: IOwnedView): void {
        if (this.children.indexOf(child) === -1) {
            if (this.departedChildren?.delete(child)) child.root.remove();
            return;
        }

        try {
            child.dispose();
        } finally {
            child.root.remove();
            const index = this.children.indexOf(child);
            if (index !== -1) this.children.splice(index, 1);
            this.departedChildren?.delete(child);
        }
    }
```

### 2. Developer docs

No existing statement becomes false (searched `doc/standards`, `doc/architecture`, `uikit/CLAUDE.md` and the skills).
The only outdated text is the `releaseChild` comment above. Add the new rule in two places:

- [x] `src/renderer/uikit/CLAUDE.md`, "Lifecycle and ownership", bullet `dispose()` is idempotent. After
  "`root`; the adapter or structural helper that attached the root owns detachment." add:

  > A `VanillaView` claimed with `child()` leaves its parent's list when it is disposed; use `releaseChild()` when the
  > root must be detached as well, and for an owned view that is not a `VanillaView`.

- [x] `doc/standards/model-view-pattern.md`, the paragraph "Disposal is idempotent and depth-first". Add the same two
  sentences at its end.

### 3. Test

- [x] New `integration-test/tests/shell/tabs/closed-tab-memory.test.mjs`. Written first, run alone before and after the fix:

  `npm run test:ui -- --area shell/tabs --test "released from memory"`

  - Unfixed code: failed as expected, timed out after 15000 ms with `{"main": 12, "right": 6}` survivors.
  - Fixed code: 1 passed, 0 failed.

The GC is forced from the main process through the app window's debugger (`HeapProfiler.collectGarbage`), with the
main-script route that `pressNativeShortcut` already uses. No V8 flag is needed. It covers both tab strips: pinning
right disposes the main-strip view, unpinning disposes the right-strip view.

```js
import { test } from "../../../lib/context.mjs";
import { closeOwnedPages } from "../../helpers/shell-helpers.mjs";

const ROUNDS = 6;
// Chromium may keep the last clicked or hovered tab element for a while.
const MAY_SURVIVE = 2;
const PROBE = "__closedTabProbe";

const tabSelector = (strip, pageId) => `[data-name="${strip}"] [data-name="page-tab"][data-page-id=${JSON.stringify(pageId)}]`;

async function watchTab(ctx, group, strip, pageId) {
    const selector = JSON.stringify(tabSelector(strip, pageId));
    await ctx.waitFor(
        (active) => active.app.window.screen.evaluate(`() => Boolean(document.querySelector(${selector}))`),
        Boolean,
    );
    await ctx.app.window.screen.evaluate(`() => { const probe = window.${PROBE} ??= { main: [], right: [] }; probe.${group}.push(new WeakRef(document.querySelector(${selector}))); }`);
}

async function collectGarbage(ctx) {
    const windowIndex = await ctx.app.window.windowIndex;
    const script = `(async () => {
        const entry = openWindows.windows.find((item) => item.index === ${JSON.stringify(windowIndex)} && !item.boardRoot && item.window);
        const debug = entry.window.window.webContents.debugger;
        const attachedHere = !debug.isAttached();
        if (attachedHere) debug.attach("1.3");
        try {
            await debug.sendCommand("HeapProfiler.collectGarbage");
        } finally {
            if (attachedHere) debug.detach();
        }
        return true;
    })()`;
    const result = await ctx.app.main.script.execute(script);
    ctx.expect(result.isError).toBe(false);
}

const countAlive = (ctx) => ctx.app.window.screen.evaluate(
    `() => Object.fromEntries(Object.entries(window.${PROBE}).map(([group, refs]) => [group, refs.filter((ref) => ref.deref()).length]))`,
);

export default [
    test("closed and removed tabs are released from memory", async (ctx) => {
        const owned = new Set();
        // Main-process scripts are on by default only in dev builds.
        const scriptsEnabled = await ctx.app.settings.get("main.scripting.enabled");
        try {
            if (!scriptsEnabled) await ctx.app.settings.set("main.scripting.enabled", true);
            await ctx.app.window.screen.evaluate(`() => { delete window.${PROBE}; }`);

            for (let round = 0; round < ROUNDS; round++) {
                const page = await ctx.app.pages.addEmptyPage();
                owned.add(page.id);
                await watchTab(ctx, "main", "page-tabs", page.id);
                await ctx.app.pages.pinTab(page.id, "right");
                await watchTab(ctx, "right", "right-page-tabs", page.id);
                await ctx.app.pages.unpinTab(page.id);
                await watchTab(ctx, "main", "page-tabs", page.id);

                await ctx.app.pages.showPage(page.id);
                await ctx.app.window.screen.click(`${tabSelector("page-tabs", page.id)} [data-name="tab-close"]`);
                await ctx.waitFor((active) => active.app.pages.all, (pages) => !pages.some((item) => item.id === page.id));
                owned.delete(page.id);
            }

            const alive = await ctx.waitFor(
                async (active) => {
                    await collectGarbage(active);
                    return countAlive(active);
                },
                (counts) => counts.main <= MAY_SURVIVE && counts.right <= MAY_SURVIVE,
                { timeout: 15000 },
            );
            ctx.expect(alive.main <= MAY_SURVIVE).toBe(true);
            ctx.expect(alive.right <= MAY_SURVIVE).toBe(true);
        } finally {
            await ctx.app.window.screen.evaluate(`() => { delete window.${PROBE}; }`);
            if (!scriptsEnabled) await ctx.app.settings.set("main.scripting.enabled", scriptsEnabled);
            await closeOwnedPages(ctx, owned);
        }
    }),
];
```

Without the fix the strips hold all 12 main-strip and 6 right-strip views, so the wait times out.

### 4. Check

- [x] `npm run typecheck`, `npm run lint`: both pass.
- [ ] (Only the tabs were checked live; the other controls were not.) Live smoke test: open, close, pin, unpin tabs; switch sidebar folders in the menu bar; open an editor with a
  split button and a segmented control; close a page with a playing sound button if at hand. Not done during
  implementation: the running app's pages were not to be touched.
- [x] Confirm the counts: done by the two test runs in step 3 (the tests of this epic are run).

## Concerns (resolved)

- **A failed child and `releaseChild()`:** covered by `departedChildren`.
- **A wider detach rule:** rejected, see "`releaseChild()` after a disposal".
- **`ctx.waitFor` with a function that calls main:** the GC runs once per poll, which is cheap in a test instance. If
  the function form does not pass `app.main` through, loop `collectGarbage` + `countAlive` inside the same `waitFor`
  with `ctx` instead of `active`.
- **The test depends on the GC and on Chromium:** it asserts a small number of survivors, not zero.

## Acceptance criteria

- A disposed `VanillaView` child is no longer in its parent's `children`.
- `releaseChild()` detaches the root of a registered child, and once of a child that disposed itself; it does nothing
  for any other view, including during the parent's own disposal.
- A view still cannot be claimed twice.
- After several open and close rounds, closed tab elements are collected.
- No call site changes; typecheck and lint pass; the new test fails without the fix and passes with it.

## Files changed

| File | Change |
|---|---|
| `src/renderer/uikit/shared/vanilla-view.ts` | `owner`, `departedChildren`, `leaveOwner()`, `child()`, `releaseChild()`, `dispose()` |
| `src/renderer/uikit/CLAUDE.md` | State the new rule |
| `doc/standards/model-view-pattern.md` | State the new rule |
| `integration-test/tests/shell/tabs/closed-tab-memory.test.mjs` | New test |

## Files that need no change

- `ui/tabs/PageTabsView.ts`, `RightPageTabsView.ts`, `PageTabView.ts`, `PageTabSessionsButton.ts`
- `ui/sidebar/MenuBarView.ts`, `ScriptLibraryPanelView.ts`, `editors/env-vars/EnvVarsBodyView.ts`
- `uikit/SegmentedControl/SegmentedControlView.ts`, `SplitButton/SplitButtonView.ts`
- `uikit/shared/subtree-swap.ts`, `keyed-list.ts`, `toggled-icon-button.ts`
- Every `releaseChild()` caller
