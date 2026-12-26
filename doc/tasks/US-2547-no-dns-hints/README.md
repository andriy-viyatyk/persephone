# US-2547: Pages cannot start name lookups outside their proxy

Epic: [EPIC-271](../../epics/EPIC-271.md). Finding: BRW2-B1 in [05-browser.md](../../reviews/code-review-2026-12-24/05-browser.md).

## Goal

A page in a Tor, proxied or other browser session cannot make Persephone resolve a host name with the computer's own resolver.

## Background

- A proxy (`applySessionProxy`, `src/main/network/session-proxy.ts`) covers requests, not Chromium's DNS prefetch: Electron resolves a
  prefetched name without asking the proxy. Nothing in `src/` turns prefetch off.
- Blink setting `dnsPrefetchingEnabled` only sets the **default** of a document (`Document::InitDNSPrefetch`). A page turns prefetch on again
  with `<meta http-equiv="x-dns-prefetch-control" content="on">` (`Document::ParseDNSPrefetchControlHeader`). In such a document, moving the
  pointer over a link resolves the link's host (`ChromeClient::MouseDidMoveOverElement`). A page can cover itself with one link.
- An "off" processed by the document at any time wins and cannot be undone by a later "on" (same function). The response header
  `X-DNS-Prefetch-Control: off` does **not** do it: `InitDNSPrefetch` resets the state after the header.
- Browser guests get `src/preload-webview.ts` from the `<webview preload>` attribute. Their popup windows do not (measured).
- Every main-process browser session passes through `sessionFor` (`src/main/browser/session-partitions.ts`): `will-attach-webview` in
  `browser-service.ts`, and `browser-network-service.ts` when a route is armed.

## Measurements

Method: stand-alone script on the repository's Electron (44.9.3, Chromium 152), own profile, loopback servers only. Three session types:
direct (positive control), Tor-like (`fixed_servers` + `<-loopback>`), profile-like (`fixed_servers` + `""`). Read from the session's netLog:
`HOST_RESOLVER_MANAGER_REQUEST`. Hinted names were `*.localhost`, and made-up `*.hint.test` names that `--host-resolver-rules` rewrite to
`*.localhost` (the proxy rules do not treat those as loopback). Requests of source `NETWORK_QUALITY_ESTIMATOR` are ignored: they appear for
every fetched URL and are cache/local-only lookups (no DNS or system task).

"yes" = the name was resolved locally. "Switch" = `--blink-settings=dnsPrefetchingEnabled=false`. "Preload" = switch plus the meta-off preload
of step 2. Unless a row says otherwise, the result was the same in all three session types.

| Hint | Without | Switch | Preload |
|------|---------|--------|---------|
| `<link rel="dns-prefetch">`, parsed or added by script | yes | no | no |
| Same as `Link:` response header | yes | no | no |
| Same in a cross-origin iframe, a popup, a `<webview>` guest | yes | no | no |
| Pointer over a link, page with nothing about prefetch | yes | no | no |
| Pointer over a link, page with response header `X-DNS-Prefetch-Control: on` | yes | no | no |
| Pointer over a link, `<meta ... content="on">` (also added by script) | yes | **yes** | no |
| Same with `<area>`, SVG `<a>`, shadow root | yes | **yes** | no |
| Same in a `srcdoc`, `blob:` or `data:` frame | yes | **yes** | no |
| Same in a guest and in a popup of a guest | yes | **yes** | no |
| Same in an `about:blank` or `document.write` frame made by script | yes | **yes** | **yes** |
| Same in an iframe inside a popup (no preload there) | yes | **yes** | **yes** |
| Same on an HTTPS page | yes | **yes** | no |
| HTTPS page with nothing about prefetch | no | no | - |
| Links in the text without the pointer, keyboard focus of a link | no | no | - |
| `preconnect` (tag and header) | no | no | - |
| `preload`, `modulepreload`, `prefetch` | no (fetched through the proxy) | no | - |
| Speculation rules prefetch | no; direct only for names the session sends direct | same | - |
| Speculation rules prerender | the prerender did not run | - | - |
| WebTransport | no; direct only for names the session sends direct | same | - |
| STUN and TURN over UDP, routed session (`disable_non_proxied_udp`) | no | no | - |
| TURN over TCP, routed session | no (name sent to the proxy) | no | - |

Limits of the method:

- WebRTC name lookups do not appear in the netLog, not even in a direct session. They were read from `icecandidateerror`: with names that the
  resolver rules refuse, a direct session reported "host lookup" errors for STUN and TURN, a routed session reported only TURN over TCP.
- Pointer over a link in a cross-origin iframe: the injected mouse move resolved nothing even without the switch, so it is **not measured**.
  The preload runs there (`nodeIntegrationInSubFrames`).
- The HTTPS rows were measured in a direct session with a self-signed loopback certificate.
- No switch closes the meta case. Tried with the switch, no change: `--dns-prefetch-disable`, `--disable-preconnect`, `--no-pings`,
  `--disable-blink-features=DNSPrefetchControl,PrescientNetworking`, `--disable-features=NetworkPrediction,...`. Electron has no API for DNS
  prefetch (its `preconnect` is only a session event, and Persephone does not listen to it).

