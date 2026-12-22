# US-2439: Drop credentials on a redirect to another origin

**Epic:** [EPIC-252](../../epics/EPIC-252.md) · **Findings:** CORE-B11, MAIN-B13 of the
[2026-12-21 review](../../reviews/code-review-2026-12-21.md) · **Status:** Done

## Goal

`Authorization`, `Cookie` and `Proxy-Authorization` never follow an HTTP redirect to another origin. One shared module
owns the rule for the next hop, and every hand-written redirect follower that carries caller headers uses it.

## Background

### The bug (confirmed)

Reproduced with a script that runs the real `nodeFetch` and the real `makeHttpRequest` against two loopback servers on
different ports:

| Case | `nodeFetch` (`src/renderer/api/node-fetch.ts`) | `makeHttpRequest` (`src/main/video-stream-server.ts`) |
|------|-----------------------------------------------|------------------------------------------------------|
| Redirect to another origin | `Authorization`, `Cookie`, `Proxy-Authorization` sent | same, and the caller's old `Host` sent too |
| `Location: httpdocs/x` | uncaught `Invalid URL` in the response callback; the promise does not settle until the request timeout | promise rejects with `Invalid URL` |
| Invalid `Location` | uncaught exception, settles only by timeout | the same code shape: a non-`http` prefixed value throws in the callback (main process) |
| `303` after a `POST` with a lower-case `content-length` | the `GET` keeps `content-length` and `content-type` (a server that waits for the body hangs) | not applicable |
| `Location: file:…` or `ftp:…` | sent as a plain HTTP request (`file:` goes to `localhost:80`) | same code shape |

`isCrossOrigin` in `doFetch` is used only for `Sec-Fetch-Site`, and only for that exact spelling.

### Every other redirect follower

