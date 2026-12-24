# US-2590: A missing profile and a missing Tor load nothing

Epic: [EPIC-278](../../epics/EPIC-278.md). Left by EPIC-271; no review finding. Implement **after US-2586** (same files).

## Goal

A browser page of a profile that is not in the list loads nothing, and the pages of a deleted profile stop in every window before its
data is cleared. A Tor session points at a dead proxy whenever Persephone's own Tor is not ready, so another program on the Tor port
gets no request.

## Background

### Profiles

- `resolveProfileNetwork` (`editors/browser/BrowserProfileNetworkModel.ts`) reads the profile's `network` with `find(...)?.network`;
  no entry reads as `{ kind: "direct" }`. A page of an unknown name therefore browses the persistent partition
  `persist:browser-<name>` over the direct connection.
- Only one case is covered today: `desiredNetwork()` keeps `lastNetwork` for a live page whose entry was removed. A restored, moved,
  duplicated or new page of that name has no `lastNetwork` and goes direct.
- Ways to a page with a profile name, and whether the name can be missing from the list:

| Way | Code | Can be missing |
|-----|------|----------------|
| New page menus | `creatable-items.ts` | No (built from the list) |
| "Open in profile" link menu | `link-open-menu.ts` → `browserMode: "profile:X"` → `content/open-actions/browser.ts` | A menu built before the delete |
| Scripts and agents | `pages.showBrowserPage({ profileName })`, `pages.openUrlInBrowserTab`, link data `browserMode` | **Yes, any string** |
| Default profile setting | `openUrlInBrowserTab`, `sessionBrowserOptions` | Yes (hand-edited settings; `remove` resets it) |
| Board browser sessions | `sessionBrowserOptions` | No (refuses `profile-unknown`) |
| Web test `ctx.openBrowser` | `test-host/browser-helpers.ts` | No (refuses) |
| Session restore, duplicate, move to a window, reopen | `BrowserEditor.applyRestoreData` + `restore` | **Yes** |
| Bookmarks, links out of a page | they stay in their page or go through the rows above | As above |

- A profile cannot be renamed (`IBrowserProfiles` has no rename).
- **Ad hoc names are not a documented feature.** The guides (`agents/pages.md`, `mcp-setup/available-tools.md`,
  `web-app-tests/attached-runs-and-results.md`, `boards/browser-sessions.md`) say that names come from `settings.browserProfiles`; the
  test runner and board sessions refuse others. No integration test opens a page of a name that it did not add first (searched
  `profile:`, `profileName`, `persist:browser-` in `integration-test/`; bundled boards and `assets/` have no literal names). Today a
  typo, also a different case (`work` for `Work`), silently opens a direct session.
- `browserProfiles.remove` (`api/browser-profiles.ts`) empties the session first (`BrowserChannel.clearProfileData`) while open pages
  still run and can write again, then removes the entry.
- The partition is `persist:browser-<name || "default">`, and Electron names the folder by `profileStorageKey`
  (`shared/browser-partition.ts`): ASCII lower case, special characters percent-encoded, a trailing `/` dropped. So a profile named
  `default` (any case) **is** the built-in default's folder, and deleting it empties the built-in default's cookies, permissions and
  search history. `canAdd` refuses case duplicates but not `default`, and not `/` or `\`.
- `BrowserEditor.dispose` calls `clearCache`, and main's `clearCache` (`main/browser/browser-service.ts`) also removes
  `serviceworkers` and `cachestorage`: closing one page of a profile takes them away from its other open pages.

### Tor

- `TorService.setProxyForPartition` (`main/network/tor-service.ts`) always sets `socks5://127.0.0.1:<socksPort>`: at arm time, during
  bootstrap, after a failed start, for an ended session, and after the daemon died or was stopped. The webview mounts as soon as the
  route is `ready` (after arm), so a typed address reaches whatever program listens on that port.
- `browser-network-service.ts` already has a proxy that can never connect: `BLOCKED_PROXY_RULES = "socks5://127.0.0.1:0"`.
- `tor-src://`, `session-src` and `checkIp` are already gated by `isActiveTorPartition` (daemon running).
- `app.fetch` and boards with `tor: true` do not use these sessions: they get the port from `acquireFetch` only after the daemon is
  ready.

### Settings that were not read

- `resolveProfileNetwork` takes the built-in default and Incognito networks from `settings.get`, which holds the **defaults** (direct)
  while `appSettings.json` could not be read. `WatchedDataFile` knows this: `established` is false after a start that found the file
  locked or unreadable (any error but "no such file"), and becomes true at the first good read (it retries, 2 s doubling to 30 s). A
  later locked read keeps the last known values, which is fine.
