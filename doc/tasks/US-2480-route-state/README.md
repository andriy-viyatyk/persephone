# US-2480: One fail-closed route state

Epic: [EPIC-260](../../epics/EPIC-260.md), Design section "Route state". Findings BRW-7, BRW-B7 and BRW-B6 in
[05-browser.md](../../reviews/code-review-2026-12-21/05-browser.md).

## Goal

A browser page whose route is not ready loads nothing and draws nothing remote, main refuses a webview for a browser partition whose
route was never set, and the results of a site action never leave a routed page's route.

## Background

All paths are under `src/`; `browser/` means `renderer/editors/browser/`.

### Route knowledge today

| Page | Writer | "Blocked" means |
|---|---|---|
| Profile, Incognito | `browser/BrowserProfileNetworkModel.armProxy` | `state.networkError !== ""`: the view mounts no webview |
| Tor | `browser/BrowserTorModel.armProxy` (private `torArmed` flag) | nothing is blocked (BRW-B7): `BrowserEditor.armTorProxy` only writes `torStatus` and the log |

`BrowserProfileNetworkModel.imageRoute` returns `null` (= direct) whenever `networkToken` is empty, which includes a page whose first
apply failed. A moved or duplicated page of a proxied profile with a broken proxy therefore draws its restored tab favicons directly.

### Every way a browser page comes to life

All of them construct a `BrowserEditor` and await `restore()`, which arms exactly one of the two models:

| Path | Entry | On failure |
|---|---|---|
| New page (menu, script, agent, board Run page, browser session window) | `BrowserEditor.createNew` (from `browser-pages.showBrowserPage`) | refused, no page. Tor retries once first |
| Restore from disk, move to another window, duplicate, recovery placeholder | `editorRegistry.restoreFromDescriptor`: `applyRestoreData` then `restore()` | page exists, `failed` |

`deferRestoreOnOpen` is false for the browser editor, and `browserModule` has no `newEditorModel`, so no other path exists. Browser
session windows run the same renderer bundle and the same models. Tor pages are not restored from disk; move and duplicate are the
Tor cases that reach the second row.

### Persistence

`getRestoreData()` lists its fields by name, so `route` is not saved, moved or duplicated. `editorRegistry.restoreFromDescriptor` does
`Object.assign(state, descriptor.state)` before `applyRestoreData`, so `applyRestoreData` also writes `route = arming` explicitly: no
descriptor can bring a `ready` into a page with a new partition.

## Design

### Owners

| Rule | Owner |
|---|---|
| Is the page's route set | `state.route`, written only by `BrowserTorModel.armProxy` (Tor) and `BrowserProfileNetworkModel.armProxy` (others) |
| Is the page's traffic routed (Tor or proxy) | new getter `BrowserProfileNetworkModel.routed` |
| What app-drawn content may load | `BrowserProfileNetworkModel.imageRoute` with `closedImageRoute()` from `link-editor/routed-src.ts` |
| May a browser partition get a webview | `browserNetworkService.mayHostGuest(partition)`, from facts of `torService` and `browserNetworkService` |
| What a site action result may do on a routed page | `browser/SiteActionResults.ts` |

`ready` means "the proxy setting is applied" (also for direct), never "Tor is connected". `route` starts as `arming` and no code writes
`arming` again except `applyRestoreData`: a re-apply, a Retry and a Reconnect keep the current value until the attempt settles.

### Runtime network change on an open page

Keep today's behaviour: the route stays `ready` and the webviews stay mounted while main applies; a failure sets `failed` and unmounts
them.

- **While it applies.** Until `setProxy` takes effect, the open documents, their service workers and popup windows send over the old
  route (direct, or the old proxy). `closeAllConnections` then drops the pooled connections. App-drawn content is closed as soon as
  the setting says "proxy" and there is no token.
- **After a failure.** The webviews are gone, and main puts the session on a dead proxy before it reports the error, so popup windows
  and service workers of that profile cannot keep the direct or the old route: every request fails with
  `ERR_PROXY_CONNECTION_FAILED` (measured). Main records the partition as *refused*. A refused session counts as routed (WebRTC policy,
  client certificates, download sign-in), issues no `session-src` handle and no `profile-src` token, and gets no new webview.
