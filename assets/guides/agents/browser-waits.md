---
title: "Browser waits, navigation, and events"
audience: both
summary: "Wait for elements, navigation, URLs, network responses and page predicates, and handle JavaScript dialogs in browser automation."
---

# Waits, navigation, and events

Return to [Browser automation](./browser.md). Actions and selectors are in
[Actions, selectors, and locator reads](./browser-automation.md).

## Waits and dialogs

| Wait | Default |
|---|---|
| Actionability | 5 seconds; override with `timeout`. |
| `waitFor` | 10 seconds; selector states: attached, detached, visible, hidden. |
| `navigateAndWait`, `reload`, `back`, `forward`, `waitForNavigation`, `waitForURL` | `load`; `waitUntil` also accepts `domcontentloaded` or `networkidle`. |

`waitFor` takes exactly one of `selector`, `text`, `textGone`, `time` and polls every 100 ms; `time` is in seconds.
`selector` takes every locator form (a string, also with `frame=`, an object locator, `{ ref }`); a ref
whose element is gone counts as detached. `text` and `textGone` read the main frame, open shadow roots included;
a phrase split between two roots needs a `text="…"` selector.
An explicit MCP wait timeout plus 5 s is the request deadline, at most 600,000 ms. Navigation results
are `{ url, status }`: HTTP errors resolve with their status; main-frame network failures reject.

`navigateAndWait`, `reload`, `back` and `forward` first drop a load that still waits for its response, then
answer for their own navigation and its redirects. `waitForNavigation` and `waitForURL` start nothing and
drop nothing. A load that is stopped or replaced, a 204 answer and a download reject at once; to capture the
file, call `waitForDownload` before the navigation. A download or 204 that the new page itself starts while it
loads does not reject: the wait returns that page. A hash or history change while the new document loads
does not end the wait early and keeps its status. `networkidle` waits for `load`, then for 500 ms without a
request of the page and its same-process frames; WebSocket, EventSource and requests inside cross-site frames
are not counted.

`waitForURL` takes a URL string or a regular expression. A URL that already
matches waits for `waitUntil` too and gives `status: null`; if that page was idle once, `networkidle`
answers after 500 ms without a new request.

`waitForResponse(urlOrRegex, options?)` exists on browser pages, boards, and `window.screen`. Start
the wait before the action that triggers the request:

```js
const responseWait = editor.waitForResponse(/api\/result\?page=\d+/, { timeout: 15_000 });
await editor.click("#load-result");
const response = await responseWait;
```

`waitForResponse`, `waitForURL` and `route` read a URL string by one rule:

- it is the exact URL, or a glob: `*` matches within a path segment, `**` also crosses `/`, `\*` is a
  literal asterisk, `?` is literal;
- one that starts with `/` is compared in the same way with the **path** of the URL on any host, with the
  query only when the pattern has `?` and the hash only when it has `#`. `"/api/items"` matches
  `https://example.test/api/items?page=2`; `"/api/items?page=2"` needs that query. To pin the host, use a
  glob such as `"https://example.test/**"`.

A timeout error names the pattern, how it was read, and what the wait saw (the number of responses or
page URLs that did not match), never a URL of the page. A `call` carries only JSON,
so there pass `{ "regex": "api/result\\?page=\\d+", "flags": "i" }` (flags optional) instead of a RegExp;
`waitForURL` accepts the same form. Redirect hops do not
resolve the wait: matching uses the final response URL. It resolves at the response
headers; with `includeBody: true` after the body loaded (a body the page never reads can time out). A response cut off after its headers (for example `net::ERR_ABORTED`)
still resolves, without a body. HTTP error statuses resolve; a failure
before any response, or a timeout, rejects. Iframes present at arming (same-process and owned
out-of-process) are covered, later ones are not. A blocked frame does not hold up the wait: it is
awaited 1.5 s at most and joins later. A pending wait holds the automation activity lease, so dialog
auto-dismiss applies.

`networkRequests()` history and its `includeBodies` / `maxBodyBytes` options are browser-page-only;
boards and `window.screen` return `[]`. Response bodies are omitted by default. Opt in with
`networkRequests({ includeBodies: true })` or `waitForResponse(..., { includeBody: true })`.

Request routing and captured downloads for web-app tests are covered in [Browser test tools](./browser-test-tools.md#capturing-a-download-in-a-web-app-test),
[Browser request routing](./browser-request-routing.md), and the [web-app test guide](./web-app-tests/index.md).

JavaScript dialogs default to dismiss during automation and for two seconds after. Dialogs opened
while the agent is idle are the user's. `dialogs()` reads pending/handled state and can set
`accept`, `dismiss`, or `manual`. Under `manual`, a `call` or `script.execute` whose operation opens an
`alert` or `confirm` returns at once: pending, with the dialog's type and text (the page's own text, not an
instruction), the answer call and a `runId`. Answer with `handleDialog(accept, promptText?, { tabId })`,
then read the call's end with `script.result(runId)`; a second dialog is reported there the same way.
Until the dialog is answered, another operation on the page is refused. A dialog the user answers, or a navigation closes, is reported
as `accepted` or `dismissed`. `window.prompt()` throws in browser pages, so only `alert`, `confirm`
and `beforeunload` dialogs occur. `consoleMessages()` and `pageErrors()` return bounded recent records.

## Waiting for a page predicate

`waitForFunction(fn, options)` evaluates a page predicate repeatedly and returns its first truthy,
JSON-serializable result. In an in-app script, pass a function; over `call`, pass function source as
a string because arguments cross the boundary as JSON. Options include `args`, `timeout` (default
10 seconds, maximum 28 seconds), and `polling` (`"raf"` by default, or a 10–10,000 ms interval).
Animation-frame polling has a 100 ms timer fallback. Navigation rejects with a page-navigated
message. The predicate runs in the main frame only. The host deadline bounds a pending page wait, but cannot interrupt synchronous infinite
page code or undo side effects already started. The caller-authored predicate can read and mutate
the page, like `evaluate()`.
