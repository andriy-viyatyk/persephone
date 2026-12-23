# EPIC-260: Private browsing and guests

## Status

**Status:** Completed
**Created:** 2026-12-23
**Completed:** 2026-12-23

## Overview

Roadmap item 2.2 of the [2026-12-21 code review](../reviews/code-review-2026-12-21.md). Who a browser guest is, which route it uses and
when a private session ends are decided in several places, mostly in the renderer, and each place forgets a case. This epic gives each fact
one owner: a network log that knows its page (BRW-1), a private session that main ends (BRW-2), a guest that is registered once, when it
attaches (BRW-3), one partition and profile-key module (BRW-5) and one fail-closed route state (BRW-7). Findings:
[05-browser.md](../reviews/code-review-2026-12-21/05-browser.md).

## Goals

- A page whose route is not known, not ready or failed loads nothing. A Tor session is never set direct.
- A private session ends when its page, window or renderer is gone, and not before.
- A new reader of the network log must choose a named view; the agent view never holds a private page.
- A permission prompt lives as long as its document, and a bar on screen always works.
- Saved profiles, partition strings, saved permissions and agent-visible keys and shapes stay as they are.

## Linked Tasks

| Task | Title | Findings | Status |
|------|-------|----------|--------|
| [US-2477](../tasks/US-2477-page-network-log/README.md) | A network log that knows its page | BRW-1 | Done |
| [US-2478](../tasks/US-2478-guest-registered-once/README.md) | A guest is registered once, when it attaches | BRW-3, BRW-B4, BRW-B9 | Done |
| [US-2479](../tasks/US-2479-private-session-life/README.md) | Main owns the life of a private session | BRW-2, BRW-B3, BRW-B18 | Done |
| [US-2480](../tasks/US-2480-route-state/README.md) | One fail-closed route state | BRW-7, BRW-B7, BRW-B6 | Done |
| [US-2481](../tasks/US-2481-profile-keys/README.md) | One module for browser partitions and profile keys | BRW-5, BRW-B5 | Done |
| [US-2482](../tasks/US-2482-small-browser-bugs/README.md) | Popups that close, and small browser bugs | BRW-B10, B13 to B17 | Done |

Order: US-2477 and US-2481 are independent. US-2480 comes after US-2479. US-2478 comes after US-2477. US-2482 is last.

## Facts measured on the pinned Electron (44.9.3)

A throwaway Electron app with loopback servers, 2026-12-23:

- **`getWebContentsId()` throws at `did-attach`** ("must be attached to the DOM and the dom-ready event emitted"), so the renderer cannot
  register a guest there, as BRW-3 proposed. In main, `will-attach-webview`, `web-contents-created` and `did-attach-webview` run before the
  first request of the guest (7.8 ms against 9.4 ms); a message from the renderer's `did-attach` handler races with that request.
- Main loads the guest's `src` when it attaches; a permission request of an inline script comes before `dom-ready`.
- **`webContents.getURL()` returns the committed URL** while a navigation is pending, started by the host, by main or by the page, for a
  `<webview>` and for a window; `mainFrame.origin` agrees. So BRW-B8 does not exist here.
- `session.fromPartition("persist:browser-<name>").getStoragePath()` ends in `browser-<key>`: the name with ASCII letters in lower case, then
  UTF-8 percent-escaped (upper-case hex) for space, `"#%:<>?[]^{|}`, backtick, backslash and everything outside ASCII. The other
  punctuation stays.
- With `proxyBypassRules: ""` a page loaded through a SOCKS proxy reads `http://127.0.0.1` and `http://localhost` directly
  (`LocalNetworkAccessChecks` is off in Electron): BRW-B18 is real. With `<-loopback>` the same requests go to the proxy.
- `setProxy` with an invalid port or scheme resolves, and every request then fails (`ERR_NO_SUPPORTED_PROXIES`). It never falls back to direct.

## Design (binding for the task plans)

### Network log (US-2477)

- `PageNetworkLog`: entries, pending requests, key and `isPrivate`, with `add()` and `complete()`; the ring buffer is written once.
- The `networkLogs` service offers two named readers: `forHost` (the app window: everything) and `forAgent` (never a private log; a private
  key answers like an unknown key). `main.networkLog` and the `main.script` scope get only `forAgent`.
- One resolver gives key, privacy and attribution of a webContents id. A log whose page nobody knows is private.
- `session-request-hooks.ts` owns the one `onBeforeSendHeaders` listener of a session and calls the sign-in module and the log.

### Guest registration (US-2478)

- The renderer writes the guest's identity (editor id, internal tab id, page id) into the `<webview>`'s `webpreferences` attribute. Main reads
  it in `will-attach-webview`, validates it, takes it out of the preferences, pairs it with the contents created in the same synchronous call,
  and registers the `BrowserGuest` in `did-attach-webview`: before the first request. No message can be matched with the wrong guest.