- **Newer attempts.** `apply` does not serialize today (it only joins an attempt with the same rules), and `setProxy` calls are
  asynchronous. Step 8 runs every `apply` of a partition through a `KeyedSerialQueue`, so the newest call decides the final proxy.

### Site action results on a routed page

The video pipeline cannot take a `session-src` handle today: `VideoStreamSession` sends every `http(s)` URL to main's
`video-stream-server.ts`, which requests it with plain `http`/`https` (direct, not through any session), HLS is fetched by the player in
the app window, and a handle covers one URL for five minutes. So a video is refused; its custom headers are not dropped, because nothing
is opened.

| Result | Routed page (Tor, proxied profile, proxied Incognito) | Direct page |
|---|---|---|
| `url` | new tab of the same page through `pageLinks.openLink` | unchanged |
| `links` | refused with a message (a link list page has no route; its clicks would leave directly) | unchanged |
| `video` (single or a choice) | refused with a message, before any choice is offered | unchanged |
| `text` `markdown` | opens as Markdown source in Monaco, not in the preview (the preview would load remote images directly) | unchanged |
| `text` other, `message` | unchanged | unchanged |

A direct private page keeps session-only result pages (US-2443).

## Implementation plan

### 1. Type and default: `browser/browser-state.ts`

```ts
/** Whether the page's session has its route. "ready" = the proxy setting is applied, not "Tor is connected". */
export type BrowserRoute =
    | { status: "arming" }
    | { status: "ready" }
    | { status: "failed"; error: string };
```

In `BrowserEditorState` replace `networkError: string` with `route: BrowserRoute`; in `getDefaultBrowserPageState` replace
`networkError: ""` with `route: { status: "arming" }`.

### 2. `browser/BrowserTorModel.ts`

Remove `torArmed`.

```ts
armProxy = async (): Promise<void> => {
    if (this.model.state.get().route.status === "ready") return;
    const socksPort = settings.get("tor.socks-port");
    try {
        await ipcRenderer.invoke(TorChannel.arm, socksPort, this.model.partition);
    } catch (error) {
        this.model.state.update((s) => { s.route = { status: "failed", error: errMessage(error) }; });
        throw error;
    }
    this.model.state.update((s) => { s.route = { status: "ready" }; });
};
```

`reconnect` and `BrowserEditor.armTorProxy` keep writing `torStatus` and the log as today.

### 3. `browser/BrowserProfileNetworkModel.ts`

Use `LatestRequest` (`renderer/core/utils/latest-request.ts`) so a superseded attempt writes nothing (today a stale failure sets
`networkError` over a newer success). Replace the body of `armProxy` after `this.appliedKey = key;`:

```ts
await this.latest.run(
    (): Promise<BrowserNetworkApplyResult> => ipcRenderer.invoke(BrowserNetworkChannel.apply, this.model.partition, network),
    (result) => {
        this.model.state.update((s) => {
            s.networkToken = result.token ?? "";
            s.networkLabel = network.kind === "proxy" ? proxyLabel(network) : "";
            s.route = { status: "ready" };
        });
        // existing "profile network changed" notice, unchanged
    },
    (err) => {
        this.appliedKey = undefined;
        this.model.state.update((s) => { s.route = { status: "failed", error: invokeErrorMessage(err) }; });
        throw err;
    },
);
```

`dispose` also calls `this.latest.cancel()`.

Route members:

```ts
/** True when this page's traffic is, or is meant to be, routed: Tor or a proxy. */
get routed(): boolean {
    const s = this.model.state.get();
    return s.isTor || !!s.networkLabel || resolveProfileNetwork(s.profileName, s.isIncognito).kind === "proxy";
}

get imageRoute(): ImageRoute | null {
    const s = this.model.state.get();
    if (s.route.status !== "ready") return closedImageRoute();
    if (s.isTor) return torImageRoute(this.model.partition, s.torStatus === "connected");
    if (s.networkToken) return profileImageRoute(s.networkToken, s.isIncognito);
    return this.routed ? closedImageRoute() : null;
}
```

