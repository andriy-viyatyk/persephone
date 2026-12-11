# US-2395: One owner for guest-message routing

**Epic:** [EPIC-247: Browser editor collaborators](../../epics/EPIC-247.md) (finding BRW-9,
[area report 04](../../reviews/refactoring-2026-12/04-browser.md))
**Status:** Planned. Runs after US-2394 (tab lifetime) and before US-2396 (navigation model); all three edit
`BrowserWebviewModel` and `BrowserEditor`.

## Goal

Every parsed guest message goes through one router that takes the full `GuestMessage` union and switches on it
exhaustively. The fullscreen and pointer-lock notice state (which kind is showing, the origin, per tab) lives in a
model that the view only renders, and notification focus is one object owned by the model side, not built in every
webview view.

## Background

### What is split today (verified against the code)

`BrowserWebviewItemView.onMount` (`src/renderer/editors/browser/BrowserWebviewItemView.ts`) parses each guest
`ipc-message` with `parseGuestMessage` and then decides what two messages mean itself:

- `pointer-lock`: `this.notice.show("pointer-lock", originLabel(this.props.tab.url))` or `this.notice.hide("pointer-lock")`.
- `notification-click`: `this.notificationFocus.show(this.tabId, this.webview)`. `BrowserNotificationFocus`
  (`browser-notification-focus.ts`) is built per view in the view constructor; its `show` calls
  `api.showWindowPage(...)` and `this.model.tabs.switchTab(tabId)`. That is model behaviour.

Everything else goes to `BrowserWebviewModel.handleGuestMessage(tabId, msg, frameId)`, whose parameter had to be
narrowed to `Exclude<GuestMessage, { channel: "pointer-lock" }>`. That narrowing only compiles because the
notification-click message is **not** in `GuestMessage`: `src/ipc/browser-guest-messages.ts` declares it as a separate
`NotificationClickGuestMessage` and exports `ParsedGuestMessage = GuestMessage | NotificationClickGuestMessage`.
`sendToHost` and `parseGuestMessage` use `ParsedGuestMessage`. Grep confirms `GuestMessage`, `ParsedGuestMessage` and
`NotificationClickGuestMessage` are used only in that file, `BrowserWebviewModel.ts` and the view (the preload calls
`sendToHost(ipcRenderer, { channel: ... })` with object literals and imports no type by name).

The HTML fullscreen notice is driven the same way from the view: `enter-html-full-screen` /
`leave-html-full-screen` webview events call `setHtmlFullscreen`, which calls `notice.show("fullscreen", originLabel(...))`
or `notice.hide("fullscreen")`. The view also owns the `htmlFullscreen` flag, the `data-html-fullscreen` wrapper
attribute, a `ResizeObserver` (leave fullscreen when the webview collapses to 0x0) and a capturing `keydown` listener
(Escape sends `guest.exitHtmlFullscreen`). Those are DOM and presentation concerns and stay in the view.

`BrowserExclusiveAccessNotice` (a `VanillaView`) holds the state today in its DOM: `root.dataset.kind` is the only
record of "which kind is showing", `hide(kind)` reads it, and it owns the 4 s `hideTimer`
(`EXCLUSIVE_ACCESS_NOTICE_MS = 4000`) and the top-layer popover restacking (`restack`, on `fullscreenchange`).
Show text: `t("browser.fullscreenNotice" | "browser.pointerLockNotice", { origin })`, with `t("browser.exclusiveAccessThisPage")`
standing in when the origin is empty.

Details that matter for the plan:

- One notice element exists per webview view, so state is per tab. There is one slot per tab: a later `show` replaces
  the kind, and `hide(kind)` does nothing unless that kind is the one showing. Every `show` restarts the 4 s timer.
- The origin is `originLabel(tab.url)` read when the notice is shown (the text does not change afterwards).
- `BrowserNotificationFocus.isCurrent(tabId, webview)` requires the page id captured at construction to equal
  `model.page?.id`, the tab to exist, `webview.isConnected`, `model.webview.isRegistered(tabId)` and
  `model.webview.get(tabId) === webview`. The `webview` argument comes from the view that received the event, so an
  event from a replaced (stale) webview is ignored. `EditorModel.page` is a plain field assigned by `setPage`, so it
  is `null` while the editor constructor runs: the page id cannot be captured at editor construction.
