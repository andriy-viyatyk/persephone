# US-2377: Routed session, origin label and small main duplicates

**Epic:** [EPIC-244](../../epics/EPIC-244.md) (task 2 of 3; runs after US-2376, before US-2378)
**Findings:** BRW-7, BRW-11 ([area report 04](../../reviews/refactoring-2026-12/04-browser.md))
**Status:** Planned

## Goal

Give "does this session leave through Tor or a proxy" one name (`browserNetworkService.isRoutedSession`), give "which
origin does a host-drawn surface name" one implementation (`src/shared/origin-label.ts`), and remove the small
duplicates BRW-11 lists (filename sanitizer, hand-rolled lifetime listeners, the `${editorId}/${id}` key). Along the way
the Mark-of-the-Web (MOTW) source rule becomes one named rule and stops recording URLs for private and routed sessions.

## Background

**Ownership (guardrail 4).**

| Rule | Owner after this task | Existing helper reused |
|------|-----------------------|------------------------|
| Session is routed (Tor armed/live/retired, or proxied) | `browserNetworkService.isRoutedSession(ses)` in `src/main/browser-network-service.ts` | `torService.isTorSession`, `browserNetworkService.isProxiedSession` |
| Session is a private page session | `isPrivatePageSession` (`src/main/browser/private-session.ts`), unchanged | - |
| Download records its source URLs in MOTW | `recordsDownloadSource(ses)` in `src/main/download-service.ts` | `isPrivatePageSession`, `isRoutedSession` |
| Origin named by dialog titles, popup titles, host notices | `originLabel(url, frameOrigin?)` in `src/shared/origin-label.ts` | - |
| Safe download filename | `safeDownloadFilename(value)` in `src/shared/safe-download-filename.ts` | - |
| Guest / popup key `<editorId>/<id>` | `browserGuestKey` / `parseBrowserGuestKey` in `src/ipc/browser-ipc.ts` | - |

**Current state of the "routed" rule (verified).**

- `torService.isTorSession(ses)` (`tor-service.ts`) is true for every partition in `proxiedPartitions`: armed (proxy set,
  not yet bootstrapped), live, or retired after the page closed (`stopForPartition` keeps it; `shutdown` clears it).
- `torService.findActivePartitionForSession(ses)` is true only for `activePartitions`: bootstrapped, live. Retired and
  armed-only partitions are not in it.
- `browserNetworkService.isProxiedSession(ses)` covers proxied profile sessions.
- Sites composing "Tor or proxy": `download-service.ts` `handleWillDownload` (claim branch: `torPartition`, `routed`,
  `sessionHandle`) and `handleOrdinaryDownload` (`recordSource`), `client-certificate-policy.ts`
  `allowsDefaultSelection` (`isPrivatePageSession(ses) || isProxiedSession(ses)`; `isPrivatePageSession` already contains
  `isTorSession`), and `browserNetworkService.handleWebContentsCreated`. A grep of `src` for `isTorSession`,
  `isProxiedSession`, `findActivePartitionForSession` and `isActiveTorPartition` finds no other composition.
  `browserNetworkService.sessionSource(partition, url)` and `session-src-protocol.ts` (`isActiveTorPartition`) test a
  live Tor *partition*, on purpose (`tor-src` / one-URL handles are inert unless Tor is live); they stay.

**What changes in the claim path (BRW-7 detail).** `registerSessionSource(session, url, torPartition?, routed)` stores
`torPartition` and `routed`. In `serveSessionSrc`:

- `entry.torPartition` set: the fetch is refused unless that partition is still live (`isActiveTorPartition`).
- `entry.boardPolicy && !entry.routed`: `pinnedSessionFetch`, a Node `http`/`https` request that **ignores the session's
  proxy** (pinned DNS, direct socket).
- otherwise `entry.session.fetch`, which uses the session's proxy.

Today for an armed-but-not-bootstrapped or retired Tor partition `findActivePartitionForSession` is `undefined`, and
`isProxiedSession` is false (Tor does not use `proxied`), so `routed` is `false`. The in-memory session still gets a
handle (`!isPersistent()`), registered with `torPartition = undefined, routed = false`. When a board then binds that
handle (`bindSessionSourceToBoard`, which keeps `routed`), `serveSessionSrc` takes the `pinnedSessionFetch` branch: a
direct fetch around the Tor SOCKS proxy. That is the leak this task closes.

