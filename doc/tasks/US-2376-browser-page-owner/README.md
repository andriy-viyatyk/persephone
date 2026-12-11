# US-2376: One browser page owner resolver in main

**Epic:** [EPIC-244](../../epics/EPIC-244.md) · **Findings:** BRW-1 (and bugs B1/B2 it caused, fixed locally by US-2317 / `d29929a7`) in
[04-browser.md](../../reviews/refactoring-2026-12/04-browser.md) · **Roadmap:** item 3.2, [§3.6](../../reviews/refactoring-review-2026-12.md)
(guardrails 1 "no new protocol code", 3 "god files only shrink", 4 "plans name the owner", 5 "fix import direction", 8 "a rule used twice gets
a name" apply; no `window.persephone` change, so **`BOARD_BRIDGE_VERSION` does not bump**) · **Runs:** first task of the epic (US-2377 edits
`download-service.ts` after this one reshapes it).

## Goal

One function, `pageOwnerOf(contents)` in the new `src/main/browser/page-owner.ts`, answers "whose browser page is this webContents" for a
registered tab guest, a popup window at any depth, and a pending guest (a `<webview>` whose renderer has not registered it yet), and carries
the one "private page" fact. Downloads, permission prompts, the CDP / network-log / registration-key lookups and the ai-vision signal all ask
it; no call site spells "guest, else popup" again. The US-2317 fixes stay in force or get stronger; nothing is weakened.

## Background (verified in code, 2026-12-11)

### Who answers "whose page is this" today

| Site | What it does now |
|---|---|
| `src/main/download-service.ts` `resolveBrowserPage` (l.211) | `browserGuests.getByWebContents` then `browserPopups.getOwner(webContents.id)`; returns `{ ownerId, host, activation }`. |
| `download-service.ts` `handleWillDownload` (l.230) | `page` undefined + private session → cancel with notice (`main.downloadPrivateOwnerUnknown`, sent to `hostWebContents`); `page` undefined + not private → **`handleOrdinaryDownload` directly** (skips limiter, board URL claims, capture). This is the weak path for a pending guest. |
| `download-service.ts` `browserHostOf` (l.74), `sendToBrowserHost` (l.88), `getParentWindow` (l.221) | Three spellings of `(wc as WebContents & { hostWebContents? }).hostWebContents`. The cast is unneeded: `electron.d.ts:19425` types `readonly hostWebContents: WebContents \| null`. |
| `src/main/browser-service-composition.ts` (51 lines, 5 exports) | `createBrowserPermissionPromptHandler` (scans `browserGuests.entries()`), `getBrowserWebContentsForCdp(key)` (guest, else `browserPopups.getWebContents`), `sendBrowserAiVisionSignal` (scans guests; popups are a no-op), `getBrowserRegistrationKeyForWebContents(id)` (guest, else `browserPopups.getRegistrationKey`), `getBrowserLogAttributionForWebContents(id)` (guest, else `browserPopups.getAttribution`). Only importer: `src/main/main-services.ts:17-23,99-104,188`. |
| `src/main/browser/BrowserPopupRegistry.ts` | `getOwner(id)`, `getRegistrationKey(id)`, `getAttribution(id)` each re-scan `entries` by `webContents.id` (the same lookup three times); `getWebContents(key)` is the reverse (key → contents). `PopupEntry.editorId` is `rootGuest?.tabId ?? ""` (can be `""`). `popupKey(entry)` = `${rootKey.split("/")[0]}/${entry.id}`. |
| `src/main/browser/BrowserGuestRegistry.ts` | `getByWebContents`, `getByWebContentsId`, `hasWebContents`, `entries`, `get(key)`, `owned`, `pageSession`, `forSender`. |
| `src/main/browser-service.ts:86` `isRegisteredBrowserWebContents` | Exported, **no caller anywhere in `src`** (grep). Dead. |

Registration timing: `BrowserWebviewModel.attach` registers on `dom-ready` (`browserGuests.register(guest)` from `registerWebview`). Before that a guest is in neither
registry but already has `hostWebContents` and is created through `app.on("web-contents-created")` (`browser-service.ts:159`), where
`guardBrowserGuestAtCreation` (`navigation-scheme-guards.ts`) installs mute registration, scheme guards, the dialog guard and a deny
`setWindowOpenHandler`. The partition string does not carry the editor id (`shared/browser-partition.ts`: `browser-incognito-<random>`), so a pending
guest's editor id cannot be derived from its session.

### Every caller of the registry lookups (grep over `src/main`)