- `BoardNotificationFocus` (`src/renderer/editors/board/frame/board-notification-focus.ts`) is a near-copy for boards.
  It is not touched here (see Concerns 8).

### Patterns to follow

- `BrowserFindModel` (`BrowserFindModel.ts`): a small collaborator class with `readonly state = new TComponentState<...>`,
  arrow-property commands, constructed with the editor; the view reads it through `this.bind(model.find.state, selector, apply)`.
- `PageInitFeature` / `BrowserTestRun`: a per-tab collaborator that subscribes to `BrowserEditor.onTabReleased(handler)`
  in its constructor and drops that tab's entry. US-2394 makes this (`tabReleased`) the one release path; this task
  subscribes through it and never adds a step to `BrowserEditor.releaseTab` or `BrowserWebviewModel.detach`
  (guardrail 11).
- `doc/standards/model-view-pattern.md`: model holds state and behaviour, view renders; selectors return direct
  references or plain objects (never fresh arrays); `bind` applies the current value immediately on mount; repeated
  commands that must re-fire a view use a monotonic token.

## Design decisions (resolved)

1. **Message type.** Fold `notification-click` into `GuestMessage` and delete `NotificationClickGuestMessage` and
   `ParsedGuestMessage`. `sendToHost` and `parseGuestMessage` take and return `GuestMessage`. This is a type-only
   change to a shared file (no runtime channel, payload or parse change), so the preload and the wire format are
   untouched. Reason: the router must switch exhaustively over the full union, and keeping a second union type is
   the cause of the `Exclude<...>` narrowing.
2. **One router.** New `BrowserGuestMessageRouter` (`src/renderer/editors/browser/BrowserGuestMessageRouter.ts`), owned by
   `BrowserWebviewModel` as `readonly guestMessages`. It holds the exhaustive `switch` (moved from
   `handleGuestMessage`, plus the two cases the view had). The view calls
   `this.model.webview.guestMessages.handle(tabId, msg, frameId, this.webview)` and has no `switch`. Reason for a
   router instead of growing `handleGuestMessage`: `BrowserWebviewModel.ts` is 349 lines and a god file; guardrail 3
   says it only shrinks. Moving the method out removes about 29 lines and adds 3.
3. **Exclusive-access state.** New `BrowserExclusiveAccessModel`
   (`src/renderer/editors/browser/BrowserExclusiveAccessModel.ts`), one per editor, state keyed by internal tab id,
   owned by `BrowserWebviewModel` as `readonly exclusiveAccess` (reached from the view as
   `model.webview.exclusiveAccess`). It is a webview-side concern (it is fed by guest events and rendered next to the
   webview), and owning it there keeps `BrowserEditor.ts` from growing (US-2396 must shrink that file). A new field on
   `BrowserEditor` was rejected for that reason. It subscribes to `editor.onTabReleased` in its constructor; the per-tab
   release also covers editor dispose once US-2394 emits per live tab (see Step 5 for the fallback). `own()` on `TModel` is protected, so a collaborator
   cannot register with the editor store directly; an owner calling the child's `dispose()` is the existing pattern
   in `BrowserEditor.dispose`.
4. **Fullscreen state also goes through the model.** Fullscreen and pointer-lock share one notice slot with one
   "which kind wins" rule today; splitting them between the model (pointer-lock) and the DOM (fullscreen) would keep
   half of the rule in the view. The view keeps listening to the DOM events and calls
   `exclusiveAccess.show(tabId, "fullscreen")` / `hide(tabId, "fullscreen")`; it keeps `htmlFullscreen`, the wrapper
   attribute, the `ResizeObserver` and the Escape listener, because those read DOM geometry and key events.
