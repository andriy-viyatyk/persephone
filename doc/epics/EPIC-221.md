# EPIC-221: Board browser sessions

## Status

**Status:** Completed (2026-12-03)
**Created:** 2026-12-02

## Overview

A board can open a website in a **browser session window** that it controls: hidden or visible, on a browser profile
the board names, with a **site script** from the board's folder injected into the page. The site script runs inside the
signed-in page, so it can call the site's own endpoints with the user's session (cookies, bearer tokens, anti-forgery
tokens, single-page apps all just work) or parse the rendered page, and return the result to the board. The board calls
the script's exposed methods, shows the window only when the user has to sign in, and closes it when done.

The user-visible effect: a board loads data from a site that needs sign-in without a visible browser page; only when the
session is signed out does a window (or a link to a Persephone browser tab) appear for the user to sign in.

**Origin.** The user's download-statistics board (`.persephone/boards/Persephone`, local) wants GoatCounter visit
statistics. Verified 2026-12-02 from a signed-in GoatCounter tab: `/api/v0/stats/total` returns **401** to the session
cookie (the JSON API takes an API key only), while the dashboard `/` returns **200** with the totals in its HTML. A
cookie-only "signed-in fetch" would cover that case but not single-page apps that keep a bearer token in JavaScript or
sites that sign requests; running the board's script inside the page covers all of them with one mechanism. The
alternative of handing a token to the board was rejected: a credential copied into board code cannot be revoked, and
HttpOnly session cookies are not readable from the page anyway.

| Area | Today | File |
|---|---|---|
| Site-extension runtime (main-world `expose()`, `setActions()`, `fetchText()`, `onDispose()`) | Injected into trusted browser pages; agents call the exposed model as `pages[i].editor.app.*` | `src/site-extension-runtime.ts`, `src/site-extension-helpers.ts` |
| Site-extension injection and temporary scripts | Saved and temporary (`attachTestExtension({ host, scriptPath, params })`, agent/test power) selection, guarded injection, re-read script files on each injection | `src/renderer/editors/browser/BrowserSiteExtensionController.ts`, `SiteExtensionInjection.ts`, `TemporarySiteExtensions.ts`, `temporary-extension-sources.ts` |
| Page-model calls for agents | `.app` replies capped for model context: 500 array items, depth 8, `maxLength` reply cut | browser editor facade (see `pages[i].editor.$help`) |
| Browser profiles | Per-profile partitions with their own storage and proxy/Tor route; real pop-up windows (OAuth `window.opener`) | `src/renderer/editors/browser/`, `src/main/browser/BrowserGuestRegistry.ts`, `src/main/browser-service.ts` |
| Windows | Multiple Persephone windows, `openWindows` registry, board-mode windows | `src/main/open-window.ts` |
| Board permissions and trust | Object-form manifest flags, grant normalization, trust disclosure copy, re-trust on permission change | `src/shared/board/board-permissions.ts`, `board-grant.ts`, `src/renderer/api/boards/board-permission-copy.ts`, `request-board-trust.ts` |
| Board settings | Declared scalar settings, `persephone.settings.get/onChange` | `src/renderer/api/board-settings/` |
| Page tab sound button | Shown while audible or muted; the pattern for the new sessions button | `src/renderer/ui/tabs/PageTabView.ts`, `src/renderer/api/pages/page-tab-state.ts` |
| Bridge | `BOARD_BRIDGE_VERSION` 1.68.0 | `src/shared/board-bridge-version.ts` |

## Goals

- **Exit:** the download-statistics board gets a "GitHub site" screen fed by GoatCounter through a hidden session:
  when the profile is signed in, the stats appear with no visible browser; when signed out, the board shows the session
  window, the user signs in, the board hides it and loads the data. The board tab's sessions button lists the session,
  and Show / Hide / Close work from it. Closing the board tab closes the window.
- A site script can return large strings, nested objects and binary (`Uint8Array` / `ArrayBuffer`) to the board.
- A hidden session cannot leave its declared hosts; a visible one always shows the real address bar.

## Design

### Manifest

A new permission entry; the script must be a file inside the board folder (covered by board trust, reviewable):

```json
"permissions": {
  "browserSessions": {
    "goatcounter": {
      "hosts": ["andriy-viyatyk.goatcounter.com"],
      "script": "site/goatcounter.js",
      "purpose": "Read site visit statistics"
    }
  }
}
```

The trust dialog states it as "can open andriy-viyatyk.goatcounter.com in your browser profiles **signed in as you**,
run its own script there, and read anything you can see there", with the `purpose`. Changing `browserSessions` asks
for trust again, like other permission changes.

### Board API (bridge 1.69.0)

```js
const s = await persephone.browserSession.open("goatcounter", {
    url: "https://andriy-viyatyk.goatcounter.com/",
    profile: "Default",      // optional; omitted = the default profile. Any profile, Private and Tor included.
    visible: false,
});
await s.app.status();          // methods the site script exposed with runtime.expose()
s.show({ message: "Sign in to GoatCounter" }); s.hide();
s.openInBrowserTab();          // the same URL in an ordinary browser page on the same profile
s.close();
s.state;                       // { visible, url, attention?: { reason, url } }
s.onClose(fn); s.onNavigate(fn); s.onAttention(fn);
```

### Site script

The existing site-extension runtime, injected only on the declared hosts and re-read from disk on each injection:

```js
runtime.expose({
    status: () => ({ signedIn: !!document.querySelector("#dash-main") }),
    readStats: async ({ days }) => parse(await (await fetch(`/?period-start=…`)).text()),
});
```

## Epic-level decisions

Settled with the user 2026-12-02.

1. **The board's script runs in the page; no token hand-off and no separate signed-in fetch.** A script can `fetch()`
   with the page's own session, so a cookie-only broker adds nothing.