In `sessionSource`, after the existing early `return undefined`, add
`if (this.model.state.get().route.status !== "ready") return null;`.

`routeSrc` and `routedFetchUrl` need no change: `resolveRoutedSrc` returns `null` for a route that is not ready.

In `renderer/editors/link-editor/routed-src.ts`:

```ts
/** A page without a route: remote sources are suppressed and nothing reaches the disk cache. */
export function closedImageRoute(): ImageRoute {
    return { toUrl: () => "", ready: false, private: true };
}
```

Callers of `imageRoute` and what they get from a closed route: tab strip (`BrowserTabsPanel`, globe icon; `KeyedList` updates every row,
so the favicons appear when the route turns ready), favicon cache (`BrowserTabsModel.onFavicon`, `BrowserBookmarksModel` star click: no
download), blank-page Link view and bookmarks drawer (`embedding.imageRoute`, `LinkEditor.imageProxy`, tiles, tooltip, Edit Link dialog:
placeholders), `BrowserPageLinkOpener.openImage` (existing "secure route" warning), `browser-page-menu.showResources` (thumbnails
removed).

### 4. `browser/BrowserEditor.ts`

`createNew`:

```ts
// before
const networkError = editor.state.get().networkError;
if (networkError) throw new Error(t("browser.browserProxyOpenFailed", { error: networkError }));
// after
const { route } = editor.state.get();
if (route.status === "failed") throw new Error(t("browser.browserProxyOpenFailed", { error: route.error }));
```

`applyRestoreData`, inside the existing `state.update`: `s.route = { status: "arming" };`. Update the two comments that name
`networkError`.

### 5. `browser/BrowserEditorView.ts`

```ts
// syncShell, before
this.pageManager.update({ pageIds: state.networkError ? [] : /* materialized tabs */, ... });
// after
this.pageManager.update({ pageIds: state.route.status !== "ready" ? [] : /* materialized tabs */, ... });
```

`syncNetworkError`: show the panel when `!state.isTor && state.route.status === "failed"`, with `state.route.error`.

`syncTor`: a failed page always has its overlay, and always offers Reconnect (a Tor restart in another page broadcasts "connected" to
every page):

```ts
const failed = state.route.status === "failed";
if (!state.isTor || !(state.torOverlayVisible || failed)) { /* clear, as today */ return; }
const torStatus = failed ? "error" : state.torStatus;   // pass this to TorStatusOverlayView
```

### 6. Address bar: `browser/BrowserNavigationModel.navigate`

After `if (!tab) return;`:

```ts
if (this.model.state.get().route.status === "failed") ui.notify(t("browser.routeNotReady"), "warning");
```

The rest stays: with no webview the URL is only kept on the tab, and loads through the route after Retry or Reconnect. Import `ui` from
`../../api/ui`.

### 7. Site action results

`browser/SiteActionResults.ts`:

```ts
export interface SiteActionResultHooks {
    ...
    /** Set when the page's traffic is routed (Tor or a proxy): a result must not leave that route. */
    routedPage?: { openUrl(url: string): void };
}

function refuseRouted(message: string): SiteActionOutcome {
    ui.notify(message, "warning");
    return { status: "error", error: message };
}
```

- `url`: `if (hooks.routedPage) { hooks.routedPage.openUrl(result.url); return { status: "opened" }; }` before `app.openRawLink`.
- `links`: `if (hooks.routedPage) return refuseRouted(t("browser.siteResultLinksRouted"));`
- `text`: when `hooks.routedPage` and `result.format === "markdown"`, use `["monaco", "markdown"]`.
- `video`: `if (hooks.routedPage) return refuseRouted(t("browser.siteResultVideoRouted"));` before `offerChoice`.
- `openSiteActionVideo` gets a fourth parameter `routed: boolean` and refuses the same way first (the route can change between the
  choice and the pick). `openSiteActionResult` passes `false`.

