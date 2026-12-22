# US-2438: Keep private pages out of the agent-readable network log

Epic: [EPIC-252](../../epics/EPIC-252.md). Source: BRW-B1 (and only the part of BRW-1 that B1 needs) in
[05-browser.md](../../reviews/code-review-2026-12-21/05-browser.md).

## Goal

An agent cannot list, count, read or clear the network log of an Incognito or Tor page or of a popup opened from one.
The app window keeps full access.

## Background

### The bug (confirmed by code trace, not run)

- `src/main/network-logger.ts` `logRequest()` and `recordRoutedRequest()` store entries under the registration key for
  every registered tab and popup. Nothing records whether the page is private.
- `getNetworkLogSnapshot()` returns every key with its count; `getNetworkLogMetadata(key)` returns `url` and
  `referrer`; `clearNetworkLog(key)` deletes any log.
- `MainNetworkLogNode` (`src/main/mcp/ai-vision/main-services.ts`) and the `networkLogger` object in `createScope()`
  (`src/main/mcp/ai-vision/main-script.ts`) call those functions unfiltered.

### Owners

| Rule | Owner | Reused helper |
|------|-------|---------------|
| What is a private page session | `src/main/browser/private-session.ts` | `isPrivatePageSession` (unchanged) |
| Whether a registration key is private | `src/main/browser/page-owner.ts` (new `isPrivateRegistrationKey`) | `webContentsForRegistrationKey`, `registeredPageOwnerOf(...).isPrivate` |
| Who may read a log | `src/main/network-logger.ts` (app-window reader and agent readers) | the stored `isPrivate` fact |

Proxied profiles are persistent and not private; their logs stay listed.

### Keys and lifetime (why deciding at log creation is enough)

- A tab key is `<editorId>/<internalTabId>`; a popup has its own key `<editorId>/<popupId>` (random UUID) and shares the
  opener's session, so it resolves to private.
- `BrowserGuest.dispose()` calls `clearNetworkLog(key)` unless the same webContents is being re-registered
  (`registerWebview` in `browser-service.ts` passes `keepCdpState` only then). `BrowserPopupRegistry.remove()` also
  clears. A key therefore never carries a log over to a different session.
- A popup that is not registered yet (pending owner) has no registration key, so nothing is logged for it.
- `recordRoutedRequest` can run just after the guest was disposed. No registry answers for the key then, so the log it
  creates is private (fail closed).

### Other paths checked

| Path | Result |
|------|--------|
| `automation/page-state.ts` `networkRequests()` | Safe. `AutomationSurface.run` calls the `access` hook first; `BrowserEditorFacade` passes `agentGate.requireAgentCallerAccess(agentCaller)`. Popup tab ids go through the same hook. An agent keeps its own private pages' requests here. |
| `test-host/failure-bundle.ts` | Safe. Uses the gated `networkRequests()`. |
| `cdp-network-response-bodies.ts` | Safe. Reached only from the app-window reader (`resolveResponseBodies`). |
| `editors/browser/BrowserGuestChannel.ts` `networkLog()` (Show Resources) | App-window reader, a user action. The link page it creates from a private page is BRW-B2 (US-2443). |
| `subscribeNetworkLog` → `test-mode/TestModeLog.ts` | Writes URLs, private ones included, to `network.log`, only in an instance started with `--test-instance` and `--test-log-dir` (an isolated test profile). Not the user's browsing: left as is, with a comment on `subscribeNetworkLog`. |
| `main.downloads.getDownloads()` | Safe. `DownloadService.getDownloads()` without a viewer excludes private downloads; `recentDownloads.json` uses the same call. |
| `main.runtime.processes` | Safe. Shows `[private page]`. |
| `main.tor` | Safe for URLs. `status` returns partition ids and ports only. |
| `main.mcp`, `main.boards`, `main.watchers`, `main.session`, `main.unseenMode` | Carry no page URLs. |
| `console.*` in `src/main/browser/`, `browser-service.ts`, `download-service.ts`, `editors/browser/` | No page URL found. |
| `pages.all` / page summaries (`PageWrapper.aiSummary`) | `url` is withheld for a private page. Different data: the page **title** is still listed. Not part of this task. |
| `main.script` (`electron`, `downloadService`), and agent renderer scripts with `require("electron")` | Unsandboxed code. It can read `webContents` URLs, call `downloadService.getDownloads(viewer)` or invoke the app-window IPC directly. No logger-level filter can stop that; `main.script` is settings-gated. Only `networkLogger` is filtered here. Not part of this task. |

## Implementation plan

- [x] **`src/main/browser/page-owner.ts`** — add below `webContentsForRegistrationKey`:

```ts
/** Privacy of the page registered under `key`. A key no registry can answer for counts as private (fail closed). */
export function isPrivateRegistrationKey(key: string): boolean {
    const contents = webContentsForRegistrationKey(key);
    return (contents ? registeredPageOwnerOf(contents)?.isPrivate : undefined) ?? true;
}
```

