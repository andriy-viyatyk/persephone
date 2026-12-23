# US-2477: A network log that knows its page

Epic: [EPIC-260](../../epics/EPIC-260.md), Design section "Network log". Finding: BRW-1 in
[05-browser.md](../../reviews/code-review-2026-12-21/05-browser.md). Builds on
[US-2438](../US-2438-private-network-log/README.md).

## Goal

Each network log is an object that knows its key and whether its page is private, read through two named views
(`forHost`, `forAgent`), with the session's request listeners in their own module. Behavior does not change.

## Background

### Today (`src/main/network-logger.ts`)

- One file holds the per-page logs (`pageLogs`, with `isPrivate`, from US-2438), the test-log outcome stream, the
  session listeners and the Windows sign-in header step.
- Three callbacks are injected from `main-services.ts`: `resolveWebContentsId`, `resolveAttribution`, `isPrivateKey`.
  All three look up the same page owner.
- The ring buffer is written twice (`logRequest`, `recordRoutedRequest`).
- It has 4 `strictNullChecks` errors (lines 111, 201, 216, 233: `shift()` and `pending?.get` results). The other
  files this task touches have none. The review counted 12 before US-2438 merged the two maps.

### US-2438 guarantees that must survive

- Agents (`main.networkLog`, `main.script` `networkLogger`) never list, count, read or clear the log of an Incognito
  page, a Tor page or their popups. A private key answers exactly like an unknown key.
- A key whose page cannot be resolved is private. Privacy is decided once, when the log is created.
- The app window reads every log, with headers and bodies. `page.editor.networkRequests()` is unchanged.
- `subscribeNetworkLog` (test-instance log only) sees every request.
- Proxied profiles are not private.

### Owners

| Rule | Owner | Reused |
|------|-------|--------|
| Ring buffer, pending requests, a log's key and privacy | `src/main/PageNetworkLog.ts` (new) | |
| Which log a request goes to, who may read it | `src/main/network-logger.ts` (`networkLogs`) | |
| Key, privacy and attribution of a webContents id | `src/main/browser/page-owner.ts` `logPageOfId` | `registeredPageOwnerOf` |
| The session's `webRequest` listeners and their order | `src/main/session-request-hooks.ts` (new) | `windows-sso.ts` |

### Import direction

```
main-services ──> network-logger ──> PageNetworkLog
      │                 ▲
      ├──> session-request-hooks ──> windows-sso
      └──> browser/page-owner        (import type NetworkLogPage from network-logger)
BrowserPopupRegistry, browser-service ──> network-logger (clearNetworkLog)
cdp/cdp-request-routes ──> network-logger (recordRoutedRequest)
```

`network-logger.ts` imports no registry and not `windows-sso`; the page resolver is injected. `page-owner.ts` takes
only a type from it. No cycle.

### How privacy is decided, and why it cannot flip or be missing

- `PageNetworkLog.isPrivate` is a required `readonly` constructor argument, so a log without it cannot exist, and
  nothing assigns it later.
- A log is created in one function (`logFor`). It takes the resolved page's `isPrivate` only when the resolved page's
  key is the log's key; otherwise `true`.
- `NetworkLogPage.isPrivate` stays a lazy getter: it is read only at log creation, not per request.
- **Same key, second webContents:** `registerWebview` unregisters the previous guest first. With a different
  webContents the dispose clears the log, so the next request creates a new one and decides again. With the same
  webContents (`keepCdpState`) the log is kept, and the session is the same. A second window cannot register a key
  another window holds. Popup keys are random UUIDs.
- A routed request recorded after disposal creates a private log. If the same key registers again before its next
  disposal, the log stays private. This is today's behavior and it is the safe side.

### Entries, clearing and eviction

- The page is resolved again at each step (request sent, completed, failed), never captured. The log step runs after
  the sign-in wait, so a page that was disposed during the wait is not logged.
- A request that completes after its log was cleared finds no log, or a new log whose pending map lacks its id:
  nothing happens. Its test-log outcome was removed by `clearNetworkLog`, so nothing is published.
- At 200 entries the oldest is removed together with the pending mapping of its id; its later completion is ignored.
  Redirect hops share one id, so evicting an old hop also drops the mapping of a newer hop. Kept as it is.

### `onBeforeSendHeaders` order (must stay identical)

1. `captureNetworkStart` (before the OPTIONS skip, so the test log includes preflights).
2. `OPTIONS`: `callback` with the original headers, return.
3. If `wantsWindowsSso`: await `addWindowsSsoHeaders`, then `logRequest` with `redactWindowsSsoHeaders(...)`, then
   `callback` with the unredacted result.
4. Else `logRequest` with a copy, then `callback` with the original headers.

Each path calls `callback` once. A failed sign-in (spawn error, exit code, timeout, bad JSON) resolves to the original
headers inside `windows-sso.ts`, so step 3 still calls back. Do not add `.catch`, `await` or `try` here.

