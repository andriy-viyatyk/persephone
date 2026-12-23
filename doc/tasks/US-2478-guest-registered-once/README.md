# US-2478: A guest is registered once, when it attaches

Epic: [EPIC-260](../../epics/EPIC-260.md), section "Guest registration". Findings BRW-3, BRW-B4, BRW-B9
([05-browser.md](../../reviews/code-review-2026-12-21/05-browser.md)). After US-2477.

## Goal

Main registers one `BrowserGuest` per guest webContents, when the `<webview>` attaches and before its first request.
A permission prompt lives as long as its document, and a bar on screen always works.

## Background

Today the renderer registers a guest on every `dom-ready` (`BrowserWebviewModel.attach`). Main unregisters the old
`BrowserGuest` and builds a new one (`browser-service.ts` `registerWebview`). That causes `previous`, `keepCdpState`,
a detach/attach pair per document, a "pending" owner before the first `dom-ready`, and BRW-B4: `dispose()` of the old
object denies the request the page made while loading, and the renderer's bar stays.

### Measured on the pinned Electron (44.9.3), throwaway probe, 2026-12-23

| Question | Result |
|---|---|
| Does `<webview webpreferences="persephoneGuest=…">` reach main? | Yes: `webPreferences.persephoneGuest` (parsed) and `params.webpreferences` (raw string) in `will-attach-webview`. |
| Value parsing | Split at `,` (`g1:a,b` gives `"g1:a"` plus a key `b`). `yes` becomes boolean `true`; `123` stays a string. `:` and a trailing `:` survive. |
| After `delete webPreferences.persephoneGuest` | Not in the guest's `getLastWebPreferences()`. The page finds it neither in its DOM nor in `navigator.userAgent`; `process.argv` of its preload does not hold it. `params` exists only in main. |
| When is the attribute read | At the first `src` assignment. A connected `<webview>` without `src` creates no guest. A change made after attach has no effect. |
| Order per attach | `will-attach-webview` → `web-contents-created` → guest `did-start-loading`, `did-start-navigation` → `did-attach-webview`, all in one synchronous call (a microtask queued in `will-attach-webview` runs after `did-attach-webview`). |
| Two webviews appended in one tick | Two complete sequences, one after the other. Never interleaved. |
| Attach prevented (`preventDefault`) | Neither `web-contents-created` nor `did-attach-webview` follows. |
| Element removed in the same tick | The full sequence runs, then the guest is destroyed. |
| Element moved in the DOM | Old guest destroyed, then a new attach with the same attribute. |
| Host reload, host renderer crash | Every guest is destroyed. |
| Guest renderer crash, then reload | Same webContents, no `destroyed`; zoom stays. |
| `<webview>` in an iframe of the app window | Not defined (`webviewTag` works in the main frame only). |
| Zoom, `zoomMode: "isolated"`, set in `did-attach-webview` | Holds for the first document, same-origin and cross-origin navigation, reload and crash-reload. Without `isolated` it is lost. |
| Guest visibility, guest attached while the host window is hidden or minimized | A push at attach does not reach the first document. Later documents report the real state (hidden). A push at the guest's `dom-ready` works for every document. |
| HTML fullscreen, then navigate, reload or crash | `leave-html-full-screen` is emitted. |

So the first document's `did-start-loading` and `did-start-navigation` happen before the guest is registered and are
**not** relayed to the renderer (the same as today). `did-navigate`, `did-navigate-in-page` and every gesture, popup,
permission, audio and context-menu event of the first document are relayed.

## Design and owners

| Rule | Owner |
|---|---|
| Identity format and validator | new `src/shared/browser-guest-identity.ts` |
| Pairing an attach with its identity, creating the `BrowserGuest`, key conflicts | new `src/main/browser/guest-registration.ts` |
| "Is this contents an app window" | `src/main/ipc-sender-guard.ts` `isAppWindowContents` (shared with `isAppRenderer`) |
| Settling permission requests and telling the renderer | `permission-policy-service.ts` (through the withdraw callback of the prompt handler) |
| Listeners and end of one guest | `BrowserGuest` |
| Per-document visibility push | `PageVisibilityOverride` |

### Identity

Attribute: `webpreferences="persephoneGuest=g1:<editorId>:<internalTabId>:<pageId>"`; `<pageId>` may be empty. The
`g1:` prefix keeps Electron from turning the value into a boolean. Each id matches `^[A-Za-z0-9._-]{1,100}$` (no
`,` `=` `:` `/`), which also keeps the key under the 240 characters `BrowserGuestRegistry.owned` accepts.

