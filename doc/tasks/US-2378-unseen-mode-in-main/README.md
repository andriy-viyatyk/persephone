# US-2378: Unseen-mode visibility owned by main

**Epic:** [EPIC-244](../../epics/EPIC-244.md) (browser page ownership in main)
**Finding:** BRW-8 in [04-browser.md](../../reviews/refactoring-2026-12/04-browser.md)
**Order:** after US-2376 (uses `pageOwnerOf`) and US-2377.
**Status:** Planned

## Goal

`PageVisibilityOverride` owns unseen-mode visibility end to end: it pushes the mode to every frame of each browser guest from
the main process, and answers a frame's document-start question itself. The renderer relay (`visibilityModeByTab`,
`visibilityFrames`, the fake `BrowserEvent`, the `visibilityDocumentStart` guest message) is deleted.

## Background

### Today: one state, three routes

State owner: `UnseenModeService` (`src/main/unseen-mode.ts`) holds `enabledValue` and drives one `PageVisibilityOverride`
(`src/main/browser/PageVisibilityOverride.ts`) through `start(enabled)`, `setEnabled(enabled)`, `pin(contents)` (via
`keepGuestVisible`, called only by `BrowserSessionNavigationLock.watch`) and `dispose()`.

1. **Launch argument.** `will-attach-webview` in `initializeBrowserService` (`src/main/browser-service.ts`, inside
   `if (browserPreload)`) adds `--persephone-unseen-mode-enabled` to `webPreferences.additionalArguments` when
   `unseenMode.enabled`. The shim reads it with `process.argv.includes(MODE_ARGUMENT)` and installs the main-world setter
   synchronously, so the **first document** of a guest (and of every frame in it, because `nodeIntegrationInSubFrames` is
   forced on for this preload) is already visible.
2. **Top-document rewrite.** `PageVisibilityOverride.wrapTopDocumentVisibility` replaces the guest's `_sendInternal` so that
   Electron's `GUEST_INSTANCE_VISIBILITY_CHANGE` message carries `"visible"` while `keepsVisible(contents)` (`enabled` or
   pinned). `sendTopDocumentVisibility` pushes the state immediately on attach, `setEnabled` and `pin`. This reaches the
   **top document only**; Electron does not send this message to subframes.
3. **Renderer relay (to remove).** On `attach` and on `setEnabled`, main calls `guest.sendEvent("visibility-mode-changed",
   { unseenModeEnabled })`. `BrowserGuest.sendEvent` sends a `BrowserEvent` on `BrowserChannel.event` to the host renderer.
   `BrowserWebviewModel.handleBrowserEvent` (case `"visibility-mode-changed"`) stores the value in `visibilityModeByTab`,
   sends it to the main frame with `webview.send` (`sendVisibilityModeToMainFrame`) and to every frame in
   `visibilityFrames` with `webview.sendToFrame` (`sendVisibilityMode`), each time wrapping it in a fake `BrowserEvent`
   (`visibilityModeEvent`). `visibilityFrames` is filled by the shim's `sendToHost(visibilityDocumentStart)` in
   `handleGuestMessage`, which replies to a newly announced frame with the stored mode. Both maps are cleared in `attach` and
   `detach`. The shim (`src/preload-webview/page-visibility-shim.ts`, `installPageVisibilityShim`) listens on
   `BrowserChannel.event` for `type === "visibility-mode-changed"`.

The only reason for the renderer hop: the guest preload can talk only to its host (`sendToHost`). **No guest to main channel
exists today** (`grep ipcRenderer.send|invoke|sendSync` in `src/preload-webview*` finds nothing).

### Scope of delivery today