`browser/SiteActionDocument.ts`: in `run`, pass

```ts
routedPage: this.deps.model.network.routed
    ? { openUrl: (url) => this.deps.model.pageLinks.openLink(url, this.tabId, "menu") }
    : undefined,
```

and in `choose` pass `this.deps.model.network.routed` as the fourth argument.

### 8. Main: route facts and the guard

`main/tor-service.ts`: add `private routedPartitions = new Set<string>();`, add the partition in `setProxyForPartition` **after**
`applySessionProxy` resolves (`proxiedPartitions` keeps being filled before it: an unproxied Tor session is still never "direct"), clear
it in `shutdown`, and expose `hasRoute(partition): boolean`. A retired partition keeps the fact, because it keeps the proxy.

`main/browser-network-service.ts`:

```ts
/** A proxy that accepts nothing: every request of the session fails, none goes direct. */
const BLOCKED_PROXY_RULES = "socks5://127.0.0.1:0";

/** One network change of a partition at a time, in call order: the newest call decides the final proxy. */
private readonly changes = new KeyedSerialQueue();   // shared/serial-queue.ts
/** Partitions whose network was applied (proxy or direct). */
private readonly applied = new Set<string>();
/** Partitions whose network could not be applied: on the dead proxy, never treated as direct. */
private readonly refused = new Set<string>();

/** Call only inside `changes.run(partition, ...)`. Never rejects, so the caller throws its own error. */
private async refuse(partition: string): Promise<void> {
    const current = this.proxied.get(partition);
    if (current) this.forget(partition, current);
    this.applied.delete(partition);
    this.refused.add(partition);
    const ses = session.fromPartition(partition);
    this.setGuestWebRtcPolicy(ses, true);
    try {
        await applySessionProxy(ses, BLOCKED_PROXY_RULES, PROXY_LOOPBACK_TOO);
    } catch (err) {
        console.warn(`[browser-network] Could not block a refused session: ${errMessage(err)}`);
    }
}

private routeSet(partition: string): void {
    this.refused.delete(partition);
    this.applied.add(partition);
}
```

`PROXY_LOOPBACK_TOO` and the third parameter of `applySessionProxy` are in `main/session-proxy.ts` (US-2479). Sessions come from
`sessionFor(partition)` (`main/browser/session-partitions.ts`, US-2481).

`apply` keeps its partition check, then returns `this.changes.run(partition, () => this.applyNow(partition, network))`. `applyNow` is
today's body with these changes:

- direct: `if (!current && !this.refused.has(partition)) { this.routeSet(partition); return {}; }`, otherwise forget `current`, then
  `try { await setSessionDirect(ses) } catch (err) { await this.refuse(partition); throw err; }`, then `routeSet` and the existing
  policy call. A refused session is on the dead proxy, so it must really be set direct.
- endpoint error: `await this.refuse(partition)` before the throw.
- same rules as `current`: return its token. The queue has finished that attempt, so `ProxiedPartition.ready` and the two
  `current.ready` / `this.proxied.get(partition) === entry` checks go away.
- proxy: `try { await applySessionProxy(ses, rules, "") } catch (err) { await this.refuse(partition); throw err; }`, then `routeSet`, the
  policy call and the token.

`release` is gone since US-2479: an Incognito session ends through `privateSessionEnd(partition).keepRoute()`. It now drops the entry
and its token at once (synchronously, as today) and then once more inside `changes.run(partition, ...)`, there together with both set
memberships, so an `apply` still in flight cannot bring back a token or mark an ended partition as applied. The end waits for that before
the session is emptied. `isProxiedSession` checks `proxied.keys()` and `refused`. `checkIp` and
`sessionSource` keep reading `proxied` only; `checkIp` answers "This page's proxy could not be applied." for a refused partition.

