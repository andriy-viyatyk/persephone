# Key files: browser in main

Main-process browser: guests, sessions, permissions, downloads, Tor, profile network and video. Design: [browser editor](../browser-editor.md). [All areas](../key-files.md).

| Purpose | Files |
|---|---|
| Profile network in main: per-partition proxy for profiles and Incognito, `profile-src://` tokens, WebRTC policy, routed fetch | `/src/main/network/browser-network-service.ts`, `/src/ipc/browser-network-ipc.ts` |
| Browser main-process composition/API, dependency wiring, guest DOM snapshots, guest and popup lifecycle registries, and per-window fullscreen coordination | `/src/main/browser/browser-service.ts`, `/src/main/browser/browser-service-composition.ts`, `/src/main/browser/browser-dom-snapshot.ts`, `/src/main/browser/BrowserGuest.ts`, `/src/main/browser/BrowserGuestRegistry.ts`, `/src/main/windows/host-fullscreen-controller.ts` |
| Persistent browser profile partition policy reused at webview attachment for request listener registration | `/src/main/browser/browser-partition-policy.ts` |
| Browser real-popup lifecycle and agent targets (main ownership, renderer projection, lifecycle operations, and CDP target routing) | `/src/main/browser/BrowserPopupRegistry.ts`, `/src/main/browser/browser-popup-service.ts`, `/src/renderer/editors/browser/BrowserPopupModel.ts`, `/src/renderer/editors/browser/BrowserTargetModel.ts` |
| Browser guest registration at attach: pairs the identity with the new webContents, creates the `BrowserGuest`, refuses key conflicts | `/src/main/browser/guest-registration.ts` |
| Page owner of a WebContents (`pageOwnerOf`, `logPageOfId`, `requireBrowserGuestPage`, `browserGuestKey`, `parseBrowserGuestKey`) | `/src/main/browser/page-owner.ts`, `/src/ipc/browser-ipc.ts` |
| Embedded browser top-document Page Visibility override (Electron's guest visibility message; main owns unseen-mode delivery to every frame and the document-start answer) | `/src/main/browser/PageVisibilityOverride.ts`, `/src/preload-webview/page-visibility-shim.ts` |
| Private browser sessions in main: owner window, end and emptying, and the one private-page-session rule (Tor or in-memory) | `/src/main/browser/private-session.ts` |
| Emptying a session (private session end and "clear profile data") | `/src/main/browser/empty-session.ts` |
| Relay of a frame's Cinema mode enter to its parent frame | `/src/main/browser/cinema-relay.ts` |
| DNS prefetch opt-out preload of browser sessions | `/src/preload-dns-opt-out.ts` |
| Guest report of a refused protected media request, once per document (Incognito asks the user) | `/src/preload-webview/protected-media-reporter.ts` |
| Browser page guards: user activation, popup gate with per-tab grant, `beforeunload` confirm, JS dialogs, download limiter | `/src/main/browser/user-activation.ts`, `/src/main/browser/popup-gate.ts`, `/src/main/browser/unload-guard.ts`, `/src/main/browser/page-dialog-guard.ts`, `/src/main/browser/download-request-limiter.ts`, `/src/main/browser/browser-page-guard-service.ts` |
| TLS client-certificate policy (no certificate for Tor, proxied and in-memory browser sessions; persistent direct sessions keep Electron's selection) | `/src/main/network/client-certificate-policy.ts` |
| Browser captured downloads: armed test-page capture, confined temporary files, metadata and run-folder attachment | `/src/main/downloads/download-capture.ts`, `/src/renderer/scripting/api-wrapper/browser/BrowserDownloadCapture.ts`, `/src/test-host/captured-downloads.ts`, `/src/test-host/url-redaction.ts` |
| Downloads of one page that wait for their Save dialog | `/src/main/downloads/download-path-queue.ts` |
| Browser downloads in main (`will-download`): URL claims, Save As while bytes stage, per-page limit, Mark-of-the-Web, private owners | `/src/main/downloads/download-service.ts` |
| Browser request log: bounded per-tab metadata and response bodies, routed outcomes, `forHost` and `forAgent` views, redacted headers | `/src/main/network/network-logger.ts`, `/src/main/network/PageNetworkLog.ts`, `/src/main/network/session-request-hooks.ts` |
| Per-kind one-shot media grant lifecycle (expiry, optional frame/target binding, and destroyed cleanup) | `/src/main/media/one-shot-frame-grant.ts` |
| Browser File System Access requests (one containment engine, same-origin requester, one-shot prompt data; per-OS sensitive-folder roots in the backends) | `/src/main/permissions/file-system-access-policy.ts`, `/src/main/permissions/file-system-access-policy-windows.ts`, `/src/main/permissions/file-system-access-policy-linux.ts` |
| Browser site permission policy and persistent/private decision store | `/src/main/permissions/permission-policy-service.ts` |
| Shared Tor/profile routed-URL parsing and fetch response handling | `/src/main/network/routed-fetch-protocol.ts` |
| Session proxy primitives shared by Tor and profile networks (one proxy, no `direct://` fallback, close connections; set direct; geo lookup) | `/src/main/network/session-proxy.ts` |
| `session-src://` capability: binds one HTTP(S) URL to its session; board handles enforce network policy and pin DNS per redirect | `/src/main/network/session-src-protocol.ts` |
| Persistent browser site decisions and memory-only private-session decisions | `/src/main/permissions/site-permission-store.ts` |
| Permission rule table of web pages per session kind, and the headers that turn protected media off | `/src/main/permissions/web-permission-rules.ts` |
| Tor service: tor.exe lifecycle and restart, per-partition SOCKS5 proxy armed before the daemon starts (fails closed), exit-IP lookup | `/src/main/network/tor-service.ts`, `/src/main/network/tor-torrc.ts` |
| Tor routed-fetch policy: `tor-src://` needs a Tor-shaped host, a live partition and an `http(s)` target | `/src/main/network/tor-src-protocol.ts` |
| Video streaming server: HTTP range sessions for local, HTTP and renderer-pipe sources; a session ends with its page or window | `/src/main/media/video-stream-server.ts` |
| VLC launcher | `/src/main/os/vlc-launcher.ts` |
| Windows SSO adapter (global opt-in policy, eligible-session/origin checks, native helper call, header mapping, and request-log redaction) | `/src/main/os/windows-sso.ts` |
| Pure agent-access predicates for browser pages (`agentMayAccessBrowserPage`), shared by the renderer's `agent-access.ts` and the test runner | `/src/shared/browser-agent-access.ts` |
| Browser guest identity in the `<webview>`'s `webpreferences` (format and validator) | `/src/shared/browser-guest-identity.ts` |
| Navigation scheme and page-open policy (main and renderer), guest and popup scheme guards, popup size and title policy | `/src/shared/browser-navigation-policy.ts`, `/src/main/browser/navigation-scheme-guards.ts`, `/src/main/browser/popup-policy.ts` |
| Browser partition strings, parsing and profile storage keys; the partition main remembers for each browser session | `/src/shared/browser-partition.ts`, `/src/main/browser/session-partitions.ts` |
| Browser URL glob matcher (case-insensitive whole-URL compiler anchored at both ends) | `/src/shared/browser-url-masks.ts` |
| Redirect rule shared by Node HTTP followers (`redirectHop`: web targets only, credential headers dropped on an origin change) | `/src/shared/http-redirect.ts` |
| Tor IPC channels and `TorStatus` / `TorIpInfo` types (arm, start, stop, log, IP check) | `/src/ipc/tor-ipc.ts` |
| Time-window rate limit of page-opened popups and tabs, app-wide per key (`globalPopupRateLimiter`) | `/src/ipc/popup-rate-limiter.ts` |
