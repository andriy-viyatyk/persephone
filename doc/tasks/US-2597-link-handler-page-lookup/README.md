# US-2597: The page of a link handler is looked up

Epic: [EPIC-279](../../epics/EPIC-279.md). Findings: PLAT2-2 and PLAT2-B3 in
[02-board-platform.md](../../reviews/code-review-2026-12-24/02-board-platform.md).

## Goal

A link or capability request for a board goes to a tab that shows that board now, or opens one. Every request is settled, in one method, and a
tab never hands a request to a board of another root.

## Background

### Files

| File | Role today |
|------|------------|
| `src/renderer/api/capabilities/BoardCapabilityDispatcher.ts` | `boardCapabilityDispatcher`: frames, routes, "reservations" by root and by page, FIFO |
| `src/renderer/api/capabilities/board-capability-frame-adapter.ts` | `BoardCapabilityFrameAdapter`: registers the frame, `failFrame`, `dispatch`, `cancel` |
| `src/renderer/api/boards/board-page-router.ts` | `BoardPageRouter`: `findPagesByBoardRoot`, `openBoardHandlerPage`, `addBundledBoardPage` |
| `src/renderer/editors/board/frame/BoardFrameSession.ts` | `transferPort` takes the initial intent and posts the init message |
| `src/renderer/api/capabilities/open-dispatch-server.ts` | `dispatchCapabilityOpen`: calls `dispatch`, calls `cancel` on abort |
| `src/main/board/board-link-window-router.ts` | main's window choice; sends `pageId` (`selectedPageId`) |

### Verified in the current code

All claims of PLAT2-2 and PLAT2-B3 still hold:

- `reservationsByRoot` and `reservationsByPage` are cleared only by `page.disposed` or an open failure. A tab that navigated or was emptied
  (`releaseBoardFromPage` in `board-lifecycle.ts` calls `page.detach`) stays reserved.
- `drain` takes the frame by page id and never compares `frame.boardRoot`.
- `cancel` removes the route and never settles its promise.
- `bindPage` adds a `page.disposed` subscription on every bind and never removes it.

Three more defects in the same code, fixed by this task:

- `BoardFrameSession.transferPort` calls `takeInitialIntent` before `await grantBoardSourceReads`. A frame that reloads during the wait has
  consumed the intent without receiving it. The new frame is then only "expected" to answer, and the request ends by timeout.
- When `openBoardHandlerPage` returns a page that already has a reservation (single-instance board with `alwaysOpensNewPage`),
  `bindPage` overwrites `reservationsByPage` and the older queue is never drained again.
- Secondary-view adapters and sessions also call `failFrame` with the page id; only the generation check separates them from the main frame.

### Facts the design relies on

- **A board stops being shown** only through `PageModel.setMainEditor` or `PageModel.detach`. Both update `page.state`, and at that moment
  `page.mainEditor` already answers for the new content. `mainEditorChanged` is not sent for `detach`, and a `mainEditorId` selector misses a
  switch between two editors with one id, so the subscription is on the whole `page.state`.
- **The frame is unregistered** whenever its `BoardWebview` is disposed (navigation, detach, board Reload, content error, untrusted, page move,
  busy retention, where the model stays as an invisible owner) and on an in-frame reload (`retire("reload")`). `unregisterFrame` is therefore
  not a sign that the tab left the board: Reload and grant change also unregister and a new frame follows. A frame that never loaded was never
  registered and says nothing. The dispatcher asks the page.
- `PageModel.dispose()` sends `disposed` before anything else (close, page move in `PageTransfer.discard`).
- `addPage` sets the main editor, calls `onPageCreated` and inserts the page in one synchronous turn, so no other request can run between them.
- `RendererRpcServer` sends no reply for an aborted request (`if (controller.signal.aborted) return;`). Rejecting the route's promise after
  `cancel` therefore causes no second reply, and `dispatchCapabilityOpen` awaits it, so there is no unhandled rejection.

## Design

State of the dispatcher:

- `routes`: request id → route. A route is in it until it is settled.
- `openings`: root key → waiting routes. An entry exists only while the page of a board opens.
- `queues`: page id → `{ page, root, routes, release }`. Exists only while the page has unsettled requests; `release` removes both subscriptions.

Rules (owner of each: `BoardCapabilityDispatcher`; "does this page show this board" is `BoardPageRouter.hostsBoard`):