A quick direct → bad → good change: the three calls run in that order. "Direct" completes; "bad" ends on the dead proxy and rejects
(the page's `LatestRequest` ignores it, being superseded); "good" then sets its proxy, clears `refused` and is the final state. A call
that arrives while `refuse` is still awaiting `setProxy` waits its turn.

The guard's one rule, with `parseBrowserPartition` from `shared/browser-partition.ts` (US-2481, which lands before this task):

```ts
/** May a webview be attached on this partition? A browser partition only once its route was set. */
mayHostGuest(partition: string): boolean {
    if (!/^(?:persist:)?browser-/.test(partition)) return true;
    const parsed = parseBrowserPartition(partition);
    if (!parsed) return false;   // looks like a browser partition but does not parse: refused
    return parsed.kind === "tor" ? torService.hasRoute(partition) : this.applied.has(partition);
}
```

`apply` keeps US-2481's `isProxyablePartition` check.

`main/browser-service.ts`, in the `will-attach-webview` listener, after US-2478's `pairing.expect(...)` (which must always run, so
the identity never reaches a guest) and before everything else. A refused attach emits no `did-attach-webview`, so nothing is registered.
Use the same `partition` value as US-2481's `sessionFor` line (`webPreferences.partition ?? params.partition`), and run the guard first:

```ts
contents.on("will-attach-webview", (event, webPreferences, params) => {
    // ...pairing.expect(webPreferences, browserPreload) of US-2478...
    const partition = webPreferences.partition ?? params.partition ?? "";
    if (!browserNetworkService.mayHostGuest(partition)) {
        console.warn("[browser] refused a webview on a partition whose route was never set");
        event.preventDefault();
        return;
    }
```

The renderer shows nothing extra: the element stays empty (no guest, no `dom-ready`, no request). This is a second guard; the view
already mounts no webview without a route. Do not log the partition (it holds the profile name).

No legitimate webview is refused: the only `<webview>` in the app is `BrowserWebviewItemView`; boards and the HTML preview use iframes;
popup windows do not raise `will-attach-webview`; `audio-service.ts` refuses webviews itself; every browser page (default profile and
browser session windows included) calls `apply` or `arm` before its first mount, direct networks too.

### 9. UI texts: `shared/i18n/en/browser.ts`

| Key | English message |
|---|---|
| `routeNotReady` | Nothing is loaded because the page's proxy is not set. Use Retry or Reconnect first. |
| `siteResultVideoRouted` | The video was not opened: it would be played outside this page's proxy or Tor route. |
| `siteResultLinksRouted` | The link list was not opened: its links would be opened outside this page's proxy or Tor route. |

Language packs are translated at epic end.

### 10. Guides

- `assets/guides/agents/site-extensions.md`, after the list of result shapes: on a page with a proxy or Tor route, `url` opens as a tab
  of the same page, `video` and `links` return `error`, and `markdown` text opens as source.
- `assets/guides/editors/browser/network-and-agent.md`, "Profile network": the same in one sentence.

## Tests

New file `integration-test/tests/browser/profiles/route.test.mjs`. Write it first and run it on the unfixed code (all four tests fail),
then after the change: `bash <heavy.sh> npm run test:ui -- --area browser/profiles --test "<title>"` per test (an area is a folder). Run only this file.

Shared helpers in the file, all on `127.0.0.1` with made-up data:

- `proxy`: a node `http` server used as an HTTP proxy. It records every absolute request URL and answers for the host
  `route-test.invalid` (`/page`, `/result`).
- `target`: a second `http` server that records hits. A hit on it means a request that did not use the refused or fake route.
- A test profile added to `browser-profiles` with `network: { kind: "proxy", protocol: "http", host: "127.0.0.1", port: proxy.port }`;
  "break the proxy" sets `port: 0`. Restore every changed setting and close every page in `finally`.
- `inApp(ctx, js)`: `main.script.execute` of `electron.BrowserWindow.getAllWindows()[0].webContents.executeJavaScript(js)` (enable
  `main.scripting.enabled` as `profiles.test.mjs` does).