- A damaged file at start is renamed aside, the defaults are used and a persistent warning says so (`api.settingsInvalidAtStart`);
  restored pages of the built-in default would load directly before the user has read it.
- No file (first start) or a blank file: the defaults are the user's settings.
- Tor reads only `tor.exe-path` and `tor.socks-port`. With defaults a Tor page is refused for the missing path (Windows) or starts
  our Tor on 9050; a taken port makes that start fail, and the session stays on the dead proxy. Nothing to change.

## Design

**Unknown settings mean no route.** `settings.routesKnown` (owner: `Settings`) is false while the file was not read, and for the rest
of the run of a window that set a damaged file aside at start, until another program writes the file again (the user restored it).
Then every profile, the built-in default and Incognito have no route. A missing or blank file is known. A restart after a damaged file
reads the new default file and browses with the defaults; the user was told.

Owners:

- "Does this profile exist" → `browserProfiles.exists(name)` (`api/browser-profiles.ts`).
- "Do two names share one data folder" → `sameProfileStorage(a, b)` (`shared/browser-partition.ts`).
- "No route for a missing profile" → `resolveProfileNetwork` returns `undefined`; `BrowserProfileNetworkModel` is the only caller.
- "A deleted profile's session" → `browserNetworkService.retire` (reuses `refuse`).
- "Which proxy a Tor session has" → one private method of `TorService`.
- The dead proxy string → `DEAD_PROXY_RULES` in `session-proxy.ts`.

### Order of a delete

1. `clearProfileData(partition)` as today. It fails → nothing changed, the user can try again.
2. Remove the entry (and reset the default profile). The pages of this window stop at once. Save the settings file now, so the other
   windows read it and stop their pages.
3. `clearProfileData(partition, true)`: main, inside the partition's serial queue, puts the session on the dead proxy
   (`mayHostGuest` becomes false), waits until no `webContents` uses the session (at most 10 s), and empties it again, which removes
   what the pages wrote after step 1. A profile of the same name made at once waits in the same queue for this to end.
4. Clear the permission decisions and the search history.

No new channel and no acknowledgement: main sees the guests of every window itself. The route does not change before step 3, so no step
sends anything directly.

A page stopped because its profile is missing does **not** resume by itself when a profile of that name is made: a new profile is
direct until its proxy is set. The user presses **Retry**.

## Implementation plan

### 1. `src/shared/browser-partition.ts`

Add after `profileStorageKey`:

```ts
/** True when the two names' sessions use one folder on disk. "" is the built-in default profile. */
export function sameProfileStorage(a: string, b: string): boolean {
    return (profileStorageKey(a) ?? a.toLowerCase()) === (profileStorageKey(b) ?? b.toLowerCase());
}
```

### 2. `src/renderer/api/browser-profiles.ts`

- Add to `IBrowserProfiles` and the object:

```ts
/** "" is the built-in default profile, which always exists. */
exists(name: string): boolean {
    return !name || settings.get("browser-profiles").some((profile) => profile.name === name);
},
```

- `canAdd`: also refuse `/`, `\` and the built-in default's folder.

```ts
canAdd(name: string): boolean {
    const trimmed = name.trim();
    return trimmed.length > 0 && !/[/\\]/.test(trimmed) && !sameProfileStorage(trimmed, "")
        && !settings.get("browser-profiles").some((profile) => profile.name.toLowerCase() === trimmed.toLowerCase());
},
```

- `add` stays (only Settings calls it, after `canAdd`).
- `IBrowserProfiles` also declares `sharesData(name: string): boolean`.
- Replace `remove`:

```ts
/** True when the profile's data folder is also another profile's, so deleting it must keep the data. */
sharesData(name: string): boolean {
    return ["", ...settings.get("browser-profiles").map((profile) => profile.name)]
        .some((other) => other !== name && sameProfileStorage(name, other));
},