| Call | Verdict |
|---|---|
| `browserPopups.getOwner` (`download-service.ts:214`) | Replaced by the resolver. Method removed. |
| `browserPopups.getRegistrationKey`, `getAttribution` (`browser-service-composition.ts:43,49`) | Replaced by the resolver. Both removed. |
| `browserPopups.getWebContents(key)` (`browser-service-composition.ts:19`) | Stays; the resolver's reverse lookup is its only caller (registry-internal data). |
| `browserGuests.getByWebContentsId` (composition `:42,47`) | Only callers are the two composition helpers → removed. |
| `browserGuests.hasWebContents` (`browser-service.ts:87`) | Only caller is the dead `isRegisteredBrowserWebContents` → both removed. |
| `browserGuests.getByWebContents` in `BrowserSessionNavigationLock.ts:28` (attachment filter), `cdp-browser-test-methods.ts:33` (request routes exist only for tab guests), `PageVisibilityOverride.ts:33` (fed by guest attachments) | **Stay.** Each asks the tab-only, registry-internal question inside a guest-attachment callback, not "whose page is this". (US-2378 reworks `PageVisibilityOverride`.) |
| `browserGuests.entries()` in `browser-service.ts:143`, `PageVisibilityOverride.ts:50` | Stay (iterate guests of a sender). |
| `browserGuests.get(key)` / `owned` / `forSender` / `pageSession` (IPC handlers, popup service, fullscreen) | Stay (key-based IPC ownership). |

### Popup gating (BUG-2, US-2317; keep exactly)

`guardPopupWindow` (`src/main/browser/popup-policy.ts:76`) gives every popup its own `UserActivation` fed by `trackUserActivation(childContents)` and a
`BrowserPopupGate(childContents, activation)`; `window.open` needs `gate.allowOpen(...)` (one consumed gesture per open, plus the app-wide rate
limiter); the same `activation` is handed to `registerPopup`, and `browserPopups.getOwner` returns it. Its `sender: WebContents` parameter is
**unused** in the body (only passed down in the recursive call at l.110) → removed here (BRW-11 item). Do not touch the gate, the open handler or `showPopupOrigin`.

### Private rule (unchanged)

`isPrivatePageSession(ses)` (`src/main/browser/private-session.ts`): Tor session, or in-memory session other than the app partition. It stays the only
definition. Its callers today: `download-service.ts:232` and the client-certificate policy. After this task `download-service.ts` no longer calls it; the
resolver does (`isPrivate`).

### Pending popup windows: is there a script window before `did-create-window`?

Evidence available without launching Electron:
- `electron.d.ts` (`did-create-window`, ~l.17280): "Emitted _after_ successful creation of a window via `window.open`." `web-contents-created` fires when the
  WebContents object is created, i.e. earlier. `WebContents.opener` (`:19474`) exists: "the frame that opened this WebContents".
- `browser-network-service.ts:235-262` already relies on `web-contents-created` seeing a popup's `contents.session` ("a page's popup is a `BrowserWindow` on the
  same session"), so the session is known at creation.
- In Chromium the opener's `window.open()` returns a live window proxy before the browser process finishes `AddNewContents` (where Electron emits
  `did-create-window`); same-origin or `about:blank` popups can be scripted by the opener in that interval (`w.alert()`, `w.document.write("<script>…")`,
  `w.location = "file.zip"`). Whether the interval is actually reachable in Electron 44 is **not provable by reading**; it needs the live probe in step 1.
- The cost of guarding at creation is low and the guards are safe to run early (analysis below), so the plan guards regardless and uses the probe only to
  record whether the window was real in the commit/doc text.

Idempotence of the guards if they are run again later (read in code):
- `globalMuteService.register` (`global-mute-service.ts:15`): returns when the contents is already registered → re-run is a no-op (the first type string wins; use `"popup"` at creation as `popup-policy.ts` does today).
- `attachNavigationSchemeGuards`: adds three `on(...)` listeners; each only calls `preventDefault` on a blocked scheme → a duplicate is harmless but wasteful. **Not** re-run: `guardPopupWindow` stops calling it.
- `guardPageDialogs` (`page-dialog-guard.ts:61`): **not idempotent** — it `removeAllListeners("-run-dialog")` and installs a new handler with fresh `shownByOrigin` / `silencedOrigins` state, and adds a second `-cancel-dialogs` listener. A second call would reset a silenced origin. **Not** re-run: `guardPopupWindow` stops calling it (the creation guard owns it, exactly as `guardBrowserGuestAtCreation` owns it for webviews; `BrowserGuest` never re-calls it).
- `setWindowOpenHandler`: replaced, not stacked, so `guardPopupWindow` installing the real handler later replaces the creation-time deny handler.
- Dialog parent: `guardPageDialogs` uses `hostWebContents ?? contents` → a webview guest parents to the app window, a popup (no host) parents to its own window. This is already right; no resolver needed there.

