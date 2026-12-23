# US-2517: Delayed routes, URL waits and field values in snapshots

**Epic:** [EPIC-266](../../epics/EPIC-266.md) | **Findings:** AUT-B12, AUT-B14, AUT-B15, backlog "waitForResponse timeout text"
**Order:** after US-2514. No edit below touches frame session code.

## Goal

A mocked request never reaches the real server and no request is left hanging. `waitForURL` applies `waitUntil` also when the URL
already matches. The snapshot text says that values are shown, `values: false` leaves them out, and passwords are masked.

## Differences from the epic design

1. **Routes: `Fetch.disable` is never sent; "the last paused request switches interception off" is not enough.** Measured in the dev app:
   `Fetch.disable` while other requests are on their way to being paused leaves one of them unanswered for ever (never reaches the server,
   never fails, a later disable does not free it): 12 of 20 rounds of 4 parallel requests, and 2 of 4 rounds in the app with `times: 2`.
   Waiting until `paused` is empty does not help, because the lost request is not in `paused` yet. `Fetch.enable { patterns: [] }` instead:
   0 of 20 hung, no request is paused afterwards (no slowdown), and a request already held can still be fulfilled. This also fixes
   AUT-B12, so no bookkeeping of paused requests is needed.
2. **"A password never appears" cannot be guaranteed.** Chromium masks `type=password`, but after "show password" (`type=text`) the
   accessibility tree has the clear text, and nothing in CDP says that the field was a password field. The plan masks by DOM hints
   (`autocomplete` `current-password` / `new-password`, or `passw` / `pwd` in `name` / `id`). A field with none of these that was made
   `type=text` is shown; `values: false` is the sure way. The guide says so.
3. **Three more causes in the same URL-wait path** (all measured), fixed here for `waitForURL` only:
   - `Page.getFrameTree` gives the URL without `#fragment` (`urlFragment` is separate): `waitForURL` on the current hash URL times out.
   - Lifecycle events are replayed before `mainFrameId` is known, so the `load` of a same-process child iframe counts as the page's.
   - A same-document navigation sets `loaded = true` although the document may still be loading.

## Background (measured, dev app, loopback server)

Routes, today:

| Case | Page got | Real server hits |
|---|---|---|
| `delayMs: 1000`, `times: 1`, only route | real answer after 20 ms | 1 (a POST) |
| `{ delayMs: 1000 }` only, `times: 1` | real answer after 90 ms (no delay) | 1 |
| `delayMs`, no `times` / no delay, `times: 1` / `abort`, `times: 1` | mocked | 0 |

`addRoute` / `unroute` of another pattern while requests wait re-sends `Fetch.enable`: the waiting requests are still answered as
configured. A navigation while a delayed document request waits replaces it without harm.

Lifecycle replay (`Page.setLifecycleEventsEnabled`, sent again on every arm, replays each time, before the command resolves):

| Current document | Replayed |
|---|---|
| loaded (also about:blank, data:, chrome-error, after pushState / hash, restored by back) | commit, DOMContentLoaded, load, networkAlmostIdle, networkIdle |
| image still pending | commit, DOMContentLoaded, networkAlmostIdle (no load, no networkIdle) |
| response body never ends | nothing |
| loaded, a fetch started later still in flight | all, including networkIdle (a state reached once per document) |

## Implementation plan

### 1. Routes: `src/main/cdp/cdp-request-routes.ts`

- [x] Add the one owner of "stop intercepting" and use it at both `Fetch.disable` sites in `refreshPatterns`:

```ts
// Fetch.disable can leave a request that is being intercepted unanswered for ever; matching nothing does not.
async function stopIntercepting(wc: WebContents): Promise<void> {
    await wc.debugger.sendCommand("Fetch.enable", { handleAuthRequests: false, patterns: [] }).catch((): undefined => undefined);
}
```

