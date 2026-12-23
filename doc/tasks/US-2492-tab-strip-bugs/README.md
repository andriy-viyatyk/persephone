# US-2492: Tab strip: overlapping windows, scroll button, sessions button

Epic: [EPIC-262](../../epics/EPIC-262.md). Findings: UI-B6, UI-B14, UI-B15 in
[10-uikit-shell.md](../../reviews/code-review-2026-12-21/10-uikit-shell.md). UI-7 and UI-8 are out of scope.

## Goal

A tab dropped on another window moves there, also where the windows overlap, and never moves twice. An overflowing tab
strip shows both scroll buttons in every window. A second click on a popover button closes its popover.

## Background

All three bugs were confirmed in the code. None was reproduced in the running app.

### UI-B6: how a tab drag works now

- `PageTabView.handleDragStart` writes the trait data (same window only, nonce protected) and, for a movable page, the
  MIME type `application/persephone-tab` with `{ sourceWindowIndex, page: PageDescriptor }`.
- `PageTabView.handleDragEnd` (source) sends `api.addDragEvent` only when `clientX/clientY` are outside its own window.
- `PageTabView.handleDrop` / `GlobalEventService.handleDrop` (target) send `{ targetWindowIndex }`, without the source.
- `src/main/drag-model.ts` merges the messages that arrive within 100 ms and drops a request with no
  `sourceWindowIndex`. So over an overlap, where the source stays silent, nothing moves.
- The third sender is the menu item **Open in New Window**.
- `src/main/page-move.ts` marks the board owners from the descriptor, asks the source for `movePageOut` (returns null
  when the source does not hold the page), then `movePageIn` on the target or a new window.

Related facts:

- Left-pinned pages get the MIME data too. They cannot move by drag today **only** because the source's `dragend` returns
  early. A target that sends the request by itself would start moving them, so the MIME rule must exclude them.
- A drop on a right-pinned tab of another window is refused by the target, but if it is outside the source rectangle the
  source still sends its request and a **new window** opens. The `dropEffect` check below fixes this.

### Main must not trust the drop data

A web page can set `application/persephone-tab` in its own drag. The epic says: the target sends the request, main checks
that the source window owns the page id. Main has no reliable page-to-window map (`windowStates` is debounced, and board
and session windows write none). `movePageOut` checks ownership, but `page-move.ts` needs the source's descriptor before
it (for `boardOwnerIds`), and the target's descriptor cannot be trusted.

**Chosen design** (the same idea as the nonce in `core/traits/dnd.ts`, with main as the memory): the source announces the
drag to main at `dragstart` with a random `dragId` and its own descriptor. The drag data carries only
`{ sourceWindowIndex, dragId }`. The target sends `{ dragId, targetPageId }`. Window indexes of sender and target come from
the IPC sender, never from a message. The record is used once. So:

- main knows the owner from the owner's own message;
- a drop and a detach use the same record, so a page cannot move twice;
- forged data does nothing without the current `dragId` (a random UUID).

What a hostile page can still do: read `dragId` when a real tab is dropped **on it**. Using it needs a second user drag of
the page's content into another window while the record lives (see Stale record), and can only move the tab the user
was already dragging. It learns no file path, because the descriptor is no longer in the drag data.

### Stale record

A renderer reload during a drag, or a source view or window that goes away before `dragend`, sends no `end`, so the record
has no expiry. It is harmless:

- there is one slot, and the next `start` from any window replaces it;
- only a `drop` with its random UUID uses it, and that UUID was only in the data of the drag that has ended;
- if the source window is closed, `requestRenderer` throws `window-unavailable`, which `page-move.ts` catches; if the
  page is gone, `movePageOut` returns null. Nothing moves in either case;
- if the source renderer reloaded and restored the same page, only a hostile page that received that drag could use the
  record, once, to move that one tab (with a second user drag).

### Window lookup for the sender