After the change `routed` is `isRoutedSession(ses)`, so it is `true` for those sessions. `torPartition` stays the live
partition or `undefined`. Results:

| Session | `torPartition` | `routed` | Fetch |
|---------|----------------|----------|-------|
| Live Tor | partition | true | unchanged: live check, then `entry.session.fetch` through Tor |
| Armed, not bootstrapped | undefined | **true (was false)** | `entry.session.fetch`; the armed SOCKS proxy fails the request (`ERR_SOCKS_CONNECTION_FAILED`), never direct |
| Retired | undefined | **true (was false)** | `entry.session.fetch`; the retired partition keeps the Tor SOCKS proxy for the rest of the run, so it goes through Tor or fails, never direct |
| Proxied profile | undefined | true | unchanged |
| Incognito, unrouted | undefined | false | unchanged (`pinnedSessionFetch` under a board policy; the board network guard applies) |

No code in `session-src-protocol.ts` changes; the fix is the value passed to it. Do not add a "no result" branch that
drops the handle: the handle is already created and the routed flag is what keeps it off the direct path.

**Current MOTW behaviour (verified).** `handleOrdinaryDownload` computes `recordSource = !torService.findActivePartitionForSession(session)`.
`trackDownload` sets `record.hostUrl = ""` when `recordSource` is false. `writeMarkOfTheWeb` then always writes a
`HostUrl=` line (`motwUrl("") ?? "about:internet"`) and omits `ReferrerUrl` only because `referrerUrl` is `""`. So a live
Tor download gets `ZoneId=3` + `HostUrl=about:internet`; Incognito and proxied downloads record the real URLs; a retired
or armed Tor session records the real URLs (the bug). `isPrivatePageSession` is not consulted.

**Decision (epic owner):** MOTW source URLs (`ReferrerUrl`, `HostUrl`) are omitted for any private session
(`isPrivatePageSession`) and any routed session. `ZoneId=3` is always written. A normal, direct download keeps both lines
(`HostUrl=about:internet` for a non-http source such as `data:` stays as documented in `writeMarkOfTheWeb`).

**Origin label sites (verified).**

| Site | Today | After |
|------|-------|-------|
| `src/renderer/editors/browser/url-display.ts` `originLabel(url)` (callers: `BrowserPageLinkOpener.ts:69`, `BrowserWebviewItemView.ts:81`, `:126`) | unparseable URL: `""`; http(s): `scheme://host`; else the scheme (`about:`) | identical (no frame origin is passed) |
| `src/main/browser/page-dialog-guard.ts` `frameOrigin(frame)` (box title and the silencing key) | frame origin if set and not `"null"`; else the scheme of `frame.url` (`https:`); `""` on error | frame origin if set and not `"null"`; else `scheme://host` for http(s); else the scheme; `""` on error. **Intended change:** an opaque-origin frame (sandboxed iframe, `"null"`) with an http(s) URL now names its host instead of just `https:` |
| `src/main/browser/popup-policy.ts` `showPopupOrigin` title | frame origin if set and not `"null"`; else the page URL without query/hash; `"about:blank"` if empty | frame origin if set and not `"null"`; else `scheme://host` for http(s); else the scheme. **Intended change:** the fallback is the scheme, not the URL without its query; a popup whose URL is empty (not yet navigated) names `about:` |

The eslint import zones (`eslint.config.mjs`) were checked: `sharedBoundary` limits what `src/shared` imports (shared,
ipc, node_modules only), and no zone forbids `src/main` or `src/renderer` from importing `src/shared`. The new shared
files have no imports.

