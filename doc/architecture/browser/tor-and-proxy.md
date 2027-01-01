# Browser Tor mode and proxies

How Tor pages and proxied profiles route traffic and fail closed. Sessions: [profiles and sessions](profiles-and-sessions.md).

## Tor Mode

Tor mode routes all webview traffic through the Tor network via a SOCKS5 proxy. Like incognito, Tor partitions are ephemeral (no `persist:` prefix). The Tor process is managed lazily — started on first Tor page open, stopped when the last Tor page closes. Script `app.fetch()` and board `persephone.fetch()` calls can also acquire fetch leases: Tor starts on demand and remains available while a routed response body is consumed, then has a 60-second idle grace period before stopping.

**Architecture:**
- `src/main/network/tor-service.ts` — manages `tor.exe` child process lifecycle, generates minimal torrc, sets the `socks5://` proxy per partition through the shared `session-proxy.ts` helper, and tracks page and fetch leases
- `src/ipc/tor-ipc.ts` — IPC channels for partition lifecycle and status, plus fetch lease acquire/release
- `src/renderer/editors/browser/views/TorStatusOverlay.ts` — native overlay shown during connection with live log, spinner, and reconnect button
- `src/renderer/api/dialogs/TorInfoDialog.ts` — connection info dialog (exit IP, location, Reconnect)
- `activePartitions: Set<string>` and renderer fetch-lease counts act as consumer counters. `TorService.stopIfIdle` stops Tor at once when the last page ends and no lease is held; the idle grace period applies only after a fetch lease is released

**Tor indicator in URL bar:** A clickable TorIcon with a small status dot (green=connected, red=error, yellow=disconnected). Clicking toggles the `TorStatusOverlay`.


**Main owns the life of a private session** (`src/main/browser/private-session.ts`, Tor and Incognito
alike). `tor:arm`, `tor:start` and `browser-network:apply` open the partition for the calling window;
`tor:stop` / `browser-network:release` end it, and so does that window being destroyed, crashing or
reloading. A page moved to another window is disposed in the source window (with `EditorModel.movedOut` set)
and gets a new partition in the target.
An ended partition is refused by a late arm, start or apply.

The end is announced once, before the session is emptied (`onPrivateSessionEnded`). The download service cancels the
session's running downloads and deletes its unsaved ones (one whose Save dialog is open finishes where the user says;
saved files are never touched), `session-src` handles are dropped, and permission answers are forgotten. Closing a
private page, moving it, or closing its window asks first while downloads are unsaved
(`EditorModel.unsavedSessionData`, `api/pages/session-loss.ts`). The Save dialog of a private download adds nothing to
the recent files of Windows.

**An ended session is emptied, never set direct.** The in-memory `Session` outlives the page, so the
end first keeps its route (Tor re-applies the SOCKS proxy; Incognito revokes its `profile-src` token
and leaves the proxy), then closes connections and clears storage, caches and auth, then releases
what the page held (the Tor daemon stops when idle). No service worker, keepalive `fetch` or
sendBeacon of a closed Tor page can later leave from the real address: with the daemon stopped such
a request fails; with another Tor page running it still goes over Tor. The partition stays in
`proxiedPartitions`, so `isTorSession` keeps covering it for the WebRTC and client-certificate
policies. Partition ids are per editor instance and never reused.

**Loopback goes to Tor.** A Tor session uses the bypass rule `<-loopback>`, so a Tor page cannot reach
a service on the user's own machine; Tor refuses such a request.

### The partition fails closed

An Electron session with no proxy is **DIRECT**, so the absence of a proxy is not a neutral
state — it is an unproxied one. The proxy is therefore applied to the partition *before* the
daemon exists, not once it bootstraps:

1. `BrowserTorModel.armProxy()` invokes `tor:arm`, and it is awaited from
   `BrowserEditor.restore()` — which runs on **every** path that produces a Tor page, session
   restore included, and always before the page is added to the window. That ordering is
  load-bearing: after `addPage` mounts the first `<webview>`, `BrowserWebviewModel.releaseInitialNavigation` sets its
   `src` as soon as the site-extension request rules are ready, whereas a cold daemon bootstrap takes seconds.
2. `TorService.armPartition()` points the session at a dead proxy (`DEAD_PROXY_RULES`) until Persephone's own Tor
   daemon is ready, so another program on the SOCKS port gets no request. Anything that loads during the bootstrap
   window fails instead of reaching the network.
3. Every Tor session follows the daemon (`repoint`): the SOCKS port while it runs, the dead proxy when it stops or fails
   to start.