`openWindows` holds normal windows and board windows (`createWindow`, `openBoardWindow`). Browser-session windows
(`BrowserSessionWindow`) are **not** in it, although they show a tab strip. `requireOpenWindow` throws for them and for a
window that is already gone, which would reject the renderer's `void api.addDragEvent(...)`. So the handler uses
`getWindowIndex`, which returns -1 instead of throwing, and ignores the request. A tab of a session window cannot move to
another window, as today (main finds no window -1).

### All drop cases after the fix

| Case | Result |
|---|---|
| Same window, on a tab | Reorder (trait data). Main gets `start` and `end`, moves nothing |
| Another window, on a tab | Moves, inserted at that tab |
| Another window, elsewhere in the app document | Moves, appended |
| Another window, over the source window's rectangle | Same as the two rows above (the bug) |
| Another window, over a browser, board or HTML preview frame | The app document gets no drop. Unchanged: new window when outside the source rectangle, else nothing |
| Another window, on a right-pinned tab | Refused; nothing moves (now also when outside the source rectangle) |
| Outside every window | New window at the drop position |
| Escape, pointer inside the source window | Nothing |
| Escape, pointer outside the source window | See Concern 1 |
| Left-pinned, right-pinned, inert, session-only, locked board page | No cross-window data: cannot move |
| Private browser page that is not session-only | Moves, as today |
| Grouped page | Only the dragged page moves; the source ungroups it, as today |
| Board window as source or target | Same rules; the locked board page stays |

### UI-B14

`PageTabsView.checkScrollButtons` does `insertBefore(scrollRight, this.addButton.root)`. The add button is appended only
when `!appWindow.isEphemeral`, so this throws in board **and browser-session** windows. `showScrollButtons` is already true,
so it is not retried. `this.wrapper.after(...)` gives the same order in a normal window: left, wrapper, right, add.

### UI-B15

`PopoverView.onDocumentPointerDown` closes on any press outside the popover, unless the target matches
`outsideClickIgnoreSelector`. The click that follows finds the popover closed and opens it. This happens in all three
files. Keyboard activation fires `click` without `pointerdown`, so it already works and does not change.