async remove(name: string): Promise<void> {
    const partition = getPartitionString(name, false);
    const shared = browserProfiles.sharesData(name);
    // First, while the entry is there: a failure leaves the profile as it was.
    if (!shared) await ipcRenderer.invoke(BrowserChannel.clearProfileData, partition);
    // The open pages of the profile stop on this change, in every window.
    settings.set("browser-profiles", settings.get("browser-profiles").filter((profile) => profile.name !== name));
    if (settings.get("browser-default-profile") === name) settings.set("browser-default-profile", "");
    if (shared) return;
    try {
        await flushSettingsSave();
        // Main waits for the stopped pages to go, then empties what they wrote meanwhile.
        await ipcRenderer.invoke(BrowserChannel.clearProfileData, partition, true);
    } finally {
        await ipcRenderer.invoke(BrowserChannel.clearPermissionDecisions, name);
        await deleteSearchHistory(name);
    }
},
```

  Import `flushSettingsSave` from `./settings/settings` and `sameProfileStorage` from `../../shared/browser-partition`. The two
  `deleteSearchHistory` calls of today become this one.

### 3. `src/renderer/api/browser-sessions/session-browser-options.ts`

```ts
// before
if (profile.name !== undefined && !browserProfiles.list().some((entry) => entry.name === profile.name)) {
// after
if (profile.name !== undefined && !browserProfiles.exists(profile.name)) {
```

### 4. `src/renderer/editors/browser/browser-state.ts`

`BrowserRoute`, failed member (`reason` set: there is no route that could be applied):

```ts
| { status: "failed"; error: string; reason?: "missing-profile" | "unread-settings" };
```

### 5. `src/renderer/editors/browser/BrowserProfileNetworkModel.ts`

- `resolveProfileNetwork`:

```ts
/** ... `undefined`: the settings are not known or the profile is not in the list, so the page has no route. */
export function resolveProfileNetwork(profileName: string, isIncognito = false): BrowserNetwork | undefined {
    if (!settings.routesKnown || (!isIncognito && !browserProfiles.exists(profileName))) return undefined;
    // unchanged from here
}
```

- Delete `lastNetwork` and `desiredNetwork()`. Add `private stopped = false;` ("stopped for a missing profile; only Retry resumes").
- The settings watch: `if (!this.armed || this.stopped) return;`.
- `armProxy`:

```ts
this.armed = true;
const { profileName, isIncognito } = this.model.state.get();
const network = resolveProfileNetwork(profileName, isIncognito);
// Only a missing profile waits for Retry. Unread settings resume by themselves: what is read is the saved route.
this.stopped = !network && settings.routesKnown;
if (!network) {
    this.latest.cancel();      // an apply in flight writes nothing
    this.appliedKey = undefined;
    this.model.state.update((s) => {
        s.networkToken = "";
        s.networkLabel = "";
        s.route = settings.routesKnown
            ? { status: "failed", error: t("browser.profileMissing", { name: profileName }), reason: "missing-profile" }
            : { status: "failed", error: t("browser.settingsNotRead"), reason: "unread-settings" };
    });
    return;
}
```

  The rest is unchanged.
- `routed` (no route counts as routed):

```ts
get routed(): boolean {
    const s = this.model.state.get();
    return s.isTor || !!s.networkLabel || resolveProfileNetwork(s.profileName, s.isIncognito)?.kind !== "direct";
}
```

- Import `browserProfiles` from `../../api/browser-profiles`.

`imageRoute` and `sessionSource` need no change: a route that is not `ready` is closed.

### 6. `src/renderer/editors/browser/BrowserEditor.ts`

- `createNew`:

```ts
// before
if (route.status === "failed") throw new Error(t("browser.browserProxyOpenFailed", { error: route.error }));
// after
if (route.status === "failed") throw new Error(route.reason ? route.error : t("browser.browserProxyOpenFailed", { error: route.error }));
```

- `dispose`: the comment above `clearCache` becomes "Clear this profile's HTTP, code, shader and shared-dictionary caches"; remove the
  line about service workers of a moved page's target. The condition stays.

### 7. `src/main/browser/browser-service.ts`, `clearCache`

Remove `"serviceworkers", "cachestorage"` from `storages` (leaving `["shadercache"]`), and say in the comment that they are site data
that another open page of the profile uses.

### 8. `src/renderer/editors/browser/BrowserEditorView.ts`

`ProfileNetworkErrorViewProps` gets `reason?: "missing-profile" | "unread-settings"`. Keep the heading element in a field and set both texts in `sync`:

```ts
private sync(props): void {
    this.heading.textContent = props.reason ? props.error : t("browser.profileNetworkUnavailable");
    this.message.textContent = props.reason === "missing-profile" ? t("browser.profileMissingHelp")
        : props.reason === "unread-settings" ? t("browser.settingsNotReadHelp")
        : t("browser.profileNetworkRetryHelp", { error: props.error });
}
```

`syncNetworkError` passes `reason: state.route.reason` to the constructor and to `update`.

### 9. `src/renderer/editors/browser/BrowserNavigationModel.ts`, `navigate`

```ts
const { route } = this.model.state.get();
if (route.status === "failed") ui.notify(route.reason ? route.error : t("browser.routeNotReady"), "warning");
```

### 10. `src/renderer/editors/browser/browser-pages.ts`, `openUrlInBrowserTab`

(US-2586 changes the inheritance block above; keep these two additions after it.)

```ts
const named = options?.incognito ? undefined : options?.profileName;
// With unread settings the list is unknown: `createNew` then refuses with that reason.
if (named && settings.routesKnown && !browserProfiles.exists(named)) {
    ui.notify(t("browser.profileMissing", { name: named }), "error");
    return undefined;
}
```

In `matchesBrowser`, a stopped page takes no link (it would be lost without a message):

```ts
const route = editor.state.get().route;
if (route.status === "failed" && route.reason) return false;
```

Imports: `browserProfiles`, `t`.

### 11. `src/renderer/editors/settings/sections/BrowserProfilesSectionModel.ts`, `handleRemoveProfile`

```ts
t(browserProfiles.sharesData(name) ? "settings.deleteSharedProfileConfirmation" : "settings.deleteProfileConfirmation", { name }),
```

### 12. Messages (`src/shared/i18n/en/`)

| Key | Message | Note |
|-----|---------|------|
| `browser.profileMissing` (new) | `The browser profile "{name}" does not exist, so no page is loaded.` | `{name}` is the profile name. |
| `browser.settingsNotRead` (new) | `Persephone could not read its settings file, so the proxy settings are not known and no page is loaded.` | Also the reason a new page is not opened. |
| `browser.settingsNotReadHelp` (new) | `Free or restore appSettings.json, then retry. If a damaged file was set aside, a restart uses the default settings.` | Below the line above, with a Retry button. |
| `browser.profileMissingHelp` (new) | `Add the profile again in Settings → Browser Profiles, then retry.` | Below the line above, with a Retry button. |
| `settings.deleteProfileConfirmation` (changed) | `Delete profile "{name}"? Its open pages stop, and unsaved input in them is lost. All browsing data (cookies, storage, cache) for this profile will be permanently removed.` | unchanged note |
| `settings.deleteSharedProfileConfirmation` (new) | `Delete profile "{name}"? Its open pages stop, and unsaved input in them is lost. Its browsing data is shared with another profile and is kept.` | Confirmation; `{name}` is the profile name. |

All six go into every pack in `assets/languages/` at completion.

### 12a. `settings.routesKnown`

- `src/renderer/api/watched-data-file.ts`:

```ts
/** False while the file was not read: the value is a stand-in. */
get isRead(): boolean { return this.established; }
```

- `src/renderer/api/settings/settings.ts`:

```ts
/** A damaged file was set aside at start; cleared when a file written by someone else is read. */
private setAside = false;

/** False: the network settings are not the user's, so no browser page may use them. */
get routesKnown(): boolean {
    return this.file.isRead && !this.setAside;
}
```

  `messages.invalidAtStart` sets `this.setAside = true` before it returns the text (it is called only for that case).
  `applyFileValue` clears it when `origin === "reload"` (the app's own rewrite is an echo and does not arrive as a reload).
  `routesKnown` is not part of `ISettings` (scripts do not see it).

### 13. Main: retire a deleted profile's session

- `src/main/network/session-proxy.ts`: add
  `export const DEAD_PROXY_RULES = "socks5://127.0.0.1:0";` ("Nothing can listen on port 0: every request fails, none goes direct").
- `src/main/network/browser-network-service.ts`: delete `BLOCKED_PROXY_RULES`, use `DEAD_PROXY_RULES` in `refuse`, and add:

```ts
/** The profile was deleted: nothing more leaves its session, and `release` ends before a later `apply` of the partition. */
retire(partition: string, release: () => Promise<void>): Promise<void> {
    return this.changes.run(partition, async () => {
        await this.refuse(partition);
        await release();
    });
}
```

- `src/main/browser/empty-session.ts`: add:

```ts
/** Wait until no page of any window uses the session; gives up after `timeoutMs`. */
export async function waitForNoContents(ses: Session, timeoutMs: number): Promise<void> {
    const end = Date.now() + timeoutMs;
    while (webContents.getAllWebContents().some((c) => !c.isDestroyed() && c.session === ses) && Date.now() < end) {
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
}
```

- `src/main/browser/browser-service.ts`:

```ts
async clearProfileData(partition: string, deleted = false): Promise<void> {
    if (!isPersistentBrowserProfilePartition(partition)) { /* unchanged */ }
    const ses = sessionFor(partition);
    const empty = async (): Promise<void> => {
        const failures = await emptySession(ses);
        if (failures.length) throw new Error(failures.join("; "));
    };
    if (!deleted) return empty();
    await browserNetworkService.retire(partition, async () => {
        await waitForNoContents(ses, DELETED_PROFILE_PAGES_MS);   // const 10_000
        await empty();
    });
},
```

- `src/ipc/main/browser-handlers.ts`:
  `(_event, partition: string, deleted?: boolean) => browserService.clearProfileData(partition, deleted === true)`.

### 14. `src/main/network/tor-service.ts`: the real port only while our Tor is ready

- Add `private readonly endedPartitions = new Set<string>();`.
- Replace `setProxyForPartition` and add `repoint` and `stopDaemon`:

```ts
/** The SOCKS port only while our own daemon is ready: else another program on that port would get the requests. */
private async setProxyForPartition(partition: string): Promise<void> {
    this.proxiedPartitions.add(partition);
    const live = this.sidecar.isRunning && !this.endedPartitions.has(partition);
    await applySessionProxy(
        session.fromPartition(partition),
        live ? `socks5://127.0.0.1:${this.socksPort}` : DEAD_PROXY_RULES,
        PROXY_LOOPBACK_TOO,
    );
    this.routedPartitions.add(partition);
}

/** Every Tor session follows the daemon. One that cannot be moved is logged and must not fail the others. */
private async repoint(): Promise<void> {
    await Promise.all([...this.proxiedPartitions].map((p) => this.setProxyForPartition(p).catch((error: unknown) => {
        this.broadcastLog(`Could not apply the proxy to ${p}: ${errMessage(error)}`);
    })));
}

private stopDaemon(): void {
    if (this.sidecar.stop()) void this.repoint();
}
```

- `armPartition(partition: string)`: only `await this.setProxyForPartition(partition);`. Delete the `socksPort` parameter and the
  `this.socksPort = socksPort` line; update its doc comment and the comment of the `socksPort` field ("the port of the daemon that runs
  or is starting").
- `spawnDaemon`:

```ts
this.socksPort = port;
const starting = restart ? this.sidecar.restart(executable, args) : this.sidecar.start(executable, args);
// A restart has stopped the old daemon by now: its port is free, so every session leaves it.
if (restart) void this.repoint();
const result = await starting;
await this.repoint();
return result;
```

  The `if (result.success) { ... activePartitions ... }` block goes. The method stays synchronous up to the `sidecar` call.
- `onUnexpectedExit`: `void this.repoint(); this.broadcastStatus(...)`.
- `stopIfIdle` (both places) and the last lines of `runRestart`: `this.stopDaemon()` instead of `this.sidecar.stop()`.
- `privateSessionEnd().keepRoute`: after `activePartitions.delete`, add `this.endedPartitions.add(partition);`, then apply as today.
  Update the doc comment: an ended session stays on the dead proxy.
- `shutdown` is unchanged.

`src/ipc/main/tor-handlers.ts`: the arm handler becomes `(event, partition: string)` → `torService.armPartition(partition)`.
`src/renderer/editors/browser/BrowserTorModel.ts`, `armProxy`: delete the `socksPort` read and send
`ipcRenderer.invoke(TorChannel.arm, this.model.partition)`.

**What the page shows:** nothing new. While Tor starts, the Tor overlay with its log covers the page; after a failed start or a dead
daemon the overlay has **Reconnect**, and a page behind it shows Chromium's proxy error. Arming while our Tor runs still gets the real
port.

### 15. Guides

- `assets/guides/editors/browser/network-and-agent.md`, "Profiles and Incognito pages": deleting a profile stops its open pages in every
  window; a page of a profile that does not exist loads nothing; after adding the profile again press Retry. In the Tor paragraph: until
  Tor is connected, a Tor page sends nothing.
- `assets/guides/agents/pages.md`, `profileName` row: "Must be `""` or a name from `settings.browserProfiles`; another name opens
  nothing."
- `assets/guides/whats-new.md`, Bug Fixes of 5.0.26: one line for both halves.

## Tests

Write them first and see them fail on the unfixed code. All need `launch`.

### New

1. `browser/profiles/profiles.test.mjs`, **"a page of an unknown profile loads nothing"**. A `startRecordingServer`; a proxied profile
   made as in `withHistoryProfile`. Call `pages.openUrlInBrowserTab(url, { profileName: "us2590 none" })`, then with the proxied
   profile's name in lower case, then `pages.showBrowserPage({ profileName: "us2590 none", url })`; wait 2 s. Assert: no server hit, no
   new browser page, an alert that contains "does not exist". Unfixed: the server gets the requests.
2. Same file, **"deleting a profile stops its pages in every window"**. A profile without a proxy (so no request is needed to observe
   data); a page in each of two windows (the `moveToNewWindow` steps of the history test), `localStorage.setItem` in one. Delete the
   profile with `deleteProfile`. Assert in main: the count of `webContents` whose `session` is the partition's becomes 0. Then add the
   profile again, open a page: `localStorage.getItem` is `null`, and the count is 1 (the old pages did not resume). Press
   `[data-name="profile-network-retry"]` on the first page: its webview mounts. Unfixed: the count stays 2.
3. Same file, **"a profile named default cannot be added, and deleting an old one keeps the built-in data"**. Type `Default` into the
   "Profile name" input of Settings → Browser Profiles and press Enter: `browser-profiles` is unchanged. Then set the list to hold a
   profile `default` by setting (the built-in row is labelled "Default", so the name is unambiguous), write an item into
   `localStorage` of a built-in default page, close it, `deleteProfile(ctx, "default")`, open a built-in default page again: the item is there (remove it afterwards). Unfixed: the first assertion fails; the
   second fails too (the item is gone).
4. Same file, **"closing one page of a profile keeps the site's cache storage"**. Two pages of one profile; in one
   `caches.open("us2590").then((c) => c.put("/x", new Response("x")))`; close the other; wait 2 s; `caches.has("us2590")` is `true`.
   Unfixed: `false`.
5. `browser/tor/tor-port.test.mjs`, **"a Tor page sends nothing to a foreign program on the port"**. `foreign = startFakeSocks(answer)`,
   `installFakeTor(ctx, foreign.port, torrc)`; the foreign proxy stands for a program that is not our Tor.
   - torrc `while :; do /usr/bin/sleep 1; done` (never ready): open a Tor page, `editor.navigate("http://tor-port.test/starting")`,
     wait 2 s: `foreign.targets` is empty. Close the page, wait for Tor idle.
   - torrc `exit 1` (failed start): the same with `/failed`.
   Unfixed: both requests arrive.
6. Same file, **"a Tor page sends nothing to the port after Tor ended"**. torrc `echo "Bootstrapped 100%"`, `/usr/bin/sleep 8`,
   `exit 1`. Open a Tor page with `http://tor-port.test/first`, wait for that hit, wait until `main.tor.status` is not running, then
   navigate to `/after-exit`, wait 2 s: no `/after-exit` hit. Unfixed: it arrives.

7. `browser/profiles/profiles.test.mjs`, **"a window that cannot read the settings loads nothing"** (`launch`, `windows`). A
   restart is not usable (with a locked file the test app has no MCP server), so a new window reads the file. Set
   `browser-default-network` to a counting loopback proxy, wait until the file holds it, `lockFile(<userData>/data/appSettings.json,
   "None")`, move an empty page to a new window (`moveToNewWindow`), and in that window `pages.showBrowserPage({ url })` with a
   `startRecordingServer` address. Assert: no hit on the server or the proxy, no browser page in that window, an alert with "could not
   read its settings file". Release the lock, wait until the window's read retry has applied it (`windows[i].settings` reads the
   proxy), open `http://route-test.invalid/after` there: the proxy gets it. In `finally` release the lock, restore the setting and
   close the window. Unfixed: the server is hit directly.

The damaged-file case is not tested: it needs a restart, after which the rewritten default file may turn MCP off in the test app.

### Rewritten

- `browser/profiles/route.test.mjs`, "a deleted proxied profile's open page stays on its proxy" → **"a deleted proxied profile's open
  page stops"**. After `deleteProfile`: show the page; `profile-network-error` is visible and no `webview` is; `session.fetch` of
  `${PROXIED}/after` in main rejects; typing that address gives an alert with "does not exist"; `proxy.requests` has no `/after`.
  Duplicate the page, close the original: the copy shows the same panel. Unfixed: the webview stays and `/after` is requested.
- `browser/private-sessions/private-sessions.test.mjs`, "a closed Tor page's session stays on the proxy and is emptied" → **"a closed
  Tor page's session sends nothing and is emptied"**: both fetches of the held session are not `"answered"`, `socks.hits` has neither
  `/retired` nor `/x`, `direct.hits` is empty, no cookie. Unfixed: both are answered through the port.
- `browser/profiles/route.test.mjs`, "a Tor page whose route fails loads nothing until Reconnect": after Reconnect the webview can mount
  before Tor is ready and show the proxy error. Wait until `main.tor.status` is running with one active partition and the Tor overlay is
  gone, then type another address (typing the failed one again does not reload it) and wait for its hit. The injected `setProxy` failure still matches (arm happens while the first page's Tor runs).

Unchanged but relevant: both history tests in `profiles.test.mjs`, the delete test of `permissions/profile-keys.test.mjs`, both tests of
`tor-port.test.mjs`.

Not tested: the restart window of the daemon (same method as the tests above, no stable moment to observe) and a failure of the second
emptying.

### Results

| Test | Before the fix | After the fix |
|------|----------------|---|
| 1. a page of an unknown profile loads nothing | Fails: hits `/case /unknown /shown`, 3 new pages, no alert | Passes |
| 2. deleting a profile stops its pages in every window | Fails: the count stays 2 | Passes |
| 3. a profile named default … | Fails in both halves: `Default` is added, the built-in item is gone | Passes |
| 4. closing one page keeps the cache storage | Fails: `caches.has` is `false` | Passes |
| 5. a Tor page sends nothing to a foreign program | Fails: `/starting` and `/failed` arrive | Passes |
| 6. a Tor page sends nothing after Tor ended | Fails: `/after-exit` arrives | Passes |
| 7. a window that cannot read the settings | Fails: the server is hit, a browser page opens, no alert | Passes |
| rewritten: a deleted proxied profile's open page stops | Fails: no panel, webview stays, fetch answered, `/after` requested | Passes |
| rewritten: a closed Tor page's session sends nothing | Fails: both fetches answered through the port | Passes |
| rewritten: Tor page whose route fails … until Reconnect (guard) | Passes | Passes |

Both existing tests of `tor-port.test.mjs` pass after the fix (0 skipped).

In test 3 the default profile is moved to a later row for the delete, because its "default" badge reads like the name of the row.

Implementation note: the profile check of US-2586's same-route link (`sameRouteOptions` in `browser-pages.ts`) calls
`browserProfiles.exists` too, so the check has one owner.

## Edge cases

| Case | What happens |
|------|--------------|
| A page is loading while its profile is deleted | The route becomes `failed`, a pending apply is cancelled, the webview is removed |
| New page of the profile while it is being deleted | Refused with `browser.profileMissing` |
| Same name added again at once | Its `apply` waits behind the retire and emptying; old stopped pages wait for Retry |
| Second window has not read the settings yet | Its requests fail on the dead proxy; main waits for its pages (10 s), then empties |
| A window never drops its pages | After 10 s main empties anyway; the session stays on the dead proxy |
| Popups of a deleted profile's page | Destroyed with their guest (`closeOwned`) |
| Restore, duplicate, move, reopen of a missing profile | Page with tabs kept, panel, no webview |
| Settings file locked or not permitted at start | Every profile and Incognito: no route, panel or refusal; re-arms when the read succeeds and the network settings differ from the defaults, else Retry |
| Settings file damaged at start | The same for that window until the user restores the file or restarts; windows opened later read the new default file |
| No settings file, or a blank one | Defaults are known: direct |
| File locked while running | The last read values stay in use |
| Profile removed by editing the file or by `app.settings.set` | Pages stop; the data stays on disk, as today |
| First emptying fails | Nothing changed; "Failed to delete profile" |
| Second emptying fails | The entry is gone, the error is shown; permissions and history are still cleared. Add and delete the profile again to retry |
| App quits between entry removal and the second emptying | Only what pages wrote since the first emptying stays |
| Other profiles | Every step takes one partition string; names that share a folder skip all data steps |
| Downloads running in a deleted profile | They fail on the dead proxy |
| Tor: duplicate or move | Armed on the dead proxy unless our Tor runs; Reconnect starts Tor |

## Concerns (resolved)

- **Order differs from the epic text in one point:** the data is also cleared *before* the entry goes (step 1), so that a failure
  leaves the profile in place, as today. The clearing that counts is after the pages stopped (step 3). The dead proxy is set in step 3,
  not before step 2: until then each page is still on its configured route, so nothing can leak.
- **A profile named "default" that exists already** keeps sharing the built-in default's data; only its delete is made harmless.
  "Clear data" on its row still clears the built-in default's data, which is what sharing means.
- **Tor binding:** the rule relies on Tor failing to start when the port is taken (Tor treats a listener that cannot bind as fatal), so
  "bootstrapped" means that the port is ours.
- **The port after Tor dies:** between the exit and the `setProxy` calls another program would have to take the port within
  milliseconds; accepted.
- **Damaged file, decision:** refusing for the run costs a user without any proxy one restart after a typo; loading restored pages
  directly before the warning is read is the worse outcome. The text of `api.settingsInvalidAtStart` is unchanged.
- **Scripts and agents:** `openUrlInBrowserTab` returns `null` and `showBrowserPage` opens nothing for an unknown name; the reason is an
  app alert (`ui.alerts`), as for a broken proxy today.
- **US-2586 / US-2587** also touch `browser-pages.ts`, `BrowserEditor.ts` and `BrowserEditorView.ts`: implement after them. A link from
  a routed page whose profile is missing is refused by step 10.

## Acceptance criteria

- [ ] No way opens a page of an unlisted profile with a request; the user reads that the profile does not exist.
- [ ] Deleting a profile stops its pages in every window; its data is empty afterwards; other profiles' data is untouched.
- [ ] A page stopped for a missing profile loads again only after Retry.
- [ ] While the settings are not known, no profile and no Incognito page loads anything, and the page says why.
- [ ] `default`, `/` and `\` cannot be used for a new profile; deleting an old `default` keeps the built-in data.
- [ ] Closing a page keeps the profile's service workers and cache storage.
- [ ] No Tor session points at the SOCKS port unless Persephone's Tor is ready.
- [ ] `npm run typecheck`, `npm run lint`, `npm run guides:check`; the new and rewritten tests pass.

## Files changed

| File | Change |
|------|--------|
| `src/shared/browser-partition.ts` | `sameProfileStorage` |
| `src/renderer/api/watched-data-file.ts`, `settings/settings.ts` | `isRead`, `routesKnown` |
| `src/renderer/api/browser-profiles.ts` | `exists`, `sharesData`, `canAdd`, new `remove` order |
| `src/renderer/api/browser-sessions/session-browser-options.ts` | Uses `exists` |
| `src/renderer/editors/browser/browser-state.ts` | `reason` on a failed route |
| `src/renderer/editors/browser/BrowserProfileNetworkModel.ts` | No route for a missing profile |
| `src/renderer/editors/browser/BrowserEditor.ts` | Refusal text, comment |
| `src/renderer/editors/browser/BrowserEditorView.ts` | Panel texts |
| `src/renderer/editors/browser/BrowserNavigationModel.ts` | Warning text |
| `src/renderer/editors/browser/browser-pages.ts` | Refuse an unknown name; a stopped page takes no link |
| `src/renderer/editors/browser/BrowserTorModel.ts` | Arm without a port |
| `src/renderer/editors/settings/sections/BrowserProfilesSectionModel.ts` | Question text |
| `src/shared/i18n/en/browser.ts`, `settings.ts`, `assets/languages/*` | Messages |
| `src/ipc/main/browser-handlers.ts`, `tor-handlers.ts` | `deleted` flag; arm arguments |
| `src/main/browser/browser-service.ts`, `empty-session.ts` | Delete of a profile's session; `clearCache` keeps site data |
| `src/main/network/browser-network-service.ts`, `session-proxy.ts`, `tor-service.ts` | `retire`, dead proxy, Tor rule |
| `assets/guides/…` (three pages) | Text |
| `doc/architecture/browser-editor.md` | Profile network, Tor arming and ended sessions, cache cleanup (by `/document`) |
| `doc/tasks/backlog.md` | Remove the "Tor pages send requests to a foreign program" row and the "profile named default" item |
| `integration-test/tests/browser/{profiles,tor,private-sessions}/…` | Tests |

## Files that need no change

`browser-partition-policy.ts`, `session-partitions.ts`, `private-session.ts`, `guest-registration.ts`, `session-src-protocol.ts`,
`tor-src-protocol.ts`, `tor-torrc.ts`, `sidecar-process.ts`, `browser-ipc.ts` (no new channel), `creatable-items.ts`,
`link-open-menu.ts`, `content/open-actions/browser.ts`, `browser-search-history.ts`, `browser-profile.ts`, `open-session-page.ts`,
`test-host/browser-helpers.ts`. No `window.persephone` change, so `BOARD_BRIDGE_VERSION` stays.
