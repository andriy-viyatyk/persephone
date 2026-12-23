# US-2479: Main owns the life of a private session

**Epic:** [EPIC-260](../../epics/EPIC-260.md), section "Private sessions" of its Design.
**Findings:** BRW-2, BRW-B3, BRW-B18 ([05-browser.md](../../reviews/code-review-2026-12-21/05-browser.md)).
**Later tasks on the same files:** US-2480 (route state), US-2481 (partition module, remembering a session's partition).

## Goal

A private session (Tor or Incognito partition) ends when its page, window or renderer is gone, and not before, and main
decides it. A Tor page no longer reaches the own machine directly.

## Background

### What happens today

- Only the renderer ends a session: `BrowserTorModel.dispose` / `handleWindowClosing` (`tor:stop`) and
  `BrowserProfileNetworkModel.dispose` (`browser-network:release`, Incognito only).
- `PagesLifecycleModel.movePageOut` disposes only `keepAliveOnNavigation()` editors. A moved browser editor is never
  disposed: its Tor partition stays in `activePartitions` (daemon keeps running), its Incognito session keeps cookies,
  and its settings watchers, global key listener and Tor IPC listeners stay in the source renderer. A leaked
  `BrowserProfileNetworkModel` watcher can still call `browser-network:apply` for the old partition.
- A window that closes with an Incognito page sends no release.
- The cleanup is written twice: `emptyClosedSession` (`browser-network-service.ts`) and `TorService.retirePartition`.
- `applySessionProxy` sends `proxyBypassRules: ""`, which keeps Chromium's loopback/link-local exception, so a Tor page
  reads `http://127.0.0.1` directly (measured, EPIC-260 facts).
- **`TorService.restart` can leave a daemon running for nobody** (found while planning): `SidecarProcess.restart` kills
  the old process and awaits its exit before spawning. A `stopIfIdle()` in that gap is a no-op (no process), and the new
  daemon is then spawned with no partition and no lease.

### Facts used

- `onWebContentsGone(host, cb)` (`src/main/webcontents-lifetime.ts`) listens to `destroyed`, `render-process-gone` and
  `did-navigate`, ends the subscription at the first one, and returns an idempotent dispose.
- IPC from one renderer is handled in order, and each handler below runs synchronously up to its first `await`.
- A page that moved is rebuilt in the target from its descriptor with the **same editor ids** and **new internal tab
  ids**; the target's browser editor has new random `incognitoId` / `torId`, so a new partition. A moved Tor page starts
  "disconnected" and only arms; the daemon starts on **Reconnect**.

## Design

### Owners

| Rule | Owner |
|------|-------|
| Which private session is open, for which window, and when it ends | `src/main/browser/private-session.ts` |
| How an ended session is emptied | `emptyPrivateSession` in the same module |
| What a Tor end does besides emptying (stay on SOCKS, stop when idle) | `TorService.privateSessionEnd` |
| What an Incognito end does besides emptying (revoke the `profile-src` token) | `BrowserNetworkService.privateSessionEnd` |
| What an editor does when its page moved away | `EditorModel.releaseMovedOut` (override in `BrowserEditor`) |
| Which proxy bypass rule a session gets | the caller of `applySessionProxy` |

### Import direction

`private-session.ts` already imports `torService` (for `isPrivatePageSession`). `torService` and `browserNetworkService`
**do not call the registry**: they only hand out a `PrivateSessionEnd` object, using `import type` (no runtime import).
The IPC handlers call the registry and then the service. There is no cycle and no `await import()`.

### Registry API (`src/main/browser/private-session.ts`)

```ts
/** What one kind of private session does at its end, around the common emptying. */
export interface PrivateSessionEnd {
    /** Runs first, synchronously up to its first await: stop offering the session and keep it on its route. Never sets it direct. */
    keepRoute(): Promise<void>;
    /** Runs after the session was emptied: release what the page held. */
    afterEmptied?(): void;
}

interface OpenPrivateSession { host: WebContents; end: PrivateSessionEnd; stopWatching: () => void }

const openSessions = new Map<string, OpenPrivateSession>();
/** Partition ids are random per page and never reused, so an ended one stays refused for the run. */
const endedPartitions = new Set<string>();

/**
 * `host` is putting a page on `partition`'s route. False when the session may not be opened: it ended, the host is
 * destroyed, another window holds it, or the partition is not a private one (persistent, or the app's).
 */
export function openPrivateSession(partition: string, host: WebContents, end: PrivateSessionEnd): boolean {
    if (partition.startsWith("persist:") || partition === appPartition) return false;
    if (endedPartitions.has(partition) || host.isDestroyed()) return false;
    const current = openSessions.get(partition);
    if (current) return current.host === host;
    const stopWatching = onWebContentsGone(host, () => { void endPrivateSession(partition); });
    openSessions.set(partition, { host, end, stopWatching });
    return true;
}

/** Ends the session once. `requester` is the window releasing it; a window that does not hold it is ignored. */
export async function endPrivateSession(partition: string, requester?: WebContents): Promise<void> {
    const current = openSessions.get(partition);
    if (requester && current && current.host !== requester) return;
    if (endedPartitions.has(partition)) return;
    endedPartitions.add(partition);          // before any await: a late arm/start/apply is refused
    if (!current) return;
    openSessions.delete(partition);
    current.stopWatching();
    await endStep(partition, "keep the route", () => current.end.keepRoute());
    await emptyPrivateSession(session.fromPartition(partition), partition);
    await endStep(partition, "release", async () => current.end.afterEmptied?.());
}
```

`endStep` is a local `try { await step(); } catch (error) { console.warn(... errMessage(error)) }`. It calls `step()`
synchronously, so `keepRoute`'s synchronous part runs inside the `endPrivateSession` call.

### The one "empty this session" function

```ts
/**
 * Release everything an ended private session still holds. Electron never destroys a session. The proxy is not
 * touched here: an ended session is never set direct. A failed step does not skip the others.
 */
async function emptyPrivateSession(ses: Session, partition: string): Promise<void> {
    await endStep(partition, "close connections", () => ses.closeAllConnections());
    const results = await Promise.allSettled([
        ses.clearStorageData(),      // cookies, storage, service workers, cache storage
        ses.clearCache(),
        ses.clearCodeCaches({}),
        ses.clearHostResolverCache(),
        ses.clearAuthCache(),
    ]);
    // log every rejected result
}
```

Order of an end: (1) `keepRoute` (Tor: proxy again; Incognito: revoke the token, proxy left as it is),
(2) close connections, (3) clear, (4) `afterEmptied` (Tor: stop the daemon when idle).

### Who calls open and end

| Endpoint (`src/ipc/main/`) | Registry call |
|---|---|
| `tor:arm` | `open(partition, event.sender, torService.privateSessionEnd(partition))`; refused: throw, `armPartition` not called |
| `tor:start` | same `open`; refused: resolve `{ success: false, error }`, `startForPartition` not called |
| `tor:stop` | `end(partition, event.sender)` |
| `browser-network:apply` | Incognito partition only: `open(...)`; refused: throw, `apply` not called |
| `browser-network:release` | Incognito partition only: `end(partition, event.sender)` |
| host `destroyed` / `render-process-gone` / `did-navigate` | `end(partition)` |

`tor:check-ip`, `tor:restart`, `browser-network:check-ip` and `session-source` are unchanged: they already require an
active Tor or a proxied partition, which an ended session is not.

The refusal text is `"This private session has ended."`. It is only reachable by a model that is already gone.

### Every interleaving

| End arrives... | Result |
|---|---|
| while `arm` awaits `setProxy` | `keepRoute` sets the same SOCKS proxy again. Never direct. |
| while `start` awaits the bootstrap | `keepRoute` removes the partition from `activePartitions` synchronously; `stopIfIdle` kills the daemon if nobody else uses it. The pending start resolves as failed (or had succeeded); `settleStart` re-applies SOCKS in both cases. |
| before a `start` is handled (late start) | `open` refuses; the daemon is not touched. |
| while another page or a fetch lease uses the daemon | `stopIfIdle` returns early: not stopped. |
| while `start` awaits `setProxy` on a running daemon | Both calls set SOCKS. |
| while `restart` is in flight | The ended partition is not re-proxied by the restart's loop (it is out of `activePartitions`; `keepRoute` proxied it). The new idle check after the restart stops a daemon that nobody uses. |
| while `apply` awaits `applySessionProxy` | `keepRoute` forgets the entry; `apply` resolves with a revoked token to a disposed model. The proxy stays. |
| while `apply` awaits `setSessionDirect` (settings edit on a live page) | The direct switch was asked for while the page lived; the session is then emptied. No guest is left. |
| `apply` after the end | `open` refuses, so `setSessionDirect` can never run for an ended partition. |
| twice (renderer release and host loss) | `endedPartitions` is set synchronously; the second call returns. |
| for a partition never opened | Marked ended, nothing else. |

`TorService.shutdown` (quit) is unchanged. Windows are destroyed before `will-quit`, so ends run first; a late end after
`shutdown` only sets SOCKS and calls `sidecar.stop()` with no process. All failures are caught by `endStep`.

### Host events

- `destroyed`: a closed window. A window hidden to the tray fires nothing, and its pages keep their sessions (correct).
- `render-process-gone`: the crashed renderer's pages are gone.
- `did-navigate`: a main-frame cross-document commit of the app window, which is a reload (language change, dev HMR full
  reload). It is not emitted for in-page navigation (`did-navigate-in-page`), and the first load is committed before any
  renderer code can send an IPC. The old document's webviews go with it; private pages are not restored (US-2141), and
  new pages get new partitions. Keep all three events (the default of `onWebContentsGone`).
- A guest that outlives its embedder for a moment (crash) is still on SOCKS (Tor) or writes into an emptied in-memory
  session (Incognito). Neither goes direct.

### A live Incognito page whose network setting changes to "direct"

Today: the settings watcher calls `apply({ kind: "direct" })`, main forgets the proxy entry, calls
`setSessionDirect`, restores the default WebRTC policy, and the page shows "network changed". **Kept as is**: it is the
user's own route choice for a live page, the same as for a profile page. It is wrong for an ended partition, and the
`open` check in the `apply` handler prevents that. A Tor partition can never reach this path
(`PROFILE_PARTITION_RE` does not match it). See Concern 1.

### movePageOut: which editors are released

Not "every editor". The source page is dropped without `dispose()` on purpose; the dispose of some editors destroys what
the target needs (same editor ids):

| `dispose()` of | Effect on a moved page |
|---|---|
| `ImageEditor` | deletes `{id}.img` from the cache: **data loss** for a pasted or blob image |
| `VideoEditor` | deletes an unsaved temporary recording: **data loss** (its comment says it must not run on a move) |
| `BoardEditorModel` | removes the content cache folder `{id}/` while the target may be using it |
| `LinkEditor`, `EnvVarsEditor` | run a late flush into a handed-over host: no gain |
| `TextHostEditorModel` | safe after `handOver()`, but no gain |
| `BrowserEditor` | owns no editor cache file: safe, and needed |

So the rule is an extension point, not a check at the call site: `EditorModel.releaseMovedOut()` (base: does nothing),
overridden by `BrowserEditor`. The existing `keepAliveOnNavigation()` loop stays exactly as it is. `CORE-B17` and
`CORE-8` (general teardown of a moved page) belong to another epic.

It runs in **both** branches: in the `closeWindow` branch the last window may only be hidden to the tray, so the source
renderer lives on. If the window is really destroyed first, main ends the sessions.

`BrowserEditor.dispose()` during a move:

- releases tabs, automation inputs, guests, controllers, bookmarks (a modified bookmarks file is saved, as on close),
  settings watchers, the global key listener and the Tor IPC listeners; calls `tor:stop` / `browser-network:release`;
- shows no unload prompt (the webviews are already removed with the view);
- must **not** clear the profile's page caches (`guest.clearCache` also removes the profile's service workers while the
  target loads the same profile) and must **not** discard the page's unsaved downloads (the same editor id lives on).
  A `movedOut` flag skips both.