2. **Visible means the real address bar.** A shown session window draws the true URL, lock and profile; the board
   cannot style or hide them (no fake sign-in pages).
3. **Hidden windows stay on the declared hosts.** While hidden, navigation (including redirects) outside `hosts` is
   cancelled and the session enters `attention` (`onAttention`, a dot on the tab button); the board decides to show the
   window or a link. A visible window navigates freely, so OAuth and single sign-on providers work, and its pop-ups are
   allowed.
4. **The site script runs only on the declared hosts**, never on a sign-in provider's pages, so it never sees passwords.
5. **Sessions button on the board tab**, right of the title like the sound button, shown only while the board has a
   session. Tooltip lists the sessions ("goatcounter.com (hidden)"); a click opens a popover: site, profile, current
   URL, hidden/visible, attention; **Show/Hide** and **Close**.
6. **Lifetime = the board page.** No idle timeout. Sessions close when the board tab closes, when the board reloads
   (its handles are gone), from the tab popover, or when the user closes a visible window with its X (the board gets
   `onClose`). A stuck window is the user's to spot via the tab button.
7. **The board chooses the profile** in `open()` (from its board settings or hardcoded); there is no first-use
   profile dialog. Any profile is allowed; a Private session starts signed out and its storage ends with the window.
8. **No artificial limits on results.** A site-script call returns any structured-clone value (large strings, objects,
   `Uint8Array`/`ArrayBuffer`); memory is the only ceiling. The board path must **not** go through the agent `.app`
   layer, whose caps exist for model context; agents keep those caps.
9. **One bridge bump for the epic:** 1.69.0 with one history line.

## Linked Tasks

| Task | Repo | Title | Owner | Status |
|------|------|-------|-------|--------|
| US-2272 | persephone | **Session window host.** A window that hosts one browser page for a session: open on a named profile, hidden or shown, real address bar and profile when shown, navigation outside the declared hosts cancelled while hidden (→ attention), pop-ups allowed while shown, X ends the session, opening the same URL as an ordinary browser tab. Settles the open architecture questions below. | Sonnet (plan + implement), Claude review | Done |
| US-2273 | persephone | **Manifest permission and trust.** `browserSessions` parsing and normalization in `src/shared/board/`, grant, trust disclosure copy, re-trust on change; script path must resolve inside the board folder. | Sonnet (plan + implement), Claude review | Done |
| US-2274 | persephone | **Board API and site script.** `persephone.browserSession.*` (open/show/hide/close/openInBrowserTab, state, onClose/onNavigate/onAttention), injection of the declared script on declared hosts only, and `s.app.*` calls returning uncapped structured-clone values. Bridge 1.69.0 + history line. | Sonnet (plan + implement), Claude review | Done |
| US-2275 | persephone | **Sessions button and lifetime.** Board tab button + tooltip + popover (Show/Hide/Close, attention dot); sessions close with the board tab and on board reload. | Sonnet (plan + implement), Claude review | Done |
| US-2276 | persephone | **Guides.** Board guide page for browser sessions (manifest, API, site-script patterns: status/waitSignedIn/read, show on attention), bridge-version history, user guide for the tab button. | Sonnet | Done |
| US-2277 | local board | **GoatCounter screen (exit check).** Add the "GitHub site" screen to `.persephone/boards/Persephone` using a hidden session and a site script that parses the dashboard; verify signed-in and signed-out paths live. | Claude | Done |

**Order:** US-2272 → US-2273 → US-2274 → US-2275 → US-2276 → US-2277. US-2273 does not depend on US-2272 and may run
in parallel.

## Open questions (for US-2272's investigation)

1. **Where the session window lives.** Recommended: a dedicated Persephone window in a stripped "session" mode that
   hosts one ordinary browser page, so profiles, Tor/proxy routing, Windows SSO, pop-ups, the network log and
   site-extension injection are all reused. The alternative, a main-owned `BrowserWindow` loading the site directly, is
   lighter but would re-implement injection and routing. The investigation compares memory cost and reuse and picks one.
2. **Hidden-window behavior.** A hidden window must keep running timers and network (`backgroundThrottling`), report a
   real viewport to the site, and never steal focus; confirm what Chromium does for a never-shown window.
3. **Call path board → session page.** *Settled in US-2272 (D3):* the board frame holds a private MessagePort straight
   to main (`BoardPortMethods`, `src/main/board-host/rpc/`), so the path is board frame → main → `BrowserSessionService`
   → session renderer (`requestRenderer` to the session window's webContents) → browser page model. Structured clone
   end to end: no base64 and no cap. Neither the service channel (1 MiB cap) nor the agent `.app` path is used.
4. **Scripts and MCP agents.** Should `app.browserSession.open(...)` exist for Persephone scripts and agents with the
   same rules? Not decided; out of scope until the user decides.

## Out of scope

- A cookie-only "signed-in fetch" broker and any token export (decision 1).
- Idle timeouts, result size limits, a profile picker dialog.
- Script/MCP access (open question 4).
- Publishing the statistics board.

## Concerns

- **Power of the grant.** A trusted board with a session can do anything the user can do on the declared hosts; the
  trust copy must say so plainly, and the hosts list is the only boundary.
- **Login redirects on other hosts** (Microsoft, Google, GitHub) put a hidden session into attention by design; the
  site script's `status()` is what tells the board whether the user is signed in on the declared host.
- **Window count.** Each session is a window; a board that opens many sessions costs memory. No cap (decision 6), but
  the tab button makes them visible.
- **Reload during development.** Board reload closes its sessions (decision 6), so iterating on a board re-opens the
  window each time; acceptable, and the site script is re-read from disk on each injection.