| Case | Result |
|------|--------|
| New request, opening for the root exists | joins it (two quick links share one new page) |
| New request, an open page shows the board | `selectedPageId` if it is one of them, else the first; the page is shown |
| New request, no page shows the board | opens a page; `sourceSession` marks only that new page |
| `alwaysOpensNewPage` | never looks up or joins; always opens |
| Tab shows another main editor (other file, other board, switch, busy retention) | running request: `handler-closed`; waiting ones are placed again |
| Tab is left empty (`detach`: the board was taken off on purpose) | all its requests: `handler-closed` |
| Page closed or moved to another window | all its requests: `handler-closed` (as today) |
| Board Reload, in-frame reload, grant change | running: ends as today (`RETIRE_MESSAGES`); waiting: go to the next frame |
| Frame fails (load error, registration, handshake) | the first request of the queue gets the error |
| Board never becomes ready (untrusted, content error, never loads) | main's deadline cancels; the page stays; the next link reuses it |
| `cancel` | the route's promise rejects with `cancelled` |

## Implementation plan

### 1. `src/renderer/api/boards/board-page-router.ts`

Add `hostsBoard` and build `findPagesByBoardRoot` on it:

```ts
/** Whether the page's MAIN editor runs this board now. */
hostsBoard = (page: PageModel, boardRoot: string): boolean => {
    const root = asBoardHostEditor(page.mainEditor)?.boardRoot;
    return !!root && BoardRoot.from(root).equals(boardRoot);
};

/** Open pages whose MAIN editor runs a board, in tab order. */
findPagesByBoardRoot = (boardRoot?: string): PageModel[] =>
    this.model.state.get().pages.filter((page) => boardRoot === undefined
        ? !!asBoardHostEditor(page.mainEditor)?.boardRoot
        : this.hostsBoard(page, boardRoot));
```

### 2. `src/renderer/api/capabilities/BoardCapabilityDispatcher.ts`

Keep the imports, `BoardCapabilityFrame`, `boardRootOf`, `capabilityTitle` and the export. Replace `DispatchRoute`, `PageReservation` and the
class body. `activeRequestForPage`, `takeInitialIntent`, `dispatch`, `cancel`, `registerFrame`, `unregisterFrame`, `markFrameReady` and
`failFrame` keep their signatures.