## Implementation plan

- [x] **1. New `src/main/PageNetworkLog.ts`**

```ts
import type { NetworkLogEntry } from "../ipc/browser-ipc";

const MAX_LOG_ENTRIES = 200;

export type NetworkRequestResult = Partial<Pick<NetworkLogEntry, "statusCode" | "statusLine" | "responseHeaders" | "fromCache" | "error">>;

/** The request log of one page: a ring buffer and the entries still waiting for a result. */
export class PageNetworkLog {
    readonly entries: NetworkLogEntry[] = [];
    private readonly pending = new Map<number, NetworkLogEntry>();

    /** `isPrivate` is decided when the log is created; a private log is never shown to agents. */
    constructor(readonly key: string, readonly isPrivate: boolean) {}

    add(entry: NetworkLogEntry, awaitsResult: boolean): void {
        if (this.entries.length >= MAX_LOG_ENTRIES) {
            const removed = this.entries.shift()!; // the buffer is full, so there is a first entry
            this.pending.delete(removed.id);
        }
        if (awaitsResult) this.pending.set(entry.id, entry);
        this.entries.push(entry);
    }

    complete(id: number, result: NetworkRequestResult): void {
        const entry = this.pending.get(id);
        if (!entry) return;
        Object.assign(entry, result);
        this.pending.delete(id);
    }
}
```

- [x] **2. `src/main/network-logger.ts`**
  - Remove: the `electron` `app` / `Session` import, the `windows-sso` import, `MAX_LOG_ENTRIES`, `PageLog`,
    `hookedSessions`, `hookSession`, `NetworkLogAttribution`, the three resolver variables, `pageLogFor`,
    `getAppWindowNetworkLog`, `getAgentNetworkLogSnapshot`, `getAgentNetworkLogMetadata`, `clearAgentNetworkLog`.
  - Keep: `MAX_BODY_SIZE`, `decodeBody`, `NetworkOutcome`, the outcome maps, `requestOutcomeKey`,
    `publishNetworkOutcome`, `subscribeNetworkLog`, `nextRoutedRequestId`, `clearNetworkLog`, `NetworkLogMetadata`.
  - Resolver and logs:

```ts
/** What the logger needs to know about the page behind a webContents. Resolved by `browser/page-owner.ts`. */
export interface NetworkLogPage {
    /** `<editorId>/<internalTabId>` for a tab, `<editorId>/<popupId>` for a popup. */
    readonly key: string;
    readonly editorId: string;
    readonly pageId?: string;
    readonly popupId?: string;
    /** Read only when a log is created. */
    readonly isPrivate: boolean;
}

export interface NetworkLoggerStartDependencies {
    resolvePage: (webContentsId: number) => NetworkLogPage | undefined;
    resolveResponseBodies: /* unchanged */;
}

const logs = new Map<string, PageNetworkLog>();

function logFor(key: string, page: NetworkLogPage | undefined): PageNetworkLog {
    let log = logs.get(key);
    if (!log) {
        // A log whose page nobody knows is private.
        log = new PageNetworkLog(key, page?.key === key ? page.isPrivate : true);
        logs.set(key, log);
    }
    return log;
}

function pageOf(webContentsId: number | undefined): NetworkLogPage | undefined {
    return webContentsId != null ? resolvePage(webContentsId) : undefined;
}
```

  - `PendingNetworkOutcome` stores copied values, as today:
    `{ registrationKey: page.key, attribution: { pageId, editorId, popupId }, startedAt, startTick }`. Do not store the
    `NetworkLogPage` object.
  - Writers for the hooks, all exported:
    - `captureNetworkStart(details)`: as today, with one `resolvePage` call.
    - `logRequest(details, requestHeaders)`: `const page = pageOf(details.webContentsId); if (!page) return;` then
      `logFor(page.key, page).add(entry, true)`. The entry literal is unchanged.
    - `recordCompleted(details)`: `publishNetworkOutcome(details, { statusCode })`, then
      `logs.get(page.key)?.complete(details.id, { statusCode, statusLine, responseHeaders, fromCache })`.
    - `recordFailed(details)`: `publishNetworkOutcome(details, { error })`, then `complete(details.id, { error })`.
  - `recordRoutedRequest(key, webContentsId, request)`:
    `logFor(key, resolvePage(webContentsId)).add({ ...same literal }, false)`.
  - `clearNetworkLog`: `logs.delete(key)` plus the existing outcome loop. Comment: "Clear one page's log, when its
    guest or popup is removed."
  - The two views replace the four reader functions. Bodies are today's, over `logs`:

```ts
function agentVisibleLog(key: string): PageNetworkLog | undefined {
    const log = logs.get(key);
    return log && !log.isPrivate ? log : undefined;
}

/** The two readers. A new reader of the logs picks one of them. */
export const networkLogs = {
    /** The app window: every log, with headers and (on request) bodies. */
    async forHost(key: string, options: NetworkLogOptions = {}) { /* getAppWindowNetworkLog body */ },
    /** Agents. A private log behaves exactly like an unknown key. Metadata only; no headers or bodies. */
    forAgent: {
        getSnapshot: (): { keys: Array<{ key: string; count: number }> } => { /* as today, skipping private logs */ },
        get: (key: string, limit = 20): NetworkLogMetadata[] => { /* getAgentNetworkLogMetadata body */ },
        clear: (key: string): void => { if (agentVisibleLog(key)) clearNetworkLog(key); },
    },
};
```

  - `initNetworkLogger` only assigns `resolvePage` and `resolveResponseBodies`.
  - File header: replace the second paragraph with "The session listeners that feed this log are in
    session-request-hooks.ts. Agents read only `networkLogs.forAgent`, which skips private pages."

- [x] **3. New `src/main/session-request-hooks.ts`**: header comment "A session can have one listener per
  `webRequest` event. This module owns `onBeforeSendHeaders`, `onCompleted` and `onErrorOccurred`, and calls the
  Windows sign-in step and the network log." Move `hookedSessions`, `hookSession` (same filter, same
  `onBeforeSendHeaders` body and comments) and:

```ts
    ses.webRequest.onCompleted(filter, (details) => recordCompleted(details));
    ses.webRequest.onErrorOccurred(filter, (details) => recordFailed(details));

export function initSessionRequestHooks(): void {
    app.on("session-created", (ses: Session) => hookSession(ses));
}
```

- [x] **4. `src/main/browser/page-owner.ts`**: delete `pageOwnerOfId`, `isPrivateRegistrationKey` and
  `logAttributionOf` (their only user is `main-services.ts`); add `import type { NetworkLogPage }` and:

```ts
/** The registered page behind a webContents id, as the network log needs it. */
export function logPageOfId(webContentsId: number): NetworkLogPage | undefined {
    const contents = electronWebContents.fromId(webContentsId);
    const owner = contents ? registeredPageOwnerOf(contents) : undefined;
    if (!owner) return undefined;
    return {
        key: owner.registrationKey,
        editorId: owner.editorId,
        pageId: owner.pageId,
        popupId: owner.kind === "popup" ? owner.popupId : undefined,
        get isPrivate() { return owner.isPrivate; },
    };
}
```

  In `publishNetworkOutcome` the `popupId === undefined` test already keeps the key out of tab outcomes.

- [x] **5. `src/main/main-services.ts`**

```ts
// before
    networkLogger: {
        resolveWebContentsId: (id: number) => pageOwnerOfId(id)?.registrationKey,
        resolveAttribution: (id: number) => logAttributionOf(pageOwnerOfId(id)),
        resolveResponseBodies: resolveNetworkResponseBodies,
        isPrivateKey: isPrivateRegistrationKey,
    },
// after
    networkLogger: {
        resolvePage: logPageOfId,
        resolveResponseBodies: resolveNetworkResponseBodies,
    },
```

  In `startBrowserComposition`, call `initSessionRequestHooks()` directly after `initNetworkLogger(...)`. This keeps
  the `session-created` listener order (user-agent cleaning first).

- [x] **6. `src/main/cdp/cdp-request-routes.ts`**: `TargetState` gets `webContentsId: number`, set in
  `activateTarget` (`state = { wc, webContentsId: wc.id, cdp, ... }`; the contents is alive there, and may be destroyed
  when a request is recorded). Both calls become `recordRoutedRequest(key, state.webContentsId, { ... })`.

- [x] **7. Readers**
  - `src/ipc/main/network-logger-handlers.ts`: `networkLogs.forHost(key, options)`.
  - `src/main/mcp/ai-vision/main-services.ts`: `MainNetworkLogNode` uses `networkLogs.forAgent.getSnapshot()`,
    `.get(key, limit)`, `.clear(key)`; `clear` still returns `{ ok: true }`. No member text changes.
  - `src/main/mcp/ai-vision/main-script.ts`: `const networkLogger = { ...networkLogs.forAgent };` (same three members,
    a new object per script, as today).

- [x] **8. Comments.** `src/main/windows-sso.ts` header: the proof is added by the request hook in
  `session-request-hooks.ts`, the only `onBeforeSendHeaders` listener a session can have. The review's "headers and
  bodies never leave this module" comment is already gone (US-2438); do not reintroduce a claim of that kind, since
  `forHost` returns both.

- [x] **9. `scripts/typecheck-strict.mjs`** (guardrail 7): add `"src/main/network-logger.ts"`,
  `"src/main/PageNetworkLog.ts"` and `"src/main/session-request-hooks.ts"` to `strictFiles`. The 4 errors disappear
  with the class (`shift()!` with its reason; `complete()` checks `get()`). No runtime condition changes.
  `src/main` as a folder is not clean and stays off the list.