## Design

**Owner of each rule (guardrail 4).**

| Rule | Owner | Reuses |
|---|---|---|
| "Whose browser page is this webContents" (tab / popup / pending), the key → contents reverse lookup, the log attribution shape | `src/main/browser/page-owner.ts` | `browserGuests`, `browserPopups` (records), `contents.hostWebContents`, `contents.opener` |
| "Private page session" | `private-session.ts` (unchanged); the resolver is its only caller for page contents | — |
| One gesture per open for tabs / popups; popup's own activation | `BrowserGuest.activation`/`popups`, `guardPopupWindow` (unchanged) | `UserActivation`, `BrowserPopupGate` |
| "Is this a browser page window before it registers" (creation-time guard predicate) | `pageOwnerOf(contents)?.kind === "pending"`; guards applied once via `applyPopupPageGuards` | `BrowserGuestRegistry.hasSessionGuest` (new, registry-internal) |
| Guards applied to every page contents from creation | `navigation-scheme-guards.ts` (`guardBrowserGuestAtCreation` + new `guardBrowserPopupAtCreation`) | `guardPageDialogs`, `attachNavigationSchemeGuards`, `globalMuteService` |

### `page-owner.ts` (new)

```ts
import { webContents as electronWebContents, type WebContents } from "electron";
import { browserGuests } from "./BrowserGuestRegistry";
import { browserPopups } from "./BrowserPopupRegistry";
import { isPrivatePageSession } from "./private-session";
import type { BrowserGuest } from "./BrowserGuest";
import type { UserActivation } from "./user-activation";

interface PageOwnerBase {
    /** One session fact (`isPrivatePageSession`), evaluated on first read: hot paths (network log) never pay for it. */
    readonly isPrivate: boolean;
}
/** A registered browser tab guest. */
export interface TabPageOwner extends PageOwnerBase {
    readonly kind: "tab";
    readonly host: WebContents;            // the app renderer (guest.senderWebContents)
    readonly editorId: string;
    readonly pageId?: string;
    readonly guest: BrowserGuest;
    readonly registrationKey: string;      // `<editorId>/<internalTabId>`, byte-identical to today
    readonly activation: UserActivation;   // the tab's own
}
/** A popup window at any depth, resolved through its root tab. */
export interface PopupPageOwner extends PageOwnerBase {
    readonly kind: "popup";
    readonly host: WebContents;            // the root tab's sender
    readonly editorId: string;
    readonly pageId?: string;
    readonly guest?: BrowserGuest;         // the root tab, if still registered
    readonly popupId: string;
    readonly registrationKey: string;      // `<editorId>/<popupId>`, byte-identical to today
    readonly activation: UserActivation;   // the popup's OWN activation (BUG-2), not the tab's
}
/** A browser page contents no registry knows yet: an unregistered `<webview>`, a popup window before `guardPopupWindow` registers it,
 *  or any other contents on a private page session. Has no gesture. */
export interface PendingPageOwner extends PageOwnerBase {
    readonly kind: "pending";
    readonly host?: WebContents;           // hostWebContents of the webview, or the resolved opener's host; undefined if unknown
    readonly editorId?: string;            // only when an opener chain reaches a registered page
    readonly activation: undefined;
}
export type PageOwner = TabPageOwner | PopupPageOwner | PendingPageOwner;

export function pageOwnerOf(contents: WebContents): PageOwner | undefined;     // undefined: not a browser page (app, board frame)
export function registeredPageOwnerOf(contents: WebContents): TabPageOwner | PopupPageOwner | undefined;  // registries only (hot paths)
export function pageOwnerOfId(webContentsId: number): TabPageOwner | PopupPageOwner | undefined;  // registered form, for the network logger
export function webContentsForRegistrationKey(key: string): WebContents | undefined;  // CDP: guest, else browserPopups.getWebContents(key)
export function logAttributionOf(owner: PageOwner | undefined): { pageId?: string; editorId: string; popupId?: string } | undefined;
```

Resolution is split in two internal functions, written once in `page-owner.ts` (guardrail 8), so registry-only callers never pay for pending classification:
- `registeredPageOwnerOf(contents)` (exported): steps 1-3 below, registry lookups only. `pageOwnerOfId`, `logAttributionOf`, the registration key (network-log hot path: every request of app/board contents) and `webContentsForRegistrationKey` use it.
- `pageOwnerOf(contents)` = `registeredPageOwnerOf(contents) ?? pendingOwnerOf(contents)` (step 4). Downloads, the permission prompt, the ai-vision signal and the creation guard use it. No `getType`, `hasSessionGuest` scan or `isPrivatePageSession` Tor scan runs on the request path.

