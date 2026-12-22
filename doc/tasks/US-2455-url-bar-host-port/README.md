# US-2455: Host and port in the URL bar is an address

**Epic:** [EPIC-254](../../epics/EPIC-254.md). **Finding:** BRW-B11 in
[05-browser.md](../../reviews/code-review-2026-12-21/05-browser.md). **Status:** Implemented, not reviewed

## Goal

`localhost:3000`, `127.0.0.1:8080` and `myserver:8080/path` typed in the URL bar open as addresses. They are
not sent to a search engine and not saved as searches.

## Background

- Owner of the URL-or-search rule: `BrowserNavigationModel.resolveAddressInput`
  (`src/renderer/editors/browser/BrowserNavigationModel.ts`). It stays the only owner.
- The bug is confirmed by reading the code. `isHostWithPort` (`^[^:/\s]+:\d+(?:\/|$)`) only says "this is not a
  scheme". The next test needs a dot, so `localhost:3000`, `localhost` and `[::1]:3000` are searched.
  `127.0.0.1:8080` has dots and gets `https://`, which fails on a plain HTTP server.
- `localhost:3000?x=1` and `localhost:3000#a` miss that regex, are read as the scheme `localhost:` and do not load.
- `isLoopbackHost()` is in `url-display.ts` (same folder, not exported). It covers `localhost`, `*.localhost`,
  `[::1]` and `127.x.x.x`. Export it and reuse it.

### Callers (all get the new behavior, no change in them)

| Path | Reaches the rule through |
|---|---|
| URL bar Enter, navigate button, Paste and Go, suggestion pick (`BrowserUrlBarModel.ts`) | `navigation.navigate` |
| New page with a URL (`BrowserEditor.createNew`), Tor page (`startTorNavigation`) | `navigation.navigate` |
| `pages.openUrlInBrowserTab` / `app.browser` (`browser-pages.ts`), reusing a page | `navigate` or `resolveAddressInput` + `addTab` |
| Agent and script `editor.navigate`, `navigateAndWait` (`BrowserEditorFacade.ts`, `BrowserTargetModel.ts`, `automation/navigation.ts`) | `navigation.navigate` |
| Engine switch, Home button, board Run page (`board-page-router.ts`) | `navigate`, with a full URL already |

- There is no home page setting. A tab's `homeUrl` is the already resolved URL.
- Suggestions have no own rule. A picked entry goes through `navigate`. So a saved hostname `localhost` or
  `127.0.0.1` (added by `addNavHistory`) now opens `http://…`.
- Not callers: `editor.addTab(url)` from scripts, bookmarks and page links load the text as given.
  `openRawLink` has its own input contract (URL, path, registered scheme). `validateBrowserOpenInput` accepts any
  text. `showSearchEngineSelector` only decides whether the engine chip shows.

## The rule

Add one more address test after the Windows-path conversion and before the scheme test. It matches only when the
**whole** input is `host[:port][ /?# + rest without white space ]`, and the port, when present, is 1-65535.

- Loopback host (`isLoopbackHost`): address, with or without a port.
- Dotless name (letters, digits, `-`, `_`; at least one letter; max 63): address only with a port, and then only
  if `/`, `?` or `#` follows, or the port is 80, 443 or `MIN_BARE_PORT` (1000) or higher.
- A scheme name is never a dotless host: `javascript`, `data`, `blob`, `about`, `file`, `mailto`, `tel`,
  `sms`, `chrome`, `view-source`, `http`, `https`, `ws`, `wss`, `ftp` and Persephone's internal schemes
  (`mneme`, `board`, `tree-category`, `persephone-*`, …) keep today's handling. No existing list fits
  (`HARD_RESERVED_SCHEMES` and `EXTERNAL_SCHEMES` serve other rules), so the list is a named constant next
  to the rule.
- Port 443 gives `https://`, every other address gives `http://`.

Why 1000: a bare `word:number` below it is mostly a search (`python:3`, `node:20`, `psalm:119`, `tel:911`,
`error:404`). Development servers use 3000, 5000, 8000, 8080. Ports 80 and 443 are kept because they are the web
ports. Another low port still opens with a trailing slash (`myserver:81/`).

Everything that does not match takes today's code path, unchanged.