How other callers build the selector: `Select`, `MultiSelect` and `Autocomplete` use a per-instance id
(`[data-type="select"][data-id="..."]`, from `nextElementId`); the browser toolbar and header use a `data-name`;
`PathInput` and `Menu` use a `data-type`; Downloads and `ColumnsOptions` use an attribute or class. Here a `data-name` is
not unique (each tab, each page's status bar, two File Diff pages side by side), so use a per-instance id from
`uikit/shared/element-id.ts` on the button itself.

## Implementation plan

### 1. UI-B6

Owners: the drag record is owned by `src/main/drag-model.ts`; "may this page move to another window" and the drag data
format are each one named function in the renderer.

- [x] `src/shared/types.ts`: replace `PageDragData`:

```ts
/** Tab transfer between windows. Main takes every window index from the IPC sender. */
export type TabDragRequest =
    | { kind: "start"; dragId: string; page: PageDescriptor }
    | { kind: "drop"; dragId: string; targetPageId?: string }
    | { kind: "end"; dragId: string; dropPosition?: { x: number; y: number } }
    | { kind: "detach"; page: PageDescriptor };
```

- [x] `src/ipc/contracts/window.ts`: `addDragEvent: (request: TabDragRequest) => Promise<void>;`
- [x] `src/ipc/main/window-handlers.ts`:

```ts
// before
        addDragEvent: async (_event: IpcMainEvent, dragData: PageDragData) => dragModel.addDragEvent(dragData)
// after
        addDragEvent: async (event: IpcMainEvent, request: TabDragRequest) => {
            // -1: a browser-session window or a closing one. Ignored without an error (the renderer does not wait).
            const senderIndex = openWindows.getWindowIndex(BrowserWindow.fromWebContents(event.sender));
            if (senderIndex >= 0) dragModel.handle(senderIndex, request);
        }
```

- [x] `src/main/drag-model.ts`: replace the merge and debounce:

```ts
import type { PageDescriptor } from "../shared/persistence";
import type { TabDragRequest } from "../shared/types";
import { movePageToWindow } from "./page-move";

/** A dragend that nothing accepted waits this long for a drop before it detaches the page. */
const TAB_DETACH_DELAY_MS = 100;
/** A drop can reach main after the source's dragend; an accepted drag is kept this long for it. */
const TAB_DROP_WAIT_MS = 5000;

interface TabDrag {
    dragId: string;
    sourceWindowIndex: number;
    page: PageDescriptor;
}

/** The one tab drag in progress. It is used once: by a drop or by a detach. */
class DragModel {
    private drag: TabDrag | undefined;

    handle(senderIndex: number, request: TabDragRequest): void {
        switch (request.kind) {
            case "detach":
                void movePageToWindow(senderIndex, undefined, request.page);
                return;
            case "start":
                this.drag = { dragId: request.dragId, sourceWindowIndex: senderIndex, page: request.page };
                return;
            case "drop": {
                const drag = this.drag;
                if (drag?.dragId !== request.dragId || drag.sourceWindowIndex === senderIndex) return;
                this.drag = undefined;
                void movePageToWindow(drag.sourceWindowIndex, senderIndex, drag.page, request.targetPageId);
                return;
            }
            case "end": {
                const drag = this.drag;
                if (drag?.dragId !== request.dragId || drag.sourceWindowIndex !== senderIndex) return;
                const { dropPosition } = request;
                setTimeout(() => {
                    if (this.drag !== drag) return;
                    this.drag = undefined;
                    if (dropPosition) {
                        void movePageToWindow(senderIndex, undefined, drag.page, undefined, dropPosition);
                    }
                }, dropPosition ? TAB_DETACH_DELAY_MS : TAB_DROP_WAIT_MS);
            }
        }
    }
}

export const dragModel = new DragModel();
```

- [x] `src/renderer/api/pages/page-tab-state.ts`: add beside `canBeginDetach`:

```ts
/** A tab drag may carry this page to another window. */
export function canMoveToWindow(page: PageModel): boolean {
    return canBeginDetach(page) && page.pinSide === undefined;
}
```

- [x] New `src/renderer/api/pages/page-tab-transfer.ts` (in `api/`, because `GlobalEventService` uses it too):

```ts
import { appWindow } from "../window";
import { parseObject } from "../../core/utils/parse-utils";

const TAB_MIME = "application/persephone-tab";

/** Write the cross-window drag data; returns the new drag's id. Call only from `dragstart`. */
export function writeTabTransfer(dataTransfer: DataTransfer): string {
    const dragId = crypto.randomUUID();
    dataTransfer.setData(TAB_MIME, JSON.stringify({ sourceWindowIndex: appWindow.windowIndex, dragId }));
    return dragId;
}

/** The drag id of a tab dragged from another window. Untrusted: main checks it. */
export function foreignTabDragId(dataTransfer: DataTransfer | null): string | undefined {
    const data = parseObject(dataTransfer?.getData(TAB_MIME)) as
        { sourceWindowIndex?: unknown; dragId?: unknown } | undefined;
    if (typeof data?.sourceWindowIndex !== "number" || data.sourceWindowIndex === appWindow.windowIndex) return undefined;
    return typeof data.dragId === "string" ? data.dragId : undefined;
}
```

- [x] `src/renderer/ui/tabs/PageTabView.ts`: remove `getDragData()` and the `PageDragData` import; add the field
  `private tabDragId: string | undefined;`.

```ts
// menu item "page-tab-open-in-new-window"
                onClick: () => api.addDragEvent({ kind: "detach", page: page.getDescriptor() }),

// handleDragStart, after setTraitDragData (replaces the `if (page.pinSide !== "right" ...)` line)
        // A session-only or pinned page reorders in this window (trait data above) but cannot go to another one.
        if (canMoveToWindow(page)) {
            this.tabDragId = writeTabTransfer(event.dataTransfer!);
            void api.addDragEvent({ kind: "start", dragId: this.tabDragId, page: page.getDescriptor() });
        }

    private handleDragEnd(event: DragEvent): void {
        const dragId = this.tabDragId;
        if (!dragId) return;
        this.tabDragId = undefined;
        const droppedOutside = event.clientX < 0
            || event.clientX > window.innerWidth
            || event.clientY < 0
            || event.clientY > window.innerHeight;
        // "move": a window took the drag (or refused it on a right-pinned tab); no new window then.
        const detach = droppedOutside && event.dataTransfer?.dropEffect === "none";
        void api.addDragEvent({
            kind: "end",
            dragId,
            dropPosition: detach ? { x: event.screenX, y: event.screenY } : undefined,
        });
    }

// handleDrop: replace `dataStr`, `tabData` and the two cross-window branches
        const dragId = foreignTabDragId(event.dataTransfer);
        if (dragId) {
            if (this.props.mode !== "right") void api.addDragEvent({ kind: "drop", dragId, targetPageId: targetId });
            event.preventDefault();
            event.stopPropagation();
            return;
        }
```

  A same-window drag with `tabData` falls through to the trait path, as today. Remove the `parseObject` and `appWindow`
  imports if nothing else in the file uses them.

- [x] `src/renderer/api/internal/GlobalEventService.ts`:

```ts
    private handleDrop = (e: DragEvent) => {
        const dragId = foreignTabDragId(e.dataTransfer);
        if (dragId) api.addDragEvent({ kind: "drop", dragId });
    };
```

  `handleDragOver` stays: it sets `dropEffect = "move"`, which the source now reads.

- [x] Docs: `doc/architecture/pages-architecture.md` (cross-window move: replace "debouncing" with the drag record),
  `doc/architecture/key-files.md` (add `page-tab-transfer.ts` to the cross-window move row).

### 2. UI-B14

- [x] `src/renderer/ui/tabs/PageTabsView.ts`, `checkScrollButtons`:

```ts
// before
            this.root.insertBefore(this.scrollRightButton.root, this.addButton.root);
// after
            // Not before the add button: board and session windows do not attach it.
            this.wrapper.after(this.scrollRightButton.root);
```

### 3. UI-B15

Each file imports `nextElementId` from `uikit/shared/element-id`.

The id stays on the button: `IconButtonView.update()` and `ButtonView.update()` write only their own `data-*` keys, and
`applyRestProps` / `setRestProp` remove only attributes that came from props (`uikit/shared/dom-props.ts`). `data-id` is
not passed as a prop.

- [x] `src/renderer/ui/tabs/PageTabSessionsButton.ts`:

```ts
// constructor, after `this.button = new IconButtonView(...)`
        this.button.root.dataset.id = nextElementId("tab-sessions");

// openPopover
            elementRef: this.button.root,
            outsideClickIgnoreSelector: `[data-id="${this.button.root.dataset.id}"]`,
```

- [x] `src/renderer/components/pipe-status/PagePipeStatusView.ts`:

```ts
// constructor, with the other trigger attributes (before `new PopoverView(this.popoverProps(false))`)
        this.trigger.dataset.id = nextElementId("pipe-status");

// popoverProps
            elementRef: this.trigger,
            outsideClickIgnoreSelector: `[data-id="${this.trigger.dataset.id}"]`,
```

- [x] `src/renderer/editors/file-diff/RevisionPickerView.ts`:

```ts
// constructor, after `const button = this.child(new ButtonView(...))`
        button.root.dataset.id = nextElementId("file-diff-picker");

// popoverProps
            elementRef: anchor,
            outsideClickIgnoreSelector: `[data-id="${anchor.dataset.id}"]`,
```

## Concerns

1. **Escape outside the source window.** Chromium reports a cancelled drag and a drop on the desktop the same way
   (`dropEffect: "none"`), and the renderer gets no key events during a native drag. Today Escape with the pointer outside
   the source window most likely opens a new window, and this plan does not change that. Check it by hand; if confirmed,
   tell the user. A fix needs a way for main to see the key and is not part of this task. Escape never moves a page into
   another existing window, because that needs a drop.
2. **`dropEffect` on Linux.** If it is reported "none" for an accepted drop, the drop still wins inside
   `TAB_DETACH_DELAY_MS` (today's behavior). If it is reported "move" for a desktop drop, detach by drag would stop
   working. Check a detach by drag on the Ubuntu VM.
3. **A drop on a left-pinned tab of another window** inserts the unpinned page among the pinned tabs
   (`movePageIn` clamps only to the right-pinned boundary). Existing behavior, not changed here.
4. The epic text "the target sends the whole request" is replaced by the drag record (see Background). The ownership
   requirement is kept. Update the epic line if the design is accepted.
5. Main process changes need an app restart, not only renderer HMR.

## Tests

The new tests of this epic are run, only them (`npm run test:ui -- --area <module> --test "<test name>"`): once on the
unfixed code, where each must fail, and once after the fix, where each must pass. So add the tests first. No unit tests.

A synthetic mouse cannot drag a tab: `window.screen.drag` blocks native drags in the app window. The UI-B6 test dispatches
`DragEvent`s in both renderers, so the real handlers, IPC and main move run. The source's `dragend` gets coordinates in the
middle of the source window, which is all the source sees when the second window overlaps it. It does **not** prove that
the OS delivers the drop to the upper window, the real `dropEffect` value (a constructed `DataTransfer` keeps "none"),
Escape, or the detach outside every window. Check those by hand.

### UI-B6: new `integration-test/tests/shell/tabs/window-move.test.mjs`

```js
import { test } from "../../../lib/context.mjs";
import { closeOwnedPages, openTextPage } from "../../helpers/shell-helpers.mjs";

const folder = "us-2492-window-move";
const tabSelector = (id) => JSON.stringify(`[data-name="page-tab"][data-page-id="${id}"]`);

const startDrag = (id) => `
    const tab = document.querySelector(${tabSelector(id)});
    const dataTransfer = new DataTransfer();
    tab.dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer }));
    window.__us2492 = { tab, dataTransfer };
    return dataTransfer.getData("application/persephone-tab");`;

const endDragOverSource = `
    const { tab, dataTransfer } = window.__us2492;
    tab.dispatchEvent(new DragEvent("dragend", { bubbles: true, dataTransfer,
        clientX: window.innerWidth / 2, clientY: window.innerHeight / 2 }));
    delete window.__us2492;
    return true;`;

const dropOnTab = (targetId, data) => `
    const dataTransfer = new DataTransfer();
    dataTransfer.setData("application/persephone-tab", ${JSON.stringify(data)});
    document.querySelector(${tabSelector(targetId)})
        .dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }));
    return true;`;

export default test("a tab dropped on a window that overlaps its own moves once; forged drag data moves nothing", async (ctx) => {
    const owned = new Set();
    let second;
    const inSecond = (path, args = []) => ctx.call(`windows[${second.index}].${path}`, args);
    try {
        const keeper = await openTextPage(ctx, folder, "keeper.txt", "stays\n");
        owned.add(keeper.id);
        const moved = await openTextPage(ctx, folder, "moved.txt", "moves\n");
        owned.add(moved.id);
        second = await ctx.call("windows.createTestWindow", []);
        const target = (await inSecond("pages.all"))[0].id;
        const sourceIndex = await ctx.app.window.windowIndex;

        const forged = JSON.stringify({ sourceWindowIndex: sourceIndex, dragId: "forged" });
        await inSecond("script.execute", [dropOnTab(target, forged)]);
        const until = Date.now() + 500;
        do {
            ctx.expect((await inSecond("pages.all")).some((page) => page.id === moved.id)).toBe(false);
        } while (Date.now() < until);

        const data = await ctx.script(startDrag(moved.id));
        await inSecond("script.execute", [dropOnTab(target, String(data))]);
        await ctx.script(endDragOverSource);

        const arrived = await ctx.waitFor(() => inSecond("pages.all"), (pages) => pages.some((page) => page.id === moved.id));
        ctx.expect(arrived.map((page) => page.id)).toEqual([moved.id, target]);
        ctx.expect((await ctx.app.pages.all).some((page) => page.id === moved.id)).toBe(false);
        owned.delete(moved.id);
    } finally {
        if (second) await ctx.call("windows.disposeTestWindow", [second.index, second.windowId]).catch(() => {});
        await closeOwnedPages(ctx, owned);
    }
}, { requires: ["windows"] });
```