| Place | Follows | Caller credentials | Decision |
|-------|---------|--------------------|----------|
| `src/main/session-src-protocol.ts` `serveSessionSrc` | own loop | caller `Authorization` from `HttpProvider` (the renderer's `fetch` drops `Cookie` and `Host` itself); copied to every hop | **use the shared rule**. The leaking path is `pinnedSessionFetch` (board-bound handle, unrouted session). The `session.fetch(…, { redirect: "manual" })` path rejects on any redirect (see Concern 6) |
| `src/main/site-extension-fetch-service.ts` | own loop | none (`credentials: "omit"`, no caller headers); stricter target rule (https and granted host) | no change |
| `src/renderer/components/icons/favicon-cache.ts` `downloadToBuffer` | one hop | none | no change |
| `favicon-cache.ts` `fetchToBuffer` | Chromium | none | no change |
| `src/main/routed-fetch-protocol.ts`, `session-proxy.ts`, `browser-network-service.ts`, `tor-service.ts` | Chromium | no caller headers | no change |
| `src/main/board-download-service.ts`, `published-boards-service.ts`, `version-service.ts` | Chromium (`net.fetch`) | `User-Agent` only | no change |
| `src/main/catalog/host-pull-request.ts` | Chromium (`net.fetch`) | bearer token to the fixed `https://api.github.com` | no change: only the token's own issuer chooses a redirect target, and `redirect: "error"` would break renamed repositories |
| `HttpProvider`, `NodeFetchHlsLoader`, `editors/board/board-fetch.ts`, `app.fetch` | through `nodeFetch` (or `session-src`) | yes | covered by the two fixes |
| MCP client transports (`McpConnectionManager.ts`, `src/test-host/client.ts`) | Chromium / undici | no headers configured | no change |
| `app-asset-protocol.ts`, `board-protocol-service.ts`, `html-preview-protocol.ts`, `data:`/`blob:`/`app-asset:` fetches | local resources | none | no change |

Verified in Electron 44: `session.fetch` and `net.fetch` in their default `follow` mode keep a caller `Authorization`
header across origins. Do not assume Chromium drops it for a future main-process caller.

### Existing per-hop checks to keep

`doFetch` calls `prepare()` → `assertBoardNetworkAllowed` (`src/shared/board-network-guard.ts`) on every recursion, and
`serveSessionSrc` calls it inside its loop. Both stay as they are.

## Design

New module `src/shared/http-redirect.ts` (owner of "what the next request after a redirect looks like"; `src/shared` is
strict-null-checked and imported by both main and renderer). Rules:

1. `Location` is always resolved with `new URL(location, currentUrl)`.
2. An unparsable `Location` or a protocol other than `http:`/`https:` throws.
3. Every spelling of `Host` is removed on every hop. Node and Chromium set it from the URL. This also fixes TLS server
   name selection in Node, which reads a `Host` header.
4. A change of origin (scheme, host or port) removes `authorization`, `cookie`, `proxy-authorization` in any letter
   case. The result is the input of the next hop, so `A → B → A` does not restore them.
5. The method becomes `GET` for `303` (except `GET`/`HEAD`) and for `301`/`302` after `POST`. Only when the method
   changes are the body and the body headers (and `Origin`, as today) dropped, in any letter case.
6. An existing `Sec-Fetch-Site` (any case) becomes `cross-site` when the origin changes and is otherwise kept.

Nothing else is invented: `Referer`, custom token headers (for example `X-Api-Key`) and a `307`/`308` body go to the
new origin, as `curl -L` and `fetch` do with caller-set headers and bodies. Video hosts often require the caller's
`Referer`.

## Implementation plan

Keep the files' CRLF line endings.

### 1. New `src/shared/http-redirect.ts`

- [x] Create:

```ts
/**
 * The one rule for the request that follows an HTTP redirect. Every hand-written redirect
 * follower that forwards caller headers uses it.
 */

const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);
/** Never sent to an origin other than the one the caller addressed. */
const CREDENTIAL_HEADERS = ["authorization", "cookie", "proxy-authorization"];
/** Describe a body, so they go away with it. */
const BODY_HEADERS = [
    "content-encoding", "content-language", "content-length", "content-location",
    "content-type", "origin", "transfer-encoding",
];

export interface RedirectHop {
    url: string;
    method: string;
    headers: Record<string, string>;
    /** True when the method changed to GET: send no body. */
    dropBody: boolean;
}

export function isRedirectStatus(status: number): boolean {
    return REDIRECT_STATUSES.has(status);
}

/** Throws when `location` is not an http(s) URL. The messages carry no URL: it may hold a token. */
export function redirectHop(
    current: { url: string; method: string; headers: Readonly<Record<string, string>> },
    status: number,
    location: string,
): RedirectHop {
    const from = new URL(current.url);
    let to: URL;
    try {
        to = new URL(location, from);
    } catch {
        throw new Error("Redirect has an invalid Location header.");
    }
    if (to.protocol !== "http:" && to.protocol !== "https:") {
        throw new Error(`Redirect to an unsupported protocol "${to.protocol}" was refused.`);
    }

    const verb = current.method.toUpperCase();
    const dropBody = (status === 303 && verb !== "GET" && verb !== "HEAD")
        || ((status === 301 || status === 302) && verb === "POST");
    const crossOrigin = from.origin !== to.origin;

    const removed = new Set([
        "host",
        ...(crossOrigin ? CREDENTIAL_HEADERS : []),
        ...(dropBody ? BODY_HEADERS : []),
    ]);
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(current.headers)) {
        const key = name.toLowerCase();
        if (removed.has(key)) continue;
        headers[name] = crossOrigin && key === "sec-fetch-site" ? "cross-site" : value;
    }

    return { url: to.href, method: dropBody ? "GET" : current.method, headers, dropBody };
}
```

### 2. `src/renderer/api/node-fetch.ts`, `doFetch`

- [x] Import `{ isRedirectStatus, redirectHop, type RedirectHop }` from `../../shared/http-redirect`.
- [x] Replace the status list test with `res.statusCode && isRedirectStatus(res.statusCode)`.
- [x] Keep the missing-`Location` and `maxRedirects` checks and the `res.resume()` drain. Replace everything from
  `const redirectUrl = …` down to the recursive call's arguments.

Before (abridged):

```ts
const redirectUrl = location.startsWith("http")
    ? location
    : new URL(location, url).toString();
// method choice, redirectHeaders = { ...headers }, Host, Sec-Fetch-Site, delete Content-*, body.cancel
doFetch(redirectUrl, newMethod, redirectHeaders, newMethod === "GET" ? null : body, …)
```

After:

```ts
let hop: RedirectHop;
try {
    hop = redirectHop({ url, method, headers }, res.statusCode, location);
} catch (error: unknown) {
    res.destroy();
    reject(error);
    return;
}

// Cancel the original body stream if switching to GET
if (hop.dropBody && body && typeof body !== "string") {
    body.cancel().catch(() => {});
}

doFetch(
    hop.url,
    hop.method,
    hop.headers,
    hop.dropBody ? null : body,
    timeout, maxRedirects - 1, rejectUnauthorized, signal, route, boardPolicy,
).then(resolve, reject);
```

The `try`/`catch` is required: a throw inside the response callback does not reach the promise.

### 3. `src/main/video-stream-server.ts`, `makeHttpRequest`

- [x] Import `{ isRedirectStatus, redirectHop, type RedirectHop }` from `../shared/http-redirect`.
- [x] Replace the branch body after the missing-`Location` / limit check:

```ts
if (isRedirectStatus(status)) {
    // … unchanged location / redirectsLeft check …
    res.resume(); // drain redirect body
    let hop: RedirectHop;
    try {
        hop = redirectHop({ url, method, headers }, status, location);
    } catch (error: unknown) {
        res.destroy();
        reject(error);
        return;
    }
    makeHttpRequest(hop.url, hop.method, hop.headers, redirectsLeft - 1)
        .then(resolve, reject);
    return;
}
```

This server sends no request body, so `dropBody` needs no handling. The rejection reaches `handleRequest`'s `onError`,
which answers `500` with the message.

### 4. `src/main/session-src-protocol.ts`, `serveSessionSrc`

- [x] Import `{ isRedirectStatus, redirectHop }` from `../shared/http-redirect`.
- [x] Change `const headers = filteredRequestHeaders(request.headers);` to `let headers`.
- [x] Replace the end of the loop.

Before:

```ts
if (![301, 302, 303, 307, 308].includes(upstream.status)) break;
const location = upstream.headers.get("location");
if (!location || redirects >= 10) return new Response("Invalid or excessive redirect", { status: 502 });
await upstream.body?.cancel();
currentUrl = new URL(location, currentUrl).href;
if (upstream.status === 303 || …) { method = "GET"; body = undefined; headers.delete(…); }
```

After:

```ts
if (!isRedirectStatus(upstream.status)) break;
const location = upstream.headers.get("location");
if (!location || redirects >= 10) return new Response("Invalid or excessive redirect", { status: 502 });
await upstream.body?.cancel();
const hop = redirectHop({ url: currentUrl, method, headers: Object.fromEntries(headers) }, upstream.status, location);
currentUrl = hop.url;
method = hop.method;
headers = new Headers(hop.headers);
if (hop.dropBody) body = undefined;
```

A throw lands in the existing `catch` (status `502`). `pinnedSessionFetch` still adds the session's own cookie for each
hop's URL on its private copy. The `isHttpUrl(currentUrl)` check at the top of the loop stays for the first hop.

### 5. UI tests

- [x] New helper `integration-test/tests/helpers/redirect-origins.mjs` (used by two areas):
  `startRedirectOrigins(serve)` starts two `node:http` servers `a` and `b` on `127.0.0.1`, port `0`. Each records
  `{ url, headers }` per request. `GET …/redirect…?to=<value>` answers `302` with `Location: <value>`; any other request
  is handled by `serve(request, response)`, default: `200` with `JSON.stringify({ url, headers })`. Returns
  `{ a: { origin, requests }, b: { origin, requests }, close() }`; `close` calls `closeAllConnections()` and `close()`.
- [x] `integration-test/tests/core/scripting/scripting.test.mjs`: add
  `"app.fetch drops credentials on a redirect to another origin"`. Through `ctx.script`, call `app.fetch` with
  `{ timeout: 5000, headers: { authorization: "Bearer test", Cookie: "c=1", "PROXY-Authorization": "Basic x",
  "X-Api-Key": "k", host: "old.invalid" } }` and return the echoed JSON, or `{ error: message }` on rejection.
  - `a/redirect?to=<b>/echo`: none of the three credential headers; `x-api-key` is `k`; `host` is `b`'s.
  - `a/dir/redirect?to=httpdocs/echo`: echoed URL is `/dir/httpdocs/echo`, `authorization` and `cookie` are present.
  - `a/redirect?to=<b>/redirect?to=<a>/echo` (encode both levels): the final request to `a` has none of the three.
  - `a/redirect?to=ftp://127.0.0.1/x`: the error matches `unsupported protocol`.
  - Fails without the fix at the first case (credentials echoed by `b`), then on the relative and `ftp:` cases.
- [x] `integration-test/tests/editors/video/video.test.mjs`: add
  `"Video Player keeps cURL credentials off a redirect to another origin"`. `b` serves `makeWav()` as `audio/wav` with
  `Content-Length`. Open a video page with `openVideoPage`, then
  `editor.submitUrl(`curl "<a>/redirect/audio.wav?to=<encoded b>/audio.wav" -H "Authorization: Bearer test" -H "Cookie: c=1"`)`.
  `ctx.waitFor(() => origins.b.requests.length, (n) => n > 0)`. Assert that `a`'s first request has `authorization` (so
  the stream server made the request and not the direct-URL fallback) and that no request on `b` has `authorization`
  or `cookie`. Fails without the fix on the `b` assertion. Close the page and the servers in `finally`. The stream port
  is the seeded `video-stream.port`.