- One `BrowserGuest` per webContents, from attach to destroy. The renderer's `dom-ready` message only updates page id and zoom of a known
  guest it owns. `previous`, `keepCdpState` and the detach/attach pair per document go away.
- Things that must still happen for each document (zoom, the visibility message, extensions, pending loads) get their own explicit trigger.
- Only a new document (`!inPlace`) or the end of the contents settles permission requests. When main settles a request itself, it tells the
  renderer, which removes the bar.

### Private sessions (US-2479)

- `src/main/browser/private-session.ts` holds the registry: `open(partition, host, onEnd)` from the endpoints that put a page on its route,
  `end(partition)` from the renderer's normal release. The host's end (`onWebContentsGone`: destroyed, crashed, navigated) ends it too.
- One function empties an ended session. Tor passes "stay on the SOCKS port, stop the daemon when idle" as its `onEnd`. The order is:
  proxy first, then emptying. No path calls `setSessionDirect` for an ended session or for a Tor session.
- An ended or foreign partition cannot be opened again: a late `arm` or `start` is refused, and never leaves the daemon running for nobody.
- A page that moved to another window has a new partition there; the source page's browser editor is disposed when it leaves.
- Tor sessions use `<-loopback>`: requests to the own machine go to Tor, which refuses them. Proxied profiles and Incognito keep the
  loopback exception, which local development needs.

### Route state (US-2480)

- `state.route`: `arming`, `ready` or `failed` with a reason; it starts as `arming`, is written by the Tor or the profile model, and replaces
  `networkError` and `torArmed`. The view mounts a webview only when it is `ready`. `ready` means "the route is set", not "Tor is connected".
- App-drawn content of the page (favicons, blank-page images) follows the same state: a page that is not `ready` has a closed route, not a
  direct one.
- A second guard in main: `will-attach-webview` refuses a browser partition whose route was never set.
- Results of a site action follow the page's route: on a routed page a `url` opens as a tab of the same page, links and videos go through the
  page's session or are refused with a message.

### Partitions and profile keys (US-2481)

- `src/shared/browser-partition.ts`: `getPartitionString` (unchanged strings), `parseBrowserPartition` and `profileStorageKey(name)`, which
  gives exactly the key the permission file already holds. No migration.
- Main remembers the partition of a browser session when it is first used, and no longer reads `getStoragePath()`.

## Decisions

- D8 (who implements): Opus and Sonnet agents, reviewed line by line. None of D1 to D7 applies. D5's page flag (EPIC-252) is reused.
- BRW-B18: the review's recommendation, for Tor only. A Tor page can no longer open a service on the user's own machine.

## Left out

- BRW-4, BRW-6 (only B6, with the smallest owner), BRW-8 (Phase 4), BRW-9, BRW-10.

## Notes

### 2026-12-23

- Epic created. All findings were read in the code at commit `17683cc00`.
- BRW-B8 is not reproducible (see the facts above) and gets no fix.
- All six plans were checked against the source. Every new test was run on the unfixed code first and failed for the expected reason, except
  two guards (a new document removes the prompt; closing the tab of a guarded popup asks nothing).

## Changes to the design during planning and review

- `getWebContentsId()` does not work at `did-attach`, so main registers the guest itself, with the identity from the `webpreferences`
  attribute.
- The navigation lock of a browser session still starts at the first `dom-ready`: a session with `visible: true` becomes visible only after
  its first page, and a hidden one may pass a sign-in host on it. Checking the first load would break such boards.
- "Dispose every editor of a moved page" would delete cached images and unsaved recordings that the target window needs. Editors got
  `releaseMovedOut()`; only the browser editor uses it.
- A profile session whose proxy could not be applied is put on a dead proxy, so its popups and service workers send nothing either.
- `apply` runs one change of a partition at a time, so the newest setting wins.
- A live Incognito page follows the user's own setting, also to direct. Only ended sessions and Tor sessions are never set direct.
- Found on the way and fixed: a Tor restart that raced with the last page left the daemon running; favicons of a restored page with a broken
  proxy were loaded directly; site permissions of a profile with a long non-ASCII name were lost at every start.

## Behavior changes for the user

- A Tor page cannot open a service on the own machine (`localhost`) any more.
- On a page with a proxy or Tor route, a site action's `url` opens as a tab of the same page; `video` and `links` are refused with a message,
  and Markdown opens as source.
- Moving a private page, or closing its window, stops its running downloads, as closing the page does.
- The X of a popup with unsaved changes asks once; the next X closes it. A page that reloads itself gets one automatic download only.
- The network log starts with the first request of a tab.

## Known limits

- Permission grants left by a profile that was deleted before this version still apply to a new profile with the same name; they are now
  listed and can be revoked.
- "Show Resources" on a routed page still opens a list whose links use the normal connection (BRW-6).
- The first load of a hidden browser session is not checked against its hosts, as before.
- Not tested: a real Tor network, Windows sign-in, cancelled HLS requests, a Tor restart during the last close.