**(a) Site action results stay on the proxy.** Set `link-open-behavior` to `internal-browser` (so the unfixed run never starts the OS
browser). Open `http://route-test.invalid/page` in the test profile; `attachTestExtension({ host: "route-test.invalid", source })` with
two actions: `url` returning `http://route-test.invalid/result` and `video` returning
`{ kind: "video", items: [{ label: "v", url: "<target>/video.mp4" }] }`. Run `url`: `status: "opened"`, no new Persephone page,
`editor.tabs` holds the result URL, `proxy` saw `/result`. Switch back to the first tab, wait for the actions, run `video`:
`status: "error"`, no new page, `target` has no hit (checked after a 2 s bounded wait in the app window).

**(b) A Tor page whose route fails loads nothing.** Use `installFakeTor`, `startFakeSocks` and `startRecordingServer` from
`integration-test/tests/browser/tor/fake-tor.mjs` (US-2479) and look at `private-sessions.test.mjs` for their cleanup order; do not write
a second fake. It sets `tor.exe-path`, and `tor.socks-port` is the port of its SOCKS server, which records every destination.
`showBrowserPage({ tor: true })`. Then inject the fault in main (`<port>` = that SOCKS port):

```js
const proto = Object.getPrototypeOf(electron.session.defaultSession);
globalThis.__us2480 = proto.setProxy;
proto.setProxy = function (config) {
    if (config.proxyRules === "socks5://127.0.0.1:<port>") return Promise.reject(new Error("US-2480 injected"));
    return globalThis.__us2480.call(this, config);
};
```

Duplicate the Tor tab from its context menu (make another page active first). The copy counts as the user's, so drive it with `inApp`,
always on the visible page: set `[data-name="url-bar"] input` to `<target>/typed` (native value setter plus an `input` event) and press
Enter. Expect `target` and the fake SOCKS server without that request, no `webview` element in the visible page, and
`[data-name="tor-overlay-retry"]` present. Restore `setProxy`, click Reconnect, wait for the `webview` element and for the SOCKS
server to record the typed address (Tor sessions have no loopback exception since US-2479); `target` has no direct hit. Restore
`setProxy` in `finally`.

**(c) A restored proxied page draws no favicon directly.** `proxy` serves `/page` with `<link rel="icon" href="<target>/icon.png">`.
Open it in the test profile, wait for the favicon on the tab, break the proxy, wait for `[data-name="profile-network-error"]`, clear
`target`'s hits, duplicate the tab. After the copy shows the error panel (plus the bounded wait) `target` has no hit. Then type an
address: the warning appears and `proxy` and `target` see nothing. With the proxy still broken, run in `main.script`
`electron.session.fromPartition("persist:browser-<profile name>").fetch("<target>/session")`: it rejects and `target` has no hit
(unfixed, the session keeps the old proxy, whose loopback exception reaches `target`). Fix the port: the page recovers and `proxy` sees the typed address.

**(d) Main refuses a webview without a route.** With `inApp`, append `<webview partition="browser-incognito-<random uuid>"
src="<target>/guard">` to `document.body`, wait 2 s, remove it. `target` has no hit.

Also run `npm run typecheck` and `npm run lint`.

## Concerns

- **Markdown results** on routed pages open as source. This is not in BRW-B6's list; it closes the same leak through the preview.
- **`links` results are refused** on routed pages, although "Show Resources" still opens a link list from such a page whose clicks use
  the normal connection (documented today; BRW-6 and BRW-B2, out of scope).
- **Not run in this task, for the pre-release run:** `browser/profiles/profiles`, `browser/tor/tor` and
  `browser/site-extensions/temporary-site-extensions`, which cover the paths this change touches.
- **Test (b) depends on patching `setProxy` on the Session prototype.** If Electron does not allow it, patch it through
  `app.on("session-created")` for sessions created after the injection.
- **A Tor page typed into before Reconnect** loads the address as soon as the webview mounts, while the daemon may still start: it fails
  closed with `ERR_SOCKS_CONNECTION_FAILED` and needs a reload.
- A `url` result still passes `browserUrlChanged` like every page link; a board that claims the URL handles it outside the page.

## Acceptance criteria

