# US-2589: Protected media and notifications in private pages

**Epic:** [EPIC-278](../../epics/EPIC-278.md) · **Status:** Done · **Findings:** decision D5, half of BRW2-4, the small item
"`SetBrowserSitePermissionRequest` carries no origin" of [05-browser.md](../../reviews/code-review-2026-12-24/05-browser.md)

## Goal

Tor pages get no protected media and no notifications, without a bar. Incognito pages ask.
A choice made in the Site permissions popover applies only to the origin that the popover showed.

## Background

### Owners today

| File (`src/main/` unless stated) | Holds |
|---|---|
| `permissions/permission-policy-service.ts` | `handleCheck` and `handleRequest` (two separate lists), the pending requests, `resolvePermissionRequest` |
| `permissions/site-permission-store.ts` | `PROMPTABLE`, saved decisions (profiles, `browser-permissions.json`), in-memory decisions (`privateDecisions`, a `WeakMap<Session, …>`), the popover's list / set / reset |
| `browser/session-partitions.ts` | `sessionFor(partition)` remembers the parsed partition; `partitionOf(ses)` returns `profile`, `incognito`, `tor` or undefined |
| `browser/private-session.ts` | `isPrivatePageSession`, `endPrivateSession` |
| `network/session-request-hooks.ts` | the one `webRequest` owner of every session (no `onHeadersReceived` anywhere yet) |

### Session kinds

- App window (`appPartition`) and file access (`persist:`): own branches in both functions. Boards are subframes of the app session.
- Web sessions: profile (`persist:browser-<name>`), Incognito (`browser-incognito-<uuid>`), Tor (`browser-tor-<uuid>`). Popups share the
  session of their page. A board session window (`browser-session/`) shows an ordinary browser page, so the same kinds apply.
- `partitionOf` is set before the first page load (`will-attach-webview` calls `sessionFor`) and never removed, so an armed but not
  connected Tor session and an ended one keep their kind. `torService.proxiedPartitions` is never cleared either.

### What Chromium does (checked in the code and `electron.d.ts`; not run)