```ts
// before
if (!records.length) { await state.wc.debugger.sendCommand("Fetch.disable").catch(...); return; }
...
if (targetsByKey.get(key) !== state || state.generation !== generation) { await ...("Fetch.disable").catch(...); }
// after
if (!records.length) { await stopIntercepting(state.wc); return; }
...
if (targetsByKey.get(key) !== state || state.generation !== generation) await stopIntercepting(state.wc);
```

Nothing else changes: `finishRequest`, `removeRoutes`, `clearTransient`, the `KeyedSerialQueue` use (no new nested `run`, so no
deadlock). A detach of the debugger ends the Fetch domain by itself.

- [x] `assets/guides/agents/browser-request-routing.md`: replace "Fetch interception is disabled when the page has no routes." with
  "No request is intercepted when the page has no routes." and add after the `unroute` sentence: "A request that waits in a `delayMs`
  when its route is removed is sent on unchanged. A `times` route that has used up its count is no longer registered: the request it
  matched is still answered as configured, also after `unroute`."

### 2. URL waits: `armNavigationWait` in `src/main/cdp/cdp-waits.ts`

All changes are inert for `kind === "navigation"`.

- [x] Helper next to the wait (owner of the frame URL of a wait):
  `const frameUrl = (frame) => kind === "url" && typeof frame.urlFragment === "string" ? frame.url + frame.urlFragment : frame.url;`
  Use it in the `Page.frameNavigated` branch and for the frame tree URL.
- [x] New flags: `let documentFromBeforeArm = false;` and `let networkWasIdle = false;`.
  - `Page.frameNavigated`: set both `false` (next to `loaded = false`).
  - `Page.lifecycleEvent`: `if (raw.name === "networkIdle") networkWasIdle = true;` and remove the duplicate `maybeFinish()` call.
  - `Page.navigatedWithinDocument`: `if (!documentFromBeforeArm) { domContentLoaded = true; loaded = true; }` (a replayed document has
    truthful flags).
- [x] `maybeFinish`, networkidle branch, first line: `if (documentFromBeforeArm && !(loaded && networkWasIdle)) return;`
  The existing 500 ms quiet window stays.
- [x] Before `Page.setLifecycleEventsEnabled`, for `kind === "url"` only, read `Page.getFrameTree` and set `mainFrameId` and
  `documentFromBeforeArm = true`, so replayed child-frame events are filtered. The existing tree read after it stays as it is (its
  `currentUrl` through `frameUrl`).
- [x] Replace the early return, with the timer armed first:

```ts
// before
if (kind === "url" && urlMatches(currentUrl)) { committed = true; navigationStarted = true; finish(); return token; }
timer.id = setTimeout(..., timeout);

// after
if (!settled) timer.id = setTimeout(..., timeout);
if (kind === "url" && urlMatches(currentUrl)) {
    committed = true;
    navigationStarted = true;
    maybeFinish();
}
```

`status` stays `null` for a document committed before the wait (`responseStatus` is only set by events seen).

| Case at arm | Before | After |
|---|---|---|
| match, loaded | at once | `load` / `domcontentloaded` at once; `networkidle` after 500 ms |
| match, subresource pending | at once | `domcontentloaded` at once; `load` and `networkidle` wait |
| match, body never ends | at once | times out (all three) |
| match, about:blank | at once | at once (`networkidle` 500 ms) |
| match, data: | at once | same as a loaded page |
| chrome-error matched by a regex | at once | times out (an error page never satisfies a wait, as for a new navigation) |
| match by exact URL with `#hash` | times out | follows `waitUntil` |
| match, then a new document commits before `load` | at once (old) | waits for the new document if it matches, else times out; a failed load of it rejects |
| match, a new navigation not committed while the old one is loaded | at once (old) | the same |
| no match yet, new document | unchanged | unchanged |
| no match yet, pushState / hash on a loading document | resolves at once | waits for `waitUntil` |
| no match yet, pushState on a loaded document | unchanged (`networkidle`: 500 ms quiet) | unchanged |
| `waitForNavigation`, `navigateAndWait`, `back`, `forward`, `reload` | unchanged | unchanged |