5. **The 4 s auto-hide timer lives in the model.** State must be truthful: if the view hid the notice by itself, the
   model would still say "pointer-lock is showing", and `hide(kind)` and a re-created view would act on stale data.
   The model keeps one timer per tab, restarts it on every `show` (as today), clears it on `hide` and on tab release.
   Top-layer popover restacking stays in the view (`BrowserExclusiveAccessNotice`), because it is `document`
   fullscreen/popover DOM work. The constant `EXCLUSIVE_ACCESS_NOTICE_MS` moves with the timer.
6. **Notification focus.** `BrowserNotificationFocus` is owned by the router (constructed once in the router
   constructor), not per view and not a new `BrowserEditor` field (same size argument as 3). Its constructor stops
   capturing `page?.id` and stops calling `api.getWindowIndex()` eagerly; the page id is read and the window index is
   fetched on every click, with no cached index (see the snippet). It receives the webview that raised the event, so the stale-webview guard keeps working.

## Implementation plan

### Step 1. Fold the notification-click message into `GuestMessage`

File: `src/ipc/browser-guest-messages.ts`.

- [x] Add the member to the union and delete the two extra types.

Before:

```ts
    | { channel: typeof BrowserGuestMessageChannel.pointerLock; payload: { locked: boolean } };

export interface NotificationClickGuestMessage {
    channel: typeof BrowserGuestMessageChannel.notificationClick;
}

export type ParsedGuestMessage = GuestMessage | NotificationClickGuestMessage;
```

After:

```ts
    | { channel: typeof BrowserGuestMessageChannel.pointerLock; payload: { locked: boolean } }
    | { channel: typeof BrowserGuestMessageChannel.notificationClick };
```

- [x] `sendToHost(transport, msg: GuestMessage)` and `parseGuestMessage(...): GuestMessage | undefined` (replace the
  two `ParsedGuestMessage` mentions). The `sendToHost` no-payload branch and the `parseGuestMessage` `case` already
  list `notificationClick`; no runtime edit.
- [x] Grep `src/` for `ParsedGuestMessage` and `NotificationClickGuestMessage`: expect no hits left (only this file
  defined or used them).

### Step 2. `BrowserNotificationFocus` resolves page and window lazily

File: `src/renderer/editors/browser/browser-notification-focus.ts`. Behaviour kept: ignore a click from a stale
webview, a disconnected webview, an unregistered guest, a released tab or a page that changed while the window index
was being fetched.

- [x] Replace the constructor-time `pageId` / `windowIndex` with lazy resolution; `show` takes the page id at click time.

Before:

```ts
constructor(private readonly model: BrowserEditor) {
    this.pageId = model.page?.id;
    this.windowIndex = api.getWindowIndex().then((index) => {
        this.resolvedWindowIndex = index;
        return index;
    });
}

show(tabId: string, webview: Electron.WebviewTag): void {
    if (!this.isCurrent(tabId, webview)) return;
    const windowIndex = this.resolvedWindowIndex;
    if (windowIndex !== undefined) { this.present(windowIndex, tabId, webview); return; }
    void this.windowIndex.then((index) => this.present(index, tabId, webview));
}
```

After:

```ts
constructor(private readonly model: BrowserEditor) {}

show(tabId: string, webview: Electron.WebviewTag): void {
    const pageId = this.model.page?.id;
    if (!pageId || !this.isCurrent(tabId, webview, pageId)) return;
    // No cache: a click is rare, and a cached index could go stale if the editor outlives a window move.
    void api.getWindowIndex().then(
        (index) => this.present(index, tabId, webview, pageId),
        (): undefined => undefined,
    );
}
```

`present(windowIndex, tabId, webview, pageId)` re-checks `isCurrent(tabId, webview, pageId)` and then runs the same
`void api.showWindowPage(windowIndex, pageId); this.model.tabs.switchTab(tabId);`. `isCurrent` keeps every existing
condition (`this.model.page?.id === pageId`, tab exists, `webview.isConnected`, `isRegistered`, `get(tabId) === webview`).
Update the file's doc comment ("one per editor, owned by the guest-message router").