- [x] No test for `session-src`: reaching its following path needs a board bound to a private page's session. It calls
  the same function as the two tested followers.

Run through the lock wrapper: `npm run test:ui -- --area core/scripting --test "redirect"` and
`npm run test:ui -- --area editors/video --test "redirect"`, then `npm run typecheck` and `npm run lint`.

### 6. Documentation (completion step)

- [x] `doc/architecture/key-files.md`: row for `/src/shared/http-redirect.ts`.
- [x] `doc/architecture/scripting.md` (the `app.fetch` options paragraph): one sentence on the redirect rule.
- [x] `assets/guides/scripting/api/app.md`, after the options table: "Redirects: up to `maxRedirects` are followed, to
  `http`/`https` targets only. A redirect to another origin (scheme, host or port) drops `Authorization`, `Cookie` and
  `Proxy-Authorization`. A `Host` header is not carried to the next request."
- [x] `assets/guides/agents/scripting/the-app-object.md`, `app.fetch`: the same in one or two sentences.

## Concerns / Open questions

All resolved.

1. **Subdomains and `http` → `https` count as another origin.** Strict origin comparison, as the epic states.
2. **A caller `Host` override is dropped from the second request on, also on the same origin.** `nodeFetch` already
   replaces it with the URL's host today.
3. **`Referer` and custom token headers are forwarded.** Match `curl`; see Design.
4. **`303` on `HEAD` now stays `HEAD`** (today `nodeFetch` turns it into `GET`), as browsers and `curl` do.
5. **A same-method redirect of a `GET` now keeps `Origin` and `Content-Type`** (today `nodeFetch` deletes them), so
   the video server's behaviour for `Origin` does not change and body headers go only with the body.