```ts
type DispatchRoute = {
    readonly registration: CapabilityRegistration;
    readonly request: IntentRequest;
    readonly root: string;
    /** Marks the page when this route opens a new one; an already open page is never marked. */
    readonly sourceSession?: SourceSessionRequest;
    readonly resolve: (value: unknown) => void;
    readonly reject: (error: CapabilityError) => void;
    queue?: PageQueue;
    active: boolean;
    /** This request created its page, so its `discardPage` may close it. */
    openedPage?: boolean;
    /** The frame whose init message carries this request. */
    handshake?: BoardCapabilityFrame;
};

/** The unsettled requests of one page that shows one board. */
interface PageQueue {
    readonly page: PageModel;
    readonly root: string;
    readonly routes: DispatchRoute[];
    release(): void;
}

class BoardCapabilityDispatcher {
    private readonly frames = new Map<string, BoardCapabilityFrame>();
    private readonly routes = new Map<string, DispatchRoute>();
    /** Requests waiting for a board page that is still opening, by root key. */
    private readonly openings = new Map<string, DispatchRoute[]>();
    private readonly queues = new Map<string, PageQueue>();

    registerFrame(frame: BoardCapabilityFrame): void {
        this.frames.set(frame.pageId, frame);
    }

    unregisterFrame(...)   // unchanged

    takeInitialIntent(pageId: string): IntentRequest | undefined {
        const queue = this.queues.get(pageId);
        const route = queue?.routes[0];
        const frame = queue && this.frameFor(queue);
        if (!route || !frame || route.active) return undefined;
        route.handshake = frame;
        return route.request;
    }

    /** `selectedPageId` is main's link-handler page choice; it is used only while it is still a page of this board here. */
    dispatch(registration, request, selectedPageId?, sourceSession?): Promise<unknown> {
        const root = boardRootOf(registration);
        if (!root) { /* reject `no-handler`, as today */ }
        return new Promise((resolve, reject) => {
            const route: DispatchRoute = { registration, request, root, sourceSession, resolve, reject, active: false };
            this.routes.set(request.requestId, route);
            this.place(route, selectedPageId);
        });
    }

    cancel(registration: CapabilityRegistration, requestId: string): void {
        const route = this.routes.get(requestId);
        if (!route || route.registration !== registration) return;
        const queue = route.queue;
        if (route.active && queue) {
            try { this.frames.get(queue.page.id)?.cancel(requestId); } catch { /* best effort */ }
        }
        this.settle(route, new CapabilityError("cancelled", "Capability invocation was cancelled."));
        if (queue) this.drain(queue);
    }

    activeRequestForPage(pageId: string): string | undefined {
        const route = this.queues.get(pageId)?.routes[0];
        return route?.active ? route.request.requestId : undefined;
    }

    markFrameReady(pageId: string, generation: number): void {
        const queue = this.queues.get(pageId);
        if (queue && this.frames.get(pageId)?.generation === generation) this.drain(queue);
    }

    failFrame(pageId: string, generation: number, error: CapabilityError): void {
        const queue = this.queues.get(pageId);
        if (!queue || this.frameFor(queue)?.generation !== generation) return;
        this.settle(queue.routes[0], error);
    }

    private place(route: DispatchRoute, selectedPageId?: string): void {
        if (!route.registration.alwaysOpensNewPage) {
            const waiting = this.openings.get(BoardRoot.from(route.root).key);
            if (waiting) { waiting.push(route); return; }
            const shown = pages.boardPageRouter.findPagesByBoardRoot(route.root);
            const page = shown.find((candidate) => candidate.id === selectedPageId) ?? shown[0];
            if (page) {
                pages.navigation.showPage(page.id);
                this.enqueue(page, route);
                return;
            }
        }
        this.openPage(route);
    }

    private openPage(opener: DispatchRoute): void {
        const key = BoardRoot.from(opener.root).key;
        const waiting = [opener];
        if (!opener.registration.alwaysOpensNewPage) this.openings.set(key, waiting);
        const closeOpening = (): void => {
            if (this.openings.get(key) === waiting) this.openings.delete(key);
        };
        let bound = false;
        const bind = (page: PageModel): void => {
            if (bound) return;
            bound = true;
            closeOpening();
            for (const route of waiting) {
                if (this.routes.get(route.request.requestId) === route) this.enqueue(page, route);
            }
        };
        void pages.boardPageRouter.openBoardHandlerPage(
            opener.root,
            capabilityTitle(opener.registration, opener.request),
            (page) => { opener.openedPage = true; bind(page); },
            opener.sourceSession,
        ).then(bind).catch((error: unknown) => {
            closeOpening();
            const normalized = toCapabilityError(error, "The board request failed.");
            for (const route of waiting) this.settle(route, normalized);
        });
    }

    private enqueue(page: PageModel, route: DispatchRoute): void {
        let queue = this.queues.get(page.id);
        if (!queue) {
            const created: PageQueue = { page, root: route.root, routes: [], release: () => { offClosed(); offState(); } };
            const offClosed = page.disposed.subscribe(() => this.endQueue(created, "The capability handler page was closed."));
            const offState = page.state.subscribe(() => this.checkShown(created));
            this.queues.set(page.id, created);
            queue = created;
        }
        route.queue = queue;
        queue.routes.push(route);
        this.drain(queue);
    }

    /** The tab may show something else now; an empty tab means the board was taken off on purpose. */
    private checkShown(queue: PageQueue): void {
        if (this.queues.get(queue.page.id) !== queue || pages.boardPageRouter.hostsBoard(queue.page, queue.root)) return;
        this.endQueue(queue, "The capability handler page no longer shows the board.", !!queue.page.mainEditor);
    }

    private endQueue(queue: PageQueue, message: string, replaceWaiting = false): void {
        for (const route of [...queue.routes]) {
            if (!replaceWaiting || route.active) {
                this.settle(route, new CapabilityError("handler-closed", message));
                continue;
            }
            this.unqueue(route);
            route.openedPage = false;
            // Not inside the page's own state dispatch: placing shows or opens a page.
            queueMicrotask(() => {
                if (this.routes.get(route.request.requestId) === route) this.place(route);
            });
        }
    }

    /** The page's frame, only while it runs the queue's board. */
    private frameFor(queue: PageQueue): BoardCapabilityFrame | undefined {
        const frame = this.frames.get(queue.page.id);
        return frame && BoardRoot.from(queue.root).equals(frame.boardRoot) ? frame : undefined;
    }

    private drain(queue: PageQueue): void {
        const route = queue.routes[0];
        const frame = this.frameFor(queue);
        if (!route || route.active || !frame?.ready) return;
        route.active = true;
        void frame.dispatch(route.request, route.handshake === frame).then(
            (value) => this.finishRoute(route, value),
            (error: unknown) => {
                const queue = route.queue;
                this.settle(route, toCapabilityError(error, "The board request failed."));
                if (queue) this.drain(queue);
            },
        );
    }

    private finishRoute(route: DispatchRoute, value: unknown): void {
        const queue = route.queue;
        if (!queue || this.routes.get(route.request.requestId) !== route) return;
        const outcome = value && typeof value === "object" ? value as CapabilityOutcome : { result: value };
        // A page that other requests wait for is kept.
        const closes = !!outcome.discardPage && !!route.openedPage && queue.routes.length === 1;
        this.settle(route, undefined, {
            ...(closes ? {} : { pageId: queue.page.id }),
            ...(Object.prototype.hasOwnProperty.call(outcome, "result") ? { result: outcome.result } : {}),
            ...(outcome.discardPage ? { discardPage: true } : {}),
        });
        if (closes) void queue.page.close();
        else this.drain(queue);
    }

    /** The one place a request ends. */
    private settle(route: DispatchRoute, error?: CapabilityError, outcome?: unknown): void {
        if (this.routes.get(route.request.requestId) !== route) return;
        this.routes.delete(route.request.requestId);
        this.unqueue(route);
        if (error) route.reject(error);
        else route.resolve(outcome);
    }

    private unqueue(route: DispatchRoute): void {
        const queue = route.queue;
        if (!queue) return;
        route.queue = undefined;
        queue.routes.splice(queue.routes.indexOf(route), 1);
        if (queue.routes.length) return;
        this.queues.delete(queue.page.id);
        queue.release();
    }
}
```