- [x] **`src/main/main-services.ts`** — import `isPrivateRegistrationKey` and add to
  `browserCompositionDependencies.networkLogger`: `isPrivateKey: isPrivateRegistrationKey,`.

- [x] **`src/main/network-logger.ts`**
  - Add `isPrivateKey: (registrationKey: string) => boolean;` to `NetworkLoggerStartDependencies`; hold it in a module
    variable that defaults to `() => true`, assigned in `initNetworkLogger`.
  - Replace the two maps `pageLogs` / `pagePending` with one, and create logs in one place:

```ts
interface PageLog {
    entries: NetworkLogEntry[];
    pending: Map<number, NetworkLogEntry>;
    /** Decided when the log is created; a private log is never shown to agents. */
    readonly isPrivate: boolean;
}

const pageLogs = new Map<string, PageLog>();

function pageLogFor(key: string): PageLog {
    let log = pageLogs.get(key);
    if (!log) {
        log = { entries: [], pending: new Map(), isPrivate: isPrivateKey(key) };
        pageLogs.set(key, log);
    }
    return log;
}
```

  - `logRequest`, `recordRoutedRequest`: use `pageLogFor(key)` and `log.entries` / `log.pending`. `onCompleted`,
    `onErrorOccurred`: `pageLogs.get(key)?.pending`. `clearNetworkLog`: delete from `pageLogs` only (keep the
    `pendingNetworkOutcomes` loop). Privacy is evaluated once per log, not per request.
  - App-window reader: rename `getNetworkLog` → `getAppWindowNetworkLog`; entries come from
    `pageLogs.get(key)?.entries ?? []`; otherwise unchanged (all logs, headers and bodies).
  - Agent readers, replacing `getNetworkLogSnapshot` and `getNetworkLogMetadata`:

```ts
// Agent readers (`main.networkLog`, `main.script`). A private log behaves exactly like an unknown key.

function agentVisibleLog(key: string): PageLog | undefined {
    const log = pageLogs.get(key);
    return log && !log.isPrivate ? log : undefined;
}

export function getAgentNetworkLogSnapshot(): { keys: Array<{ key: string; count: number }> } {
    return { keys: [...pageLogs].filter(([, log]) => !log.isPrivate).map(([key, log]) => ({ key, count: log.entries.length })) };
}

/** Bounded request metadata only; no headers or bodies. */
export function getAgentNetworkLogMetadata(key: string, limit = 20): NetworkLogMetadata[] {
    const entries = agentVisibleLog(key)?.entries ?? [];
    // bounding and field projection as today
}

export function clearAgentNetworkLog(key: string): void {
    if (agentVisibleLog(key)) clearNetworkLog(key);
}
```

  - `clearNetworkLog` stays the lifecycle function for guest and popup disposal (`BrowserGuest`,
    `BrowserPopupRegistry`).
  - On `subscribeNetworkLog` add: `/** Every request, private pages included: for the test-instance log only. */`.
  - In the file header state that agents use only the `Agent` readers.

- [x] **`src/ipc/main/network-logger-handlers.ts`** — call `getAppWindowNetworkLog`.

- [x] **`src/main/mcp/ai-vision/main-services.ts`**
  - Import `getAgentNetworkLogSnapshot`, `getAgentNetworkLogMetadata`, `clearAgentNetworkLog`; use them in
    `MainNetworkLogNode` (`clear` keeps returning `{ ok: true }` for every key).
  - `MAIN_MEMBERS` `networkLog`: `"Browser network metadata by key; no Incognito or Tor pages."`
  - `NETWORK_MEMBERS`:
    - `keys`: `"Log keys with entry counts; Incognito and Tor pages are not listed."`
    - `get`: `"Recent request metadata, no headers or bodies; URLs may carry query data. Private key: [], like unknown."`
    - `clear`: `"Clear one page's log; does nothing for a private or unknown key."` (caution unchanged)
  - `aiVision.summary`: `"Browser network metadata by registration key; Incognito and Tor pages are not listed."`
  - `SCRIPT_HELP`: after the scope list add `networkLogger never lists, reads or clears Incognito or Tor pages.`

- [x] **`src/main/mcp/ai-vision/main-script.ts`** — `networkLogger = { getSnapshot: getAgentNetworkLogSnapshot,
  get: getAgentNetworkLogMetadata, clear: clearAgentNetworkLog }`; import those three instead of the old names.

- [x] **Docs**
  - `assets/guides/agents/index.md` (the `main` bullet): after the list of branches add
    "`main.networkLog` does not list Incognito or Tor pages."
  - `assets/guides/agents/scripting/index.md` (Main-process scripts): after the scope names add
    "`networkLogger` does not list, read or clear Incognito or Tor pages."
  - `assets/guides/editors/browser/network-and-agent.md` (agent section, after the WebMCP paragraph): "`main.networkLog`
    never lists Incognito or Tor pages, including ones an agent opened; an agent reads the requests of its own private
    page with `page.editor.networkRequests()`."
  - `doc/architecture/browser-editor.md` (the `network-logger.ts` row of the files table): add that each log records
    whether its page is private and that agent readers skip those logs.