Main takes the key out of `webPreferences` on **every** attach and uses it only when the preload is the browser
preload and the embedder is an app window (`isAppWindowContents`). Missing or malformed identity, or another
embedder: the guest is not registered and stays "pending": the creation guards stay (scheme guards, dialog guard,
window opening denied), permission requests are denied, no prompt, no network log, no CDP key, and the renderer's
`dom-ready` message is ignored. One warning is logged, without the value. Downloads of a pending guest keep today's
behavior (a private one with no editor id is cancelled).

### What ran per document because of re-registration

| Action | Still needed per document? | New trigger |
|---|---|---|
| Zoom (`applyZoom`) | Isolated zoom persists; kept for zero change | The renderer's `dom-ready` message (`updateGuest`); once at attach |
| Top-document visibility push | **Yes** | `contents.on("dom-ready")` added in `PageVisibilityOverride.wrapTopDocumentVisibility` |
| `_sendInternal` wrap | No (per contents) | Attach |
| `BrowserSessionNavigationLock` watch | No (per contents) | The guest's first `dom-ready`, as today: the first load of a session stays unchecked (step 8) |
| `TestModeLog` console attach/detach | No | Attach / dispose |
| Fullscreen reset in `dispose` | No: `leave-html-full-screen` covers navigation | Stays in `dispose` for a removed guest |
| Guest listeners, `setWindowOpenHandler` | No | Attach, after the creation guards |
| Permission settle | Only for a new document | Main-frame `did-start-navigation` with `!inPlace`, `render-process-gone`, `dispose`, `destroyed` |
| `activation`, popup gate, unload guard | Carried by `previous` | One object per contents |
| Network log, CDP state (`keepCdpState`) | Never cleared per document | `dispose` only |
| Mute, pending loads, extensions, page-model probe | Yes, renderer side | `onDomReady`, unchanged |

### The nine hooks

`settlePermissionRequests`, `clearNetworkLog`, `clearCdpTargetState`, `registerPopup`, `sendPopupEvent`,
`removeFromRegistry`, `unregisterFromRegistry` and `isCurrent` become direct imports in `BrowserGuest.ts`
(`permission-policy-service`, `network-logger`, `cdp-service`, `browserPopups`, `browserGuests`). No cycle:
`BrowserGuestRegistry` imports `BrowserGuest` as a type only, and only `guest-registration.ts` imports the class.
The window-owner lookups stay injected, as `BrowserGuestHostHooks` with `forwardVoiceTypingInput` added to it.

## Implementation plan

### 0. Tests first (run on the unfixed code; see "Tests")

- [x] Add the fixture and the tests, run them, and record that they fail (the navigation test passes).

### 1. `src/shared/browser-guest-identity.ts` (new, strict-null clean)

```ts
/** Who a `<webview>` guest is, written by the app window into the element's `webpreferences` and read by main. */
export const GUEST_IDENTITY_KEY = "persephoneGuest";
export interface BrowserGuestIdentity { editorId: string; internalTabId: string; pageId?: string }

const ID = /^[A-Za-z0-9._-]{1,100}$/;

/** The `webpreferences` attribute value, or undefined when an id cannot be written safely. */
export function formatGuestIdentity({ editorId, internalTabId, pageId }: BrowserGuestIdentity): string | undefined {
    if (!ID.test(editorId) || !ID.test(internalTabId) || (pageId && !ID.test(pageId))) return undefined;
    return `${GUEST_IDENTITY_KEY}=g1:${editorId}:${internalTabId}:${pageId ?? ""}`;
}

/** Parse the value Electron put in `webPreferences[GUEST_IDENTITY_KEY]`. Anything unexpected is undefined. */
export function parseGuestIdentity(value: unknown): BrowserGuestIdentity | undefined {
    if (typeof value !== "string") return undefined;
    const [version, editorId, internalTabId, pageId, ...rest] = value.split(":");
    if (version !== "g1" || rest.length || pageId === undefined) return undefined;
    if (!ID.test(editorId) || !ID.test(internalTabId) || (pageId !== "" && !ID.test(pageId))) return undefined;
    return { editorId, internalTabId, ...(pageId ? { pageId } : {}) };
}
```

### 2. `src/main/ipc-sender-guard.ts`