### Step 3. `BrowserExclusiveAccessModel` (new)

File: `src/renderer/editors/browser/BrowserExclusiveAccessModel.ts`.

- [x] Create it. Move `EXCLUSIVE_ACCESS_NOTICE_MS` and the `ExclusiveAccessKind` type here (the view imports the type
  from the model; no import goes the other way).

```ts
import { TComponentState } from "../../core/state/state";
import { originLabel } from "../../../shared/origin-label";
import type { BrowserEditor } from "./BrowserEditor";

/** How long the notice stays up after a page enters fullscreen or locks the pointer (Chrome's exit bubble is similar). */
const EXCLUSIVE_ACCESS_NOTICE_MS = 4000;

export type ExclusiveAccessKind = "fullscreen" | "pointer-lock";

export interface ExclusiveAccessNotice {
    kind: ExclusiveAccessKind;
    /** `originLabel(tab.url)` when the notice was raised; "" when the page has none. */
    origin: string;
    /** Monotonic token: a repeated `show` of the same kind must re-fire the view and restart its popover. */
    revision: number;
}

interface BrowserExclusiveAccessState { byTab: Record<string, ExclusiveAccessNotice>; }

/** Which exclusive-access notice each tab shows: one slot per tab, auto-hidden after a few seconds. */
export class BrowserExclusiveAccessModel {
    readonly state = new TComponentState<BrowserExclusiveAccessState>({ byTab: {} });
    private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
    private revision = 0;

    constructor(private readonly model: BrowserEditor) {
        model.onTabReleased((tabId) => this.hide(tabId));   // US-2394's single release path
    }

    show = (tabId: string, kind: ExclusiveAccessKind): void => {
        const tab = this.model.findTab(tabId);
        if (!tab) return;
        const notice = { kind, origin: originLabel(tab.url), revision: ++this.revision };
        this.state.update((state) => { state.byTab[tabId] = notice; });
        clearTimeout(this.timers.get(tabId));
        this.timers.set(tabId, setTimeout(() => this.hide(tabId), EXCLUSIVE_ACCESS_NOTICE_MS));
    };

    /** Hide the tab's notice; with `kind`, only when it is the one showing. */
    hide = (tabId: string, kind?: ExclusiveAccessKind): void => {
        const current = this.state.get().byTab[tabId];
        if (!current || (kind && current.kind !== kind)) return;
        clearTimeout(this.timers.get(tabId));
        this.timers.delete(tabId);
        this.state.update((state) => { delete state.byTab[tabId]; });
    };

    dispose = (): void => {
        for (const timer of this.timers.values()) clearTimeout(timer);
        this.timers.clear();
    };
}
```

Implementer checks: `TComponentState.update` mutates a draft the way `BrowserFindModel` and `BrowserEditor.updateTab` use it
(`delete` on a record key is fine for that draft style; if the draft helper rejects `delete`, build the new `byTab` object
with a spread and `state.set`). `hide(tabId)` with no `kind` on a tab with no entry returns early, so `onTabReleased`
for an ordinary tab does nothing.

### Step 4. `BrowserExclusiveAccessNotice` becomes a pure renderer

File: `src/renderer/editors/browser/BrowserExclusiveAccessNotice.ts`.

- [x] Remove `EXCLUSIVE_ACCESS_NOTICE_MS`, `ExclusiveAccessKind` (import the type from the model), `hideTimer`, the
  `own(() => clearTimeout(...))`, and the public `show` / `hide`. Add one method; keep `onMount` (`fullscreenchange`
  -> `restack`) and `restack` unchanged.

Before: `show(kind, origin)` sets dataset/text/hidden, restacks, and arms the timer; `hide(kind?)` compares
`root.dataset.kind`, clears the timer, hides, restacks.

After:

```ts
/** Draw the model's notice for this tab, or hide the element when there is none. */
render(notice: ExclusiveAccessNotice | undefined): void {
    if (!notice) {
        if (this.root.hidden) return;
        this.root.hidden = true;
        this.restack();
        return;
    }
    const name = notice.origin || t("browser.exclusiveAccessThisPage");
    this.root.dataset.kind = notice.kind;
    this.root.textContent = notice.kind === "fullscreen"
        ? t("browser.fullscreenNotice", { origin: name })
        : t("browser.pointerLockNotice", { origin: name });
    this.root.hidden = false;
    this.restack();
}
```

Update the class comment ("state lives in `BrowserExclusiveAccessModel`; this view draws it and keeps it above a
fullscreen webview"). `data-name="browser-exclusive-access-notice"`, `data-exclusive-access-notice`, `role="status"`
and `data-kind` stay byte-identical (the facade descriptor and `BrowserView.css` select on them).

### Step 5. The router (new) and `BrowserWebviewModel`

File: `src/renderer/editors/browser/BrowserGuestMessageRouter.ts`.

- [x] Create it with the moved switch plus the two cases the view had:

```ts
export class BrowserGuestMessageRouter {
    private readonly notificationFocus: BrowserNotificationFocus;

    constructor(private readonly model: BrowserEditor) {
        this.notificationFocus = new BrowserNotificationFocus(model);
    }

    /** `source` is the webview that raised the message; only the notification click uses it (stale-guest guard). */
    handle(tabId: string, msg: GuestMessage, frameId: [number, number], source: Electron.WebviewTag): void {
        switch (msg.channel) {
            case BrowserGuestMessageChannel.pageTitle: ...            // moved verbatim from handleGuestMessage
            case BrowserGuestMessageChannel.pageFavicon: ...          // uses this.model.webview.get(tabId)
            case BrowserGuestMessageChannel.pointerDown: ...          // dismissOverlays(this.model.webview.get(tabId))
            case BrowserGuestMessageChannel.showFindBar: ...
            case BrowserGuestMessageChannel.hideFindBar: ...
            case BrowserGuestMessageChannel.clickedImages: ...
            case BrowserGuestMessageChannel.translationUnits:
            case BrowserGuestMessageChannel.translationReady: ...
            case BrowserGuestMessageChannel.pointerLock:
                if (msg.payload.locked) this.model.webview.exclusiveAccess.show(tabId, "pointer-lock");
                else this.model.webview.exclusiveAccess.hide(tabId, "pointer-lock");
                return;
            case BrowserGuestMessageChannel.notificationClick:
                this.notificationFocus.show(tabId, source); return;
            default: { const exhaustive: never = msg; return exhaustive; }
        }
    }
}
```

The bodies of the first seven cases are copied unchanged from `BrowserWebviewModel.handleGuestMessage`; the
`this.get(tabId)` calls become `this.model.webview.get(tabId)`.

File: `src/renderer/editors/browser/BrowserWebviewModel.ts`.

- [x] Delete `handleGuestMessage` (lines ~238-266). Remove the imports that become unused: `BrowserGuestMessageChannel`,
  `type GuestMessage` (`src/ipc/browser-guest-messages`) and `dismissOverlays` (its only use was the `pointerDown` case;
  grep the file after the edit).
- [x] Add the two owned collaborators. `model` is assigned in the constructor body, so declare
  `readonly guestMessages: BrowserGuestMessageRouter;` and `readonly exclusiveAccess: BrowserExclusiveAccessModel;`
  next to the other fields and construct them in the constructor after `this.model = model;`:
  `this.guestMessages = new BrowserGuestMessageRouter(model); this.exclusiveAccess = new BrowserExclusiveAccessModel(model);`. `BrowserEditor` constructs `BrowserWebviewModel` after the `tabReleaseHandlers`
  field initializer has run, so `onTabReleased` is usable from the child's constructor.
- [x] Dispose: US-2394 makes `BrowserEditor.dispose` emit the tab-released event once per live tab, and the model's
  `hide(tabId)` subscription clears each timer, so when that dispose-time emit exists at implementation time, add NO
  `dispose()` to `BrowserExclusiveAccessModel` and no call in `BrowserWebviewModel.dispose` (guardrail 11). Only if the
  emit is absent, keep an explicit `dispose()` (clears `timers`) called from `BrowserWebviewModel.dispose`, and say so in
  the implementation notes. Do not add anything to `detach` or to `BrowserEditor.releaseTab`.

Net size of `BrowserWebviewModel.ts`: about -25 lines (29 removed, about 5 added).

### Step 6. `BrowserWebviewItemView` renders and forwards

File: `src/renderer/editors/browser/BrowserWebviewItemView.ts`.

- [x] Remove imports: `BrowserGuestMessageChannel`, `originLabel`, `BrowserNotificationFocus`; keep `parseGuestMessage`.
  Remove the `notificationFocus` field and its construction.
- [x] Forward every parsed message:

Before:

```ts
const msg = parseGuestMessage(event.channel, event.args);
if (!msg) return;
if (msg.channel === BrowserGuestMessageChannel.pointerLock) { ... return; }
if (msg.channel === BrowserGuestMessageChannel.notificationClick) { ...; return; }
this.model.webview.handleGuestMessage(this.tabId, msg, event.frameId);
```

After:

```ts
const msg = parseGuestMessage(event.channel, event.args);
if (msg) this.model.webview.guestMessages.handle(this.tabId, msg, event.frameId, this.webview);
```

- [x] Render the model's notice. In `onMount`, right after `this.notice.mount()` and before any native listener is
  installed (so a notice raised by the first event is drawn):

```ts
this.bind(this.model.webview.exclusiveAccess.state, (state) => state.byTab[this.tabId], (notice) => this.notice.render(notice));
```

  The selector returns the entry object or `undefined` (a direct reference, per `model-view-pattern.md`).
- [x] `setHtmlFullscreen` keeps the flag and attribute, and asks the model:

Before:

```ts
if (fullscreen && !this.htmlFullscreen) this.notice.show("fullscreen", originLabel(this.props.tab.url));
else if (!fullscreen) this.notice.hide("fullscreen");
```

After:

```ts
if (fullscreen && !this.htmlFullscreen) this.model.webview.exclusiveAccess.show(this.tabId, "fullscreen");
else if (!fullscreen) this.model.webview.exclusiveAccess.hide(this.tabId, "fullscreen");
```

The `ResizeObserver`, the Escape `keydown` listener, `listenNative`, `updateBackground` and `BlankPageLinksView` /
`BrowserTabPageView` are not touched. The view file shrinks by about 12 lines.

### Step 7. Verify (no unit tests; follow the project's manual and MCP verification)

- [x] `npm run typecheck` and `npm run lint` (the import-zone rules: model files import no view; the view imports the
  type from the model; the router imports `BrowserEditor` as a type like its siblings).
- [x] Grep: no remaining `handleGuestMessage`, `ParsedGuestMessage`, `NotificationClickGuestMessage`, `Exclude<GuestMessage`
  in `src/`; grep `tests/` and `qa/` for `exclusive-access` and `handleGuestMessage` and update any hit.
- [x] Live check on a running dev Persephone (by the implementer or the user; Codex cannot launch it): (a) a video's
  fullscreen button shows "<origin> is now full screen..." immediately, over the fullscreen webview, and it disappears
  after about 4 s or on leaving fullscreen; (b) a pointer-lock page (a pointer-lock demo) shows the pointer-lock text
  and hides it on release; entering fullscreen then pointer lock shows the last one, and leaving fullscreen does not
  hide a pointer-lock notice; (c) a web-notification click from a background tab or another app page switches to
  that browser page and tab; (d) closing a tab while its notice is showing leaves no notice and no pending timer.


### Implementation notes

- The model subscribes through `model.tabReleased.subscribe(...)` (US-2394's `Subscription<string>`) instead of `onTabReleased`.
  `BrowserEditor.dispose` emits it per live tab, so the model has no `dispose()` and `BrowserWebviewModel.dispose` is unchanged.
- Step 7 live checks (a-d) were not run by the implementer (no build/start allowed); they remain for the user.

## Concerns / Open questions (resolved)

1. **Why fold `notification-click` into `GuestMessage` and not keep `ParsedGuestMessage`?** The union is the router's
   input and its exhaustiveness check. Two unions are how the view/model split arose. The change is type-only, and
   `GuestMessage` has no other consumers (verified). Conservative alternative (keep both types and have the router accept
   `ParsedGuestMessage`) was rejected because it leaves the second type alive for no reason.
2. **Entry point name.** Callers use `model.webview.guestMessages.handle(...)`, not a delegating
   `BrowserWebviewModel.handleGuestMessage`. A pure delegate would be a second name for one rule. Checked: the view is
   the only caller; `doc/tasks/US-2378-unseen-mode-in-main/README.md` mentions the old method, but that task is a record
   of finished work and is not edited.
3. **Stale-webview guard for the click.** Old code passed the receiving view's webview to `isCurrent`; the router keeps that
   by passing `source` (the `this.webview` of the view whose `ipc-message` listener fired) and only the click uses it. All
   other messages keep today's behaviour (no source check), so nothing else changes.
4. **Page id captured at click time instead of at view construction.** The old guard "page unchanged since the view was
   built" also protected against `setPage` reassigning the editor between view creation and the click. The new guard
   compares the page id at the click with the page id when the async window-index wait finishes, which covers the only
   real race (the await) and works for an object that exists before `setPage`. A click that arrives with `page === null`
   is ignored, as before.
5. **Where state lives: webview model vs a `BrowserEditor` field.** Chosen: owned by `BrowserWebviewModel`, because
   `BrowserEditor.ts` is a god file that US-2396 must shrink, and because the data is produced by guest events. The cost is
   `model.webview.exclusiveAccess` as a path; acceptable (`model.webview.get(...)` is already the idiom).
6. **Timer location.** Model (see decision 5). A view-side timer would leave stale model state. Risk: a leftover notice
   after the view is disposed but the tab is not released (a view torn down while the tab stays) lives at most 4 s and then
   clears itself; a re-created view for that tab renders it, which is acceptable and arguably correct.
7. **Origin.** Still `originLabel(tab.url)` taken from the renderer's committed tab URL at show time, exactly as the view did
   (`this.props.tab.url`); using a frame origin from the guest is out of scope. A message for a tab that no longer exists is
   ignored (`findTab` undefined); the view would have been disposed anyway.
8. **`BoardNotificationFocus` duplication.** The board copy has the same lazy-window-index shape but a different
   `isCurrent` and `present`. Extracting a shared base is not part of BRW-9 and would touch board code and its bridge
   behaviour (epic invariant 8); it is left as a follow-up the reviewer may add to the backlog (guardrail 9 applies if a third
   copy appears). Not done here.
9. **Invariant 7 (notice names the origin before page content can draw over it).** The model `show` runs synchronously inside
   the `enter-html-full-screen` / `ipc-message` handler, and `bind` applies synchronously, so the notice is rendered in the
   same task as before. The popover restack stays in `BrowserExclusiveAccessNotice.render` and `fullscreenchange`.
10. **`BOARD_BRIDGE_VERSION`.** Not needed: no `window.persephone` change; the guest wire format is unchanged.
11. **US-2394 interplay.** If US-2394 has landed, `onTabReleased(handler)` may have become a `tabReleased` subscription; use
    whatever form it left as the single path (the model's constructor line is the only place that changes). If it has not,
    `onTabReleased(handler)` exists today (`BrowserEditor.ts`) and works.

## Acceptance criteria

- [ ] No `Exclude<GuestMessage, ...>`; `parseGuestMessage` and `sendToHost` use `GuestMessage`; `ParsedGuestMessage` and
      `NotificationClickGuestMessage` are gone; one exhaustive `switch` with a `never` default handles all ten channels, in
      `BrowserGuestMessageRouter`.
- [ ] `BrowserWebviewItemView` has no `switch`, no `BrowserGuestMessageChannel` import, no `originLabel` import, no
      `BrowserNotificationFocus`; it forwards every parsed message and renders `BrowserExclusiveAccessModel` state.
- [ ] Which notice kind shows, its origin and its 4 s auto-hide are model state; `BrowserExclusiveAccessNotice` has no timer,
      no `show`/`hide` and no state read from `dataset`.
- [ ] Per-tab notice state and timer are dropped on tab release through the one release path, and cleared on editor
      dispose; nothing was added to `BrowserEditor.releaseTab` or `BrowserWebviewModel.detach`.
- [ ] One `BrowserNotificationFocus` per editor (built by the router); no `api.getWindowIndex()` call until a click arrives, and no window index is cached.
- [ ] Live behaviour unchanged: fullscreen notice, pointer-lock notice, 4 s auto-hide, replace-by-last-kind, and a notification
      click that switches page and tab, including when it arrives from a replaced webview (ignored).
- [ ] `BrowserWebviewModel.ts` and `BrowserWebviewItemView.ts` are shorter than before; `BrowserEditor.ts` is unchanged.
- [ ] `npm run typecheck` and `npm run lint` pass; no new `await import()` or import-zone exception.

## Files changed

| File | Change |
|------|--------|
| `src/ipc/browser-guest-messages.ts` | Fold `notificationClick` into `GuestMessage`; drop `NotificationClickGuestMessage`, `ParsedGuestMessage` |
| `src/renderer/editors/browser/BrowserGuestMessageRouter.ts` | New: exhaustive router, owns the single `BrowserNotificationFocus` |
| `src/renderer/editors/browser/BrowserExclusiveAccessModel.ts` | New: per-tab notice state, 4 s timer, release subscription |
| `src/renderer/editors/browser/BrowserExclusiveAccessNotice.ts` | Pure renderer: `render(notice \| undefined)`, keeps restack; timer and `show`/`hide` removed |
| `src/renderer/editors/browser/browser-notification-focus.ts` | No cached window index (`api.getWindowIndex()` per click); page id read at click time and re-checked after the await |
| `src/renderer/editors/browser/BrowserWebviewModel.ts` | Remove `handleGuestMessage` and its imports; own `guestMessages` and `exclusiveAccess`; dispose the latter |
| `src/renderer/editors/browser/BrowserWebviewItemView.ts` | Forward all messages to the router; bind the notice to model state; fullscreen asks the model |

### Docs the `/document` step must update later (not part of this implementation)

- `doc/architecture/browser-editor.md`: lines ~230-232 ("`BrowserWebviewModel` handles that union exhaustively" -> the
  router); the "HTML Fullscreen" section ~1371-1387 (it says the view shows the notice, that the view consumes the
  `pointer-lock` message itself, and that it never reaches `handleGuestMessage`); the file table row ~486 for
  `BrowserExclusiveAccessNotice.ts` plus rows for the two new files.
- `doc/architecture/key-files.md`: row ~509 (notice and reporter) and row ~709 (notification-click and
  `browser-notification-focus.ts`).
- `doc/architecture/folder-structure.md`: the browser folder listing near line 619.

### Files that need NO change

- `src/preload-webview/notification-click.ts`, `src/preload-webview/exclusive-access-reporter.ts`, `src/preload-webview.ts`
  (they send literals through `sendToHost`; the type fold is compatible).
- `src/shared/origin-label.ts`, `src/shared/i18n/en/browser.ts` and the translation packs (no message changes).
- `src/renderer/editors/browser/BrowserView.css` and `src/renderer/scripting/api-wrapper/browser/browser-editor-facade-definitions.ts`
  (the notice's `data-*` attributes and `data-name` are unchanged).
- `src/renderer/editors/browser/BrowserEditor.ts` (no new field; `releaseTab` and `onTabReleased` are US-2394's), 
  `BrowserEditorView.ts`, `BrowserTabsModel.ts`, `BrowserPageRemote.ts`.
- `src/renderer/editors/board/frame/board-notification-focus.ts` and the rest of the board frame code.
- `src/main/` guest and registration code (`BrowserGuest.ts` owns main-side fullscreen tracking; the renderer wire protocol
  does not change).