- [x] **10. Docs**
  - `doc/architecture/browser-editor.md`: files table (add `PageNetworkLog.ts` and `session-request-hooks.ts` rows;
    update the `network-logger.ts` row); the log privacy paragraph (`logPageOfId` instead of
    `isPrivateRegistrationKey`, the two views); "Related helpers" under Page owner (`logPageOfId`); the Windows SSO
    section (the listener is in `session-request-hooks.ts`, and the headers are redacted before the log stores them).
  - `doc/architecture/key-files.md`: the page owner, browser request log, Windows SSO and request routing rows.

- [x] **11. Test and checks** (below).

## What US-2478 must adapt

Not a dependency of this task. US-2478 registers a guest when it attaches, before the first request:

- `logPageOfId` needs no change. It reads the registry on every call, so the first document request is then logged and
  decides the log's privacy.
- Dropping `keepCdpState` makes `BrowserGuest.dispose` call `clearNetworkLog` every time. One guest per webContents
  keeps "a log lives as long as its contents"; the "same webContents" case above goes away.
- A later `dom-ready` message must update `BrowserGuest.pageId` in place (it is read on every call).
- The US-2438 UI test captures the private key from the `browser:register` message
  (`tabId`, `internalTabId`); it must change if that message changes.

## Test

Behavior does not change. Existing coverage:

- `browser/profiles/profiles.test.mjs`, "main.networkLog never shows an Incognito page or its popup": private keys not
  listed, private answers like unknown, ordinary page listed, the private page's own reader unaffected.
- `browser/automation/observe`, `browser/page-tools`, `browser/popups`: completion status, bodies and popup requests.

No test reads a routed entry, and step 6 changes how one is recorded. Add one assertion to
`integration-test/tests/browser/navigation/address-input.test.mjs`, "host and port forms open as addresses and searches
stay searches", after the loops:

```js
const requests = await page.editor.networkRequests();
ctx.expect(requests.some((request) => request.statusLine === "HTTP/1.1 200 (routed)")).toBe(true);
```

Run only the changed one: `npm run test:ui -- --area browser/navigation --test "host and port forms"`. Then
`npm run typecheck` and `npm run lint`.

## Concerns (resolved)

- **Redirect hops and eviction:** the shared-id quirk above is kept; fixing it would change behavior.
- **A sticky private log after a late routed request** is kept (fail closed).
- **No one-way latch** that would turn an existing log private on a later request: the lifecycle already prevents a key
  from changing sessions, and a latch would read `isPrivate` on every request.
- **No new folder and no IPC ownership check** (BRW-9 is left out of the epic).

## Acceptance criteria

- The US-2438 guarantees above hold; agent-visible keys, shapes and texts and the `NetworkLogEntry` shape are unchanged.
- One injected page resolver; the ring buffer is written in one place; the listeners are in
  `session-request-hooks.ts` with the order above.
- The three files are in `strictFiles`; typecheck and lint pass; the changed UI test passes.

## Files changed

| File | Change |
|------|--------|
| `src/main/PageNetworkLog.ts` | new: `PageNetworkLog`, `NetworkRequestResult` |
| `src/main/session-request-hooks.ts` | new: `initSessionRequestHooks`, the three listeners |
| `src/main/network-logger.ts` | `networkLogs` (`forHost`, `forAgent`), `NetworkLogPage`, one resolver, writers |
| `src/main/browser/page-owner.ts` | `logPageOfId` replaces three functions |
| `src/main/main-services.ts` | one resolver; start the hooks |
| `src/main/cdp/cdp-request-routes.ts` | pass the webContents id of a routed request |
| `src/ipc/main/network-logger-handlers.ts` | `networkLogs.forHost` |
| `src/main/mcp/ai-vision/main-services.ts`, `main-script.ts` | `networkLogs.forAgent` |
| `src/main/windows-sso.ts` | header comment |
| `scripts/typecheck-strict.mjs` | three strict files |
| `doc/architecture/browser-editor.md`, `key-files.md` | owners and names |
| `integration-test/tests/browser/navigation/address-input.test.mjs` | one assertion |

## Files that need no change

`src/main/browser/BrowserPopupRegistry.ts`, `BrowserGuest.ts`, `BrowserGuestRegistry.ts`, `private-session.ts`,
`src/main/browser-service.ts` (they keep importing `clearNetworkLog`), `src/main/test-mode/TestModeLog.ts`,
`src/main/cdp-network-response-bodies.ts`, `src/main/cdp-service.ts`, `src/ipc/browser-ipc.ts`,
`src/renderer/`, `assets/guides/`, `eslint.config.mjs`.