The switch in other respects:

- All 16 renderer processes of the run (windows, popups, cross-origin frames, webview guest) had it on their command line.
- A `--blink-settings` passed by the user is in `app.commandLine`. A plain `appendSwitch` **replaces** its value (measured:
  `imagesEnabled=false` was lost). Appending `old,dnsPrefetchingEnabled=false` keeps it, and wins over a user's
  `dnsPrefetchingEnabled=true` (measured). Electron itself sets no value.

## Differences from the epic design

The epic says one switch, set in `main-setup.ts`, closes it. The measurements show it does not: a page that writes one `meta` tag still
resolves a name when the pointer is over a link. The task therefore adds a second, small part (a preload for browser sessions). Even both do
not close script-made `about:blank` / `document.write` documents, so no document or guide may say that a private page can never cause a lookup.

## Implementation plan

### 1. The switch (`src/main/app/main-setup.ts`)

- [x] Add beside `liftGpuCrashLimitForQuit`:

```ts
/**
 * DNS prefetch resolves names with the computer's own resolver, also for a page behind Tor or a proxy. Chrome checks the
 * proxy first; Electron does not. This setting is only the default of a document; the browser sessions' preload
 * (`preload-dns-opt-out`) covers a page that turns it on again. A value the user passed is kept.
 */
function disableDnsPrefetch(): void {
    const passed = app.commandLine.getSwitchValue("blink-settings");
    app.commandLine.appendSwitch("blink-settings", [passed, "dnsPrefetchingEnabled=false"].filter(Boolean).join(","));
}
```

- [x] Call `disableDnsPrefetch();` in `setupMainProcess()` before `installTestModeMediaCapture();` (before `ready`, all instances).

### 2. The opt-out preload

- [x] New `src/preload-dns-opt-out.ts` (no imports; a separate entry, because a session preload runs beside `preload-webview`):

```ts
// Opts every document of a browser session out of DNS prefetch before the page can use it. "off" is final for a
// document: a later `x-dns-prefetch-control: on` of the page is ignored.
function optOut(): void {
    const meta = document.createElement("meta");
    meta.httpEquiv = "x-dns-prefetch-control";
    meta.content = "off";
    (document.head ?? document.documentElement).appendChild(meta);
    meta.remove();
}

if (document.documentElement) optOut();
else new MutationObserver((_records, observer) => {
    if (!document.documentElement) return;
    observer.disconnect();
    optOut();
}).observe(document, { childList: true });

export {};
```

- [x] `src/main/browser/session-partitions.ts` (owner of per-browser-session setup): register once per session.

```ts
// before
    const parsed = parseBrowserPartition(partition);
    if (parsed) partitions.set(ses, parsed);
// after
    const parsed = parseBrowserPartition(partition);
    if (parsed) {
        if (!partitions.has(ses)) {
            ses.registerPreloadScript({ type: "frame", filePath: path.join(__dirname, "preload-dns-opt-out.js") });
        }
        partitions.set(ses, parsed);
    }
```

  `import path from "node:path"`. Before the edit, confirm with a search that no other code calls `session.fromPartition` for a browser
  partition that can host a page before `sessionFor` does; `will-attach-webview` calls `sessionFor` before the guest loads.