### B18: the bypass rule

Tor passes `<-loopback>` through `setProxyForPartition`, which covers arm, start, restart and the end. Proxied profiles
pass `""`. Paths of a Tor session checked for a loopback need: `tor-src://` and `session-src://` of a Tor page (both
`ses.fetch`), site-action fetches and downloads from a Tor page. All of them now send loopback to Tor, which refuses it;
that is the intent (decision in EPIC-260). `checkIp` and `lookupGeo` only call public hosts. Nothing in the browser
injects a loopback URL into a guest.

### After the session ended: popups, downloads, handles, pages opened from it

| Item | Today | After this task |
|---|---|---|
| Popups | Page close releases them through `tabReleased`; a move leaves them | A move releases tabs the same way as a close. A popup that survives is on an ended session: Tor stays SOCKS, Incognito is emptied, never direct |
| Running download | Page close cuts it (`closeAllConnections`); a move lets it run | A move and a window close cut it, like a page close |
| `session-src` handle, Tor | 403 once the partition is not active | Same; now also after a move |
| `session-src` handle, proxied Incognito | Works over the proxy without cookies until its 5 min TTL | Same |
| Image/video page opened from a direct Incognito page | Loads the URL directly, no session | Unchanged |

`isTorSession` keeps covering ended Tor partitions (`proxiedPartitions` is not shrunk).