- Registered tab guests (`browserGuests`, registered on the renderer's `dom-ready`): all three routes.
- A guest that has not reached `dom-ready` yet ("pending") is in neither registry: it gets the launch argument and the top
  rewrite only after attach; a toggle during that window is not delivered to it (and its frames that already announced).
- Pinned browser-session guests (`pin`): the top document is kept visible regardless of the mode. Their frames are NOT: the
  relay carries only the process mode, and the launch argument is only set from the process mode. So today a pinned guest's
  top document is visible while its subframes report the real state.
- Popup windows (`window.open` children, `BrowserPopupRegistry`): not in `browserGuests`, never received the relay (the host
  renderer only handles tab events), never got `_sendInternal` wrapping. Whether the child loads the webview preload at all is
  decided by Electron's inheritance of the opener's `webPreferences` and is **not verifiable from the source**: `popup-policy.ts`
  `destroyPopupWithNodeIntegration` destroys a child whose resolved preferences have `nodeIntegration` or
  `nodeIntegrationInSubFrames`, which suggests popups are expected to come up without them. Resolved by a live check in this
  task (step 7) and by making the design safe either way (below).

### Electron facts used (verify on Electron 44 castlabs, step 7)

- `webContents.ipc` is a per-`WebContents` `IpcMain`; messages sent by any frame of that contents reach it, with
  `event.senderFrame`.
- `WebFrameMain.send(channel, ...args)` delivers to that frame's `ipcRenderer` listeners, including out-of-process subframes,
  provided the frame runs a preload (`nodeIntegrationInSubFrames: true` here).
- `webContents.mainFrame.framesInSubtree` lists the main frame and every descendant `WebFrameMain`, cross-process ones
  included (already used in `browser-dom-snapshot.ts`, `BrowserGuest.ts` and `main-process-metrics.ts`).

### Existing conventions that constrain the design

- `guardedIpcOn` / `guardedIpcHandle` (`src/main/ipc-sender-guard.ts`) call `guardIpcSender`, which accepts only the live main
  frame of an app-session `BrowserWindow`. A guest frame can never pass it, so the new channel cannot use them.
  `doc/architecture/overview.md` and `doc/architecture/folder-structure.md` forbid an unguarded `ipcMain` registration.
- `src/main/ipc-sender-policies.ts` holds `SenderPolicy` values (`requireAppWindow`, `requireBrowserSessionWindow`, ...).
- Channel names live in `BrowserChannel` (`src/ipc/browser-ipc.ts`); `BrowserGuestMessageChannel`
  (`src/ipc/browser-guest-messages.ts`) is the guest to host table. The shim already imports `BrowserChannel`.
- US-2376 adds `pageOwnerOf(contents)` in `src/main/browser/page-owner.ts` (kinds `tab`, `popup`, `pending`). Confirm the exact
  export and kind names in that task's final code before writing step 3; if they differ, adapt the one predicate in step 3.

## Design (owners)

| Rule | Owner |
|---|---|
| Unseen-mode state, "does this contents keep visible" (`enabled` or pinned) | `PageVisibilityOverride.keepsVisible` (unchanged) |
| Which contents receive the mode | `PageVisibilityOverride`: its own set of browser guests (see below), not `browserGuests` |
| Delivery of a change to every frame | `PageVisibilityOverride.broadcast` (new) |
| Answer to a document-start request | `PageVisibilityOverride.answerDocumentStart` (new) |
| "Is this sender a browser page frame" | `isBrowserGuestContents` and `requireBrowserGuestPage` in `src/main/browser/page-owner.ts` (new, beside `pageOwnerOf`) |
| Registering a handler for guest-origin IPC | `guardedGuestIpcOn` in `src/main/ipc-sender-guard.ts` (new, the guest counterpart of `guardedIpcOn`) |
| Channel names | `BrowserChannel` in `src/ipc/browser-ipc.ts` |
| Reading the answer, applying it in the page | `page-visibility-shim.ts` (unchanged role) |

No new protocol primitive: it is a one-way request plus a one-way push on the same channel, with the existing sender-policy
type. There is no correlator, ack window or error envelope (guardrail 1).

### Why fire-and-forget plus `senderFrame.send`, not `invoke`

The change push and the document-start answer travel the same main to frame path (`WebFrameMain.send`) on one channel, so they
are strictly ordered: a toggle after the answer is computed arrives after it and wins. With `invoke`, the reply and a push use
different delivery paths and a stale reply could overwrite a newer push. One channel also means one listener in the shim and
no promise handling at document start. The shim's `setVisibility` is already idempotent (`enabled === nextEnabled` returns).

### Which contents receive it

`PageVisibilityOverride` keeps its own `Set<WebContents>` of browser guests, filled on `did-attach-webview` (see "When a guest is
tracked") and pruned on `destroyed`. Reason: a pending guest (before `dom-ready`) is not in `browserGuests`, but its first
document already asks main. Using `browserGuests.entries()` (as `setEnabled` does today) would miss a toggle in that window.

- Registered tab guests: yes.
- Pending guests: yes (new; was a gap).
- Pinned browser-session guests (`pin`): they are tab guests of the session window, so they are in the set. Their answer and
  pushes use `keepsVisible(contents)` = `true` always. **Behaviour change, deliberate:** their subframes become visible too,
  matching the top document (`pin` exists to keep the guest visible while its window is hidden; subframes reporting hidden was
  an inconsistency of the relay). The shim installs the main-world setter for them via the answer; the launch argument is not
  needed.
- Popup windows: **not** in the set and **not** widened. If a popup child loads the webview preload, its document-start
  request comes from a contents that is not a `webview`, `requireBrowserGuestPage` rejects it, and the shim stays in the state
  of its launch argument (same as today: no relay ever reached popups). A popup is a real `BrowserWindow`, so its documents
  report that window's real visibility, as today. Widening to popups is out of scope; record the live-check finding (step 7).

### One rule: `isBrowserGuestContents`

`src/main/browser/page-owner.ts` (US-2376) exports ONE predicate, `isBrowserGuestContents(contents)`: true for a browser page tab or a
pending guest, i.e. a `webview` contents whose `hostWebContents` is a Persephone app window (the Browser editor, or a board
browser-session window). `pageOwnerOf` and this predicate share the same check. Nobody else tests `getType() === "webview"`:
`requireBrowserGuestPage` (also in `page-owner.ts`; `ipc-sender-policies.ts` is unchanged) is
`(event) => isBrowserGuestContents(event.sender)`, and `PageVisibilityOverride.track` and `broadcast` call the same predicate.

### When a guest is tracked

`hostWebContents` is set when the guest is attached to its embedder, not when Electron creates the contents (the guest is created first,
then `will-attach-webview` and attachment run on the host). It must be treated as unset at `web-contents-created`, so tracking there would
either need `getType()` (second rule) or drop the guest. Decision: track on the host's `did-attach-webview` event. `start()` registers
`app.on("web-contents-created", ...)` and, for each created contents, `contents.on("did-attach-webview", (_e, guest) => this.track(guest))`;
`track` then applies `isBrowserGuestContents(guest)` with the host known. The first document of a guest is requested after attach (navigation
starts once the `src` is applied to an attached guest), so the handler exists in time; live check in step 7 confirms the order, and the
launch argument covers the first document regardless. `broadcast` re-checks `isBrowserGuestContents` lazily so a guest that was detached
(host gone) is skipped. At `start()` there is nothing to sweep: windows (hosts) are created after the service starts; if the sweep were
ever needed, it would call `track` for each contents under the same predicate.

### Sender check

`requireBrowserGuestPage(event)` = `isBrowserGuestContents(event.sender)`. A pending guest (first document starts before `dom-ready` registration) is accepted because US-2376 defines `pending` as a
`webview` whose `hostWebContents` is an app window. Rejected: board frames (board webviews use another preload and are not
`browserPreload`; their contents are not browser pages), the app renderer itself (its contents has no `hostWebContents`), popups,
anything else. Because the handler is registered on the guest's own `contents.ipc`, the event can only come from that
contents' frames; the policy decides whether that contents is a browser page. `event.senderFrame` is null-checked before reply.

## Implementation plan

### 1. Channels: `src/ipc/browser-ipc.ts`

- [x] In `BrowserChannel`, add under a new comment block (before `// Main → Renderer`):

```ts
    // Browser guest frame → Main (fire-and-forget; see `guardedGuestIpcOn`)
    /** A guest document started and needs the current unseen-mode state. No arguments. */
    guestVisibilityRequest: "browser:guest-visibility-request",
    // Main → browser guest frame (`WebFrameMain.send`)
    /** The unseen-mode state this frame must expose, as a boolean. Sent on a change and as the answer to the request. */
    guestVisibilityMode: "browser:guest-visibility-mode",
```

- [x] Remove `"visibility-mode-changed"` from `BrowserEventType` and `unseenModeEnabled?: boolean` (with its doc comment) from
  `BrowserEventData`. Nothing else reads them (grep `unseenModeEnabled`: other hits are `src/ipc/contracts/app.ts` and
  `desktop-awareness.ts`, unrelated, keep).

### 2. Guard helper: `src/main/ipc-sender-guard.ts`

- [x] Add, next to `guardedIpcOn`:

```ts
/**
 * Registers a fire-and-forget handler for messages from the frames of one guest WebContents. The app-renderer guard
 * (`guardIpcSender`) cannot apply: the sender is a guest frame, so the caller states who may use the channel.
 * The listener is scoped to `contents.ipc`, so it never sees another contents' messages.
 */
export function guardedGuestIpcOn<Args extends unknown[]>(
    contents: WebContents,
    channel: string,
    policy: SenderPolicy,
    listener: (event: IpcMainEvent, ...args: Args) => void,
): void {
    contents.ipc.on(channel, (event, ...args) => {
        if (!policy(event)) return;
        listener(event, ...(args as Args));
    });
}
```

  (Reuse the once-per-sender warning from `guardIpcSender` only if it factors out cleanly; otherwise silent ignore is fine.)

### 3. Predicate and policy: `src/main/browser/page-owner.ts`

- [x] NO change to this file. The policy lives in `src/main/browser/page-owner.ts`:

```ts
/** A frame of a browser page guest (a tab or a not-yet-registered guest). Excludes popups, boards and the app renderer. */
export const requireBrowserGuestPage: SenderPolicy = (event) => {
    return isBrowserGuestContents(event.sender);
};
```

  next to `isBrowserGuestContents` (which shares code with `pageOwnerOf`); it imports only the `SenderPolicy` type from `../ipc-sender-guard`.

### 4. `src/main/browser/PageVisibilityOverride.ts`

- [x] Replace the `subscribeAttachments` relay in `start` and the loop in `setEnabled`. Keep `wrapTopDocumentVisibility`,
  `sendTopDocumentVisibility`, `keepsVisible`, `pin`, `dispose`, the `_sendInternal` code and its US-1757 comment unchanged.

Before:

```ts
start(enabled: boolean): void {
    this.enabled = enabled;
    if (this.unsubscribeAttachments) return;
    this.unsubscribeAttachments = browserGuests.subscribeAttachments((attachment) => {
        if (attachment.type !== "attach") return;
        this.wrapTopDocumentVisibility(attachment.webContents);
        if (this.enabled) this.sendTopDocumentVisibility(attachment.webContents);
        browserGuests.getByWebContents(attachment.webContents)?.sendEvent("visibility-mode-changed", this.eventData());
    });
}
setEnabled(enabled: boolean): void {
    if (this.enabled === enabled) return;
    this.enabled = enabled;
    for (const [, guest] of browserGuests.entries()) {
        this.sendTopDocumentVisibility(guest.webContents);
        guest.sendEvent("visibility-mode-changed", this.eventData());
    }
}
```

After:

```ts
private readonly guests = new Set<WebContents>();

start(enabled: boolean): void {
    this.enabled = enabled;
    if (this.unsubscribeAttachments) return;
    // Top-document rewrite stays on registration (unchanged timing).
    this.unsubscribeAttachments = browserGuests.subscribeAttachments((attachment) => {
        if (attachment.type !== "attach") return;
        this.wrapTopDocumentVisibility(attachment.webContents);
        if (this.enabled) this.sendTopDocumentVisibility(attachment.webContents);
    });
    // Frame delivery covers every guest from attachment, so a guest that has not registered yet still gets changes.
    app.on("web-contents-created", this.onWebContentsCreated);
}
setEnabled(enabled: boolean): void {
    if (this.enabled === enabled) return;
    this.enabled = enabled;
    for (const [, guest] of browserGuests.entries()) this.sendTopDocumentVisibility(guest.webContents);
    for (const contents of this.guests) this.broadcast(contents);
}
pin(contents: WebContents): void {
    this.pinned.add(contents);
    this.wrapTopDocumentVisibility(contents);
    this.sendTopDocumentVisibility(contents);
    this.broadcast(contents);            // pinned guests' frames follow (see "Which contents receive it")
}
```

- [x] New private members:

```ts
private readonly onWebContentsCreated = (_event: Electron.Event, contents: WebContents): void => {
    contents.on("did-attach-webview", (_attached, guest) => this.track(guest));
};

/** Starts serving one attached guest: remembers it and answers its frames' document-start requests. */
private track(contents: WebContents): void {
    if (!isBrowserGuestContents(contents) || this.guests.has(contents)) return;
    this.guests.add(contents);
    contents.once("destroyed", () => this.guests.delete(contents));
    guardedGuestIpcOn(contents, BrowserChannel.guestVisibilityRequest, requireBrowserGuestPage,
        (event) => this.answerDocumentStart(contents, event.senderFrame));
}

private answerDocumentStart(contents: WebContents, frame: WebFrameMain | null): void {
    if (!frame || frame.isDestroyed?.()) return;
    this.sendToFrame(frame, this.keepsVisible(contents));
}

private broadcast(contents: WebContents): void {
    if (contents.isDestroyed() || !isBrowserGuestContents(contents)) return;
    const visible = this.keepsVisible(contents);
    for (const frame of contents.mainFrame.framesInSubtree) this.sendToFrame(frame, visible);
}

private sendToFrame(frame: WebFrameMain, visible: boolean): void {
    try { frame.send(BrowserChannel.guestVisibilityMode, visible); } catch { /* the frame navigated away or was destroyed */ }
}
```

- [x] `dispose`: `app.removeListener("web-contents-created", this.onWebContentsCreated)` and `this.guests.clear()`. No `disposed` flag:
  `dispose` runs only at app shutdown (`main-services.ts`), the `contents.ipc` listeners die with their contents, and a late answer then
  is harmless (`start` is never called again on the instance).
- [x] Delete `eventData()` (only the relay used it). Remove the now-unused `BrowserEventData` import; add imports:
  `app`, `webContents`, `type WebFrameMain` from `electron`; `BrowserChannel` from `../../ipc/browser-ipc`;
  `guardedGuestIpcOn` from `../ipc-sender-guard`; `isBrowserGuestContents` and `requireBrowserGuestPage` from `./page-owner`.
  `page-owner.ts` imports no `unseen-mode` code, so no cycle arises.
- [x] The class comment gets one line: delivery to subframes uses `WebFrameMain.send` (frames run the preload because
  `nodeIntegrationInSubFrames` is on), and a frame created after a change asks at document start.

### 5. Shim: `src/preload-webview/page-visibility-shim.ts`

Before (`installPageVisibilityShim`, lines ~68-86):

```ts
    sendToHost(ipcRenderer, { channel: BrowserGuestMessageChannel.visibilityDocumentStart });

    ipcRenderer.on(BrowserChannel.event, (_event, browserEvent: BrowserEvent) => {
        if (browserEvent.type !== "visibility-mode-changed" || typeof browserEvent.data.unseenModeEnabled !== "boolean") return;
        const nextEnabled = browserEvent.data.unseenModeEnabled;
        if (enabled === nextEnabled) return;
        enabled = nextEnabled;
        if (!setVisibility && enabled) setVisibility = installMainWorldSetter();
        setVisibility?.(enabled);
    });
```

After (listener registered before the request, so the answer cannot be missed):

```ts
    ipcRenderer.on(BrowserChannel.guestVisibilityMode, (_event: Electron.IpcRendererEvent, nextEnabled: unknown) => {
        if (typeof nextEnabled !== "boolean" || enabled === nextEnabled) return;
        enabled = nextEnabled;
        if (!setVisibility && enabled) setVisibility = installMainWorldSetter();
        setVisibility?.(enabled);
    });
    ipcRenderer.send(BrowserChannel.guestVisibilityRequest);
```

- [x] Imports: keep `BrowserChannel`; drop `BrowserEvent`, `BrowserGuestMessageChannel`, `sendToHost`.
- [x] `src/preload-webview.ts` needs no change (still calls `installPageVisibilityShim()` for every frame).

### 6. Remove the renderer relay

- [x] `src/renderer/editors/browser/BrowserWebviewModel.ts`: delete the fields `visibilityModeByTab` and `visibilityFrames` (with
  the comment), the four `.delete(tabId)` lines in `attach` and `detach`, the
  `case BrowserGuestMessageChannel.visibilityDocumentStart` block in `handleGuestMessage`, the `case "visibility-mode-changed"`
  block in `handleBrowserEvent`, and the methods `visibilityModeEvent`, `sendVisibilityMode`, `sendVisibilityModeToMainFrame`.
  Remove the `BrowserChannel` import if nothing else in the file uses it (grep the file after the edit). The `handleGuestMessage`
  `frameId` parameter stays (translation uses it).
- [x] `src/ipc/browser-guest-messages.ts`: remove the `visibilityDocumentStart` key and its comment from
  `BrowserGuestMessageChannel`, the member from the `GuestMessage` union, the line in `sendToHost`'s no-payload list, and the
  `case` in `parseGuestMessage`.
- [x] `src/renderer/editors/browser/BrowserWebviewItemView.ts` needs no edit: it passes the parsed message on; the union just
  shrinks (the exhaustive `never` in `handleGuestMessage` keeps compiling after the case is removed).
- [x] `src/main/browser/PageVisibilityOverride.ts` no longer calls `BrowserGuest.sendEvent` with this type; `BrowserGuest.ts`
  itself is unchanged.

### 7. Live checks (mine; Codex cannot start Persephone) and docs

- [ ] Run `npm run typecheck`, `npm run lint` (import zones).
- [ ] Run the existing UI test `integration-test/tests/core/unseen-mode/minimized-page-visibility.test.mjs` (needs a desktop
  session: `requires: ["desktop", "windows"]`).
- [ ] Manual MCP checks (acceptance criteria below), including a pending-guest toggle (toggle while a new tab is still loading
  its first page) and a pinned browser-session guest.
- [ ] Popup question: open a page that calls `window.open`, in the popup read `document.visibilityState` under minimize with
  unseen mode on, and check whether the popup runs the webview preload (for example by evaluating a property the shim defines
  while unseen mode is on, or by the absence of any rejected-sender warning from `requireBrowserGuestPage`). Record the
  answer in this README under Notes; no widening either way.
- [ ] Doc updates at completion (via `/document`): `doc/architecture/browser-editor.md` (around line 552, the unseen-mode
  paragraph: main owns delivery, no renderer relay, new channel), `doc/architecture/key-files.md` rows at lines 497 and 595,
  `doc/standards/integration-tests.md` line ~457 if it mentions the relay, and the IPC convention sentence in
  `doc/architecture/overview.md` / `folder-structure.md`: guest-origin channels register through `guardedGuestIpcOn` with an
  explicit sender policy, never through a bare `ipcMain`. No `BOARD_BRIDGE_VERSION` bump: nothing under `window.persephone`
  changes (guardrail 6). `assets/guides/` unaffected (internal mechanism); no catalog messages (no translations).

## Concerns

1. **First-document race (kept as today).** The launch argument covers the first document. A frame whose request is answered
   late can briefly expose the real state (the existing test already allows a subframe's first read to be stale). A change
   during that gap is delivered by the push, which is ordered after the answer.
2. **Guest-origin IPC is new for this app.** The guard doc forbids unguarded `ipcMain`; `contents.ipc` plus an explicit policy is
   the stated exception (step 2). It must not widen: the policy is the single place that decides "browser page".
3. **Pinned subframes become visible** (deliberate, above). Mention in the commit.
4. **Dependency on US-2376.** `pageOwnerOf` and `isBrowserGuestContents` (this task adds the latter to `page-owner.ts` beside it) need US-2376's
   file to exist; this task runs after it. Names follow the epic text (`pageOwnerOf`, kinds `tab`/`popup`/`pending`); US-2376's README did not exist
   when this was written, so reconcile at implementation.
5. **Electron internals (US-1757 note).** `_sendInternal` is unchanged and still the only internals use. `WebFrameMain.send` to
   out-of-process subframes and `contents.ipc` are public API; re-check both on each Electron upgrade (add to the US-1757 list
   at `doc/tasks/US-1757-castlabs-electron-upgrade/README.md` line ~73 if it is still open).
6. **Emit order.** A guest message reaches `WebFrameMain.ipc`, then `webContents.ipc`, then `ipcMain`. Checked: every `ipcMain` listener in
   `src` is per-channel (`guardedIpcOn`/`guardedIpcHandle` in `ipc-sender-guard.ts`, `endpoint-registry.ts` per command); there is no catch-all,
   logger or `prependListener`, so no `ipcMain` code sees the new channels.

## Tests that mention this feature (checked)

- `integration-test/tests/core/unseen-mode/minimized-page-visibility.test.mjs` with fixtures
  `integration-test/fixtures/http/browser/unseen-mode/index.html` and `frame.html`: asserts behaviour only (top and iframe
  state after minimize, enable, navigate, disable). It does not use `visibility-mode-changed` or the relay. No edit needed;
  it is the main regression test.
- `integration-test/tests/core/virtual-desktop/placement.test.mjs:17`: reads `document.visibilityState` once; unaffected.
- `src/test-host/runner.ts` (`main.unseenMode.enable`/`disable` around a run): calls the service, unaffected.
- No test under `tests/` exists for it; project policy is no unit tests.

## Acceptance criteria

- [ ] `grep -r "visibility-mode-changed\|visibilityDocumentStart\|visibility-document-start\|visibilityModeByTab\|visibilityFrames\|visibilityModeEvent\|sendVisibilityMode" src` returns nothing.
- [ ] `npm run typecheck` and `npm run lint` pass; no new import-zone exception; no `await import()`.
- [ ] With unseen mode enabled and the window minimized, a browser page with a cross-origin iframe reports
  `document.visibilityState === "visible"` and `hidden === false` in both the top document and the iframe.
- [ ] Turning unseen mode off while minimized makes both report `"hidden"` with exactly one `visibilitychange` each; restoring
  the window makes both `"visible"` again.
- [ ] A page navigated (top document and iframe) after a toggle reports the current state without another toggle, in both
  directions.
- [ ] A tab toggled while still pending (before its first `dom-ready`) ends in the correct state.
- [ ] `integration-test/tests/core/unseen-mode/minimized-page-visibility.test.mjs` passes on a desktop session.
- [ ] A frame of a popup window, a board frame and the app renderer cannot get an answer from the new channel
  (rejected by `requireBrowserGuestPage`), and the popup behaves exactly as before.
- [ ] A browser-session (pinned) guest keeps both its top document and its subframes visible while its window is hidden.

## Files changed

| File | Change |
|---|---|
| `src/ipc/browser-ipc.ts` | Add `BrowserChannel.guestVisibilityRequest` / `guestVisibilityMode`; remove `"visibility-mode-changed"` and `BrowserEventData.unseenModeEnabled` |
| `src/ipc/browser-guest-messages.ts` | Remove `visibilityDocumentStart` (key, union member, `sendToHost` branch, parser case) |
| `src/main/ipc-sender-guard.ts` | Add `guardedGuestIpcOn` |
| `src/main/browser/page-owner.ts` (US-2376) | Add `isBrowserGuestContents` and `requireBrowserGuestPage` |
| `src/main/browser/PageVisibilityOverride.ts` | Own the guest set, `broadcast`, `answerDocumentStart`, request handler; drop the relay and `eventData` |
| `src/preload-webview/page-visibility-shim.ts` | Ask main at document start; listen on the new channel |
| `src/renderer/editors/browser/BrowserWebviewModel.ts` | Delete the relay state, the guest-message case, the browser-event case and three helpers |
| `doc/architecture/browser-editor.md`, `key-files.md`, `integration-tests.md`, `overview.md`, `folder-structure.md` | Documentation at completion |

## Files needing NO change

- `src/main/unseen-mode.ts` (API `start/enable/disable/keepGuestVisible/dispose` unchanged)
- `src/main/ipc-sender-policies.ts` (policy lives in `page-owner.ts`)
- `src/main/browser-service.ts` (launch argument stays)
- `src/main/browser/BrowserGuest.ts`, `BrowserGuestRegistry.ts` (`sendEvent` still used by other events)
- `src/main/browser-session/BrowserSessionNavigationLock.ts` (still calls `keepGuestVisible`)
- `src/main/browser/popup-policy.ts`, `BrowserPopupRegistry.ts` (popups out of scope)
- `src/preload-webview.ts`
- `src/renderer/editors/browser/BrowserWebviewItemView.ts`
- `src/main/mcp/ai-vision/main-unseen-mode.ts`, `src/main/desktop-awareness.ts`, `src/test-host/runner.ts`
- `src/ipc/contracts/app.ts` (its `unseenModeEnabled` is a different field)
- `src/renderer/editors/board/**`, `src/board-shim/**` (boards do not use this preload)
- `integration-test/**` (existing test covers the behaviour)