Result before the fix: failed: the tab never arrived in the second window (timeout); the forged-data check passed. Ran with the old drag payload, which the test passes through unread.

Result after the fix: passed.

`ctx.script` returns parsed JSON when the text parses. If `data` arrives as an object, pass `JSON.stringify(data)`.

### UI-B14: add to `integration-test/tests/boards/lifecycle/lifecycle.test.mjs`

```js
    test("a board window with an overflowing tab strip shows both scroll buttons", async (ctx) => {
        const dir = await prepareWork(ctx, "board-window-scroll");
        let root;
        let windowIndex;
        try {
            root = await ctx.app.boards.createBoard("Blank", dir);
            const before = await ctx.call("windows.count");
            await ctx.app.boards.openBoardWindow(root);
            const count = await ctx.waitFor("windows.count", (value) => value > before, { timeout: 15000 });
            windowIndex = count - 1;
            const inWindow = (path, args = []) => ctx.call(`windows[${windowIndex}].${path}`, args);
            const overflows = () => inWindow("window.screen.evaluate", ["() => { const w = document.querySelector('[data-name=\"page-tabs-wrapper\"]'); return w.scrollWidth > w.clientWidth; }"]);
            for (let added = 0; added < 60 && !(await overflows()); added++) await inWindow("pages.addEmptyPage");
            ctx.expect(await overflows()).toBe(true);
            await ctx.waitFor(() => inWindow("window.screen.evaluate", [
                "() => document.querySelector('[data-name=\"page-tabs-scroll-right\"]')?.previousElementSibling?.getAttribute('data-name') ?? ''",
            ]), (name) => name === "page-tabs-wrapper");
        } finally {
            if (windowIndex !== undefined) {
                try { await ctx.call(`windows[${windowIndex}].window.close`); } catch { /* already closed */ }
            }
            await untrustBoard(ctx, root);
            await removeWork(ctx, dir);
        }
    }),
```