Order:
1. `contents.isDestroyed()` → `undefined`.
2. `browserGuests.getByWebContents(contents)` → `tab`.
3. `browserPopups.findByWebContents(contents)` → `popup` (`guest` = `browserGuests.get(info.rootKey)`).
4. (`pendingOwnerOf`) `pending` when the contents **is a browser page that no registry knows**: `contents.getType() === "webview"` (`host` = `contents.hostWebContents ?? undefined`), or
   `contents.getType() === "window"` and `browserGuests.hasSessionGuest(contents.session)` (a popup window of a page whose session has a registered guest; `host`/`editorId` from the
   opener chain: `contents.opener` → `electronWebContents.fromFrame(frame)` → `pageOwnerOf` of it, depth-capped at 8, taking that owner's `host` and `editorId` when it is `tab`/`popup`/`pending` with one),
   or `isPrivatePageSession(contents.session)` for any other type (fail closed: never "not a page" on a private session).
5. Anything else → `undefined`.

Note `hasSessionGuest` can never be true for the app session (guests use `browser-*` partitions), so app windows and board frames stay `undefined`.

A `noopener` popup has no `opener` at creation; `pending` then has no `host`/`editorId` (private → cancel; non-private → limiter, no notice target). That is the intended
fail-closed/weak-but-gated result, not "not a browser page".

### Registry changes (record owners stay the registries)

`BrowserPopupRegistry.ts`: replace `getOwner`, `getRegistrationKey`, `getAttribution` by one lookup that the resolver wraps:

```ts
// before: three methods, each [...this.entries.values()].find(candidate.webContents.id === id && isLive)
// after:
export interface BrowserPopupInfo {
    readonly popupId: string; readonly rootKey: string; readonly key: string;      // key = popupKey(entry)
    readonly editorId: string; readonly pageId?: string;
    readonly sender: WebContents; readonly activation: UserActivation;
}
findByWebContents(contents: WebContents): BrowserPopupInfo | undefined { /* one scan, isLive */ }
```
`PopupEntry.editorId` becomes `rootKey.split("/")[0]` (the same split `popupKey` already uses) instead of `rootGuest?.tabId ?? ""`, so a popup always has an editor id and a
private popup can never get `privateOwnerId: ""`. (US-2377 replaces the split with `parseBrowserGuestKey`.) `getWebContents(key)` stays.

`BrowserGuestRegistry.ts`: remove `getByWebContentsId`, `hasWebContents`; add

```ts
/** True when a registered guest uses `ses`: the session of a browser page (popup windows share it). */
hasSessionGuest(ses: Session): boolean {
    for (const guest of this.guests.values()) if (guest.webContents.session === ses) return true;
    return false;
}
```

## Implementation plan

Order matters: create the resolver, move callers, delete the old paths, then the creation guard.

### Step 1 - live probe of the pending-popup window (done by the epic owner after implementation; the implementer skips it)
- [ ] With a running dev Persephone, open a page whose script runs on a click:
  `const w = window.open("about:blank"); w.alert("x"); w.document.write("<script>alert('y')<\/script>"); w.location = "<url of a file that downloads>";`
  Note whether an alert box or a download reaches the user before the popup bar/`popups-blocked`/title origin appears. Write the result (window real / not reproducible) in the
  task progress notes and the commit text. The creation guard below is applied either way.

### Step 2 - `src/main/browser/BrowserGuestRegistry.ts`
- [x] Remove `getByWebContentsId` and `hasWebContents`; add `hasSessionGuest(ses)` (above). Add `type Session` is already imported.

### Step 3 - `src/main/browser/BrowserPopupRegistry.ts`
- [x] Add `BrowserPopupInfo` + `findByWebContents(contents)`; delete `getOwner`, `getRegistrationKey`, `getAttribution`.
- [x] In `register`: `editorId: rootKey.split("/")[0]` (`pageId` stays `rootGuest?.pageId`).

### Step 4 - `src/main/browser/page-owner.ts` (new)
- [x] Implement the types and the four functions above. `isPrivate` as a lazy getter (`get isPrivate() { return isPrivatePageSession(contents.session); }`), because the network-log
  hook calls `pageOwnerOfId` on every request and the Tor scan in `isPrivatePageSession` is not free. `logAttributionOf`: `tab` → `{ pageId, editorId }`; `popup` → `{ pageId, editorId, popupId }`;
  `pending`/`undefined` → `undefined` (today's results, including "no attribution" for an unregistered contents).
  `webContentsForRegistrationKey(key)`: `const guest = browserGuests.get(key); return guest && !guest.webContents.isDestroyed() ? guest.webContents : browserPopups.getWebContents(key);` (identical to `getBrowserWebContentsForCdp` today).
- [x] Import direction: `page-owner.ts` imports only registries, `private-session.ts`, electron; nothing imports it from inside `BrowserGuest*` / `BrowserPopupRegistry` (no cycle; check `npm run lint` import zones).

### Step 5 - `src/main/download-service.ts`
- [x] Delete `BrowserPageOwner`, `browserHostOf`, `sendToBrowserHost`, `resolveBrowserPage`; remove the `browserGuests`, `browserPopups`, `isPrivatePageSession`, `UserActivation` imports; import `pageOwnerOf`.
- [x] `getParentWindow`: `const host = webContents.hostWebContents ?? webContents; return BrowserWindow.fromWebContents(host) ?? undefined;` (typed property, no cast; behaviour identical; a popup parents its own Save dialog to itself).
- [x] `downloadRequestLimiter.allow(contents, activation)` takes `activation: UserActivation | undefined` (`src/main/browser/download-request-limiter.ts`); `undefined` means "no gesture": `if (!activation?.consume() && page.usedFreeDownload) return false;`.
- [x] Rewrite `handleWillDownload` (rules: private + no editor id → cancel with the existing notice; pending/unknown browser page still passes the limiter with no gesture; never a straight path to `handleOrdinaryDownload`):

```ts
// before
const page = this.resolveBrowserPage(webContents);
const isPrivate = isPrivatePageSession(webContents.session);
if (!page && isPrivate) { item.cancel(); sendToBrowserHost(webContents, "eBoardNotify", {...}); return; }
if (!page) return this.handleOrdinaryDownload(item, webContents);
if (!downloadRequestLimiter.allow(webContents, page.activation)) { ...sendToRenderer(page.host, ...) ... }
...
return this.handleOrdinaryDownload(item, webContents, isPrivate ? page : undefined);

// after
const owner = pageOwnerOf(webContents);
if (!owner) return this.handleOrdinaryDownload(item, webContents);          // not a browser page (app / board contents), as before
if (owner.isPrivate && owner.editorId === undefined) {
    // Fail closed: a private download with no known owner must never be recorded as a normal one.
    item.cancel();
    sendToRenderer(owner.host, "eBoardNotify", { message: t("main.downloadPrivateOwnerUnknown"), type: "warning" } satisfies BoardNotifyMsg);
    return;
}
if (!downloadRequestLimiter.allow(webContents, owner.activation)) {           // pending: no gesture, one free download per document
    item.cancel();
    if (downloadRequestLimiter.shouldNotify(webContents)) sendToRenderer(owner.host, "eBoardNotify", { message: t("main.downloadsBlocked"), type: "warning" } satisfies BoardNotifyMsg);
    return;
}
... claim branch: only when owner.host is defined (it needs the renderer to open the board); otherwise skip the claim and fall through
...
if (downloadCapture.capture(item, webContents)) return;                      // keyed by contents; needs no host
return this.handleOrdinaryDownload(item, webContents, owner.isPrivate && owner.editorId !== undefined ? { ownerId: owner.editorId, host: owner.host } : undefined);
```
  `privateOwner` argument becomes `{ ownerId: string; host?: WebContents }` (a small local type, `DownloadRecord.privateHost?: WebContents` already optional; `notify` for a private record with no `privateHost` sends nothing, so it is never broadcast — keep that).
  Because the private-without-editor-id case is cancelled above, the private ordinary path always has an `editorId`; a private download from a pending popup whose opener chain resolved gets that editor id and host and is handled as the page's private download (not broadcast, not agent-listed, not persisted, folder not remembered: the existing `privateOwnerId` branches at `chooseDownloadPath`, `getDownloads`, `persist`).
- [x] Evidence for what a pending guest needs: board URL claims need the renderer host (`eOpenClaimedBrowserDownload`, `eBoardNotify` go through `sendToRenderer(page.host)`); a pending webview has `hostWebContents`, so claims work; a pending popup with no resolved host cannot deliver a claim, so the claim branch is skipped (today an unregistered popup never reached it either). `downloadCapture.capture` needs only the contents. Keep `privateOwnerId` = editor id and `privateHost` semantics.
- [x] The `handleOrdinaryDownload` `referrerUrl`/Tor logic is untouched (US-2377 moves the routed-session predicate).

### Step 6 - `src/main/browser-service-composition.ts` and `src/main/main-services.ts`
Decision: `main-services.ts` stays a table (roadmap §7), so no lambdas are inlined there. `browser-service-composition.ts` is kept with exactly two helpers, `createBrowserPermissionPromptHandler` and `sendBrowserAiVisionSignal`; each is a `pageOwnerOf` call plus its tab-only policy (real policy, not a forwarding wrapper). The three lookups (`getBrowserWebContentsForCdp`, `getBrowserRegistrationKeyForWebContents`, `getBrowserLogAttributionForWebContents`) are deleted from it and `main-services.ts` imports their replacements from `page-owner.ts` directly.

```ts
// browser-service-composition.ts after
export function createBrowserPermissionPromptHandler(): PermissionPromptHandler {
    return (contents, permissionRequest) => {
        const owner = pageOwnerOf(contents);
        if (owner?.kind !== "tab") return false;       // epic decision: popup / pending have no prompt bar -> denied
        owner.guest.sendEvent("permission-request", { permissionRequest });
        return true;
    };
}
export function sendBrowserAiVisionSignal(target: WebContents, payload: string, executionContextId: number, mainContext: boolean): void {
    const owner = pageOwnerOf(target);
    if (owner?.kind !== "tab") return;                 // popups were never signalled (unchanged)
    owner.guest.sendEvent("ai-vision-signal", { registrationKey: owner.registrationKey, payload, executionContextId, mainContext });
}

// main-services.ts: imports from "./browser/page-owner" (webContentsForRegistrationKey, pageOwnerOfId, logAttributionOf); table entries
//   cdp.getWebContents: webContentsForRegistrationKey
//   networkLogger.resolveWebContentsId: (id) => pageOwnerOfId(id)?.registrationKey
//   networkLogger.resolveAttribution:   (id) => logAttributionOf(pageOwnerOfId(id))
```
- [x] Remove the `browserGuests` / `browserPopups` imports from the composition file. `folder-structure.md` / `key-files.md` entries for the file stay valid; adjust wording at `/document` time.

### Step 7 - `src/main/browser/popup-policy.ts` and `BrowserGuest.ts`
- [x] `guardPopupWindow(childWindow, sendEvent, registerPopup, openerId, opener)`: remove the unused `sender` parameter (and the recursive call's argument); replace the `globalMuteService.register`, `attachNavigationSchemeGuards` and `guardPageDialogs` calls by one `applyPopupPageGuards(childContents)` (step 8: a no-op when the creation guard already ran, so a popup the creation predicate missed still gets every guard; never weaker than today). Keep `trackUserActivation`, `BrowserPopupGate`, `showPopupOrigin`, `setWindowOpenHandler`, `registerPopup`, `did-create-window` unchanged.
  Remove now-unused imports (`WebContents` stays: `opener: WebContents`).
- [x] `src/main/browser/BrowserGuest.ts:191`: `guardPopupWindow(childWindow, sendPopupEvent, registerPopup, rootTabId, rootContents);` (`rootSender` is still used by `sendPopupEvent`/`registerPopup`).

### Step 8 - creation-time guard for popup windows (`navigation-scheme-guards.ts`, `browser-service.ts`)

```ts
// navigation-scheme-guards.ts (after guardBrowserGuestAtCreation)
const guardedPopups = new WeakSet<WebContents>();

/** The guards every popup window of a browser page has, applied exactly once per contents: mute registration,
 *  scheme guards and the one-box dialog guard. Called from the creation guard and from `guardPopupWindow`; the second call is a no-op
 *  (this also makes the non-idempotent `guardPageDialogs` safe to reach from both). */
export function applyPopupPageGuards(contents: WebContents): void {
    if (guardedPopups.has(contents)) return;
    guardedPopups.add(contents);
    globalMuteService.register(contents, "popup");
    attachNavigationSchemeGuards(contents);
    guardPageDialogs(contents);
}

/** Policy for a popup window of a browser page from the moment its WebContents exists, before `guardPopupWindow`
 *  (from `did-create-window`) registers it. */
export function guardBrowserPopupAtCreation(contents: WebContents): void {
    applyPopupPageGuards(contents);
    contents.setWindowOpenHandler(() => ({ action: "deny" }));   // creation path only; guardPopupWindow replaces it with the gated handler
}
```
```ts
// browser-service.ts initializeBrowserService, web-contents-created
// before
if (contents.getType() === "webview") guardBrowserGuestAtCreation(contents);
// after
const type = contents.getType();
if (type === "webview") guardBrowserGuestAtCreation(contents);
else if (type === "window" && pageOwnerOf(contents)?.kind === "pending") guardBrowserPopupAtCreation(contents);
```
- [x] Predicate (exact): `getType() === "window"` and the contents' session has a registered browser guest (`hasSessionGuest`) — the same "popup is on the page's session" fact `browser-network-service.ts:235` already relies on at this event; or a private page session (fail closed). It is false for app windows, board windows, the audio window and `BrowserSessionWindow` (app session; no guest uses it). If `contents.opener` is available here it only refines `host`/`editorId`; the predicate does not depend on it (a `noopener` popup has none).
- [ ] Verify in the live check that `listenerCount("-run-dialog") > 0` for a popup at this event (the same assumption `guardBrowserGuestAtCreation` makes for webviews; `guardPageDialogs` returns early and Electron's own handler stays in charge if not).
- [x] Order inside `initializeBrowserService`'s handler is unaffected: `browser-network-service.ts`'s own `web-contents-created` hook (WebRTC policy) is independent.

### Step 9 - small removals and doc pointers
- [x] Delete `isRegisteredBrowserWebContents` from `browser-service.ts` (no caller).
- [x] `src/main/browser/page-dialog-guard.ts:81`: drop the cast, `const host = contents.hostWebContents ?? contents;` (typed; behaviour identical).
- [ ] At completion (`/document`): `doc/architecture/browser-editor.md` (the page-guards row ~l.503 and the creation-guard row ~l.318: add the popup creation guard and `page-owner.ts`), `key-files.md`, `folder-structure.md` (composition file gone).

## Before / after summary of behaviour

| Case | Before | After |
|---|---|---|
| Tab download | guest → limiter (tab activation) | tab owner → limiter (tab activation); same |
| Popup of an incognito/Tor page, registered | `browserPopups.getOwner` → private owner | popup owner, `isPrivate`, `editorId` → same result |
| Incognito/Tor `<webview>` not yet registered, first navigation is a download | `page` undefined + private → cancel + notice | pending + private + no `editorId` → cancel + notice (same, now by rule) |
| Non-private pending `<webview>` download | straight to `handleOrdinaryDownload` (no limiter/claims/capture) | limiter with no gesture, then claims (host = `hostWebContents`), capture, ordinary |
| Popup window before registration, non-private | ordinary download (weak path) | pending: limiter no gesture, then ordinary; no host unless opener resolves |
| Popup window before registration, private | cancel (owner unknown) | cancel, or private download of the opener's page when the opener chain resolves (still never broadcast/listed/persisted) |
| Permission prompt from popup / pending | denied (registry miss) | denied (`kind !== "tab"`), epic decision |
| CDP key → contents, registration key, log attribution, ai-vision | each: guest, else popup | resolver; same strings and shapes |

## Concerns / decisions

- **Private + pending editor id.** A first-navigation download in a brand new private tab is still cancelled (no editor id is derivable before registration). Known limitation carried from US-2317 ("not checked"); a fix would need the editor id on the webview partition or an early registration hook, which is out of scope. Fail closed is the epic invariant.
- **Opener chain.** `contents.opener` at `web-contents-created` is not verified; the design only uses it to improve `host`/`editorId` of a pending popup. If it is `null` at that time, private pending popups are cancelled and non-private ones are limited with no notice: still safe. Check `pageOwnerOf` on a registered-late popup in the live probe.
- **Creation-time popup guard vs BUG-2.** The creation guard installs a deny window-open handler, never the gated one; the gate and its single-gesture rule stay in `guardPopupWindow`. No new way to open windows exists in the interval.
- **`isPrivate` laziness.** Registered owners keep `isPrivate` a lazy getter; the network-log path uses only the registered form, so it never runs the Tor scan.
- **Scan cost.** `hasSessionGuest` is a linear scan over registered guests, run per created window contents and per download of an unregistered contents. Acceptable: after the registered/pending split it is not on the request path.
- **Unresolved by reading:** whether the pending-popup script window is reachable in Electron 44 (step 1); the plan is safe either way.
- No unit tests (project rule); verification is live.

## Acceptance criteria

- [ ] `pageOwnerOf` exists in `src/main/browser/page-owner.ts`; `rg "browserPopups\.(getOwner|getRegistrationKey|getAttribution)|getByWebContentsId|hasWebContents|isRegisteredBrowserWebContents|getBrowserWebContentsForCdp|getBrowserRegistrationKeyForWebContents|getBrowserLogAttributionForWebContents|browserHostOf|resolveBrowserPage" src` finds nothing; no `hostWebContents?:` cast remains in `src/main`.
- [ ] `browser-service-composition.ts` holds exactly `createBrowserPermissionPromptHandler` and `sendBrowserAiVisionSignal`; `main-services.ts` has no inline lambdas for them; `npm run typecheck` and `npm run lint` (import zones) pass.
- [ ] `guardPopupWindow` has no `sender` parameter; popups still use their own `UserActivation` + `BrowserPopupGate`.
- [ ] Live, normal tab: a download saves via the Save dialog, appears in the downloads list for all windows and in `recentDownloads.json`.
- [ ] Live, Incognito tab: a download works, is shown only in that page's window, is absent from the agent download list (`getDownloads()` without viewer) and from `recentDownloads.json`; the Save dialog folder is not remembered.
- [ ] Live, popup window of an Incognito page: a download from the popup is not broadcast to other windows, not in the agent list, not in `recentDownloads.json`.
- [ ] Live, popup permission prompt (e.g. geolocation/notifications from a popup) is denied and no prompt bar appears in the opener tab; a tab's prompt still shows.
- [ ] Live, a popup running `setTimeout(() => window.open(...), 500)` without a gesture opens nothing; after a click inside the popup, exactly one open is allowed (US-2317 behaviour).
- [ ] Live, a script window probe (step 1) recorded; a popup `alert()` still shows one native box titled with the origin, parented to the popup window; the "prevent more dialogs" checkbox still appears from the second box (the dialog guard ran once).
- [ ] CDP and network log: `<editorId>/<id>` keys byte-identical for a tab and a popup (agent `browser` page list and network log of a popup still attribute to its page and `popupId`); the ai-vision signal still reaches a tab.
- [ ] A non-private pending-webview download (new tab whose first navigation is a file) now goes through the limiter (one free download, a second without a gesture is blocked with the notice).

## Files changed

| File | Change |
|---|---|
| `src/main/browser/page-owner.ts` | **New**: `pageOwnerOf`, `pageOwnerOfId`, `webContentsForRegistrationKey`, `logAttributionOf`, owner types |
| `src/main/browser/BrowserGuestRegistry.ts` | remove `getByWebContentsId`, `hasWebContents`; add `hasSessionGuest` |
| `src/main/browser/BrowserPopupRegistry.ts` | `findByWebContents` + `BrowserPopupInfo` replace `getOwner`/`getRegistrationKey`/`getAttribution`; `editorId` from `rootKey` |
| `src/main/download-service.ts` | resolver in `handleWillDownload`; remove cast helpers and imports; optional host in the private-owner type |
| `src/main/browser/download-request-limiter.ts` | `allow(contents, activation: UserActivation \| undefined)` |
| `src/main/browser-service-composition.ts` | reduced to the two tab-only policy helpers, now `pageOwnerOf` calls; the three lookups removed |
| `src/main/main-services.ts` | import `webContentsForRegistrationKey`, `pageOwnerOfId`, `logAttributionOf` from `page-owner.ts`; table entries only |
| `src/main/browser/popup-policy.ts` | drop `sender` param and the guards moved to creation |
| `src/main/browser/BrowserGuest.ts` | one call-site argument |
| `src/main/browser/navigation-scheme-guards.ts` | add `applyPopupPageGuards` (once per contents, `WeakSet`) and `guardBrowserPopupAtCreation` |
| `src/main/browser-service.ts` | `web-contents-created` guards popup windows; delete `isRegisteredBrowserWebContents` |
| `src/main/browser/page-dialog-guard.ts` | drop the `hostWebContents` cast |
| `doc/architecture/browser-editor.md`, `key-files.md`, `folder-structure.md` | `/document` pointers |

## Files that need NO change

`src/main/browser/private-session.ts` (rule unchanged), `popup-gate.ts`, `user-activation.ts`, `unload-guard.ts`, `BrowserGuest.ts` (beyond the call site), `src/main/download-capture.ts`, `download-path-queue.ts`,
`permission-policy-service.ts` (the handler type and deny-on-false stay), `src/main/browser-network-service.ts`, `cdp-service.ts`, `network-logger.ts`, `cdp/cdp-browser-test-methods.ts`,
`cdp/cdp-ai-vision-binding.ts`, `browser-session/BrowserSessionNavigationLock.ts`, `browser/PageVisibilityOverride.ts` (US-2378), `browser/browser-popup-service.ts`, `browser-page-guard-service.ts`,
`webcontents-lifetime.ts` (no new lifetime listener is added: the resolver is stateless and the creation guard attaches only listeners that die with the contents), `src/shared/**`, `src/renderer/**`, `src/ipc/**` (no wire change; `DownloadEntry.privateOwnerId` stays the editor id).