The `outcome.pageId` branch of today's result assembly is dropped: `projectIntent` in the adapter never passes a page id.

### 3. `src/renderer/editors/board/frame/BoardFrameSession.ts`, `transferPort`

Take the intent after the last `await`, in the same turn as the post:

```ts
// before
const initialIntent = pageId && this.isMain ? boardCapabilityDispatcher.takeInitialIntent(pageId) : undefined;
const init: BoardPortInitMsg = { ..., ...(initialIntent ? { intent: initialIntent } : {}) };
...
init.voiceTypingAutoStopSilenceMs = ...;
contentWindow.postMessage(init, `board://${host}`, [port]);

// after (no `initialIntent` before the await, no `intent` in the literal)
init.voiceTypingAutoStopSilenceMs = ...;
const intent = pageId && this.isMain ? boardCapabilityDispatcher.takeInitialIntent(pageId) : undefined;
if (intent) init.intent = intent;
contentWindow.postMessage(init, `board://${host}`, [port]);
```

In the `catch`, call `failFrame` only for the main frame: `if (this.isMain && pageId) boardCapabilityDispatcher.failFrame(pageId, ...)`.
`deliveredListeners` stays right after the post, so `markFrameReady` runs `drain` in the same turn and the handshake request becomes active.

### 4. `src/renderer/api/capabilities/board-capability-frame-adapter.ts`

`failFrame` only from the main frame:

- `onRetire`: `if (reason === "load-error" && pageId && this.isMain)`.
- `onRegistrationFailed`: `if (pageId && this.isMain)`.

### 5. `src/shared/board-bridge-version.ts`

Raise `BOARD_BRIDGE_VERSION` to the next version. `window.persephone` does not change; behavior that a board notices does. History line:

> next version makes a capability request (and so a link) reach only a tab that shows the board now: a request still waiting when the tab
> changes goes to another tab of the board or a new one, a running one ends with handler-closed; a waiting request can arrive with the startup
> message (persephone.intent.get()); discardPage keeps a page that has further requests waiting; window.persephone is unchanged.

### 6. Documents (text written with the change or at the end of the epic)

- `assets/guides/agents/boards/bridge-versions.md`: paragraph for the next version; no `minBridgeVersion` needed.
- `assets/guides/agents/boards/capability-handlers.md`: a tab that stops showing the board; `discardPage` with waiting requests.
- `doc/architecture/capabilities.md`: the dispatcher paragraph ("Routes to a page are reserved..."): look-up, openings, per-page queue, end rules.
- `doc/architecture/key-files/capabilities.md`: dispatcher row: "page look-up per request, per-page FIFO, one settle path".

No new or changed i18n message. The two error texts are capability errors, which are plain English like the existing ones.

### Published boards

`C:\projects\persephone-boards\boards` (read only): `cert-viewer` and `terminal` declare `alwaysOpensNewPage`; `theme-editor` and `wake-word`
reuse their page. They read requests with `persephone.intent.onRequest` (some also `intent.get()`), which covers both delivery ways. None breaks.

## Tests

New module `integration-test/tests/boards/link-handlers/link-handler-pages.test.mjs` (its own folder, so `--area boards/link-handlers`
runs it alone). Move `isBoardPage`, `waitForBoardPage`, `closeBoardPages`,
`cleanup`, `boardList` and `receivedBy` from `link-handlers.test.mjs` to `integration-test/tests/boards/helpers.mjs` and import them in both.
Use `fixtureBoard`, `trustFixtureBoard`, `openBoardPage`, `closeBoardPage`, `untrustBoard` from `tests/helpers/boards.mjs`. Every test closes,
by id, the tabs it left without a board.

New fixture `integration-test/fixtures/boards/link-handler-hold/` (`board-manifest.json` like `link-handler`, permissions all off,
`minBridgeVersion` "1.70.0", capability `test.linkhold.open` v1, no `linkHandlers`; `index.html`; `app.js`):

- `onRequest` plus `intent.get()`, deduplicated by `requestId`; records `payload.url`.
- A URL starting `lhhold://wait.` is kept in a map and not answered; any other is resolved at once.
- AiVision members: `received()`, `release(url, discardPage)`. It answers first and resolves the kept request in a `setTimeout`, else a
  discarded page takes the answer to `release` with it.