6. **Not in this task (functional, fails closed):** in Electron 44, `session.fetch` with `redirect: "manual"` rejects
   with "Redirect was cancelled". So `session-src` (except the pinned board path) answers `502` on any redirect, and the
   site-extension fetch broker's documented redirect support does not work. Needs its own task.
7. **Not in this task:** `NodeFetchHlsLoader` sends the cURL headers to every URL a playlist names, also on other hosts
   (not a redirect).
8. **Not in this task:** a `307`/`308` redirect of a stream body (a board `fetch` with an `ArrayBuffer` body) fails
   because the stream is already read.

## Acceptance criteria

- A redirect to another origin carries none of `Authorization`, `Cookie`, `Proxy-Authorization`, in any letter case,
  in `app.fetch`, board `fetch`, HTTP content pipes, HLS loading, the video stream server and `session-src`.
- A same-origin redirect keeps them; a chain that returns to the first origin does not regain them.
- A relative `Location` (including one that starts with `http`) resolves against the current URL.
- An invalid or non-http(s) `Location` rejects the request with a clear error; no uncaught exception.
- The board network policy is checked on every hop, as before.
- The two UI tests pass; typecheck and lint pass.

**User-visible changes:** credentials are not sent on cross-origin redirects; redirects to non-http targets and bad
`Location` values fail at once with an error. No English message catalog keys are added or changed.

## Files changed

| File | Change |
|------|--------|
| `src/shared/http-redirect.ts` | new: the redirect rule |
| `src/renderer/api/node-fetch.ts` | use it in `doFetch` |
| `src/main/video-stream-server.ts` | use it in `makeHttpRequest` |
| `src/main/session-src-protocol.ts` | use it in `serveSessionSrc` |
| `integration-test/tests/helpers/redirect-origins.mjs` | new: two loopback origins |
| `integration-test/tests/core/scripting/scripting.test.mjs` | new test |
| `integration-test/tests/editors/video/video.test.mjs` | new test |
| `doc/architecture/key-files.md`, `doc/architecture/scripting.md` | pointer and sentence |
| `assets/guides/scripting/api/app.md`, `assets/guides/agents/scripting/the-app-object.md` | redirect behaviour |

**No change needed:** `HttpProvider.ts`, `NodeFetchHlsLoader.ts`, `board-fetch.ts`, `board-network-guard.ts`,
`proxy-tunnel.ts`, `site-extension-fetch-service.ts`, `favicon-cache.ts`, `routed-fetch-protocol.ts`,
`host-pull-request.ts`, `board-download-service.ts`, `published-boards-service.ts`, `version-service.ts`,
`VideoStreamSession.ts`, `curl-parser.ts`, `parsers.ts`.