- Notifications: with a check handler, `Notification.permission` and `permissions.query` read the handler's answer (`denied` for an unasked
  site today, in every web session), and `requestPermission()` still reaches the **request** handler (the existing test "notification prompt
  remembers Allow" proves it). Service workers call the check handler with `webContents === null`. So a rule by session kind, applied before
  anything else, covers frames, popups and service workers.
- Notifications need a secure context. `http://127.0.0.1:<port>` is one, and a Tor page sends it through the SOCKS proxy.
- Protected media: see the measurement. The permission handlers cannot refuse it; the permissions policy `encrypted-media` can.
- The repository has no notes on Widevine beyond: Castlabs build `44.9.3+wvcus`, `components.whenReady()` in `main-setup.ts`, no VMP in dev.

### Measured (protected media)

Throwaway Electron script, the pinned 44.9.3 (Chromium 152), hidden windows, own `userData`, loopback server, component updates off, so
**Widevine was not installed**; ClearKey is built in. Both permission handlers answered false. "Header" is `withProtectedMediaOff` of step 1
on `onHeadersReceived`; "observer" is a `ReportingObserver` for `permissions-policy-violation` made in an isolated-world preload.

| Case | Without the header | With the header (on the document response only) | Observer |
|---|---|---|---|
| ClearKey `requestMediaKeySystemAccess` + `createMediaKeys`, plain page | granted (**check** handler called, its `false` ignored; request handler not called) | `SecurityError`, no handler called | fires, `featureId: "encrypted-media"`, on every call |
| Page sends `Permissions-Policy: !!!` | granted | `SecurityError` | fires |
| Page sends `Permissions-Policy: encrypted-media=*` and `Feature-Policy: encrypted-media *` | granted | `SecurityError` | fires |
| `distinctiveIdentifier: "required"`, persistent license | `NotSupportedError`, request handler not called | `SecurityError` | fires |
| `com.widevine.alpha` (CDM absent) | `NotSupportedError` | `SecurityError` (refused before any CDM) | fires |
| Same-origin iframe | granted | `SecurityError` | fires in the frame |
| `srcdoc` iframe | granted | `SecurityError` | fires in the frame |
| Cross-origin iframe with `allow="encrypted-media"` | granted | `SecurityError` | fires in the frame (the parent gets only a `potential-…` report, another type) |
| Script-made `about:blank` iframe, called from the parent | granted | `SecurityError` | **silent** (no preload ran there) |
| `about:blank` popup (`window.open`) | granted | **granted: escapes the header** | silent |

Not measured: Widevine with the CDM installed (whether its request handler is ever called), and a `<webview>` (windows were used).

### Design

1. One rule table (`web-permission-rules.ts`) for web sessions, read by the check and the request, with the session kind.
2. Tor: `notifications` and `mediaKeySystem` are refused. Profiles: unchanged. Incognito: notifications unchanged (ask);
   `mediaKeySystem` follows the saved answer of the private session.
3. Private sessions also get `encrypted-media=()` in response headers: Tor always, Incognito until the user allowed protected content for
   the site.
4. Incognito **asks**: the guest preload sees the policy violation and tells the host renderer; the renderer shows the normal permission
   bar, "This site wants to play protected content (DRM). Allow reloads the page." **Allow** stores the choice for this private session and
   reloads the tab, which then gets no header. **Block** stores it too, so the page is not asked again in this session. A new document
   removes an unanswered bar. Tor pages and profiles never see it (they have no `mediaKeySystem` choice). Main gets no new message.
5. The key `mediaKeySystem` is offered only in Incognito. It is not in `PROMPTABLE`, so it never enters `browser-permissions.json`.

### Check and request, before and after

"saved" = the existing logic: allow only with a saved allow (check), or allow / block / bar (request).

| Permission | Check today | Request today | After: profile | After: Incognito | After: Tor |
|---|---|---|---|---|---|
| `fullscreen`, `pointerLock`, `clipboard-sanitized-write` | true | allow | same | same | same |
| `mediaKeySystem` | true | allow | same | saved | refused |
| `notifications` | saved (frame's origin) | saved (top frame only) | same | same | refused |
| `media` (camera, microphone) | saved | saved | same | same | same |
| `openExternal` | false | saved (main frame) | same | same | same |
| other `PROMPTABLE` keys | saved | saved | same | same | same |
| `keyboardLock` | false | main frame only | same | same | same |
| `fileSystem` | false | path policy, bar | same | same | same |
| `storage-access`, `top-level-storage-access`, `display-capture`, `hid`, `serial`, `usb`, `deprecated-sync-clipboard-read`, unknown | false | refused | same | same | same |

The check still refuses everything without a valid top-level HTTP(S) origin. The app and file access branches do not change.

### Answers and origins

| Message | Names an origin? | Change |
|---|---|---|
| `resolvePermissionRequest(requestId, decision)` | by `requestId`: main stores the origin and keys when it shows the bar (`pending`), and applies the answer to them, not to the current page | none |
| `setSitePermission` (popover switch) | **no**: main uses the current page | add `origin`, refuse another one |
| `resetSitePermissions` | no; it only returns choices to Ask | none |
| `askBoardScheme` | renderer only | none |

## Implementation plan

Do the UI tests first and run them on the unfixed code.

### 1. New `src/main/permissions/web-permission-rules.ts` (pure, no Electron import)

- [ ] Move `BrowserPermissionKey` and `PROMPTABLE` here from `site-permission-store.ts` (the store re-exports the type only;
      `permission-policy-service.ts` drops its `PROMPTABLE` import) and add `"mediaKeySystem"` to the type, **not** to `PROMPTABLE`.
- [ ] Add:

```ts
export type WebSessionKind = BrowserPartition["kind"]; // "profile" | "incognito" | "tor", from src/shared/browser-partition
export type WebPermissionRule = "grant" | "deny" | "saved" | "main-frame" | "file-access";

/** The one rule table of web pages: the permission check and the permission request both read it. */
export function webPermissionRule(kind: WebSessionKind, permission: string): WebPermissionRule {
    switch (permission) {
        case "fullscreen": case "pointerLock": case "clipboard-sanitized-write": return "grant";
        case "mediaKeySystem": return kind === "profile" ? "grant" : kind === "incognito" ? "saved" : "deny";
        case "notifications": return kind === "tor" ? "deny" : "saved";
        case "keyboardLock": return "main-frame";
        case "fileSystem": return "file-access";
        case "media": case "openExternal": return "saved";
        default: return PROMPTABLE.has(permission as BrowserPermissionKey) ? "saved" : "deny";
    }
}

/** The site choices a session of this kind has: the popover rows and the keys that can be asked for. */
export function offeredPermissionKeys(kind: WebSessionKind): Set<BrowserPermissionKey> {
    const keys = new Set(PROMPTABLE);
    if (kind === "tor") keys.delete("notifications");
    if (kind === "incognito") keys.add("mediaKeySystem");
    return keys;
}

/**
 * Response headers that turn protected media off for a document. `Permissions-Policy`: the last member wins, so ours goes
 * last. `Feature-Policy` (first declaration wins) still applies when a site sends a `Permissions-Policy` that does not parse.
 */
export function withProtectedMediaOff(headers: Record<string, string[]>): Record<string, string[]> {
    const result = { ...headers };
    const take = (name: string): string[] => {
        const values: string[] = [];
        for (const key of Object.keys(result)) {
            if (key.toLowerCase() !== name.toLowerCase()) continue;
            values.push(...result[key]);
            delete result[key];
        }
        return values;
    };
    result["Permissions-Policy"] = [[...take("Permissions-Policy"), "encrypted-media=()"].join(", ")];
    result["Feature-Policy"] = [["encrypted-media 'none'", ...take("Feature-Policy")].join("; ")];
    return result;
}
```

### 2. `src/main/browser/session-partitions.ts`: the one function that says the kind

- [ ] Add:

```ts
/** The kind of a web page's session. An in-memory session main does not know counts as Tor, the strictest. */
export function webSessionKind(ses: Session): BrowserPartition["kind"] {
    return partitions.get(ses)?.kind ?? (ses.isPersistent() ? "profile" : "tor");
}
```

Call it only for sessions that are neither the app's nor the file access one. An unknown persistent session behaves as today (nothing
saved, no bar).

### 3. `src/main/permissions/site-permission-store.ts`

- [ ] `list(ses, origin)`: `const offered = offeredPermissionKeys(webSessionKind(ses))`; replace both uses of `PROMPTABLE` there by
      `offered`. `isSitePermissionKey` also accepts `"mediaKeySystem"`.
- [ ] `setSitePermissionDecision`: after the existing tests,
      `if (!key.startsWith("openExternal:") && !offeredPermissionKeys(webSessionKind(ses)).has(key)) return false;`
      (a Tor page cannot store `notifications`; only Incognito can store `mediaKeySystem`).
- [ ] `sanitizePermissionStore` stays on `PROMPTABLE`.
- [ ] Add:

```ts
/** May a document of this session use protected media? `topUrl` is the page's top-level address. */
export function mayUseProtectedMedia(ses: Session, topUrl: string | undefined): boolean {
    if (!isPrivatePageSession(ses)) return true; // the app window and profiles
    const origin = normalizeOrigin(topUrl);
    return webSessionKind(ses) === "incognito" && !!origin && sitePermissionStore.get(ses, origin, "mediaKeySystem") === "allow";
}
```

  `isPrivatePageSession` (`browser/private-session.ts`) covers every in-memory session except the app's, so an unknown private session is
  `tor` by `webSessionKind` and gets the header.
- [ ] Add `forgetSession(ses: Session): void { this.privateDecisions.delete(ses); }` to the class.

### 4. The answers end with the session

`private-session.ts` is **not** edited here. US-2588 adds `onPrivateSessionEnded(listener: (ses: Session) => void)` to it (implement
US-2588 first).

- [ ] In `site-permission-store.ts`, at module level under `export const sitePermissionStore`:
      `onPrivateSessionEnded((ses) => sitePermissionStore.forgetSession(ses));`

### 5. `src/main/network/session-request-hooks.ts`

- [ ] Add to `hookSession`, and name `onHeadersReceived` in the file comment:

```ts
ses.webRequest.onHeadersReceived(filter, (details, callback) => {
    const contents = details.webContents && !details.webContents.isDestroyed() ? details.webContents : undefined;
    const topUrl = details.resourceType === "mainFrame" ? details.url : contents?.getURL();
    if (mayUseProtectedMedia(ses, topUrl)) { callback({}); return; }
    callback({ responseHeaders: withProtectedMediaOff(details.responseHeaders ?? {}) });
});
```

It applies to every response of a private session, so that a response a service worker passes on keeps the header.
A throw must not leave the request without an answer: `withProtectedMediaOff` and `mayUseProtectedMedia` do not throw for any input.

### 6. `src/main/permissions/permission-policy-service.ts`: the table, and the types (half of BRW2-4)

- [ ] Replace the two conditional types (they are the cause of 51 of the 52 `strictNullChecks` errors):

```ts
type RequestHandler = NonNullable<Parameters<Session["setPermissionRequestHandler"]>[0]>;
type CheckHandler = NonNullable<Parameters<Session["setPermissionCheckHandler"]>[0]>;
interface PermissionRequest { webContents: WebContents; permission: Parameters<RequestHandler>[1]; details: Parameters<RequestHandler>[3]; callback: (allowed: boolean) => void }
interface PermissionCheck { webContents: WebContents | null; permission: Parameters<CheckHandler>[1]; origin: string; details: Parameters<CheckHandler>[3] }
```

- [ ] Line 278 of `installAppDisplayMedia` (the other error): pass `request.frame!`, with the reason on one line: a grant is consumed only
      for a live frame.
- [ ] `handleCheck`, web part (after `if (!top) return false;`), replaces the two long `if` lines:

```ts
const rule = webPermissionRule(webSessionKind(ses), permission);
if (rule === "grant") return true;
if (rule !== "saved") return false;
// unchanged: the `media` branch, `openExternal` returns false, then
const key = permission as BrowserPermissionKey;
const owner = isFrameScoped(key) ? normalizeOrigin(origin) : top;
return !!owner && sitePermissionStore.get(ses, owner, key) === "allow";
```

- [ ] `handleRequest`, web part (after the `fileAccessSession` line), replaces the four `if` lines up to `requestKeys`:

```ts
const kind = webSessionKind(ses);
const rule = webPermissionRule(kind, permission);
if (rule === "grant") { callback(true); return; }
if (rule === "deny") { callback(false); return; }
if (rule === "main-frame") { callback(details.isMainFrame); return; }
if (rule === "file-access") { requestFileSystemAccess(ses, request); return; }
const keys = requestKeys(permission, details, offeredPermissionKeys(kind));
```

  `requestKeys` takes the set as a third argument and uses it instead of `PROMPTABLE`.
- [ ] `scripts/typecheck-strict.mjs` lists single files in `strictFiles`: add `permission-policy-service.ts`, `site-permission-store.ts`,
      `web-permission-rules.ts` under `src/main/permissions/`, and `src/main/browser/session-partitions.ts`. The folder
      `src/main/permissions` is not added (the file-system policy files were not checked). Fix a new error at the declared type; no
      runtime condition changes.

### 7. The origin of a popover answer

- [ ] `src/ipc/browser-ipc.ts`: add `"mediaKeySystem"` to `BrowserPermissionKey`; `SetBrowserSitePermissionRequest` gets `origin: string;`.
- [ ] `src/main/browser/browser-service.ts`, `setSitePermission`: before the store call,

```ts
if (typeof request.origin !== "string" || normalizeOrigin(registration.webContents.getURL()) !== request.origin) return false;
```

  and pass `request.origin` to `setSitePermissionDecision` (import `normalizeOrigin` from the store).
- [ ] `BrowserGuestChannel.setSitePermission(registrationKey, origin, key, decision)` sends `origin`.
- [ ] `BrowserSitePermissionsModel.set`: read `const origin = this.state.get().permissions.origin;` (the heading the user sees) and pass
      it. When main answers `false`, call `await this.load()` so that the switch shows the stored value.

### 8. Incognito asks for protected content

- [ ] `src/ipc/browser-guest-messages.ts`: channel `protectedMediaRefused: "protected-media-refused"`; add
      `| { channel: typeof BrowserGuestMessageChannel.protectedMediaRefused }` to `GuestMessage`, to the no-payload test of `sendToHost`,
      and `case …protectedMediaRefused: return { channel };` to `parseGuestMessage`.
- [ ] New `src/preload-webview/protected-media-reporter.ts`, installed in `src/preload-webview.ts` for every frame:

```ts
/** A refused `encrypted-media` of this document: the host may ask the user (Incognito). Reported once per document. */
export function installProtectedMediaReporter(): void {
    const { ipcRenderer } = require("electron");
    const observer = new ReportingObserver((reports) => {
        if (!reports.some((report) => (report.body as { featureId?: string } | null)?.featureId === "encrypted-media")) return;
        observer.disconnect();
        sendToHost(ipcRenderer, { channel: BrowserGuestMessageChannel.protectedMediaRefused });
    }, { types: ["permissions-policy-violation"], buffered: true });
    observer.observe();
}
```

- [ ] `BrowserGuestMessageRouter.handle`: `case BrowserGuestMessageChannel.protectedMediaRefused: void model.prompts.askProtectedMedia(tabId); return;`
- [ ] `BrowserPromptsModel`: new method, using the existing `localResolvers` (as `askBoardScheme` does).

```ts
/** Main offers the choice only in Incognito; a stored answer is not asked again. */
askProtectedMedia = async (internalTabId: string): Promise<void> => {
    const registrationKey = this.model.guest.key(internalTabId);
    const url = this.model.findTab(internalTabId)?.url;
    const { origin, entries } = await this.model.guest.getSitePermissions(registrationKey);
    // The tab may have moved on while main answered.
    if (!origin || this.model.findTab(internalTabId)?.url !== url) return;
    const entry = entries.find((item) => item.key === "mediaKeySystem");
    if (!entry || entry.decision) return;
    if (this.state.get().permissionPrompts.some((item) => item.internalTabId === internalTabId
        && item.permissions.includes("mediaKeySystem"))) return;
    const requestId = crypto.randomUUID();
    this.localResolvers.set(requestId, (decision) => {
        void this.model.guest.setSitePermission(registrationKey, origin, "mediaKeySystem", decision).then((stored) => {
            if (!stored || decision !== "allow") return;
            if (this.model.state.get().activeTabId === internalTabId) this.model.webview.reload();
            else this.model.webview.get(internalTabId)?.reload();
        });
    });
    this.state.update((state) => {
        state.permissionPrompts.push({ requestId, topLevelOrigin: origin, permissions: ["mediaKeySystem"], internalTabId });
    });
};
```

- [ ] `BrowserPromptBars.ts`, `PermissionPromptBarView.sync`: when `prompt.permissions[0] === "mediaKeySystem"` the text is
      `t("browser.permissionProtectedContentRequest")`.

A page can only raise the bar by really asking for protected media. A cross-origin iframe without `allow="encrypted-media"` would raise it
too and still be refused after Allow; the stored answer then stops further bars.

### 9. The label

- [ ] `src/shared/i18n/en/browser.ts`:
      `permissionProtectedContent: { message: "Protected content (DRM)", note: "Site permission for protected (copy-protected) audio and video; a row in Site permissions." }`
      `permissionProtectedContentRequest: { message: "This site wants to play protected content (DRM). Allow reloads the page.", note: "Browser permission bar in an Incognito page." }`
- [ ] `browser-permission-labels.ts`:
      `mediaKeySystem: { setting: "browser.permissionProtectedContent", prompt: "browser.permissionProtectedContent" },`
- [ ] The new messages in every pack of `assets/languages/`; `npm run i18n:check`.

### 10. Guide and developer docs

- [ ] `assets/guides/editors/browser/index.md`, "Site permissions and prompts": Tor pages have no notifications and no protected content;
      an Incognito page asks before it plays protected content (**Allow** reloads the page; the choice can be changed under Site permissions);
      Incognito pages ask for notifications, and Windows can keep the text of a notification in its notification history after the page is
      closed. `network-and-agent.md`, DRM section: one sentence with the same rule for private pages.
- [ ] `assets/guides/whats-new.md`: one line under the upcoming version.
- [ ] `doc/architecture/browser-editor.md`, "Permission Policy": the rule table, the session kinds, the header, the origin of an answer.

### 11. Check

- [ ] `npm run typecheck`, `npm run lint`, the tests below, and a smoke test: open a profile page, a video call or notification fixture
      still asks as before.

## Deviations

- Step 6: the second strict error was the `video` value of the display-media callback, not the argument of `consume`; the `!` is there.
- Step 9: the language packs are filled at the end of the epic.
- Step 7: a refused popover answer reloads the rows, without setting `changed`.

## Tests

New file `integration-test/tests/browser/private-sessions/private-permissions.test.mjs`. Fixture pages are served by the test itself.

Helpers inside the file:

- `tor(ctx, body)`: `startFakeSocks(handler)` and `installFakeTor(ctx, socks.port)` from `../tor/fake-tor.mjs`; close pages, wait for Tor
  idle (`main.tor.status`), `restore()`, close the proxy (the pattern of `withTor` in `private-sessions.test.mjs`). The page address is
  `http://127.0.0.1:17999/page`: a secure context, and the fake proxy answers it without connecting. Open with
  `pages.showBrowserPage({ tor: true, url })` and take the new page id.
- `handler`: `/page` returns HTML; `/bad-policy` the same HTML with the header `Permissions-Policy: !!!`; `/own-policy` with
  `Permissions-Policy: encrypted-media=*`; `/frames` with a same-origin iframe and a script-created `about:blank` iframe.
- `PROTECTED`: `() => navigator.requestMediaKeySystemAccess("org.w3.clearkey", [{ initDataTypes: ["webm"], videoCapabilities:
  [{ contentType: 'video/webm;codecs="vp8"' }] }]).then(() => "granted", (error) => error.name)`
- `appClick(ctx, selector)`: `window.screen` is refused while a private page is visible, so click in the app window through
  `main.script.execute` (turn `main.scripting.enabled` on and restore it): for each `electron.BrowserWindow.getAllWindows()` run
  `webContents.executeJavaScript` that clicks the element when it is visible and returns true. Wrap in `ctx.waitFor`.

| Test name | Steps | Assertion | On the unfixed code |
|---|---|---|---|
| "a Tor page is refused notifications without a bar" | Tor page `/page`; evaluate `isSecureContext`, `Notification.permission`, `permissions.query({name:"notifications"}).state`, and `Promise.race([Notification.requestPermission(), new Promise(r => setTimeout(() => r("pending"), 3000))])` | `true`, `denied`, `denied`, `denied` | the race gives `pending` (a bar waits) |
| "a Tor page has no protected media" | evaluate `PROTECTED` on `/page`, `/bad-policy`, `/own-policy`, and in both frames of `/frames` | every answer `SecurityError` | `granted` |
| "Tor site permissions offer no notifications" | `appClick('[data-name="url-site-permissions"]')`; read the row names in the popover | no `site-permission-notifications`, no `site-permission-mediaKeySystem`; `site-permission-camera` present | the notifications row is there |
| "Incognito asks for protected media" | Incognito page on the fixture server (`browser/permissions/notifications.html`); evaluate `PROTECTED`; wait for the bar; check its origin and text; `appClick('[data-name="permission-allow"]')`; wait until the tab has loaded again; `PROTECTED`. Then `PROTECTED` in a second Incognito page of the same origin, and `appClick('[data-name="permission-block"]')` on its bar; reload; `PROTECTED` | `SecurityError`, bar, `granted`; second page (own session) `SecurityError`, and after Block no bar comes back | first answer `granted`, no bar |
| "a profile page keeps protected media, and Incognito still asks for notifications" | `PROTECTED` in a profile page; in Incognito click the request button, `appClick('[data-name="permission-allow"]')` | `granted`, `granted` | passes (guard) |
| "a site permission is not stored for an origin the popover did not show" | profile page; run in the app window (as `appClick` does) `require("electron").ipcRenderer.invoke("browser:set-site-permission", { registrationKey: "<editorId>/<tabId>", origin: "http://other.invalid", key: "notifications", decision: "allow" })`; read `Notification.permission` | answer `false`, permission not `granted` | answer `true`, `granted` |

The last test sends the app's own message, because the race (a redirect between drawing the popover and the click) cannot be timed. The
switch with the right origin is covered by the existing permission tests.

Not testable: a real Widevine license request (needs the CDM, a license server and VMP), and that the answer of a private session is
dropped at its end (a partition is never opened again).

Existing tests: no behavior change; `browser/permissions/permissions.test.mjs` and `profile-keys.test.mjs` stay as they are.

Run each test with `--area browser/private-sessions --test "<name>"`. Result on the unfixed code (0 skipped in every run):

| Test name | Before the fix | After the fix |
|---|---|---|
| "a Tor page is refused notifications without a bar" | fails: `request` is `pending` | passes |
| "a Tor page has no protected media" | fails: all five answers `granted` | passes |
| "Tor site permissions offer no notifications" | fails: the notifications row is offered | passes |
| "Incognito asks for protected media" | fails: first answer `granted` (the bar steps after it have not run yet) | passes |
| "a profile page keeps protected media, and Incognito still asks for notifications" | passes (guard) | passes |
| "a site permission is not stored for an origin the popover did not show" | fails: `stored: true`, permission `granted` | passes |

## Edge cases

| Case | What happens |
|---|---|
| Error inside a handler | unchanged: check and request answer false |
| Armed but unconnected or ended Tor session | kind stays `tor`; refused |
| Unknown in-memory session | counts as Tor in the handlers |
| Restart, session restore | private pages are not saved; no answer of theirs exists afterwards |
| Private page moved to another window, window reloaded or crashed | the session ends, the answers are dropped; the new page starts with everything off |
| Several pages and windows | each private page has its own session and answers; pages of one profile share the saved choices as today |
| Popups | share the session, so the same rules and header; a popup never shows a bar |
| Service worker | notifications: refused by the check in Tor. Protected media: the worker has no EME; see the limit below |
| Agents and scripts | their own private pages follow the same rules. `window.screen` still refuses a visible private page |
| Profile with a proxy | a profile: unchanged |

## Concerns

All resolved.

1. **The permission handlers cannot refuse protected media** (measured). The header does it, and Incognito still asks (D5) through the
   policy violation report. The `saved` / `deny` rules of the table stay for a request with a distinctive identifier.
2. **Measured in windows, not in a `<webview>`.** The Tor and Incognito tests prove header and bar in the app. If the observer were silent
   there, the popover switch still works; report it.
3. **Accepted limits:** an `about:blank` popup escapes the header (measured), and so would a document that a service worker builds itself
   (`new Response(html)`). Both need a site written to get around the setting, and a popup is a visible window. Electron has no per-session
   switch that turns EME off; refusing `about:blank` popups would break sign-in flows. Name both in `browser-editor.md`.
4. **A site's `Feature-Policy` and `Permissions-Policy` are kept;** only `encrypted-media` is overridden.
5. **`resolvePermissionRequest` gets no origin field:** main already holds the origin it showed, under an id only the bar knows.
6. **Parallel tasks:** US-2587 edits `BrowserGuest.ts` and may edit `browser-service.ts`; US-2588 edits `private-session.ts`. The changes
   here are a few separate lines; step 4 needs the announcement of US-2588.

## Acceptance criteria

- A Tor page: `Notification.permission` is `denied`, `requestPermission()` resolves `denied` without a bar, protected media is refused, and
  the popover offers neither.
- An Incognito page: notifications ask as before; protected media asks with a bar and works after Allow, in that page's session only.
- Profiles, boards and the app window behave as before.
- A popover switch is applied only for the origin that the popover showed.
- `browser-permissions.json` never holds `mediaKeySystem`.
- `permission-policy-service.ts` passes the `strictNullChecks` gate; typecheck, lint and i18n check pass.

## Files changed

| File | Change |
|---|---|
| `src/main/permissions/web-permission-rules.ts` | new: rule table, offered keys, header |
| `src/main/permissions/permission-policy-service.ts` | reads the table; plain types |
| `src/main/permissions/site-permission-store.ts` | keys by kind, `mayUseProtectedMedia`, `forgetSession` |
| `src/main/browser/session-partitions.ts` | `webSessionKind` |
| `src/main/network/session-request-hooks.ts` | `onHeadersReceived` |
| `src/main/browser/browser-service.ts` | origin check in `setSitePermission` |
| `src/ipc/browser-ipc.ts` | key, `origin` field |
| `src/ipc/browser-guest-messages.ts`, `src/preload-webview/protected-media-reporter.ts` (new), `src/preload-webview.ts` | the refusal report |
| `src/renderer/editors/browser/BrowserGuestMessageRouter.ts`, `BrowserPromptsModel.ts`, `views/BrowserPromptBars.ts` | the Incognito bar |
| `src/renderer/editors/browser/BrowserGuestChannel.ts`, `BrowserSitePermissionsModel.ts`, `browser-permission-labels.ts` | origin, label |
| `src/shared/i18n/en/browser.ts`, `assets/languages/*.lang.json` | two messages |
| `scripts/typecheck-strict.mjs` | four strict files |
| `assets/guides/editors/browser/index.md`, `network-and-agent.md`, `assets/guides/whats-new.md`, `doc/architecture/browser-editor.md` | text |
| `integration-test/tests/browser/private-sessions/private-permissions.test.mjs` | new |

## Files that need no change

- `SitePermissionsPopover.ts`: it draws whatever key main sends.
- `src/main/browser/private-session.ts` (US-2588 owns it).
- `BrowserGuest.ts`, `src/preload-dns-opt-out.ts`.
- `tor-service.ts`, `browser-network-service.ts`: no new state.
- Script and agent members: none lists permissions; the profile settings list (`listPermissionDecisions`) reads only the saved file.
- `window.persephone` is unchanged, so no `BOARD_BRIDGE_VERSION` bump.