`networkidle` on a matching page means what it means for a new one in Playwright: the document has been idle once. A request started
before the wait and still running is not seen if the document was idle before it. Say this in the guide.

- [x] `assets/guides/agents/browser-automation.md`, after "`waitForURL` accepts exact strings or regular expressions.": "A URL that
  already matches waits for `waitUntil` like any other; `status` is then `null`. On a page that was already idle once, `networkidle`
  answers after 500 ms without a new request."

### 3. Snapshot values

Option `values?: boolean`, default `true`. Owner: `src/renderer/automation/snapshot.ts`. Browser pages, boards and `window.screen` all
reach `buildSnapshot` through `AutomationSurface.snapshot` -> `page-events.ts` `snapshot`; none of the facades validates snapshot
options today, so the check lives in `buildSnapshot` alone.

- [x] `snapshot.ts`: `SnapshotOptions.values?: boolean`; in `buildSnapshot`
  `if (options.values !== undefined && typeof options.values !== "boolean") throw new Error("snapshot values must be true or false.");`
  (a string `"false"` must not show values). `const hideValues = options.values === false;`
- [x] New `async function protectValues(cdp, nodes, sessionId, hideValues)`, awaited once per tree immediately before each
  `collectLines` call (in `buildLines` and in the rooted path). It changes the nodes in place:
  - Password fields (only when values are shown): candidates are nodes with role `textbox` / `searchbox` / `combobox`, an `editable`
    property, and a non-empty value that is not only bullets. For each, `DOM.describeNode({ backendNodeId }, sessionId)`; a named
    `isPasswordInput(attributes)` answers for `INPUT` with `type=password`, `autocomplete` containing `current-password` or
    `new-password`, or `name` / `id` matching `/passw|pwd/i`. Set `node.value.value` and the names of its descendants to bullets and
    remember the clear text.
  - With `hideValues`: remember the value of every node that has one, except `progressbar`.
  - Scrub the remembered texts (3 characters or more) out of every `name` except role `option`, as whole words (escaped regex with
    `(?<![\p{L}\p{N}])` / `(?![\p{L}\p{N}])`, flag `u`), replaced by `•••`. Needed because Chromium computes names from embedded
    fields: checkbox `"after <value> days"`, heading, link, button, table cell, `aria-labelledby`.
- [x] `collectLines` gets `hideValues = false` (last parameter). In `visit`, when `hideValues`:
  - A node with an `editable` property (input, textarea, contenteditable, design mode): print its line **before** the `SKIP_ROLES`
    test (a contenteditable is often role `generic`; its ref must stay) and do not visit its children. Call `formatNode` with
    `pointer = false`; omit the name unless the role is `generic` or a field role (a paragraph or link inside an editor is named by
    its text; a `root` ref can point there).
  - A `textbox` / `searchbox` with a value and no `editable` (ARIA textbox): print the line, do not visit the children.
  - `hasNamedSemanticAncestor` is unchanged: values stay on the nodes, so the inner `StaticText` of a custom combobox stays hidden.
- [x] `formatNode(..., hideValues)`: no `: value` suffix (both the `node.value` and the `value` property source).
- [x] `descendantStaticText(node, map, hideValues)` (name of a `[cursor=pointer]` wrapper): when `hideValues`, do not walk into a
  descendant that is `editable` or is a field with a value. Today a clickable wrapper around a textarea is named by its text.
- [x] `page-events.ts`: pass `values: options.values` to `buildSnapshot`.
- [x] `AutomationSurface.snapshot`, `src/renderer/api/types/automation.d.ts` and `window.d.ts`: add `values?: boolean` to the option
  type, with one doc line ("false leaves field values out; passwords are always masked where recognized"). `board-editor.d.ts`
  inherits. `assets/editor-types/` is rewritten by the Vite plugin: include the changed copies.