**One route state.** `state.route` is `arming`, `ready` or `failed` (with the error). It starts as
`arming`, is written only by `BrowserTorModel` or `BrowserProfileNetworkModel`, and is never
persisted or copied to another window. `ready` means the route is set, not that Tor is connected. The
view mounts a webview only when the route is `ready`, and until then app-drawn content of the page has
a closed route. Main holds a second guard: `will-attach-webview` refuses a browser partition whose
route was never set (`BrowserNetworkService.mayHostGuest`).

`BrowserTorModel.armProxy()` does nothing once the route is `ready`. Three paths reach it:

- **`restore()`** always runs it. A failure sets the route to `failed` and `torStatus` to `error`
  instead of throwing, so a failed arm never drops a page from a session restore.
- **`BrowserEditor.createNew()`** (new pages) tries once more and, if that also fails, **refuses to
  open the page**.
- **Reconnect** (`BrowserTorModel.reconnect`) arms first and starts Tor only when that succeeds. A
  page whose route failed always shows the status overlay with this button.

Arming deliberately does not add the partition to `activePartitions`. That set, via
`isActiveTorPartition()`, answers a different question — "is this a live, *bootstrapped* Tor
session?" — for the `tor-src://` handler and `checkIp`, and an armed partition is not one yet.

Consequently no navigation site consults `torStatus`: the armed proxy and the route state are the
enforcement points, rather than a check duplicated across `navigate`, `addTab`, and the URL bar.

One gap remains by design. A daemon that dies is caught: `SidecarProcess` calls `onUnexpectedExit`
only for an exit that no stop or restart caused, and `TorService` then broadcasts `tor:status`
`"error"`. But a daemon that stays alive while its circuits fail keeps a green dot: detecting that
needs active probing. It is a status-honesty gap, not a leak — such requests already fail closed.

### The proxy covers the webview, not the renderer