Result before the fix: failed: no `page-tabs-scroll-right` in the board window (the tab strip did overflow).

Result after the fix: passed.

### UI-B15: add to `integration-test/tests/tools/git/file-diff-revisions.test.mjs`

```js
    test("a second activation of a revision button closes its picker", async (ctx) => {
        await withDiffPage(ctx, "picker-toggle", async () => {
            const button = '[data-name="file-diff-picker-to"]';
            const open = () => ctx.app.window.screen.evaluate(
                "() => Boolean(document.querySelector('[data-name=\"file-diff-picker-to-popover\"]'))");

            await ctx.app.window.screen.click(button);
            await ctx.waitFor(open, Boolean);
            await ctx.app.window.screen.click(button);
            await ctx.waitFor(open, (shown) => !shown);

            await ctx.app.window.screen.pressKey("Enter", { target: button, focus: "focus" });
            await ctx.waitFor(open, Boolean);
            await ctx.app.window.screen.pressKey("Enter", { target: button, focus: "focus" });
            await ctx.waitFor(open, (shown) => !shown);
        });
    }, { requires: ["git"] }),
```

Result before the fix: failed: the popover stayed open after the second click.

Result after the fix: passed.

`focus: "focus"` is required: `pressKey` with a `target` clicks it first by default, so one step would toggle twice.