- [x] `browser-automation-members.ts` `snapshot`: signature `snapshot(options?: { root, interactive, maxNodes, maxChars, values, … })`;
  summary `"Accessibility tree, a ref per line (pass as { ref: \"e12\" }); shows field values."`; help: add `values` to the option
  list and "values: false leaves field values and editable text out. Password fields are masked; a password switched to plain text is
  recognized only by its autocomplete, name or id."
- [x] `browser-editor-facade-definitions.ts` `getValue` summary: `"Value of an input, textarea or select."`
- [x] Guides: `agents/browser.md` (table row: add `values: false`), `scripting/api/window.md` (option list, one sentence as above).
- [x] `doc/architecture/browser-editor.md`: option list at the `snapshot({ root, ... })` paragraph.

No `BOARD_BRIDGE_VERSION` change: `BoardBrowserSession` (`src/board-shim/browser-session-api.ts`) has no snapshot member.
`getValue`, `evaluate`, `getHtml` and screenshots still show values; they are explicit reads.

### 4. Response wait timeout text: `armResponseWait` in `cdp-waits.ts`

- [x] `const waitMs = clampAutomationTimeout("response", timeout);` use it for `setTimeout` and both numbers of the message.

## Tests

New modules only; each starts its own `node:http` server on `127.0.0.1`, port 0, closes it in `finally`, and opens pages with
`openBrowserPage`.

`integration-test/tests/browser/automation/routes/routes.test.mjs`
- "a delayed one-time route answers and the server is not called": `times: 1`, `delayMs: 500`, status 500; page POSTs; expect the
  mock and 0 hits. Also `{ delayMs: 500 }` only: at least 500 ms pass. Fails today (real answer, 1 hit).
- "unroute during a delayed one-time route keeps the mock": `delayMs: 2000`, `times: 1`; start the fetch, poll until the server
  side is quiet and 300 ms passed, `unrouteAll`; expect the mock, 0 hits. Fails today.
- "unroute releases a delayed request unchanged" (guard): persistent route, `delayMs: 30000`, `unrouteAll`; real answer, 1 hit.
- "no request hangs when a times route runs out": 10 rounds of `times: 2`, 4 parallel fetches each raced against a 5 s page timer;
  all settle, 2 mocked and 2 real. Fails today with high probability (about half of the rounds); not certain in one round.

`.../url-waits/url-waits.test.mjs`. The server keeps `/held.png` open until the test releases it, so no timing guess decides.
The page also loads a small same-process iframe.
- For each `waitUntil`: navigate with `navigate()`, wait for the text, call `waitForURL(url, { waitUntil })`. `domcontentloaded`
  resolves while held. `load` and `networkidle` are still unsettled after 1.5 s, resolve after release, `status: null`. `load` and
  `networkidle` fail today.
- Loaded page: all three resolve within 5 s (guard).
- Current URL with `#hash`: resolves (today: timeout).
- pushState on a page with the image held: `load` wait armed first stays unsettled until release (today: resolves at once).

`.../snapshot-values/snapshot-values.test.mjs`
- Fixture: text input, textarea, contenteditable with and without role, select, number, label around a checkbox and an input,
  `cursor:pointer` wrapper with a textarea, password, password with `autocomplete="current-password"`.
- Default: typed values present; no password text. After the fixture switches the `autocomplete` field to `type=text`: still absent
  (fails today).
- `values: false`: none of the distinct value strings appears anywhere; labels, roles and refs of the fields remain; select options
  remain (fails today: option ignored).
- `values: "false"` is refused (fails today).

The timeout text (section 4) needs a 595 s wait: no test; verified by reading.

## Test results

The three modules, run with `--with virtual-desktop,git --desktop 2`.