Invocations run as not-awaited `ctx.script` calls that return `"ok"` or `e.code`:
`app.capabilities.invoke("test.linkhold.open", { url }, { version: 1, deadlineMs: 15000 })`.

| # | Test name | Steps | Assertion | Why it fails today |
|---|-----------|-------|-----------|--------------------|
| 1 | a link after the board's tab shows another file opens the board again | trust `link-handler`; `pages.openUrl("lhdb://one")`; `pages.navigatePageTo(pageId, <work>.txt)`; `openUrl("lhdb://two")` | `openUrl` is `ok`; a board page with another id has `received()` = `lhdb://two`; the old tab keeps the text | `openUrl` answers `ok`, but no board page appears |
| 2 | a tab that shows another board never gets the link | same, but navigate the tab to a written `.us2094` file (`extensions/ext-board` trusted), wait for its frame; `openUrl("lhdb://two")` | new handler page received `two`; in the old tab `window.persephone.intent.get()?.payload?.url ?? null` is `null` | the ext-board frame receives the request |
| 3 | a link after the tab was left empty opens the board again | `openUrl`; `boards.unregisterBoard(root)` (tab stays, empty); trust again; `openUrl` | new board page receives the second URL | the reservation still names the empty tab |
| 4 | a waiting request follows the board, the running one ends | invoke `wait.a`, wait until received; invoke `b`; navigate the tab to a text file | `a` returns `handler-closed`; `b` returns `ok`; a new page's `received()` is `[b]` | `b` stays queued on the old tab and ends with `timeout`, not `ok` (the `a` assertion passes today) |
| 5 | discardPage keeps a page that another request waits for | invoke `wait.a`; invoke `wait.b`; `release(a, true)`; `release(b, false)` | both `ok`; after `a` the page is still open; it received `a` and `b` | the page is closed although `b` waits for it |
| 6 | a board reload ends the running request and keeps the waiting one (guard) | invoke `wait.a`; invoke `b`; `editor.reload()` | `a` is an error, `b` is `ok`, one page of the board | passes today; guards the new frame check |

In tests 4 to 6 the second invoke is issued before the next test call; the IPC round trips of that call give it time to queue.

Not tested: the reload during the handshake (no way to time it from outside), and that `cancel` settles its promise (nothing outside the
renderer observes it; the caller is already rejected by main).

Run only the new module and the existing link tests:
`npm run test:ui -- --area boards/link-handlers` and `npm run test:ui -- --area boards/extensions --test "link"`.

## Test results

On the unfixed code, 2026-12-24, dev target, 0 skipped.

| Test | Result | Reason |
|------|--------|--------|
| a link after the board's tab shows another file opens the board again | fails | no board page appears within 20 s (`openUrl` had answered `ok`) |
| a tab that shows another board never gets the link | fails | the ext-board frame has `intent.get().payload.url` = `lhdb://two` |
| a link after the tab was left empty opens the board again | fails | no board page appears within 20 s |
| a waiting request follows the board and the running one ends | fails | the waiting request ends with `timeout` (the running one already ends `handler-closed`) |
| discardPage keeps a page that another request waits for | fails | after the first request no page of the board is open |
| a board reload ends the running request and keeps the waiting one (guard) | passes | |