### UI-B15: add to `integration-test/tests/boards/sessions/sessions.test.mjs`

```js
    test("a second click on the tab's sessions button closes its popover", async (ctx) => {
        await withSessionBoard(ctx, async (_server, evaluate) => {
            await evaluate(openSession, { url: `${DECLARED}/page` });
            const button = '[data-name="tab-sessions"]';
            const open = () => ctx.app.window.screen.evaluate(
                "() => Boolean(document.querySelector('[data-name=\"tab-sessions-popover\"]'))");
            await ctx.app.window.screen.click(button);
            await ctx.waitFor(open, Boolean);
            await ctx.app.window.screen.click(button);
            await ctx.waitFor(open, (shown) => !shown);
            await evaluate("async () => { await window.__session.close(); }");
        });
    }, OPTIONS),
```

Result before the fix: failed: the popover stayed open after the second click.

Result after the fix: passed.

The pipe status trigger shows only while content loads or after a failure; no test, check by hand.

## Acceptance criteria

- [x] `npm run typecheck` and `npm run lint` pass.
- [ ] By hand, two overlapping windows: a tab dropped on the upper window (tab, then editor area) moves once.
- [ ] By hand: reorder in one window; drop on a non-overlapping window; drop on the desktop (one new window); Escape inside
  the source window does nothing; **Open in New Window** works.