- [x] Build the entry like `preload-webview`: `scripts/build-prod.mjs` (a new block after "3. Preload-webview"), `scripts/dev.mjs`
  (`watchBuild("preload-dns-opt-out", preloadConfig({ "preload-dns-opt-out": "src/preload-dns-opt-out.ts" }), { restartOnChange: true })`,
  and the header comment's file list), `scripts/typecheck-strict.mjs` (add `src/preload-dns-opt-out.ts`). `electron-builder.yml` already
  packs `.vite/**/*`.

### 3. Upgrade check (`doc/tasks/US-1757-castlabs-electron-upgrade/README.md`, step "3. Verify")

- [x] Add: "DNS prefetch stays off (US-2547): `npm run test:ui -- --area browser/profiles --test "name lookups"`. It fails when Chromium drops
  the Blink setting `dnsPrefetchingEnabled`, changes how a document's `x-dns-prefetch-control` opt-out works, or the preload stops running."

### 4. Test

- [x] `integration-test/tests/browser/profiles/name-lookups.test.mjs` (below).

## Files that need no change

- `src/main/network/session-proxy.ts`, `browser-network-service.ts`: the route and the WebRTC policy are right.
- `src/preload-webview.ts`: the opt-out must also reach popups, which do not get it.
- `popup-policy.ts`, board code, app windows: popups share the guest's session; app windows and boards load no page through these proxies.

## Concerns

| Concern | Decision |
|---------|----------|
| `about:blank` / `document.write` frames still resolve on pointer-over after a page's "on" | Left open and stated. A parent-side observer of iframes is an arms race (closed shadow roots, `window.open` documents). Attaching the debugger to every guest would clash with automation and DevTools. Candidate for an upstream Electron report. |
| The preload is more than the epic's "one switch" | Included (decided): without it one `meta` tag defeats the fix. |
| Iframes inside a popup window do not run the preload, so the page's "on" works there | Measured; left open. A popup has no `nodeIntegrationInSubFrames`, and `destroyPopupWithNodeIntegration` closes a popup that has it. |
| All browser sessions, not only routed ones | Yes. Simpler, no route-change handling, and nothing is lost: prefetch is off anyway. |
| The preload adds a DOM insertion and removal per document | The page sees nothing unless it observes `document` from before its first element, which it cannot. |
| Prefetch off for the whole app | Accepted (epic design): only a small speed-up is lost. |

## Acceptance criteria

- [x] In a proxied profile page, `dns-prefetch` (tag and header) and pointer-over on a link add no resolver request for the hinted names,
  also when the page turns prefetch on. In the app: the UI test. Without the page's "on", and in a popup: the stand-alone script only.
- [x] A `--blink-settings` value on the command line is kept (stand-alone script with the same merge expression).
- [x] Pages load and popups work as before (one route test and one popup test); `npm run typecheck` and `npm run lint` pass.
- [x] `build-prod` outputs `preload-dns-opt-out.js` (the test also passes with `--prod`).
- [x] The upgrade document has the check.

## Test results

`name lookups: a proxied page resolves no hinted name`, on the dev build, 0 skipped in every run:

| Code | Result | Names resolved |
|------|--------|----------------|
| Switch off, preload off | failed | tag, header, hover |
| Switch on, preload off | failed | hover |
| Switch on, preload on | passed | none (the control name is there) |

With both parts on, also passed: `route state: site action results of a proxied page stay on its proxy` (browser/profiles) and
`popup content methods target the popup and preserve both CDP and synthetic input` (browser/popups).

## Test

File: `integration-test/tests/browser/profiles/name-lookups.test.mjs`. Name: `name lookups: a proxied page resolves no hinted name`.
Requirements: none (runs in the normal owned instance). Patterns: `route.test.mjs` (fake proxy, temporary profile, cleanup),
`helpers/main-script.mjs` (`inMain`).

Steps:

1. Start a loopback HTTP proxy that answers `route-test.invalid` itself. With a random suffix `id`, `/page` has
   `<link rel="dns-prefetch" href="//tag-<id>.localhost">`, the response header `Link: <http://header-<id>.localhost>; rel=dns-prefetch`,
   `<meta http-equiv="x-dns-prefetch-control" content="on">` and one link to `http://hover-<id>.localhost/x` styled to fill the window.
   The page sets its title when loaded.
2. Add a temporary profile with `network: { kind: "proxy", protocol: "http", host: "127.0.0.1", port }`.
3. With `inMain`: `electron.session.fromPartition("persist:browser-<name>").netLog.startLogging(<ctx.fixture path>)`.
4. `openBrowserPage(ctx, "http://route-test.invalid/page", { profile })`; wait for the title.
5. With `inMain`: find the guest (`electron.webContents.getAllWebContents()`, type `webview`, that URL); send several `mouseMove` input events
   over different points, with short waits.
6. With `inMain`: `await ses.resolveHost("control-<id>.localhost")` (positive control), then `ses.netLog.stopLogging()`.
7. In the test process read and `JSON.parse` the log. Take events whose type is `HOST_RESOLVER_MANAGER_REQUEST` and whose source is not
   `NETWORK_QUALITY_ESTIMATOR` (names from `constants.logEventTypes` / `logSourceType`); collect `params.host`.
8. Assert: the control name is there (the log works), and no host contains `tag-<id>`, `header-<id>` or `hover-<id>`. Also assert that the proxy
   served `/page`.
9. `finally`: stop logging if running, close the pages, restore `browser-profiles` and the settings.

Why it fails today: all three names are resolved (measured rows 1, 2 and 6). With step 1 alone, `hover-<id>` still fails it.

While writing the test, check once that it fails with each of the two parts removed, so the hover step is known to reach the link. The popup
case was measured with the stand-alone script; a second assertion for it is optional.

## Documents at epic end

- `doc/architecture/browser-editor.md`: the switch, the preload and the remaining gap.
- `doc/architecture/key-files.md` (browser page): the new preload.
- `assets/guides/whats-new.md`: "Pages in Tor and proxied sessions no longer make Persephone look up names outside the proxy when they hint at
  links." Do not promise more than that.
- No new English messages.

## Files Changed

| File | Change |
|------|--------|
| `src/main/app/main-setup.ts` | `disableDnsPrefetch()` |
| `src/preload-dns-opt-out.ts` | New: document opt-out |
| `src/main/browser/session-partitions.ts` | Register the preload once per browser session |
| `scripts/build-prod.mjs`, `scripts/dev.mjs`, `scripts/typecheck-strict.mjs` | New preload entry |
| `integration-test/tests/browser/profiles/name-lookups.test.mjs` | New test |
| `doc/tasks/US-1757-castlabs-electron-upgrade/README.md` | Upgrade check |