The helpers moved to `tests/boards/helpers.mjs`: the 8 existing tests with "link" in their name pass (`--area boards/extensions --test "link"`);
the other tests of `link-handlers.test.mjs` were not run.

After the fix, 2026-12-24, dev target, 0 skipped, `npm run typecheck` and `npm run lint` clean. Implemented as designed; bridge version 1.84.0.

| Run | Result |
|-----|--------|
| `--area boards/link-handlers` (the six tests above) | 6 passed |
| `--area boards/extensions --test "link"` | 8 passed |
| the other tests of `link-handlers.test.mjs`, one run each by name | 9 passed (all 15 tests of the module now run) |

The guide `capability-handlers.md` and the `doc/architecture` texts are written at the end of the epic.

## Concerns and decisions

- **Waiting requests are placed again, running ones end.** A request not yet given to a board has had no effect, so opening the board for it is
  safe. A running one may have had effects and intents are at-most-once.
- **An empty tab rejects everything.** `detach` of a board is used by Unregister, Update, Rename and Delete (and by a failed load retry).
  Opening the board again at that moment would reopen a folder that is about to change.
- **A closed or moved page rejects everything**, as today. A new page in the old window after a move would surprise the user.
- **Busy board.** A busy board kept as an invisible owner is not "shown", so a new request opens another page. The hidden owner keeps its jobs.
  Switching the old tab back is not part of this task.
- **Privacy.** Today's rule stays: a link from a private page may reuse an open normal board page, and only a newly opened page is marked with
  `sourceSession`. A request that joins an opening gets the marking of the request that opened it. Routed content is still given only to
  bundled boards (`CapabilitiesClient.bundledProvider`). No change here.
- **Which page, when several show the board.** `selectedPageId`, else the first in tab order, for every request. Today the first chosen page
  stays chosen until it closes; with stable tab order the result is the same except after tabs are moved.
- **Never-ready board.** No second timer: main's deadline is the owner of the end of a request.
- **Main needs no change.** `BoardLinkWindowRouter` counts live main frames only, so a tab that left the board is not selected.
- **Risk.** `page.state` changes often; `checkShown` is two comparisons and the subscription exists only while the page has requests.

## Acceptance criteria

- A link after the tab moved on (other file, other board, emptied) opens the board and succeeds; the other board never sees the payload.
- Two quick links share one new page; `alwaysOpensNewPage` gives one page per request (the existing `link-handlers` tests stay green).
- Every route ends through `settle`; `cancel` rejects its promise.
- No subscription to a page outlives its queue.
- The dispatcher has no `reservationsByRoot`, `reservationsByPage` or `initialIntentByPage`, and is shorter than today.
- `npm run typecheck`, `npm run lint`, the new and the existing link-handler tests pass.

## Files changed

| File | Change |
|------|--------|
| `src/renderer/api/capabilities/BoardCapabilityDispatcher.ts` | openings and per-page queues, `settle`, root check |
| `src/renderer/api/boards/board-page-router.ts` | `hostsBoard`; `findPagesByBoardRoot` uses it |
| `src/renderer/editors/board/frame/BoardFrameSession.ts` | intent taken at the post; `failFrame` from main only |
| `src/renderer/api/capabilities/board-capability-frame-adapter.ts` | `failFrame` from main only |
| `src/shared/board-bridge-version.ts` | next version and history line |
| `assets/guides/agents/boards/bridge-versions.md`, `capability-handlers.md` | behavior |
| `doc/architecture/capabilities.md`, `doc/architecture/key-files/capabilities.md` | behavior |
| `integration-test/tests/boards/link-handlers/link-handler-pages.test.mjs` | new |
| `integration-test/tests/boards/helpers.mjs`, `tests/boards/extensions/link-handlers.test.mjs` | shared link helpers |
| `integration-test/fixtures/boards/link-handler-hold/` | new |

## Files that need no change

`open-dispatch-server.ts`, `CapabilitiesClient.ts`, `capability-error.ts`, `board-frame-composition.ts`, `board-host-router.ts`,
`BoardFrameEndpoint.ts`, `board-frame-retire-messages.ts`, `board-shim/capability-api.ts`, `board-lifecycle.ts`, `PageModel.ts`,
`main/capability/capability-router.ts`, `main/board/board-link-window-router.ts`, `main/ipc/renderer-rpc.ts`, `renderer/api/renderer-rpc.ts`.