## Implementation plan

Write the tests (section "Tests") first and run them on the unfixed code.

- [x] **1. `src/main/session-proxy.ts`**

```ts
// before
export async function applySessionProxy(ses: Session, proxyRules: string): Promise<void> {
    await ses.setProxy({ mode: "fixed_servers", proxyRules, proxyBypassRules: "" });

// after
/**
 * Removes Chromium's implicit rule that sends loopback and link-local destinations direct, so a page cannot reach the
 * own machine around the proxy. Tor passes it. Proxied profiles and Incognito pass "" and keep the exception, which
 * local development needs.
 */
export const PROXY_LOOPBACK_TOO = "<-loopback>";

export async function applySessionProxy(ses: Session, proxyRules: string, proxyBypassRules: string): Promise<void> {
    await ses.setProxy({ mode: "fixed_servers", proxyRules, proxyBypassRules });
```
Rewrite the file header and the function comment: "no bypass rules beyond Chromium's implicit ones" is no longer true
for Tor.

- [x] **2. `src/main/browser-network-service.ts`**
  - `applySessionProxy(ses, rules, "")`.
  - Delete `emptyClosedSession` and `release()`. Add:

```ts
/** An Incognito page's own session ends: revoke its token. The session keeps its proxy. Undefined for any other partition. */
privateSessionEnd(partition: string): PrivateSessionEnd | undefined {
    if (!INCOGNITO_PARTITION_RE.test(partition)) return undefined;
    return {
        keepRoute: async () => {
            const entry = this.proxied.get(partition);
            if (entry) this.forget(partition, entry);
        },
    };
}
```
- [x] **3. `src/main/tor-service.ts`**
  - Delete `stopForPartition` and `retirePartition`. Add:

```ts
/**
 * The Tor page is gone. Its session stays on the SOCKS port for the rest of the run (never direct: a straggler must not
 * leave from the real address) and in `proxiedPartitions`; the daemon stops when nothing else uses it.
 */
privateSessionEnd(partition: string): PrivateSessionEnd {
    return {
        keepRoute: async () => {
            this.activePartitions.delete(partition);   // first: tor-src, checkIp, restart go inert
            await this.setProxyForPartition(partition);
        },
        afterEmptied: () => this.stopIfIdle(),
    };
}
```
  - `setProxyForPartition`: pass `PROXY_LOOPBACK_TOO`.
  - `runRestart`: before returning, after the status broadcast:

```ts
// Every page may have closed while the old process was exiting: its stop found no process.
if (this.activePartitions.size === 0 && this.fetchLeases.size === 0 && this.fetchIdleTimer === undefined) {
    this.sidecar.stop();
}
```
    (`fetchIdleTimer` keeps the fetch grace period.)
  - Update the file header ("when the last Tor page closes") if needed and the comments that name `stopForPartition`.
- [x] **4. `src/main/browser/private-session.ts`**: add `PrivateSessionEnd`, `openPrivateSession`, `endPrivateSession`,
  `emptyPrivateSession` as above. New imports: `WebContents`, `Session` types, `onWebContentsGone`, `errMessage`.
  `isPrivatePageSession` is unchanged.