| Typed | Today | After |
|---|---|---|
| `localhost`, `localhost:3000`, `localhost:3000/admin`, `localhost/path`, `localhost?x=1` | search or no load | `http://…` |
| `[::1]:3000`, `[::1]`, `LOCALHOST:3000` | search | `http://…` |
| `127.0.0.1:8080`, `127.0.0.1`, `app.localhost:3000` | `https://…` | `http://…` |
| `localhost:443` | search | `https://…` |
| `myserver:8080`, `myserver:8080/path`, `myserver:80`, `myserver:81/` | search | `http://…` |
| `myserver:443` | search | `https://myserver:443` |
| `example.com`, `example.com:8443/x`, `192.168.1.5:8006` | `https://` | same |
| `python:3`, `node:20`, `postgres:16`, `16:9`, `10:30`, `matthew:5`, `tel:911`, `ratio 4:3`, `what is localhost`, `myserver:99999`, `localhost:99999` | search | same |
| `define:word`, `site:example.org foo` | passed to the webview as a scheme (**not** a search) | same |
| `myserver`, `myserver/path` (no port) | search | same |
| `mailto:x@example.com`, `file:///…`, `about:blank`, `javascript:alert(1)`, `data:…`, `view-source:…`, `chrome:…` | passed as typed | same |
| `C:\…`, `\\server\share` | `file:` URL | same |
| `user:8080@host`, `localhost:3000@host`, `host:8080\evil`, `localhost\x` | passed as typed or searched | same |
| Input with a space or tab after trimming | current path | same |
| `javascript:80/x`, `data:80/x`, `tel:5551`, `sms:12345` | search (not treated as a scheme) | same |
| `javascript:80?x` | passed as typed | same |

The last two rows: the name before the colon is a scheme name, so the new branch does not match.

**Safety:** the new branch returns `"http://" + input` or `"https://" + input` and nothing else. So a typed
address can never get another scheme than these two. Inputs that keep a real scheme need a non-digit after
`name:`, so the regex does not match them. The only inputs that move away from "passed as typed" are
`name:digits?…` and `name:digits#…`, and they move to HTTP(S), except when `name` is a scheme name, which never matches.

### Private and Tor pages

- The new branch returns before the search code. It writes no `lastSearchQuery` and no search history, in any page.
  `addNavHistory` already records nothing for Incognito and Tor pages.
- The typed short form resolves to the same string as the full URL, so routing is identical. It runs no lookup of
  its own.
- A dotless name in a Tor page goes to the SOCKS5 proxy like the full URL (today it is sent to the search engine
  through Tor).
- Loopback in a Tor page: `applySessionProxy` sets `proxyBypassRules: ""`. Chromium's documented implicit rules
  still bypass the proxy for loopback hosts, so `http://localhost:3000` should reach the local machine directly.
  This is existing behavior for the full URL (read from code and Chromium docs, not run). It stays local. This
  task does not change it.

## Implementation Plan

1. [x] Write the tests below and run them on the unfixed code.
2. [x] `src/renderer/editors/browser/url-display.ts`: `function isLoopbackHost` → `export function isLoopbackHost`.
3. [x] `BrowserNavigationModel.ts`: import `isLoopbackHost` from `./url-display`; add above the class:

```ts
/** A dotless name with a port and nothing after it is an address from this port on (and for 80, 443).
 *  Below it `word:number` is mostly a search: python:3, node:20, psalm:119, tel:911. */
const MIN_BARE_PORT = 1000;
const DOTLESS_HOST = /^(?=[a-z0-9_-]*[a-z])[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?$/i;
/** Scheme names that look like a dotless host: `tel:5551` and `javascript:80/x` are not host:port. */
const SCHEME_NAMES = new Set([
    "about", "blob", "chrome", "data", "file", "ftp", "http", "https", "javascript", "mailto", "sms", "tel",
    "view-source", "ws", "wss",
    // Persephone's own; `persephone-*` is matched by prefix.
    "app-asset", "board", "board-editor", "board-secondary", "folder-editor", "git-tree", "html-preview",
    "mneme", "mneme-folder", "profile-src", "session-src", "tor-src", "tree-category",
]);

/** The URL for a typed loopback or dotless-name address, else undefined. Only ever adds http(s). */
function localAddressUrl(input: string): string | undefined {
    const match = /^(\[::1\]|[a-z0-9_.-]+)(?::(\d{1,5}))?([/?#]\S*)?$/i.exec(input);
    if (!match) return undefined;
    const [, host, portText, rest] = match;
    const port = portText === undefined ? undefined : Number(portText);
    if (port !== undefined && (port < 1 || port > 65535)) return undefined;
    if (!isLoopbackHost(host)) {
        if (port === undefined || !DOTLESS_HOST.test(host)) return undefined;
        const name = host.toLowerCase();
        if (SCHEME_NAMES.has(name) || name.startsWith("persephone-")) return undefined;
        if (rest === undefined && port < MIN_BARE_PORT && port !== 80 && port !== 443) return undefined;
    }
    return `${port === 443 ? "https" : "http"}://${input}`;
}
```

4. [x] In `resolveAddressInput`, after the Windows-path block:

```ts
// before
const isHostWithPort = /^[^:/\s]+:\d+(?:\/|$)/.test(normalizedUrl);
// after
const localUrl = localAddressUrl(normalizedUrl);
if (localUrl) return localUrl;