**Filename sanitizers (verified, not identical).** `download-capture.ts` `safeFilename` keeps only the last path
segment (splits on `/` and `\`), replaces control characters and `<>:"|?*` with `_`, trims trailing dots/spaces, falls
back to `download`, prefixes `_` for reserved device names, caps at 180 chars. `test-host/captured-downloads.ts`
`sanitizeFilename` removes `/` and `\` instead of taking the last segment, *drops* illegal characters instead of
replacing them, and also `.trim()`s leading whitespace. The rest (fallback, reserved names, 180 cap) matches. The
test-host copy only names a copy inside the run output directory (`suggestedFilename` is already stored separately). The
main copy is the safer one (an `a/..\b` style name keeps only `b`), so it becomes the shared one; the test-host output
names change slightly for names with illegal characters (`a<b` becomes `a_b`, not `ab`). The test-host bundle already
imports `../shared/*.js` (e.g. `errMessage`) and is bundled by `nodeEsmEntryConfig` with `bundleDependencies: true`, so a
`src/shared` import is fine.

**Key format (verified).** `browser-service.ts` `registerWebview` builds `${tabId}/${internalTabId}`;
`BrowserPopupRegistry.popupKey` builds `${rootKey.split("/")[0]}/${entry.id}`; `BrowserGuestRegistry.pageSession` parses
with `key.indexOf("/")` (editor id = text before the first `/`, rejected when the separator is missing or first);
`BrowserGuestChannel.key(tabId)` builds `${editorId()}/${tabId}`. `src/ipc/browser-ipc.ts` has no imports (pure types and
constants), is already imported by main (`browser-service.ts`, `BrowserPopupRegistry.ts`) and the renderer
(`BrowserGuestChannel.ts`), so the helpers can live there. `BrowserGuest.ts:103` only logs `${tabId}/${internalTabId}`
for a debug line; it is not a key and stays.

## Implementation plan

Order: Part 1, Part 2, Part 3. Write snippets by symbol; US-2376 has already reshaped `handleWillDownload` (owner
lookup) and may have shrunk `browser-service-composition.ts`, so re-locate the lines below by symbol.

### Part 1: routed session (BRW-7)

- [x] `src/main/browser-network-service.ts`: add next to `isProxiedSession`, and use it in `handleWebContentsCreated`.

```ts
// before
isProxiedSession(ses: Session): boolean { ... }
handleWebContentsCreated = (contents: WebContents): void => {
    if (this.isProxiedSession(contents.session) || torService.isTorSession(contents.session)) {

// after
isProxiedSession(ses: Session): boolean { ... }

/** True when `ses` leaves through Tor (armed, live or retired) or through a profile proxy. The one "routed" rule. */
isRoutedSession(ses: Session): boolean {
    return torService.isTorSession(ses) || this.isProxiedSession(ses);
}
handleWebContentsCreated = (contents: WebContents): void => {
    if (this.isRoutedSession(contents.session)) {
```

- [x] `src/main/client-certificate-policy.ts` `allowsDefaultSelection`:
  `return !isPrivatePageSession(ses) && !browserNetworkService.isRoutedSession(ses);` (behaviour unchanged; Tor was
  already covered by `isPrivatePageSession`, the call now states the rule).
- [x] `src/main/download-service.ts`, claim branch of `handleWillDownload` (keep whatever owner variables US-2376 left):

```ts
// before
const torPartition = torService.findActivePartitionForSession(webContents.session);
const routed = Boolean(torPartition) || browserNetworkService.isProxiedSession(webContents.session);
// A proxied profile is persistent but must not hand the board a direct fetch.
const sessionHandle = torPartition || !webContents.session.isPersistent() || routed
    ? registerSessionSource(webContents.session, url, torPartition, routed)
    : undefined;

// after
const torPartition = torService.findActivePartitionForSession(webContents.session);
// Armed and retired Tor sessions are routed too: `routed` keeps the handle off the direct pinned fetch.
const routed = browserNetworkService.isRoutedSession(webContents.session);
const sessionHandle = torPartition || !webContents.session.isPersistent() || routed
    ? registerSessionSource(webContents.session, url, torPartition, routed)
    : undefined;
```

  `torPartition` still comes from `findActivePartitionForSession`: it is the live-partition argument of
  `registerSessionSource`, not the routed rule.
- [x] `src/main/download-service.ts`, name the MOTW rule once, above `class DownloadService`:

```ts
/** Whether a download from `ses` writes its source URLs (ReferrerUrl, HostUrl) into the Mark-of-the-Web.
 *  Private (Incognito, Tor) and routed (Tor, proxy) sessions leave no trace of where the file came from;
 *  ZoneId=3 is written regardless. */
function recordsDownloadSource(ses: Session): boolean {
    return !isPrivatePageSession(ses) && !browserNetworkService.isRoutedSession(ses);
}
```

- [x] `handleOrdinaryDownload` and the MOTW plumbing:

```ts
// before
const recordSource = !torService.findActivePartitionForSession(webContents.session);
// ... DownloadRecord { ..., referrerUrl, privateHost } ; trackDownload(item, record, recordSource, referrerUrl)

// after
const recordSource = recordsDownloadSource(webContents.session);   // unchanged use: referrerUrl, trackDownload
// DownloadRecord gains `recordSource: boolean`, set from this value in the record literal.
```

  `writeMarkOfTheWeb` must be able to omit `HostUrl` (today it always writes it):

```ts
// before
async function writeMarkOfTheWeb(savePath: string, url: string, referrerUrl: string): Promise<void> {
    const lines = ["[ZoneTransfer]", "ZoneId=3"];
    const referrer = motwUrl(referrerUrl);
    if (referrer) lines.push(`ReferrerUrl=${referrer}`);
    lines.push(`HostUrl=${motwUrl(url) ?? "about:internet"}`);

// after
async function writeMarkOfTheWeb(savePath: string, source: { hostUrl: string; referrerUrl: string } | undefined): Promise<void> {
    const lines = ["[ZoneTransfer]", "ZoneId=3"];
    if (source) {
        const referrer = motwUrl(source.referrerUrl);
        if (referrer) lines.push(`ReferrerUrl=${referrer}`);
        lines.push(`HostUrl=${motwUrl(source.hostUrl) ?? "about:internet"}`);
    }
```

  In `finishDownloadMove`, call `writeMarkOfTheWeb(savePath, record.recordSource ? { hostUrl, referrerUrl } : undefined)`.
  Update the doc comment of `writeMarkOfTheWeb` to say "source URLs only when `recordsDownloadSource`". Records
  restored by `loadPersisted` never reach `finishDownloadMove`, so their missing flag is irrelevant (give the field a
  default of `false` there for the type, or make it optional and treat `undefined` as `false`).
- [x] `trackDownload`: drop the `recordSource` parameter and the `recordSource ? ... : ""` branch only if it becomes
  redundant; otherwise leave it (it keeps `record.hostUrl` consistent). Prefer the smaller diff: keep the parameter,
  change nothing else there.
- [x] Remove the `torService` import from `download-service.ts` only if nothing else uses it (the claim branch still
  does, so it stays).

### Part 2: origin label (BRW-7)

- [x] Create `src/shared/origin-label.ts` (no imports):

```ts
/**
 * The origin a host-drawn surface (dialog title, popup title, notice, prompt) names for page content.
 * The frame's own origin wins when it is set and not the opaque "null"; otherwise `scheme://host` for web
 * pages and the bare scheme (`about:`, `data:`) for everything else. "" when neither parses.
 */
export function originLabel(url: string, frameOrigin?: string): string {
    if (frameOrigin && frameOrigin !== "null") return frameOrigin;
    if (!URL.canParse(url)) return "";
    const parsed = new URL(url);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") return `${parsed.protocol}//${parsed.host}`;
    return parsed.protocol;
}
```

- [x] `src/renderer/editors/browser/url-display.ts`: delete `originLabel` and fix the header comment ("and the origin
  named in host notices and prompts" moves to the shared file).
- [x] Re-point imports, no re-export: `BrowserPageLinkOpener.ts` and `BrowserWebviewItemView.ts` import `originLabel`
  from `../../../shared/origin-label` (check each file's relative depth: both sit in `src/renderer/editors/browser/`).
- [x] `src/main/browser/page-dialog-guard.ts`:

```ts
// before
function frameOrigin(frame: WebFrameMain | null | undefined): string {
    try {
        const origin = frame?.origin;
        if (origin && origin !== "null") return origin;
        return frame?.url ? new URL(frame.url).protocol : "";
    } catch { return ""; }
}
// after
function frameOrigin(frame: WebFrameMain | null | undefined): string {
    try { return originLabel(frame?.url ?? "", frame?.origin); }   // a destroyed frame throws on access
    catch { return ""; }
}
```

  with `import { originLabel } from "../../shared/origin-label";`.
- [x] `src/main/browser/popup-policy.ts` `showPopupOrigin`'s `update`:

```ts
// before
let origin = contents.mainFrame?.origin ?? "";
if (!origin || origin === "null") origin = contents.getURL().split(/[?#]/)[0] || "about:blank";
// after
const origin = originLabel(contents.getURL(), contents.mainFrame?.origin) || "about:";
```

  The `|| "about:"` keeps the title from being blank for a popup with no URL yet; it is the only call-site fallback.
  Import `originLabel` from `../../shared/origin-label`. (Do not touch `guardPopupWindow`'s signature: US-2376.)

### Part 3: duplicates (BRW-11)

- [x] **Filename.** Create `src/shared/safe-download-filename.ts` exporting `safeDownloadFilename(value: string): string`
  with the body of `download-capture.ts` `safeFilename` plus its private `isReservedWindowsFilename`. Delete both from
  `download-capture.ts` and use `safeDownloadFilename(item.getFilename())` in `finish`. In
  `src/test-host/captured-downloads.ts` delete `sanitizeFilename` and use
  `safeDownloadFilename(result.suggestedFilename)` imported as `../shared/safe-download-filename.js` (the `.js`
  suffix matches the other test-host imports).
- [x] **Lifetime listeners.** `download-capture.ts` `wait`:

```ts
// before
const onNavigate = () => this.fail(webContents, new Error("Download wait cancelled because the browser page navigated."));
const onDestroyed = () => this.fail(webContents, new Error("Download wait cancelled because the browser page closed."));
webContents.once("did-navigate", onNavigate);
webContents.once("destroyed", onDestroyed);
const cleanup = () => {
    webContents.removeListener("did-navigate", onNavigate);
    webContents.removeListener("destroyed", onDestroyed);
    ...
// after
const stopWatching = onWebContentsGone(webContents, (event) => this.fail(webContents, new Error(
    event === "destroyed" ? "Download wait cancelled because the browser page closed."
        : "Download wait cancelled because the browser page navigated.",
)), { events: ["did-navigate", "destroyed"] });
const cleanup = () => {
    stopWatching();
    ...
```

  Events stay exactly `did-navigate` and `destroyed`; no `repeat`, so the first one ends the subscription, as `once` did
  (`destroyed` always ends it). Import `onWebContentsGone` from `./webcontents-lifetime`.
- [x] **Guest key.** In `src/ipc/browser-ipc.ts`, after `BrowserRegisterRequest`:

```ts
/** The CDP / network-log / registration key of a browser tab or popup: `<editorId>/<id>`. Agent-visible; the format is a contract. */
export function browserGuestKey(editorId: string, id: string): string {
    return `${editorId}/${id}`;
}

/** Split a key at its first "/"; undefined when there is no separator or it comes first. */
export function parseBrowserGuestKey(key: string): { editorId: string; id: string } | undefined {
    const separator = key.indexOf("/");
    if (separator <= 0) return undefined;
    return { editorId: key.slice(0, separator), id: key.slice(separator + 1) };
}
```

  Use it:
  - `browser-service.ts` `registerWebview`: `const key = browserGuestKey(tabId, internalTabId);`; the file's header
    comment already documents the shape.
  - `BrowserPopupRegistry.popupKey`: `return browserGuestKey(parseBrowserGuestKey(entry.rootKey)?.editorId ?? "", entry.id);`
    A root key always parses, so `""` never happens in practice. Do not use `entry.editorId`: it is
    `rootGuest?.tabId ?? ""` and can be `""` when the root guest is gone at register time, which would change the key.
  - `BrowserGuestRegistry.pageSession`: replace the `indexOf`/`slice` pair with `parseBrowserGuestKey(key)?.editorId`
    (return `undefined` when it is `undefined`); keep the `key.length > 240` check.
  - `BrowserGuestChannel.key(tabId)`: `return browserGuestKey(this.editorId(), tabId);`, import added to the existing
    `../../../ipc/browser-ipc` import.
- [x] Verify byte-identity by reading `popupKey` results and a tab key in the network log of a running dev build (see
  acceptance criteria).

## Concerns / Open questions

- **Dropped by the epic owner (do not plan):** moving the download limiter's per-document `did-navigate` reset
  (`download-request-limiter.ts`, `page()`) into `BrowserGuest`. The limiter also serves popup windows and pending
  guests, which `BrowserGuest` never sees, so a guest-owned reset would leave those documents without one.
- **MOTW behaviour change:** Incognito and proxied-profile downloads stop recording `ReferrerUrl`/`HostUrl`; Tor
  downloads stop writing `HostUrl=about:internet` (only `ZoneId=3`). Windows still shows its normal internet-zone
  warnings (zone 3). Intended per the epic owner's decision.
- **Popup and dialog titles:** two intended wording changes (table in Background). An opaque-origin frame now names its
  host; a popup title with no frame origin drops the page path.
- **Test-host filename change:** captured-download copies in a test run's output keep a sanitized name, slightly
  different for illegal characters (see Background). Checked: the UI tests live in `integration-test/tests/`
  (the only download-capture tests are `integration-test/tests/browser/downloads/downloads.test.mjs`, which expects
  `us2190-runner.txt` and `us2190-blob.txt`; fixtures in `integration-test/lib/http-fixtures.mjs`). Those names have no
  illegal characters, so no test depends on the old form and none needs a change.
- US-2376 may rename or move the lines this plan quotes (`handleWillDownload`, `resolveBrowserPage`); apply by symbol.
- No unit tests (project decision). Verification is typecheck, lint and the manual checks below.

## Acceptance criteria

- [ ] `npm run typecheck` and `npm run lint` pass (including the import zones).
- [ ] `browserNetworkService.isRoutedSession` is the only "Tor or proxy" composition: a grep of `src/main` for
  `isTorSession(` next to `isProxiedSession(` finds only that method and `private-session.ts`.
- [ ] A normal-tab download (default profile): the saved file's `Zone.Identifier` stream (Windows:
  `Get-Content <file> -Stream Zone.Identifier`) has `ZoneId=3`, `ReferrerUrl=` and `HostUrl=`.
- [ ] An Incognito-tab download: the stream has only `[ZoneTransfer]` and `ZoneId=3`. The same for a proxied profile and
  a Tor page (armed, live or retired partition).
- [ ] A board URL claim from an armed-but-not-bootstrapped or retired Tor session produces a handle whose fetch never
  leaves directly: it fails or goes through Tor (review `routed` at the call; live check needs Tor, so a code-level
  check of `registerSessionSource` arguments is sufficient if Tor is unavailable).
- [ ] A page `alert()` box title names the origin (`https://host`); a popup window title names the origin followed by
  the page title.
- [ ] Network-log and CDP keys of a tab and of a popup are unchanged (`<editorId>/<id>`); `waitForDownload` still
  fails on navigation and on close with the same messages.
- [ ] The URL-bar notices for pointer lock and fullscreen still name the origin.

## Files changed

| File | Change |
|------|--------|
| `src/main/browser-network-service.ts` | `isRoutedSession`; used by `handleWebContentsCreated` |
| `src/main/client-certificate-policy.ts` | use `isRoutedSession` |
| `src/main/download-service.ts` | `recordsDownloadSource`, `recordSource` on the record, `writeMarkOfTheWeb` takes an optional source, claim branch uses `isRoutedSession` |
| `src/shared/origin-label.ts` | new: `originLabel(url, frameOrigin?)` |
| `src/shared/safe-download-filename.ts` | new: `safeDownloadFilename` |
| `src/renderer/editors/browser/url-display.ts` | remove `originLabel` |
| `src/renderer/editors/browser/BrowserPageLinkOpener.ts`, `BrowserWebviewItemView.ts` | import `originLabel` from shared |
| `src/main/browser/page-dialog-guard.ts` | `frameOrigin` uses `originLabel` |
| `src/main/browser/popup-policy.ts` | `showPopupOrigin` uses `originLabel` |
| `src/main/download-capture.ts` | shared filename helper; `onWebContentsGone` |
| `src/test-host/captured-downloads.ts` | shared filename helper |
| `src/ipc/browser-ipc.ts` | `browserGuestKey`, `parseBrowserGuestKey` |
| `src/main/browser-service.ts`, `src/main/browser/BrowserPopupRegistry.ts`, `src/main/browser/BrowserGuestRegistry.ts`, `src/renderer/editors/browser/BrowserGuestChannel.ts` | use the key helpers |

**Files that need NO change:** `src/main/session-src-protocol.ts` (the fix is the `routed` argument),
`src/main/tor-service.ts`, `src/main/browser/private-session.ts`, `src/main/browser/download-request-limiter.ts`,
`src/main/browser/BrowserGuest.ts` (its key-shaped string is a log line), `src/main/browser/page-owner.ts` and
`src/main/browser-service-composition.ts` (US-2376), `eslint.config.mjs` (no zone blocks the new imports),
`src/main/webcontents-lifetime.ts`, the board bridge (`window.persephone` unchanged, so no `BOARD_BRIDGE_VERSION` bump).

**Docs:** `/document` at epic completion: `doc/architecture/key-files.md` rows for `origin-label.ts`,
`safe-download-filename.ts` and `isRoutedSession`.