- [x] `state.route` replaces `networkError` and `torArmed`; no path leaves a page in `arming`; `route` is never persisted or copied.
- [x] A Tor page whose arming fails has no webview, shows the overlay with Reconnect, warns on an address-bar entry, and works after
      Reconnect.
- [x] A page without a ready route draws no remote image and downloads no favicon.
- [x] Main refuses a webview on a browser partition whose route was never set; ordinary, Incognito, Tor and session-window pages load.
- [x] On a routed page a `url` result opens in the same page; `video` and `links` are refused with a message. Direct pages behave as
      before.
- [x] Partition strings, agent-visible keys, result shapes and existing texts are unchanged.

## Progress

- [x] `route.test.mjs` written and run on the unfixed code: 4 of 4 failed
- [x] Implementation steps 1 to 10
- [x] The four tests after the change: 4 passed; `typecheck` and `lint` pass
- [x] Live check in an isolated test instance: a direct and an Incognito page load under the new guard

| Test | Unfixed | Fixed |
|------|---------|-------|
| (a) site action results | `video` returned `opened`, not `error` | passed |
| (b) Tor route fails | the typed address reached the target directly (`/typed`) | passed |
| (c) restored proxied page | the copy drew the favicon directly (`/icon.png`) | passed |
| (d) webview without a route | the webview loaded `/guard` | passed |

### Deviations

- Duplicate groups the copy beside the original, so tests (b) and (c) close the original right after duplicating. Only the copy
  is then on screen.
- The tests are titled `route state: ...` and run together with `--test "route state"`.
- A browser session window page was not opened live; it uses the same models as the other pages.

## Files changed

| File | Change |
|---|---|
| `src/renderer/editors/browser/browser-state.ts` | `BrowserRoute`, `route` replaces `networkError` |
| `src/renderer/editors/browser/BrowserTorModel.ts` | writes `route`, `torArmed` removed |
| `src/renderer/editors/browser/BrowserProfileNetworkModel.ts` | writes `route`, latest attempt wins, `routed`, closed image route |
| `src/renderer/editors/browser/BrowserEditor.ts` | `createNew` and `applyRestoreData` use `route` |
| `src/renderer/editors/browser/BrowserEditorView.ts` | mounts only when `ready`; panel and overlay follow `route` |
| `src/renderer/editors/browser/BrowserNavigationModel.ts` | warning on a failed page |
| `src/renderer/editors/browser/SiteActionResults.ts`, `SiteActionDocument.ts` | routed result rules |
| `src/renderer/editors/link-editor/routed-src.ts` | `closedImageRoute` |
| `src/main/tor-service.ts` | `hasRoute` |
| `src/main/browser-network-service.ts` | per-partition queue, `applied` / `refused`, dead proxy on refusal, `mayHostGuest` |
| `src/main/browser-service.ts` | guard in `will-attach-webview` |
| `src/shared/i18n/en/browser.ts` | three messages |
| `assets/guides/agents/site-extensions.md`, `assets/guides/editors/browser/network-and-agent.md` | routed results |
| `integration-test/tests/browser/profiles/route.test.mjs` | new |

## Files that need no change

- `BrowserWebviewItemView.ts`, `BrowserWebviewModel.ts`: a webview exists only when the view mounts it.
- `BrowserTabsModel.ts`, `BrowserTabsPanel.ts`, `BrowserBookmarksModel.ts`, `browser-page-menu.ts`, `BrowserPageLinkOpener.ts`, the
  `link-editor` views: they already go through `imageRoute` and its helpers.
- `TorStatusOverlay.ts`, `BrowserToolbarView.ts`, `browser-pages.ts`, `BrowserSiteExtensionController.ts`.
- `video/video-pages.ts`, `VideoEditor.ts`, `VideoStreamSession.ts`, `main/video-stream-server.ts`, `main/session-src-protocol.ts`.
- `shared/browser-partition.ts`, `renderer/api/types/site-extensions.d.ts` (result and outcome shapes unchanged),
  `ipc/*` (no new channel).