- [x] **UI test** (below), then `npm run typecheck`, `npm run lint`, `npm run guides:check`.

## UI test

Add to `integration-test/tests/browser/profiles/profiles.test.mjs`:
`"main.networkLog never shows an Incognito page or its popup"`.

1. Start a loopback `node:http` server on an ephemeral port (pattern: `tests/browser/popups/popups.test.mjs`). `/page`
   serves a button that calls `window.open('/popup?m=us2438-private-popup', '_blank', 'width=400,height=300')`; the
   popup page runs `fetch('/echo?m=us2438-private-popup')` shortly after load and then sets its title.
2. Capture the private key in main (the key is not visible to agents). Use the `main.scripting.enabled` enable and
   restore pattern from `tests/helpers/shell-helpers.mjs`, then `ctx.app.main.script.execute` to add
   `electron.ipcMain.on("browser:register", listener)` that pushes `request.tabId + "/" + request.internalTabId` into
   `globalThis.__us2438`.
3. Open an Incognito page with `openBrowserPage(ctx, `${url}/page?m=us2438-private`, { incognito: true })`, read the
   captured keys, click the button and wait for the popup. Then open an ordinary page at
   `/page?m=us2438-ordinary`.
4. Assert, with `ctx.app.main.networkLog`:
   - some key's `get(key, 200)` contains `us2438-ordinary` (positive control);
   - no key in `keys` equals the private key, and no `get(key, 200)` result contains `us2438-private`;
   - `get(privateKey)` deep-equals `get("no-such/key")`, and `clear(privateKey)` deep-equals `clear("no-such/key")`;
   - after that `clear`, `privatePage.editor.networkRequests()` still contains `us2438-private` (the app-window reader
     and the gated page reader are unaffected, and the private log was not cleared).
5. `finally`: remove the listener and the global, restore the setting, close both pages (closing the Incognito page
   closes its popup), close the server.

Without the fix the private key is in `keys`, its `get` returns the private URLs, and `clear` empties the log. Tor pages
go through the same predicate and need a live Tor daemon, so they have no separate test.

Run: `npm run test:ui -- --area browser/profiles --test "main.networkLog never shows"`.

## Concerns (resolved)

- **Agent-opened private pages are hidden too.** Main has no `openedByAgent` fact, and the conservative rule is "never
  through `main`". The agent keeps `page.editor.networkRequests()` for its own pages.
- **A routed request recorded after disposal creates a private log.** If the same key registers again before its next
  disposal, that log stays hidden from agents. The window is the gap after one awaited CDP reply; hiding is the safe
  side.
- **No class split, no session-hook move, no IPC ownership check** (roadmap item 2.2, BRW-9).

## Acceptance criteria

- `main.networkLog.keys`, `.get`, `.clear` and `main.script` `networkLogger` never expose or clear the log of an
  Incognito page, a Tor page or their popups; a private key and an unknown key give identical answers.
- A key whose page cannot be resolved is treated as private.
- Ordinary and proxied-profile pages are listed as before.
- Show Resources and `page.editor.networkRequests()` work as before on private pages the caller may access.
- The new UI test passes; typecheck, lint and `guides:check` pass.

## User-visible changes

Agents no longer see Incognito or Tor pages in `main.networkLog`. No UI change, no English message keys, no
`whats-new.md` entry in this task.

## Files changed

| File | Change |
|------|--------|
| `src/main/browser/page-owner.ts` | `isPrivateRegistrationKey` |
| `src/main/main-services.ts` | pass it to the network logger |
| `src/main/network-logger.ts` | one record per log with `isPrivate`; app-window and agent readers |
| `src/ipc/main/network-logger-handlers.ts` | renamed app-window reader |
| `src/main/mcp/ai-vision/main-services.ts` | agent readers, member text |
| `src/main/mcp/ai-vision/main-script.ts` | agent readers |
| `assets/guides/agents/index.md`, `assets/guides/agents/scripting/index.md`, `assets/guides/editors/browser/network-and-agent.md` | say private pages are not listed |
| `doc/architecture/browser-editor.md` | files table row |
| `integration-test/tests/browser/profiles/profiles.test.mjs` | new test |

## Files that need no change

`src/main/browser/private-session.ts`, `BrowserGuest.ts`, `BrowserPopupRegistry.ts`, `browser-service.ts`,
`src/main/cdp/cdp-request-routes.ts`, `src/main/cdp-network-response-bodies.ts`,
`src/main/test-mode/TestModeLog.ts`, `src/main/download-service.ts`, `src/renderer/automation/`,
`src/renderer/editors/browser/`, `src/renderer/api/types/`, `scripts/typecheck-strict.mjs`.