```ts
export function isAppWindowContents(contents: WebContents): boolean {
    return !contents.isDestroyed() && contents.session === session.fromPartition(appPartition)
        && !!BrowserWindow.fromWebContents(contents);
}

export function isAppRenderer(event: IpcEvent): boolean {
    return isAppWindowContents(event.sender) && event.sender.mainFrame === event.senderFrame;
}
```

### 3. `src/main/browser/guest-registration.ts` (new)

Move `hostHooks` and the `watchSender` call here from `browser-service.ts`.

```ts
/** Pairs each `will-attach-webview` of one embedder with its `did-attach-webview` (one synchronous call). */
export class GuestAttachPairing {
    private next: BrowserGuestIdentity | undefined;

    constructor(private readonly embedder: WebContents, private readonly hostHooks: BrowserGuestHostHooks) {
        embedder.on("did-attach-webview", (_event, guest) => {
            const identity = this.next;
            this.next = undefined;
            if (identity) registerGuest(embedder, guest, identity, hostHooks);
        });
    }

    /** Call for every attach: always removes the identity from the preferences and replaces the pending one. */
    expect(webPreferences: Electron.WebPreferences, browserPreload: boolean): void {
        const preferences = webPreferences as Record<string, unknown>;
        const raw = preferences[GUEST_IDENTITY_KEY];
        delete preferences[GUEST_IDENTITY_KEY];
        this.next = browserPreload && isAppWindowContents(this.embedder) ? parseGuestIdentity(raw) : undefined;
        if (browserPreload && !this.next) console.warn("[browser] page webview without a valid identity: not registered");
    }
}
```

`registerGuest(embedder, contents, identity, hostHooks)`:

1. Return if `contents.isDestroyed()`.
2. `key = browserGuestKey(identity.editorId, identity.internalTabId)`; `previous = browserGuests.get(key)`.
3. If `previous` belongs to another, still live window (`previous.senderWebContents !== embedder`, neither its sender
   nor its contents destroyed): warn and return (today's refusal).
4. `previous?.dispose()` (this also closes its popups).
5. `new BrowserGuest({ key, tabId: identity.editorId, internalTabId, pageId, webContents: contents,
   senderWebContents: embedder, zoomPercent: PAGE_ZOOM_DEFAULT, host: hostHooks })`, then `browserGuests.register`,
   `guest.attach()`, `browserGuests.watchSender(...)` (same blur release as today), `guest.applyZoom()`.

### 4. `src/main/browser-service.ts`

- In `web-contents-created`: `const pairing = new GuestAttachPairing(contents, createHostHooks())` next to the
  `will-attach-webview` listener. Keep that listener a flat list of steps, so US-2480 can add its route guard:

```ts
contents.on("will-attach-webview", (event, webPreferences, params) => {
    const browserPreload = typeof params.preload === "string" && params.preload.toLowerCase().includes("preload-webview");
    pairing.expect(webPreferences, browserPreload);   // first: the identity never reaches the guest
    // …existing preference and partition steps, unchanged…
});
```

  (`event` is for US-2480; do not add it until used. A prevented attach leaves a pending identity that the next
  `expect` overwrites, and no `did-attach-webview` follows a prevented one.)
- Replace `registerWebview` with the update only:

```ts
/** `dom-ready` of a guest the sender hosts: its page id and zoom. Never creates a guest. */
function registerWebview(event: IpcMainEvent, request: BrowserRegisterRequest): void {
    const guest = browserGuests.owned(browserGuestKey(request.tabId, request.internalTabId), event.sender);
    if (!guest || guest.webContents.id !== request.webContentsId) return;
    guest.pageId = request.pageId;
    if (validZoomPercent(request.zoomPercent)) guest.zoomPercent = request.zoomPercent;
    guest.applyZoom();
}
```

- `unregisterWebview(event, key)`: `browserGuests.owned(key, event.sender)?.dispose();` (a late message from another
  window can no longer drop a page). Delete the `options` parameter. `browser-handlers.ts` passes `event`.
- Remove imports that are now unused (`webContents`, `clearNetworkLog`, `clearCdpTargetState`,
  `settlePermissionRequestsForWebContents`, `browserPopups`).

### 5. `src/main/browser/BrowserGuest.ts`

- Delete `BrowserGuestHooks` and `previous`; `pageId` is no longer `readonly`; `activation`, `popups`, `unload` are
  always constructed. Constructor takes `host: BrowserGuestHostHooks`.
- Listeners:

```ts
// before
if (isMainFrame) { this.hooks.settlePermissionRequests(this.webContents); this.sendEvent("did-start-navigation", …); }
on("destroyed", () => this.hooks.unregisterFromRegistry(this));
// after
if (isMainFrame) {
    if (!inPlace) settlePermissionRequestsForWebContents(this.webContents); // a same-document change keeps its prompts
    this.sendEvent("did-start-navigation", …);
}
on("render-process-gone", () => settlePermissionRequestsForWebContents(this.webContents));
on("destroyed", () => this.dispose()); // this object, never "whatever is under the key now"
```

- `dispose()` (no options):

```ts
if (this.disposed) return;
this.disposed = true;
settlePermissionRequestsForWebContents(this.webContents);
// …remove listeners as today…
browserPopups.closeOwned(this.key, this.senderWebContents); // while still registered, so "popup-closed" is sent
browserGuests.removeIfCurrent(this);
// …fullscreen release as today…
clearNetworkLog(this.key);
clearCdpTargetState(this.key);
```

- `BrowserGuestRegistry.unregister(key)`: drop the `options` parameter.

### 6. `permission-policy-service.ts`, `browser-service-composition.ts`, `browser-ipc.ts`

```ts
/** Shows the bar; returns how to take it down when main settles the request itself, or undefined if it cannot show. */
export type PermissionPromptHandler = (webContents: WebContents, data: PermissionPromptData) => (() => void) | undefined;
```

`pending` entries gain `withdraw: () => void`. `promptForRequest` stores the entry, calls the handler, denies and
deletes when it returns undefined, else sets `withdraw`. `settlePermissionRequestsForWebContents` calls
`request.withdraw()` after `request.callback(false)`. `resolvePermissionRequest` does not.

Composition (the handler for a tab owner):

```ts
const { guest } = owner;
guest.sendEvent("permission-request", { permissionRequest });
return () => guest.sendEvent("permission-settled", { requestId: permissionRequest.requestId });
```

`browser-ipc.ts`: add `"permission-settled"` to `BrowserEventType` and `requestId?: string` to `BrowserEventData`
("main answered this request itself; remove its bar"). The callback also works for a destroyed guest whose tab lives
on, because `sendEvent` needs only the host. Update the file header comment (the guest is registered at attach; the
`register` message reports page id and zoom). The channel name and `BrowserRegisterRequest` stay.

### 7. `PageVisibilityOverride.ts`

At the end of `wrapTopDocumentVisibility`, after the wrap:

```ts
// Electron sends nothing to the documents of a guest attached while its window was hidden: push each one.
contents.on("dom-ready", () => { if (this.keepsVisible(contents)) this.sendTopDocumentVisibility(contents); });
```

Same condition as today's per-registration push (unseen mode or pinned). Update the comment in `start()`.

### 8. `BrowserSessionNavigationLock.ts`

The lock must not see the first load. A session opened with `visible: true` becomes visible only after its first page has
loaded (`BrowserSessionService.open`), and a hidden session may pass through a sign-in host on its first load; refusing
those redirects would break working boards. So the lock starts watching when it starts today, at the first `dom-ready`:

- On "attach" of a guest of this host: `guest.once("dom-ready", () => this.watch(guest))` instead of `this.watch(guest)`.
  `watch()` returns when the lock was disposed in between (add a `disposed` flag); a guest that is destroyed first never
  fires it. Keep the catch-up block at the end of `watch()` and its reason.
- "Detach" now always means the guest is gone: replace the branch by `this.forget(guest)` and drop its comment.

### 9. Renderer (`src/renderer/editors/browser`)

`BrowserWebviewModel.ts`:

- `releaseInitialNavigation`, the only place a `src` is assigned (the editor id is final by then):

```ts
else {
    const identity = formatGuestIdentity({ editorId: this.model.id, internalTabId: tabId, pageId: this.model.page?.id });
    if (identity) webview.setAttribute("webpreferences", identity); // main reads it when `src` attaches the guest
    webview.src = url;
}
```

- `did-start-navigation`: `if (!data.blocked) this.model.prompts.clearTab(…)` — a refused navigation loads no new
  document, and main keeps the request.
- New case:

```ts
case "permission-settled":
    if (data.requestId) this.model.prompts.withdrawPermission(data.requestId);
    break;
```

- `context-menu`: add `|| !this.isReady(internalTabId)` to the `break` (the menu calls `executeJavaScript`, which
  throws before `dom-ready`; today no menu appears there either).
- `restoreClaimedNavigation`, last lines (see "first document" below):

```ts
// before
const safeUrl = previousUrl || DEFAULT_URL;
if (webview) this.load(internalTabId, safeUrl);
else this.model.navigation.setFutureUrl(internalTabId, safeUrl);
// after
// A guest with no finished document has no page to return to: previousUrl is the address being loaded,
// and loading it again would redirect to the claim again.
if (webview) this.load(internalTabId, DEFAULT_URL);
else this.model.navigation.setFutureUrl(internalTabId, previousUrl || DEFAULT_URL);
```

`BrowserPromptsModel.ts`:

```ts
/** A tab started loading a document: its prompts and popup bar go. A same-document change keeps both. */
clearTab = (internalTabId: string, sameDocument = false): void => {
    if (sameDocument) return;
    // …as today, resetting blockedPopupCount without the `!sameDocument` test
};

/** Main settled this request: remove its bar. Queued prompts behind it stay. */
withdrawPermission = (requestId: string): void => {
    this.state.update((state) => {
        state.permissionPrompts = state.permissionPrompts.filter((item) => item.requestId !== requestId);
    });
};
```

Board-scheme prompts (renderer only, never sent to main) also survive a same-document change: the origin cannot
change, so the stored decision key stays right. A new document drops them as today. Several queued requests of one
tab are settled and withdrawn one by one, by id.

`isRegistered` keeps its meaning "dom-ready reached" (fullscreen exit, notification focus); only its comment, if any,
and `onDomReady` need no other change.

### 10. The first document now reaches the renderer

| Event / consumer | Effect |
|---|---|
| `did-navigate` → `applyNavigation` | `tab.url` follows a first-load redirect at commit. The URL enters the tab's `navHistory` and the profile's search history (private sessions have none); `addNavHistory` deduplicates. A restored tab's saved favicon shows the cached one (or none) until the page reports its favicon, as on any navigation. An open find bar closes. |
| `browserUrlChanged` claims | A first document that redirects to a claim address is now caught. The restore fix above covers it. |
| `translation.onNavigation`, `siteExtensions.onNavigation` | Reset empty state; the first document has document id 1 instead of 0. Injection still runs at `dom-ready`, after it. |
| `pageRemote.onNavigation` | No model yet, so no `navigated` event. A re-created guest (DOM move) now drops the stale registration. |
| `did-start-navigation`, `did-start-loading` | Not relayed for the first load (measured). Subframe loads before `dom-ready` can set `loading`; `did-stop-loading` clears it. |
| `permission-request`, `popups-blocked` | Shown; nothing clears them before the next document. |
| `new-window`, popup events, `scheme-handoff` | A click in a slow first document now works (window opening was denied). |
| `context-menu` | Ignored until `dom-ready` (step 9). |
| `zoom-intent`, `setZoom`, `setMuted` | Now find the guest. |
| `ai-vision-signal` | Still dropped until ready (`isReady`). |
| URL bar, initial-navigation hold, `pendingLoads`, `waitForLoaded`, `openBrowser` | Unchanged (`dom-ready`). |

Main side: the network log and the test-mode log now include the first document's request and its early resources;
its downloads are owned by the tab (a private download in a new tab is no longer cancelled as "owner unknown"); its
popups pass the popup gate; CDP keys resolve before `dom-ready`. A browser session's navigation lock is unchanged.

### 11. Docs and comments

- `doc/architecture/browser-editor.md`: popup gate (the re-registration paragraph), "dom-ready Gating" and the
  registration lifecycle, the numbered registration steps, the creation-guard paragraph, "Unseen mode and guest
  visibility", Show Resources ("requests made before tab registration"), the files table.
- `doc/architecture/key-files.md`: rows for the two new files.
- Comment in `navigation-scheme-guards.ts` `guardBrowserGuestAtCreation` (the guards cover the first load events and
  an unregistered guest) and in `page-owner.ts` `PendingPageOwner`.

## Crash, reload, move, close

| Case | Result |
|---|---|
| Guest renderer crash | Same guest; pending prompts settled and withdrawn; reload keeps the registration. |
| Guest reload | Same guest; `!inPlace` settles. |
| `<webview>` moved in the DOM | Old contents destroyed: guest disposed, popups closed. New contents registers under the same key. Its `dom-ready` message updates it. |
| Tab close | `closeOwnedPopups` (needs the guest), then `unregister` from `detach`, then `destroyed`. `dispose` runs once. A tab closed before `dom-ready` sends no `unregister`; `destroyed` covers it. |
| Foreign sender | `register` and `unregister` are ignored (`owned`). |
| Host reload, host crash, window close | Guests destroyed; `watchSender` remains the backstop. |
| Page moved to another window | The source view is removed first. If the old guest is still live when the new one attaches, the new one is refused (step 3) and stays pending until the tab is re-created. |

## Tests

New fixture `integration-test/fixtures/http/browser/permissions/early-request.html` (UTF-8, LF):

```html
<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Early permission request</title></head>
<body>
  <output id="permission-result">waiting</output>
  <script>
    Notification.requestPermission().then((result) => { document.querySelector("#permission-result").textContent = result; });
  </script>
  <!-- Delays DOMContentLoaded, so the request is made well before dom-ready. -->
  <script src="/delay?ms=500"></script>
</body>
</html>
```

New fixture `permissions/prompt-life.html`: an `<output id="permission-result">waiting</output>`, a button
`#request-then-replace` that calls `Notification.requestPermission()` (writing the result to the output) and then
`history.replaceState(null, "", "?replaced")`, a button `#request` that only requests, and a link
`<a id="leave" href="notifications.html">leave</a>`.

Add to `integration-test/tests/browser/permissions/permissions.test.mjs`, **before** the popup-limiter test (it must
stay last). All pages use `openBrowserPage(ctx, url, { incognito: true })`, so no saved decision exists, and close in
`finally`:

1. `"a request during the first load of a new tab keeps its prompt"`: open `early-request.html`;
   `waitForScreen(… '[data-name="browser-permission-prompt"]')`; click `permission-allow`;
   `page.editor.waitFor({ text: "granted" })`; the bar is hidden.
2. `"a request during a later load keeps its prompt"`: open `notifications.html`, wait for
   `#request-notification`, `page.editor.navigate(early-request URL)`, then the same steps.
3. `"a same-document navigation keeps the prompt"`: open `prompt-life.html`, click `#request-then-replace`, wait until
   `page.editor.url` contains `replaced`, then wait for the bar, Allow, "granted".
4. `"a new document removes the prompt"`: click `#request`, wait for the bar, click `#leave`, wait for the bar hidden
   and `#request-notification`.
5. `"main takes down the prompt of a crashed page"`: open `prompt-life.html?crash=us2478`, click `#request`, wait for
   the bar; with `main.scripting.enabled` set as in `profiles.test.mjs` (restored in `finally`), run
   `main.script.execute`:
   `const c = electron.webContents.getAllWebContents().find((w) => w.getType() === "webview" && w.getURL().includes("crash=us2478")); c.forcefullyCrashRenderer(); return !!c;`
   then wait for the bar hidden.

Run only this file, with the dev app running, before the change and after it:

```
bash C:/Users/<user>/AppData/Local/Temp/claude/s/696048913622/scratchpad/heavy.sh npm run test:ui -- --area browser/permissions
```

(That is the epic's command wrapper; without it, `npm run test:ui -- --area browser/permissions`.) Expected on the
unfixed code: 1, 2, 3 and 5 fail, 4 passes. After the change all pass. Then `npm run typecheck` and `npm run lint`.

Live smoke after the change (own pages, closed afterwards): zoom a tab, navigate to another origin, reload; open a
second tab and close it; in the popup-limiter fixture open a popup window and close the tab; turn unseen mode on,
minimize, navigate, read `document.visibilityState`.

## Concerns and risks

- **First-load events are lost by design** of Electron's order. Nothing relies on them; keep it that way (a
  `did-start-navigation` consumer cannot see the first load).
- **`!inPlace` includes navigations that never commit** (a download link, a 204): they still settle, as today, and
  now the bar goes with them.
- **Browser sessions:** the first load of a hidden session is not checked against its hosts, as today.
- **Search history** now records the first address of a tab, and a restored tab's address moves to the front.
- **Key collision across windows** (internal tab ids are per renderer): step 3 keeps today's refusal, but there is no
  longer a retry on the next `dom-ready`. In the move flow the source removes the page before the target gets it.
- **`_sendInternal`** remains Electron-internal (US-1757 note).
- **US-2477:** `logPageOfId` needs no change; `pageId` is updated in place; the `browser:register` message that the
  US-2438 test listens to is unchanged.

## Acceptance criteria

- One `BrowserGuest` per guest webContents, registered before its first request; no `previous`, no `keepCdpState`, no
  detach/attach pair per document.
- A guest without a valid identity, or whose embedder is not an app window, is not registered.
- A permission request made while a page loads shows a bar that works, in a new tab and in a used one.
- A same-document navigation keeps the prompt; a new document removes it; when main settles a request, its bar goes.
- Zoom, unseen-mode visibility, mute, popups, network log keys and agent-visible texts and shapes work as before.
- The new tests pass; typecheck (with the strict gate) and lint pass.

## Files changed

| File | Change |
|---|---|
| `src/shared/browser-guest-identity.ts` | New: format and validator |
| `src/main/browser/guest-registration.ts` | New: pairing and registration at attach |
| `src/main/browser-service.ts` | Pairing hook; `register` updates only; `unregister` checks the owner |
| `src/main/browser/BrowserGuest.ts` | One per contents; direct imports; `!inPlace`; crash settle; popups closed in `dispose` |
| `src/main/browser/BrowserGuestRegistry.ts` | `unregister` without options |
| `src/main/browser/PageVisibilityOverride.ts` | Per-document push |
| `src/main/browser-session/BrowserSessionNavigationLock.ts` | Watch from the first `dom-ready`; simpler detach |
| `src/main/ipc-sender-guard.ts` | `isAppWindowContents` |
| `src/main/permission-policy-service.ts` | Withdraw callback |
| `src/main/browser-service-composition.ts` | Sends `permission-settled` |
| `src/ipc/browser-ipc.ts`, `src/ipc/main/browser-handlers.ts` | Event and field; pass `event` to `unregister` |
| `src/renderer/editors/browser/BrowserWebviewModel.ts` | Identity attribute, settled event, blocked, context-menu and claim guards |
| `src/renderer/editors/browser/BrowserPromptsModel.ts` | Same-document keeps prompts; `withdrawPermission` |
| `src/main/browser/navigation-scheme-guards.ts`, `page-owner.ts` | Comments |
| `doc/architecture/browser-editor.md`, `key-files.md` | Step 11 |
| `integration-test/…/permissions/permissions.test.mjs`, two fixtures | Five tests |

## No change needed

`BrowserPopupRegistry.ts`, `popup-gate.ts`, `unload-guard.ts`, `user-activation.ts`, `browser-popup-service.ts`,
`browser-page-guard-service.ts`, `download-service.ts`, `network-logger.ts`, `PageNetworkLog.ts`,
`TestModeLog.ts`, `cdp/`, `BrowserGuestChannel.ts`, `BrowserWebviewItemView.ts`, `BrowserWebviewReadiness.ts`,
`BrowserPopupModel.ts`, `BrowserNavigationModel.ts`, `BrowserSiteExtensionController.ts`, `BrowserPageRemote*.ts`,
`open-window.ts` (zoom reapply), `main-services.ts`, the guest preload.

## Implementation record (2026-12-23)

- [x] Tests and fixtures added (step 0)
- [x] Steps 1-10 (shared identity, main registration, `BrowserGuest`, permissions, visibility, session lock, renderer)
- [x] Step 11: `browser-editor.md`, `key-files.md`, comments
- [x] `npm run typecheck` (strict gate) and `npm run lint` pass
- [x] Live smoke in an isolated `--open` test instance with a loopback server (not the user's running app)

| Test | Unfixed code | After the change |
|---|---|---|
| 1 first load of a new tab | failed: bar shown but dead, no "granted" | passed |
| 2 later load | failed: bar dead, no "granted" | passed |
| 3 same-document navigation | failed: bar removed | passed |
| 4 new document removes the prompt | passed | passed |
| 5 crashed page | failed: bar stays | passed |

Deviations:

- The tests open each page in a throwaway named profile, not Incognito: `window.screen` is refused while an Incognito page
  is visible, so the prompt bar could not be reached.
- The shared helper answers a prompt only after `document.readyState` is `complete`. Without that, the click landed before
  `dom-ready` and test 2 passed on the unfixed code.
- On the unfixed code test 1 showed a dead bar, not the "denied at once, no bar" that the plan predicted. The cause was not
  examined.
- `forwardVoiceTypingInput` and the other host hooks are built by `createGuestHostHooks()` in `guest-registration.ts`.