- [ ] By hand: a left-pinned tab does not move to another window.
- [ ] Concern 1 checked and reported.
- [ ] A board window with many tabs shows both scroll buttons; a normal window keeps the order left, tabs, right, add.
- [ ] The sessions, pipe status and revision buttons open and close their popover by click and by keyboard.
- [x] The four tests above fail before the fix and pass after it; the results are written under each test.

## Files changed

| File | Change |
|---|---|
| `src/shared/types.ts` | `TabDragRequest` replaces `PageDragData` |
| `src/ipc/contracts/window.ts` | New request type |
| `src/ipc/main/window-handlers.ts` | Window index from the sender |
| `src/main/drag-model.ts` | One single-use drag record |
| `src/renderer/api/pages/page-tab-state.ts` | `canMoveToWindow` |
| `src/renderer/api/pages/page-tab-transfer.ts` | New: drag data format |
| `src/renderer/api/internal/GlobalEventService.ts` | Sends the drop request |
| `src/renderer/ui/tabs/PageTabView.ts` | Start, end, drop, detach |
| `src/renderer/ui/tabs/PageTabsView.ts` | Scroll-right insertion |
| `src/renderer/ui/tabs/PageTabSessionsButton.ts` | Ignore selector |
| `src/renderer/components/pipe-status/PagePipeStatusView.ts` | Ignore selector |
| `src/renderer/editors/file-diff/RevisionPickerView.ts` | Ignore selector |
| `doc/architecture/pages-architecture.md`, `doc/architecture/key-files.md` | Move mechanism |
| `integration-test/tests/shell/tabs/window-move.test.mjs` | New test |
| `integration-test/tests/boards/lifecycle/lifecycle.test.mjs` | Test |
| `integration-test/tests/boards/sessions/sessions.test.mjs` | Test |
| `integration-test/tests/tools/git/file-diff-revisions.test.mjs` | Test |

No change needed: `src/main/page-move.ts`, `src/main/board-host/`, `src/ipc/renderer-rpc.ts`,
`PagesLifecycleModel.ts`, `RendererEventsService.ts`, `RightPageTabsView.ts`, `core/traits/dnd.ts`,
`uikit/Popover/`. User guides and What's New: at epic completion (`/userdoc`).