The proxy — Tor's, or a proxied profile's (see [Profile network](#profile-network)) — is attached
to the **page's session partition**, so it covers only what the `<webview>` loads. Renderer-side
code runs in the app window's own session (`nopersist`), which is unproxied. Any feature that
fetches a remote URL from the renderer on behalf of a routed page therefore bypasses the route
unless it is routed deliberately. `BrowserProfileNetworkModel.imageRoute` is the one place that
answers "how does app-drawn content of this page reach the network": a Tor route, a profile route,
`null` for a direct page, or a closed route (nothing loads) while the page's route is not ready.

The consequences handled explicitly:

- **Link-editor images.** The page's blank tab renders the bookmarks `LinkEditor`, whose tile and
  tooltip images are plain `<img>` tags in the app renderer. `BrowserBookmarksModel.configureBookmarks` embeds the
  editor with `imageRoute` (`LinkEditor.setEmbedding`), which returns the page's `ImageRoute`, and `resolveRoutedSrc()`
  (`src/renderer/editors/link-editor/routed-src.ts`) rewrites remote `src` values to
  `tor-src://<partition>/?u=<encoded url>` or `profile-src://<token>/?u=<encoded url>`. Local
  schemes (`data:`, `blob:`, `file:`, `app-asset:`) pass through untouched, and while a Tor circuit
  is not connected the image is not rendered at all rather than fetched direct.
- **Page-reported images are web images only.** The favicon href and clicked-thumbnail URLs come
  from the page, and the host window (a `file:` origin) would load a `file:` or UNC URL itself —
  `file://host/…` opens an SMB connection from the real address, outside any route. `isWebImageUrl()`
  (`src/shared/browser-navigation-policy.ts`, beside the page-navigation rules) admits only `http(s)`
  and `data:image/`; `BrowserTabsModel.onFavicon`, `BrowserBookmarksModel.trackClickedImages` and
  `BrowserProfileNetworkModel.routeSrc`/`routedFetchUrl` drop everything else (the last also covers a
  favicon restored from older state). `resolveRoutedSrc`'s local-scheme pass-through stays for
  user-owned Link-editor images. Markdown fetched from the web follows the same rule
  (`createUrlResolver` in `editors/markdown/markdown-links.ts`: a web document's `img` src is resolved against its URL and dropped
  unless it is a web image); local documents keep local and UNC images.
- **Tab-strip favicons.** `BrowserTabsPanel` draws each tab's favicon with an `<img>` in the app
  renderer, so it resolves the URL through the same route (`routeSrc`).
- **Favicon persistence.** Favicons are normally written to the app data folder.
  `LinkEditor.isPrivatePage` (true for a route marked `private` — Tor, and a proxied Incognito page)
  gates the `requestFaviconSave` call sites, and `BrowserTabsModel.onFavicon` and
  `BrowserBookmarksModel.runStarClick` skip the save for a private session (`isPrivateBrowserSession`). The marker set behind `requestFaviconSave` is module-level and shared
  by every browser page, so a marker armed from a private page would otherwise be honoured later by
  another one. A proxied profile is persistent, so it does save favicons, but downloads them with
  renderer `fetch()` through its `profile-src://` route (`routedFetchUrl`) instead of Node `https`.
  A direct page's download uses Node `http(s)` from the host renderer, so `favicon-cache.ts` checks
  every hop (one redirect): `http(s)` only, and a target resolving to a private, loopback or
  link-local address is refused unless it is the page's own host — a page cannot aim the host at the
  LAN, while `localhost` and intranet pages keep their favicons. The connection is pinned to the
  checked addresses (`pinnedLookup` from `src/shared/board-network-guard.ts`).
- **Opening a resource out of the page.** "Open Image in New Tab" asks main for a one-URL
  `session-src` handle (`browser-network:session-source`) and opens the image through it; the image
  editor then shows the bytes, not the URL. A routed page whose route is down opens nothing.
  Board-claimed downloads get a board-bound `session-src` handle for proxied persistent sessions as
  they do for Tor and incognito ones. The handle carries the board's granted network policy, and
  main validates permission and pins resolved addresses on every redirect hop.
- **Resources list.** "Show Resources" opens a standalone Link page that outlives the browser page,
  so on a routed page it is opened without image thumbnails.
- **Pages derived from this one.** They carry the route and follow it: see
  [Private and routed pages](../pages/page-model.md#private-and-routed-pages).
- **WebRTC.** An `app.on("web-contents-created")` hook in `browser-network-service.ts` sets
  `disable_non_proxied_udp` on every webContents whose session is a Tor or proxied one — webview
  guests and the page's popup windows (a `BrowserWindow` on the same session) alike — before its
  first navigation, which works because the proxy is applied before the page mounts. The session,
  not the contents type, decides.
- **TLS client certificates.** Electron sends the first matching certificate when nobody answers
  `select-client-certificate`. `src/main/network/client-certificate-policy.ts` answers with no certificate
  for Tor, proxied and any in-memory session other than the app window's (Incognito, Tor, their
  popups); persistent direct sessions keep Electron's choice, which certificate sign-in relies on.

The route resolver lives in `link-editor/`, not `browser/`, to keep the dependency arrow one-way —
`browser` already imports `link-editor`.

### Name lookups (DNS prefetch)

A session proxy covers requests, not DNS prefetch: a prefetched name is resolved with the computer's own resolver.
Prefetch is off in two layers. `disableDnsPrefetch()` (`src/main/app/main-setup.ts`) sets the Blink default for every
renderer. A page can turn it on again with a `meta` tag, so `src/preload-dns-opt-out.ts`, registered by `sessionFor()`
once per browser session, opts each document out first, which is final for that document.

The preload does not reach `about:blank` or `document.write` frames that a script makes, or iframes inside a popup
window. There a page that turns prefetch on can still resolve the name of a link under the pointer.

### `tor-src://` scheme

`src/main/network/tor-src-protocol.ts` configures the handler from `src/main/network/routed-fetch-protocol.ts` on
the app window's session. The shared handler fetches an arbitrary `http(s)` URL through the
resolved Tor partition's session, so the SOCKS proxy applies. Three guards
are load-bearing and required together:

1. The host must match the `browser-tor-<uuid>` partition shape.
2. `TorService.isActiveTorPartition()` must confirm a live, bootstrapped Tor session — the scheme is
   inert whenever no Tor page is running.
3. The target must be `http:` or `https:`.

The shared handler owns URL parsing, HTTP(S)-target validation, fetch error formatting, and response
forwarding; the Tor module owns partition-shape and live-session checks. The target URL travels in a
`?u=` query parameter rather than a path segment: Chromium canonicalizes
`standard: true` scheme paths and can rewrite percent-escapes, corrupting a target that carries
escapes of its own. Responses are returned with `Cache-Control: no-store`, and the scheme is
registered **without** `corsEnabled` — enabling CORS would turn it into "any document in the app
session can read arbitrary cross-origin content through Tor".

### Connection info dialog

A `QuestionIcon` toolbar button, rendered only for Tor pages, opens `TorInfoDialog`. (The same
dialog in proxy mode, opened from a proxied page's "Proxy" chip, shows the egress IP and location
only.) It reports the
exit IP, an approximate location, and whether `check.torproject.org` confirms the request arrived
over Tor. Lookups run in main (`TorService.checkIp`) via `session.fromPartition(partition).fetch()` —
a renderer-side fetch would go out unproxied and hand the checker the user's real IP. The exit-IP call
and the geo providers carry separate timeouts, and a failing geo provider still leaves the IP visible.

**Reconnect** restarts `tor.exe` (`TorService.restart`) rather than signalling NEWNYM over a control
port; that keeps `torrc` untouched and adds no loopback control surface. `SidecarProcess.restart`
makes it safe:

- It waits for the old process to exit before it spawns the new one. Tor holds a `lock` file inside its
  `DataDirectory`, and a replacement that races the exit fails to start.
- The pending attempt is registered before the first wait, so two Reconnects share one restart.
- The old process's late `close` event is ignored, so it cannot mark the new process as gone.

If every Tor page closed while the restart ran, `TorService` stops the new daemon.

Because the daemon is shared, a restart affects every open Tor page. Their `torStatus` lives in
renderer state that main cannot see, so `TorService` broadcasts `tor:status` and each Tor page's
`torStatusListener` follows it — otherwise the other pages would keep showing a green dot while Tor
is down. A new circuit may legitimately reuse the same exit node, so the dialog reports an unchanged
IP as such instead of implying the reconnect failed.

## Profile network

Each browser profile, the built-in Default profile, and Incognito can use a SOCKS5 or HTTP proxy
instead of a direct connection: `BrowserProfile.network`, `browser-default-network`, and
`browser-incognito-network` hold a `BrowserNetwork` (`{ kind: "direct" }` or
`{ kind: "proxy", protocol, host, port }`), with no credentials.

At the Chromium level a proxied page is the same as a Tor page: its session gets exactly one proxy
through `applySessionProxy` (`src/main/network/session-proxy.ts`) — `mode: "fixed_servers"`, empty bypass
rules (Tor passes `<-loopback>` instead), no `direct://` fallback, then `closeAllConnections()` — so an unreachable proxy fails with
ERR_PROXY_CONNECTION_FAILED / ERR_SOCKS_CONNECTION_FAILED rather than browsing direct. Chromium's
implicit loopback/link-local bypass is kept: routing `localhost` into a remote proxy would only
break local development. With SOCKS5, host names are resolved by the proxy.

The difference is lifetime. A profile partition (`persist:browser-<name>`) is shared by every page
of the profile in every window for the whole run, and Electron does not persist `setProxy`, so it
must be applied again before the first page of each run mounts. An Incognito page has its own
in-memory partition, released when the page closes.

- **Apply before mount.** `BrowserProfileNetworkModel.armProxy()` invokes `browser-network:apply`
  from `BrowserEditor.restore()` — the same ordering Tor relies on. `BrowserNetworkService.apply` is
  idempotent per partition: an unchanged network joins the pending or finished apply, so the Nth
  page of a profile neither resets its connections nor mounts before the first apply settles.
- **Fail closed.** If main cannot apply the proxy (a hand-edited invalid host), it puts the session
  on a dead proxy, so popups and service workers of the profile send nothing either, and the page's
  `state.route` is `failed`: `showBrowserPage` refuses a new page, and an existing or restored page
  keeps its tabs but mounts **no webview** — `BrowserEditorView` shows `ProfileNetworkErrorView` with
  Retry. Fixing the setting re-applies it. Main runs one network change of a partition at a time, so
  the newest setting wins. A live page follows its setting, also back to direct; only ended sessions
  and Tor sessions are never set direct.
- **Follow edits.** The model subscribes to the three settings and re-applies on change; main
  closes connections, re-issues the `profile-src` token, and re-applies the guest WebRTC policy to
  existing guests. Documents already loaded keep their route until reloaded, so a notice says so.
- **`profile-src://`.** The `tor-src` counterpart for proxied sessions, configured by
  `browser-network-service.ts` with the shared routed-fetch handler. Its host is an opaque token main issues per proxied partition (a partition name such as
  `persist:browser-My Profile` is not a valid URL host); an unknown or revoked token is refused, and
  only `http(s)` targets are fetched. Unlike `tor-src`, it is `corsEnabled` so the favicon cache can
  read the bytes. That is safe here because the host is an unguessable random token that only the
  browser page's own renderer code holds (never a board frame), whereas a `tor-src` host is a
  guessable partition name.
- **Incognito release.** Disposing an Incognito page calls `browser-network:release`, so main
  forgets its partition and token.

A proxied page shows a "Proxy" chip in the URL bar (`url-proxy-indicator`) that opens the
connection dialog in proxy mode (`browser-network:check-ip`, through the page's session).

### A missing profile

A profile name that is not in the settings list has no route (`resolveProfileNetwork` returns `undefined`): a new,
restored, moved or linked page of it mounts no webview and says that the profile does not exist, and only Retry resumes
it. When the settings file exists and cannot be read, no page has a route, the default profile and Incognito included.