| Module | Unfixed code | Fixed code |
|---|---|---|
| `routes` (4) | 3 failed (real answer instead of the mock, a hung fetch); 1 guard passed | 4 passed |
| `url-waits` (4) | 3 failed (`load` settled while held, hash timeout, pushState resolved at once); 1 guard passed | 4 passed |
| `snapshot-values` (3) | 3 failed (revealed password shown, values with `values: false`, `"false"` accepted) | 3 passed |

On the first fixed run two `snapshot-values` tests failed on the test's own expectation: a name taken from a `<label>` keeps a
trailing space. The expectation now allows it.

Snapshot of a page with 100 filled text fields (300 lines), median of 20 calls through MCP, two runs each: 81 and 74 ms before,
61 and 53 ms after. No slowdown; the difference is within what a dev app restart changes, not a measured gain.

A failed password lookup masking the field has no test.

## Implementation notes

- With `values: false`, the text of a contenteditable without a value is also scrubbed from names (its descendants' text).
- An ignored editable node takes the normal wrapper path (in design mode `<html>` and `<body>` are ignored), and a `StaticText`
  inside an editable element is dropped.
- The guide paragraphs on waits were reworded to stay under the page limit.

## Concerns

- **Delayed route, every exit from `paused`:** finished, failed command (falls back to `continueRequest`), `unroute` (continues),
  detach / `clearKey` (`clearTransient`), navigation (Chromium drops the request; the timer, at most 30 s, finds nothing to answer).
  Interception no longer depends on any of them.
- **Several paused requests / new route meanwhile:** measured, all answered as configured.
- **Cost of leaving the Fetch domain enabled:** with no patterns no request is paused (measured).
- **Unroute of a persistent delayed route** sends the request to the real server. That is existing, deliberate behavior and is kept;
  it is now written in the guide.
- **Detach (DevTools opened) while a request waits** releases it to the server. Not avoidable.
- **Scrubbing can mask a label** that equals a field value as a whole word. Accepted; values under 3 characters are not scrubbed
  from names.
- **Extra CDP calls** for password detection: one per editable field with a value.

## Acceptance criteria

- [x] A delayed `times` route never reaches the server; no request hangs after routes are removed or used up.
- [x] `waitForURL` on a matching URL follows `waitUntil`; `waitForNavigation` behaves as before.
- [x] No text says that snapshots hide values; `values: false` leaves none; recognized password fields are never in clear text.
- [x] The response timeout error names the clamped time.
- [x] New tests pass; `npm run typecheck` and `npm run lint` pass.

## Files changed

| File | Change |
|---|---|
| `src/main/cdp/cdp-request-routes.ts` | `stopIntercepting` instead of `Fetch.disable` |
| `src/main/cdp/cdp-waits.ts` | URL wait on the current document; timeout text |
| `src/renderer/automation/snapshot.ts` | `values` option, password mask |
| `src/renderer/automation/page-events.ts`, `AutomationSurface.ts` | pass and type the option |
| `src/renderer/api/types/automation.d.ts`, `window.d.ts`, `assets/editor-types/` | type |
| `src/renderer/scripting/ai-vision/browser-automation-members.ts`, `api-wrapper/browser/browser-editor-facade-definitions.ts` | text |
| `assets/guides/agents/browser-request-routing.md`, `browser-automation.md`, `browser.md`, `scripting/api/window.md` | text |
| `doc/architecture/browser-editor.md` | option list |
| `integration-test/tests/browser/automation/{routes,url-waits,snapshot-values}/` | new tests |

**No change needed:** `src/renderer/automation/navigation.ts`, `src/renderer/scripting/api-wrapper/BrowserEditorFacade.ts`,
`src/shared/automation-timeouts.ts`, `src/main/cdp/cdp-network-collector.ts`, `src/board-shim*`, `src/shared/board-bridge-version.ts`,
`integration-test/run.mjs`.