- [x] **5. `src/ipc/main/tor-handlers.ts`**

```ts
const ENDED = "This private session has ended.";
const open = (event: IpcMainInvokeEvent, partition: string) =>
    openPrivateSession(partition, event.sender, torService.privateSessionEnd(partition));

guardedIpcHandle(TorChannel.arm, (event, socksPort: number, partition: string) => {
    if (!open(event, partition)) throw new Error(ENDED);
    return torService.armPartition(socksPort, partition);
});
guardedIpcHandle(TorChannel.start, (event, torExePath: string, socksPort: number, partition: string) =>
    open(event, partition)
        ? torService.startForPartition(torExePath, socksPort, partition)
        : { success: false, error: ENDED });
guardedIpcHandle(TorChannel.stop, (event, partition: string) => endPrivateSession(partition, event.sender));
```
- [x] **6. `src/ipc/main/browser-network-handlers.ts`**: `apply` takes `event`; when
  `browserNetworkService.privateSessionEnd(partition)` is defined, `openPrivateSession(partition, event.sender, end)`
  and throw when refused; then `apply`. `release` calls `endPrivateSession(partition, event.sender)` only when
  `privateSessionEnd(partition)` is defined.
- [x] **7. Comments:** `src/ipc/tor-ipc.ts` (`stop`: ends the page's private session; no "consumer counter"),
  `src/ipc/browser-network-ipc.ts` (`release`).
- [x] **8. `src/renderer/editors/base/EditorModel.ts`**, next to `keepAliveOnNavigation`:

```ts
/** The page moved to another window, which rebuilt it from its descriptor with the same editor ids. Override to
 *  release what stays behind in this window. Must not delete anything the other window reads. Base: nothing
 *  (several editors' `dispose()` deletes cache files the target needs). */
async releaseMovedOut(): Promise<void> {}
```
- [x] **9. `src/renderer/api/pages/PagesLifecycleModel.ts`**, `movePageOut`: add the release to both branches, after
  `removePage` (before `api.closeWindow()` in the first branch).

```ts
const releaseMoved = (): void => {
    for (const editor of [...page.editors]) {
        void editor.releaseMovedOut().catch((error: unknown) => console.warn("[page] move release:", errMessage(error)));
    }
};
```
  Keep the `keepAliveOnNavigation()` loop. `errMessage` comes from `shared/utils` if not already imported.
- [x] **10. `src/renderer/editors/browser/BrowserEditor.ts`**

```ts
/** Set when the page moved to another window: the profile and the editor id live on there. */
private movedOut = false;

override async releaseMovedOut(): Promise<void> {
    this.movedOut = true;
    await this.dispose();
}

// constructor: before
this.own(() => downloads.discardUnsaved(this.id));
// after
this.own(() => { if (!this.movedOut) downloads.discardUnsaved(this.id); });

// dispose(): before
if (!isPrivateBrowserSession(s)) {
// after
if (!isPrivateBrowserSession(s) && !this.movedOut) {
```
- [x] **11. `src/renderer/editors/browser/BrowserTorModel.ts`**: remove the `windowClosing` import, its subscription and
  `handleWindowClosing`. `dispose` and the listener disposable are unchanged.
- [x] **12. Dead event:** `BrowserTorModel` is the only subscriber of `windowClosing`. Remove it from
  `src/renderer/core/state/events.ts`, and in `src/renderer/api/internal/GlobalEventService.ts` remove the import and
  `handleBeforeUnload` with its listener registration (it only sends the event; confirm that before removing).
- [x] **13. `doc/architecture/browser-editor.md`**: the `BrowserTorModel` bullet (no window-close cleanup), "Window close
  cleanup", "A closed page's partition is retired" (now the registry; loopback goes to Tor), a row for
  `private-session.ts` and for `session-proxy.ts` in the files table, and the `windowClosing` mention in the
  `events.ts` row.
- [x] **14.** `npm run typecheck` and `npm run lint` through the `heavy.sh` wrapper; run the new test file.

At epic completion (`/userdoc`): `assets/guides/editors/browser/network-and-agent.md` says `localhost` and link-local
addresses are never sent through the proxy; this is now true for profile and Incognito proxies only, not for Tor.

## Tests

New module `integration-test/tests/browser/private-sessions/private-sessions.test.mjs`. No browser page move is tested
today (the existing move tests are for images, drafts and boards).

### Fake Tor and fake SOCKS

- **Fake Tor:** `tor.exe-path` = a bash executable. The app starts `<exe> -f <userData>/tor/torrc`, and
  `bash -f <file>` runs the file as a script. `ensureTorrc` does not replace an existing torrc, so the test writes it
  first: `<userData>` is `profileFolder(ctx)` (`integration-test/tests/helpers/profile-scan.mjs`), written with
  `node:fs`. Content, LF endings:

  ```sh
  echo "Bootstrapped 100%"
  while :; do /usr/bin/sleep 1; done
  ```
  Restore or delete the torrc in `finally`.
- **Executable:** Windows: `%ProgramFiles%\Git\usr\bin\bash.exe`. **Not** `Git\bin\bash.exe`: that is a launcher, and
  killing it leaves the real bash looping and holding the output pipe (checked while planning; `usr\bin\bash.exe`
  started by node with a backslash script path prints the line and dies on `kill`). Linux: `/bin/bash`. Fail with a
  clear message when it is missing. `resolveTorExecutable` accepts both (fully qualified, existing file).
- **Fake SOCKS5** (`node:net`, ephemeral loopback port, set as `tor.socks-port`): no-auth greeting, `CONNECT` with IPv4,
  domain or IPv6 address, success reply, then `socksHttp.emit("connection", socket)` where `socksHttp` is an unlistened
  `node:http` server. Record every `{ host, port }` target and every request path. The proxy answers itself, so what it
  saw is exactly what went through it.
- **Direct server:** a second `node:http` server listening on loopback; it records every hit. Pages are addressed with
  its port, so any hit on it is a bypass.
- Restore `tor.exe-path` and `tor.socks-port`; close both servers and their connections in `finally`.

### Reading a private page

- `ctx.app.pages.showBrowserPage({ tor: true, url })` over MCP marks the page `openedByAgent`, so
  `pages[id].editor` is readable. Incognito: `ctx.openBrowser(url, { incognito: true })`.
- The flag is not moved, so a moved page is the user's: find it with `windows[i].pages.all` (ids), close it with
  `windows[i].pages.closePage(id)`.
- `window.screen` refuses while a private page is visible: add a text page (anchor) and make it active before the tab
  menu. Use `moveToNewWindow` / `windowHolding` from `tests/core/documents/helpers.mjs`.
- The old session is held in main before the move or close, with `main.script.execute` (set `main.scripting.enabled`
  as `profiles.test.mjs` does):
  `globalThis.__us2479 = electron.webContents.getAllWebContents().find(c => c.getType() === "webview" && c.getURL().includes(MARKER)).session; true`.
  Later `(await globalThis.__us2479.cookies.get({})).length`. Delete the global in `finally`.
- `main.tor.status` gives `running` and `activePartitions`.

### Cases

1. **(c) A Tor page's loopback requests go to the proxy.** Open a Tor page at `http://127.0.0.1:<direct>/page?m=MARKER`;
   the SOCKS side serves HTML that loads `http://127.0.0.1:<direct>/a` and `http://localhost:<direct>/b` and sets a
   cookie. Wait until `/page`, `/a` and `/b` are in the SOCKS record. Assert that the direct server has no hit and that
   the targets include `127.0.0.1` and `localhost`. Unfixed: `/page` goes direct, so it fails.
2. **(d) A closed Tor page's session stays on SOCKS.** In the same page hold the session, close the page, wait for
   `running === false`, then `await globalThis.__us2479.fetch("http://127.0.0.1:<direct>/retired")` and
   `.fetch("http://retired.invalid/x")`. Both paths are in the SOCKS record, the direct server has no hit, and the held
   session has no cookie. Unfixed: `/retired` goes direct.
3. **(a) Moving a Tor page ends the old partition.** Open a Tor page, note `activePartitions[0]`, move it to a new
   window. Wait until `activePartitions` does not contain it and `running` is false. Then click **Reconnect** in the new
   window, from `main.script` (the screen facade there refuses a visible Tor page):
   for each `electron.BrowserWindow.getAllWindows()`, `executeJavaScript` that clicks
   `[data-name="tor-overlay-retry"]` when present. Wait for one new active partition, close the moved page, and wait for
   `activePartitions: []` and `running: false`. Unfixed: the old partition stays active.
4. **(b1) A moved Incognito page leaves no cookie behind.** Incognito page on the direct server that sets a cookie; hold
   the session, check it has the cookie, move the page, wait until the held session has none. Unfixed: it stays.
5. **(b2) A closed window leaves no cookie behind.** Move an anchor text page to a new window, open the Incognito page
   there with `windows[i].pages.showBrowserPage({ incognito: true, url })`, hold the session, then
   `windows[i].window.close`. Wait until the held session has none. Unfixed: it stays.

Close every extra window and page in `finally`.

**Checked by hand** (smoke test): moving the only page of a secondary window (the `closeWindow` branch; the runner cannot
drive that menu, see `annotations.test.mjs`), a moved profile page with bookmarks, and that popups of a moved page close.
The restart-during-close race has no test: the gap is too short to hit through the app.

## Results (2026-12-23)

`npm run test:ui -- --area browser/private-sessions`, unfixed code then fixed code:

| Test | Unfixed | Fixed |
|---|---|---|
| Tor page loopback requests go to the proxy | failed: `/page /a /b` reached the direct server | passed |
| Closed Tor page session stays on the proxy | failed: `/retired` reached the direct server | passed |
| Moving a Tor page ends the old session | failed: old partition still active, daemon running | passed |
| Moved Incognito page leaves no cookie | failed: cookie count stayed 1 | passed |
| Closed window leaves no cookie | failed: cookie count stayed 1 | passed |

`npm run typecheck` and `npm run lint` pass. The hand checks listed under "Tests" have not been done.

Deviations from the plan:
- `emptyPrivateSession` wraps each clear in `endStep` under `Promise.all` instead of logging `allSettled` results; same effect.
- The first test waits for `/page`, `/a`, `/b` on either server and then asserts the direct one is empty, so the unfixed failure
  names the bypass. The second asserts `/retired` before "no direct hit at all". The tests declare `requires: ["launch"]`.
- `fake-tor.mjs` exports `installFakeTor`, `startFakeSocks` and `startRecordingServer`.
- `doc/architecture/key-files.md`: the `private-session.ts` row now names the registry.

## Concerns

1. **Decided:** the epic's rule about `setSessionDirect` is about ending and ended sessions. A live Incognito page follows
   the user's own setting, also to direct, as a profile page does.
2. **Behavior change:** a move and a window close now cut a running download of a private page, like closing the page.
3. **Not measured:** that the app window's `did-navigate` on a reload comes after the old guests are gone, and whether
   popups of a released page really close (`closeOwnedPopups` needs the guest still registered, and the view may
   unregister it first; this order is the same as on a normal page close). Neither can make a session direct.
4. A `render-process-gone` end empties the Incognito session of a crashed window before any reload. The pages are not
   restored, so nothing needs it.

## Acceptance criteria

- Moving a Tor page ends the old partition and stops the daemon when no other page or fetch lease uses it.
- Moving an Incognito page, or closing its window while the app runs, leaves no cookie or storage in the old session.
- A window hidden to the tray keeps its private sessions.
- A late `arm`, `start` or `apply` for an ended partition is refused and starts no daemon.
- A Tor session is on the SOCKS proxy at every moment after `arm`, and its loopback requests go to the proxy. Profile
  and Incognito proxies keep the loopback exception.
- A moved browser page's source editor is disposed; image, video, text and board pages move as before.
- Partition strings, `main.tor.status` shape, IPC channel names and renderer-visible texts are unchanged.
- `npm run typecheck` and `npm run lint` pass; the new tests failed before the change and pass after it.

## Files changed

| File | Change |
|---|---|
| `src/main/browser/private-session.ts` | registry and the one emptying function |
| `src/main/tor-service.ts` | `privateSessionEnd`; `stopForPartition`/`retirePartition` removed; loopback bypass; idle check after restart |
| `src/main/browser-network-service.ts` | `privateSessionEnd`; `release`/`emptyClosedSession` removed; `""` bypass |
| `src/main/session-proxy.ts` | bypass parameter, `PROXY_LOOPBACK_TOO`, comments |
| `src/ipc/main/tor-handlers.ts` | open/end with `event.sender` |
| `src/ipc/main/browser-network-handlers.ts` | open/end with `event.sender` |
| `src/ipc/tor-ipc.ts`, `src/ipc/browser-network-ipc.ts` | comments |
| `src/renderer/editors/base/EditorModel.ts` | `releaseMovedOut()` |
| `src/renderer/api/pages/PagesLifecycleModel.ts` | `movePageOut` calls it in both branches |
| `src/renderer/editors/browser/BrowserEditor.ts` | override, `movedOut` |
| `src/renderer/editors/browser/BrowserTorModel.ts` | window-close code removed |
| `src/renderer/core/state/events.ts`, `src/renderer/api/internal/GlobalEventService.ts` | dead `windowClosing` removed |
| `doc/architecture/browser-editor.md`, `doc/architecture/key-files.md` | private-session life and loopback |
| `integration-test/tests/browser/tor/fake-tor.mjs` | new: fake Tor, fake SOCKS5, recording server |
| `integration-test/tests/browser/private-sessions/private-sessions.test.mjs` | new |

## Files that need no change

`src/main/webcontents-lifetime.ts`, `src/main/sidecar-process.ts`, `src/main/tor-executable.ts`,
`src/main/session-src-protocol.ts`, `src/main/tor-src-protocol.ts`, `src/main/download-service.ts`,
`src/main/page-move.ts`, `src/main/board-host/BoardOwnerLifetime.ts`,
`src/renderer/editors/browser/BrowserProfileNetworkModel.ts`, `BrowserWebviewModel.ts`, `BrowserBookmarksModel.ts`,
`src/renderer/api/pages/PageModel.ts`, `src/renderer/editors/content-host/TextFileModel.ts`,
`src/renderer/api/editor-cache.ts`.

## After the review

- A move now discards the page's unsaved (held) downloads, as closing does: only a private page has them, and the target window could never
  see them, so the file would stay on disk. The `movedOut` flag only skips the profile's cache clearing.