const isHostWithPort = /^[^:/\s]+:\d+(?:\/|$)/.test(normalizedUrl);
```

5. [x] `assets/guides/editors/browser/layout.md`, "How the URL bar shows a page": add the sentence about
   loopback and dotless-name addresses. It is not in `index.md`: that hub is within a few characters of its
   10,000 limit. `npm run guides:check` passes.

## Tests

New file `integration-test/tests/browser/navigation/address-input.test.mjs`. Type like a user: `activatePage`,
`screen.click`, `screen.clear` and `screen.type` on `[data-name="url-input"] input`, then `pressKey("Enter")`.

**No public traffic:** search engines are a fixed list, so there is no loopback engine. Right after
`openBrowserPage` (an agent-opened page), add `page.editor.route({ regex: "^https?://" }, { status: 200,
contentType: "text/html", body: '<link rel="icon" href="data:,">ok' })` (check the field names of
`BrowserRouteAction`). It answers every request, also a search on the unfixed code, with no DNS lookup. For the
first test route only `{ regex: "^https://" }`, so the loopback fixture server answers. `unrouteAll()` in `finally`.

1. **"localhost with a port typed in the URL bar opens the local page"**
   - Open `fixturePage(ctx, "navigation", "start.html")`. Type `localhost:17867/echo` (the fixture port; no dot
     on purpose).
   - Expect `editor.url` to be `http://localhost:17867/echo`.
   - Focus the input, clear it, read `url-suggestions-list` rows. No row equals the typed text. A row `localhost`
     is expected (the visited host).
   - Unfixed: URL is `https://www.google.com/search?q=localhost%3A17867%2Fecho` (routed), and the text is a row.
2. **"host and port forms open as addresses and searches stay searches"**
   - With the catch-all route, type each and wait for `editor.url` (compare with `new URL(expected).href`):
     `localhost`, `localhost:3000`, `localhost?x=1`, `[::1]:3000`, `127.0.0.1:8080`, `app.localhost:3000`,
     `myserver:8080`, `myserver:8080/path`, `myserver:443`, `192.168.1.5:8006` (→ `https`).
   - Then `python:3`, `tel:911`, `ratio 4:3`, `myserver:99999`, `tel:5551`, `javascript:80/x`: the URL starts with the current engine's search
     URL (assert `q=` equals the encoded text). Set `browser-search-engine` to `google` first and restore it.
   - Unfixed: fails at `localhost` (search URL).
3. **"a local address typed in an Incognito page stays out of search history"**
   - `openBrowserPage(…, { incognito: true })`, route, then `page.editor.navigate("myserver:8080/private-2455")`
     (the app window cannot be automated while a private page shows; `navigate` takes the URL bar's path).
     Expect `http://myserver:8080/private-2455`.
   - Open a normal page, search for `seed 2455` (stubbed), then read its search rows: they contain
     `seed 2455` and nothing with `private-2455`.
   - Unfixed: the URL is a search URL.

Run with `npm run test:ui -- --area browser/navigation` (the module id is the folder).

### Results

Unfixed code: 8 passed, 3 failed (the new tests):

```
Typed "localhost:17867/echo": expected http://localhost:17867/echo, got https://www.google.com/search?q=localhost%3A17867%2Fecho
Typed "localhost": expected http://localhost/, got https://www.google.com/search?q=localhost
Typed "myserver:8080/private-2455": expected http://myserver:8080/private-2455, got https://www.google.com/search?q=myserver%3A8080%2Fprivate-2455
```

With the fix: 11 passed, 0 failed, two runs in a row.

No Tor test: it needs a Tor binary and network. The rule does not read the page mode.

## Concerns

- **`define:word` and `site:example.org foo` are not searches today.** Decision: leave them. Changing the scheme
  test is a separate task.
- **"Port 80 or higher" would open `tel:911` and `psalm:119`.** Decision: `MIN_BARE_PORT = 1000` plus 80 and 443.
- **A real machine named like a scheme** (a host called `data` or `board`) is not recognized; type the full
  `http://` URL.
- **`word:2024` (a year, high port) now opens as an address** instead of a search. Accepted: it is rare.
- **A backslash later in the path** (`localhost/a\b`) is accepted and normalized by Chromium, as for
  `example.com\x` today. A backslash right after the host or port does not match.
- **`0.0.0.0:3000`, non-ASCII dotless names, bare `::1`** keep today's behavior. Out of scope.

## Acceptance Criteria

- Every row of the rule table behaves as in "After".
- A local address never appears as typed in search history. No search request is made for it.
- The three tests fail on the unfixed code and pass with the fix.

## Files Changed

| File | Change |
|---|---|
| `src/renderer/editors/browser/BrowserNavigationModel.ts` | `localAddressUrl`, `MIN_BARE_PORT`, one early return |
| `src/renderer/editors/browser/url-display.ts` | export `isLoopbackHost` |
| `integration-test/tests/browser/navigation/address-input.test.mjs` | new, three tests |
| `assets/guides/editors/browser/layout.md` | URL bar paragraph |

**No change:** `BrowserUrlBarModel.ts`, `UrlSuggestionsDropdown.ts`, `browser-pages.ts`,
`browser-search-history.ts`, `search-engines.ts`, `content/`, `main/`, types, translations,
`BOARD_BRIDGE_VERSION`, developer docs.
