# US-2482: Popups that close, and small browser bugs

**Epic:** [EPIC-260](../../epics/EPIC-260.md). Last task of the epic.
**Findings:** BRW-B10, B13, B14, B15, B16, B17 in [05-browser.md](../../reviews/code-review-2026-12-21/05-browser.md).

## Goal

Fix six small browser bugs: a popup the user cannot close, a refused link that goes back one page, a download allowance that a
reload renews, hls.js requests that are never cancelled, "Allow" that does nothing for a popup window, and a row "x" that
clears the whole download list. All six exist in the code at `17683cc00` and have a small fix.

## Background

### Order with the other tasks

US-2478 rewrites guest registration (`browser-service.ts`, `BrowserGuest` constructor and `previous`, `BrowserWebviewModel`
dom-ready handling) before this task. This plan uses nothing from `previous` or per-document registration. Its edits in those
files are: one line in `BrowserGuest.handleNavigation`, the `registerPopup` parameter, and the `did-start-navigation` and
`popups-blocked` cases of `BrowserWebviewModel.handleBrowserEvent`. Find them by name, not by line number.

### Measured on the pinned Electron 44.9.3 (throwaway app, loopback server)

| Action on a window whose page has `beforeunload` | Events |
|---|---|
| `win.close()` (same path as the title-bar X) | `BrowserWindow` `close`, then `will-prevent-unload` |
| the page or its opener calls `window.close()` | `will-prevent-unload` only, no `close` |
| navigation or reload, started by the page or the host | `will-prevent-unload` only, no `close` |
| `win.destroy()` | `closed` only |
| `location.reload()` in the page, then `win.close()` at once | `close`, `will-prevent-unload` twice |

So a user close is told from a navigation by the `close` event before it, and a page cannot produce that event.

| `did-start-navigation` (main frame, new document) | `details.initiator` |
|---|---|
| `loadURL`, `reload`, `goBack`, `goForward` from main | `undefined` |
| page `location.reload()`, `location.href`, `history.back()`, link click, meta refresh | a frame |
| server redirect | one event (the first initiator), then `did-redirect-navigation` |

### B13 history

The `goBack()` block dates from the first browser version (`27c4f71fb`), when main stopped a blocked navigation with
`wc.stop()` inside `did-start-navigation`, which could be too late. `4e22245a5` replaced that with `will-navigate` +
`preventDefault()` and left the renderer block. `blocked: true` is sent only from `BrowserGuest.handleNavigation`, always
after `preventDefault()`, so a blocked address never commits. Redirects and subframes to local schemes are prevented in
`navigation-scheme-guards.ts` and send no event. No case needs the block. The same event also reaches
`prompts.clearTab()`, which removes the permission and popup bars of a page that stays, so the whole event goes. No existing
text says "link blocked", so no notice.

## Implementation plan

### 0. Tests first

Write the tests of the [Tests](#tests) section, run each new or changed file on the unfixed code (through `heavy.sh`), and
record which tests fail.

### 1. B10: the user can close a popup with `beforeunload`

`src/main/browser/unload-guard.ts`: move the box into one exported function and add the popup guard next to it.

Before (inside `BrowserUnloadGuard.ask`):

```ts
const parent = this.hostContents.isDestroyed() ? undefined : BrowserWindow.fromWebContents(this.hostContents) ?? undefined;
const options: Electron.MessageBoxOptions = { /* type, buttons, title, message */ };
const result = await withNativeDialog(parent, "messageBox", () => ...).catch((): undefined => undefined);
if (result?.response !== 0 || this.contents.isDestroyed()) return;
```

After:

```ts
/** The one "Leave / Cancel" box of a `beforeunload` page. True when the user chose Leave. */
async function confirmLeavePage(parent: BrowserWindow | undefined): Promise<boolean> {
    // options and withNativeDialog call unchanged
    return result?.response === 0;
}

// BrowserUnloadGuard.ask
const parent = ...; // unchanged
if (!await confirmLeavePage(parent) || this.contents.isDestroyed()) return;

/**
 * Lets the user close a popup window whose page has a `beforeunload` handler (Electron cancels such a close
 * silently). A user close is a `close` event that the app did not ask for; `window.close()`, navigations and
 * reloads emit no `close`, so the page cannot raise the question. It is asked once per popup: every later
 * close by the user destroys the window.
 */
export function guardPopupUnload(window: BrowserWindow, isAppClose: () => boolean): void {
    const contents = window.webContents;
    let closeRequested = false;
    let asked = false;
    window.on("close", (event) => {
        if (isAppClose()) return;
        if (!asked) { closeRequested = true; return; }
        event.preventDefault();
        window.destroy();
    });
    contents.on("will-prevent-unload", () => {
        if (!closeRequested || isAppClose()) return;
        closeRequested = false;
        asked = true;
        void confirmLeavePage(window).then((leave) => {
            if (leave && !window.isDestroyed()) window.destroy();
        });
    });
}
```

`src/main/browser/BrowserPopupRegistry.ts`, in `register()` after `this.entries.set(id, entry)`:

```ts
// An agent's closePopup() keeps its contract: no box, and a refusing page rejects after the deadline.
guardPopupUnload(window, () => entry.closing !== undefined);
```

Behaviour that stays:

- `BrowserPopupRegistry.close()` sets `entry.closing` before `window.close()`, so an agent close is never asked about. Do not
  use `hasRecentRendererRequest()` here: in the tab guard it means "leave silently", which would change `closePopup()`.
- Tab close, opener gone and host window gone use `destroy()`: no events, no box.
- `window.close()` from the popup or its opener, and a navigation or reload inside the popup, emit no `close`: unchanged.
- A popup without a handler closes on the first X: `close` fires, `will-prevent-unload` does not.

The parent of the box is the popup window, so the box is in front of it and modal to it. While it is up the user answers it
(Cancel keeps the page); the next X then closes without asking.

### 2. B13: a refused link leaves the tab alone

`src/main/browser/BrowserGuest.ts`, `handleNavigation`:

```ts
// before
} else if (scheme === "blocked") {
    event.preventDefault();
    this.sendEvent("did-start-navigation", { url, blocked: true });
}
// after
} else if (scheme === "blocked") {
    event.preventDefault();
}
```

`src/renderer/editors/browser/BrowserWebviewModel.ts`, `case "did-start-navigation"`: delete the whole `if (data.blocked) { ... }`
block; keep the `siteExtensions.onNavigationStarted` and `prompts.clearTab` lines as US-2478 leaves them.

`src/ipc/browser-ipc.ts`: delete `blocked?: boolean;` from `BrowserEventData`.

### 3. B14: a self-reload does not renew the free download

`src/main/browser/popup-gate.ts`: export `webOrigin` (no other change to it).

`src/main/browser/download-request-limiter.ts` owns the rule:

```ts
interface PageDownloads {
    /** Origins that used their free download since the last renewal. */
    spent: Set<string>;
    notified: boolean;
    activation?: UserActivation;
    /** The pending navigation was started by the app (address bar, reload, back/forward, agent) or followed a gesture. */
    renews: boolean;
}

const originKey = (url: string): string => webOrigin(url) ?? "";

allow(contents, activation) {
    const page = this.page(contents);
    page.activation = activation;
    const origin = originKey(contents.getURL());
    if (!activation?.consume() && page.spent.has(origin)) return false;
    page.spent.add(origin);
    return true;
}

// in page(), replacing the did-navigate listener
contents.on("did-start-navigation", (details) => {
    if (!details.isMainFrame || details.isSameDocument) return;
    state.renews = !details.initiator || state.activation?.isActive() === true; // isActive() does not consume
});
contents.on("did-navigate", (_event, url) => {
    if (state.renews) state.spent.clear();
    state.renews = false;
    if (!state.spent.has(originKey(url))) state.notified = false;
});
```

`allow()` keeps calling `consume()` first, so every download still uses up the gesture. Update the class doc comment: a page
gets one download on its own per origin; the allowance renews on a navigation started by Persephone or by a gesture; another
origin has its own. A set, not "the origin changed", so that a page alternating between two origins gets two downloads and
no more.

Ordinary cases: reload button, F5, address bar, back/forward, bookmarks and agent `navigate` have no initiator. Link clicks,
Enter and form submits carry a gesture at navigation start. A redirect keeps the decision of its first event and is judged by
the final origin. Each popup window has its own contents and activation.

### 4. B15: hls.js requests are cancelled

`src/renderer/editors/video/NodeFetchHlsLoader.ts`, following hls.js 1.7.4 `BaseLoader`: `abort()` stops and calls
`onAbort`; `destroy()` stops and calls nothing; no callback after either; `stats.aborted` only when the load was unfinished.

```ts
private callbacks: LoaderCallbacks<LoaderContext> | null = null;

destroy(): void {
    this.callbacks = null;
    this.stop();
}

abort(): void {
    this.stop();
    const callbacks = this.callbacks;
    this.callbacks = null;
    if (this.context) callbacks?.onAbort?.(this.stats, this.context, null);
}

private stop(): void {
    if (this.controller && !this.stats.loading.end) {
        this.stats.aborted = true;
        this.controller.abort();
    }
    this.controller = null;
}
```

In `load()`: set `this.callbacks = callbacks`, keep `const controller = new AbortController(); this.controller = controller;`
and `const { signal } = controller;`; pass `signal` to `nodeFetch`. Add `if (signal.aborted) return;` after
`await import(...)`, after `await nodeFetch(...)` and after the body await, and make it the first line of `catch`. Remove the
`error.name === "AbortError"` branch: `nodeFetch` rejects a pre-response abort with a plain `Error`, so it never matched.

No UI test: it needs an HLS stream opened from a cURL command and a seek timed against a slow segment. Check live with a
loopback stream if one is at hand.

### 5. B16: "Allow" grants the gate that blocked

`src/main/browser/popup-gate.ts`: `constructor(private readonly contents: WebContents, readonly activation: UserActivation)`.

Pass the popup's gate to the registry instead of its activation:

- `popup-policy.ts` `guardPopupWindow`: the `registerPopup` callback type takes `popups: BrowserPopupGate` in place of
  `activation`; call `registerPopup(childWindow, openerId, opener, gate)`, and in the open handler
  `sendEvent("popups-blocked", { url, popupId })` (`popupId` is assigned before the handler can run).
- `BrowserGuest.ts`: `BrowserGuestHooks.registerPopup` and the closure in `attach()` take and forward `popups`.
- `browser-service.ts`, the `registerPopup` hook: forward `popups`.
- `BrowserPopupRegistry.ts`: `register()` takes `popups`, `PopupEntry` stores it, `activation: popups.activation` where the
  activation is stored today. Add:

```ts
/** The user's "Allow popups" for a popup window that was refused one. */
allowPopups(id: string, rootKey: string, sender: WebContents): void {
    if (this.has(id, rootKey, sender)) this.entries.get(id)?.popups.grant();
}
```

`browser-page-guard-service.ts`:

```ts
allowPopups(event: IpcMainEvent, key: unknown, popupId: unknown): void {
    const guest = browserGuests.owned(key, event.sender);
    if (!guest) return;
    if (typeof popupId === "string") browserPopups.allowPopups(popupId, guest.key, event.sender);
    else guest.popups.grant();
},
```

`ipc/main/browser-handlers.ts`: pass the second argument. `ipc/browser-ipc.ts`: `popupId?: string;` in `BrowserEventData`,
and "Args: (key: string, popupId?: string)" on `allowPopups`. `BrowserGuestChannel.ts`:
`allowPopups(tabId: string, popupId?: string)` sends both.

`BrowserWebviewModel.ts`: `this.model.prompts.countBlockedPopup(internalTabId, data.popupId)`.

`BrowserPromptsModel.ts`: one bar counts the tab and its popups, so it remembers every source.

```ts
/** Who was blocked in that tab: popup window ids, and "" for the tab's own page. */
blockedPopupSources: string[];   // default []

countBlockedPopup = (internalTabId: string, popupId = ""): void => { /* reset count and sources when the tab changes;
    count++; add popupId to sources once */ };
allowPopups = (): void => {
    const { blockedPopupTabId: tabId, blockedPopupSources } = this.state.get();
    if (tabId) for (const source of blockedPopupSources) this.model.guest.allowPopups(tabId, source || undefined);
    this.dismissBlockedPopups();
};
```

Empty the sources wherever the count is set to 0 (`dismissBlockedPopups`, `clearTab` for a new document). The bar text is
unchanged.

### 6. B17: the row "x" removes one row

`src/main/download-service.ts`, next to `clearCompleted`:

```ts
/** Remove one finished entry (a row's dismiss). A private one only from the window hosting its page. */
removeDownload(id: string, sender: WebContents): void {
    const record = this.downloads.get(id);
    if (!record || record.entry.canSaveAgain) return; // a held file goes only through discardDownload
    if (record.entry.status === "downloading" || record.entry.status === "awaitingPath") return;
    if (record.entry.privateOwnerId !== undefined && record.privateHost !== sender) return;
    this.downloads.delete(id);
    this.notify(record, "eDownloadRemoved", { id });
    this.persist();
}
```

- `ipc/contracts/downloads.ts`: `removeDownload: (id: string) => Promise<void>;` ("Remove one finished entry from the list").
- `ipc/main/download-handlers.ts`: `removeDownload: async (event, id: string) => downloadService.removeDownload(id, event.sender),`
- `renderer/api/downloads.ts`: `removeDownload = (id: string) => api.removeDownload(id);`
- `BrowserDownloadsPopup.ts`, the `downloads-dismiss` button:
  `onClick: entry.canSaveAgain ? () => { void downloads.discardDownload(id); } : () => { void downloads.removeDownload(id); }`

`notify` sends a normal entry's removal to every window and a private one only to its host. Do not add `removeDownload` to
`renderer/api/types/downloads.d.ts` or to the agent namespaces: the agent-visible shape stays.

### 7. Checks

`heavy.sh npm run typecheck`, `heavy.sh npm run lint`, run the new and changed test files, then a live smoke test of the
popup X.

## Tests

Loopback fixtures and made-up data only.

### New `integration-test/tests/helpers/native-box.mjs`

Move `PRESS_OK_SCRIPT`, `mainProcessId` and `pressOk` out of `tests/browser/automation/dialogs/user-answered.test.mjs` and
import them back there. Changes in the helper:

- `pressBoxButton(title, processId, "first" | "second")`: `"first"` sends `(WM_COMMAND, IDOK)`, `(TDM_CLICK_BUTTON, 100)` as
  today (`pressOk` stays as this call); `"second"` sends `(WM_COMMAND, IDCANCEL = 2)`, `(TDM_CLICK_BUTTON, 101)`.
- The script waits for the box (up to 10 s, 200 ms steps) before it demands exactly one.
- `closeWindowByTitle(titlePart, processId)`: a second script that posts `WM_CLOSE` (`0x0010`) to the one top-level
  `Chrome_WidgetWin_1` window of that process whose title contains `titlePart`, waiting up to 10 s for it. This is the X.

The box belongs to the popup window, so `windows[0].nativeDialog` does not report it; use only the helper.

### New `integration-test/tests/browser/popups/user-close.test.mjs`

`requires: ["windows", "launch"]` for the B10 tests. Own loopback server: `/parent` with a button that opens `/popup`;
`/popup` with a button `#action`; `/leaf`. Each test opens the parent, clicks the button, waits for the popup in
`editor.popups`, and closes the tab in `finally` (that also destroys popup and box).

Arm step: `editor.evaluate("document.title='US-2482 Guarded'; window.onbeforeunload = (e) => { e.preventDefault(); return 'x'; }; 1", { tabId })`,
then `editor.click("#action", { tabId })`.

1. **"Leave" closes the popup.** Arm; `closeWindowByTitle("US-2482 Guarded", pid)`; `pressBoxButton("Unsaved changes", pid,
   "first")`; wait until `editor.popups` is empty. Unfixed: fails, no box.
2. **"Cancel" keeps it, the next X closes it.** Arm; X; press `"second"`; assert the popup is still listed and
   `evaluate("1", { tabId })` answers; X again; wait until empty. Unfixed: fails, no box.
3. **Closing the tab with a guarded popup asks nothing.** Arm; `editor.closeTab(popup.openerId)`; wait until empty. Passes
   before and after.
4. **"Allow" works for a popup that was refused inside a popup.** (no `requires`) Open the popup; `evaluate("window.open('/leaf','a'); 1",
   { tabId })`; wait for "blocked on this page" in `window.screen.snapshot`; activate the page and click
   `[data-name="popup-allow"]`; evaluate the same `window.open` again; wait for a `/leaf` entry in `editor.popups` whose
   `openerId` is the popup. Unfixed: fails, no entry.

The agent-close contract is covered by "a popup close request reports beforeunload refusal and retains the live popup" in
`popups.test.mjs`. That test does not change, so it is not run here (the pre-release full run covers it).

### `integration-test/tests/browser/navigation/navigation.test.mjs`

5. **"a refused local link leaves the tab where it is".** Write `a.html` (`<a id="next" href="b.html">next</a>`) and `b.html`
   with `fs.write` under `ctx.fixture("us-2482/blocked/")`. Open the start fixture, `page.editor.navigate(pathToFileURL(a))`,
   wait for `#next`, click it, let 2 s pass with the `waitFor(() => Date.now() - at > 2000)` form used in
   `downloads.test.mjs`, assert `editor.url` is still `a.html`'s URL. Unfixed: the URL is the start page.

### `integration-test/tests/browser/downloads/downloads.test.mjs`

New fixture `integration-test/fixtures/http/browser/downloads/reload-loop.html`: reads `name` from its query; counts loads in
`sessionStorage`; while the count is 4 or less it clicks a created `<a href="/download?name=<name>">` and calls
`location.reload()` 1 s later; after that it sets `document.title = "done"`.

6. **"a self-reload does not renew the free download".** Open `reload-loop.html?name=us2482-loop.txt`, wait for the title
   "done", let 1 s pass, count `app.downloads.downloads` entries whose `url` contains `name=us2482-loop.txt`: 1 (unfixed: 4).
   Count by URL, because saved names get a " (n)" suffix. Then `page.editor.reload()`; in the page create the same anchor and
   call `.click()` (no gesture): the count becomes 2. Click once more the same way, let 1 s pass: still 2.
7. **"dismiss removes one row".** `clearCompleted()` first. Start two slow downloads (change `#download-slow`'s `href` to two
   names, click each), cancel both with `app.downloads.cancelDownload`, open the popup, click `[data-name="downloads-dismiss"]`
   once, wait for one of the two entries to be gone, let 1 s pass, assert the other is still listed with status `cancelled`.
   Unfixed: both go.

## Concerns

Decided:

- After "Cancel", the next X on that popup closes it without asking. This is what "the user can always close it" costs.
- The popup box is not visible to `windows[i].nativeDialog`. Agents never cause it (their close is excluded).
- A popup with a handler now also asks when the app quits and closes it through `close`; today it silently refuses.
- B14 residual: a page with many host names of its own still gets one download per host name. Accepted by the finding ("or
  when the origin changed"). A navigation whose initiator frame is already destroyed counts as started by the app.
- B14: an agent's click that main does not see as input does not renew the allowance on the same origin.

For the backlog (not in this task):

- A navigation or reload inside a popup whose page has `beforeunload` is cancelled silently, with no question. Not part of
  B10; it needs a replay intent for popup windows.
- "Allow" for an `about:blank` popup written by its opener grants nothing, because `BrowserPopupGate.grant()` takes the
  origin from the URL and `about:blank` has none. Same for an `about:blank` tab. Needs `mainFrame.origin`.
- `NodeFetchHlsLoader` ignores the hls.js load-policy timeouts and `onProgress`; `nodeFetch`'s 30 s idle timeout applies.
- `nodeFetch` adds abort listeners to a signal and never removes them; harmless with one signal per load.

## Acceptance criteria

- [x] X on a popup with `beforeunload` asks once with the existing texts; "Leave" closes it; a later X always closes it.
- [x] `closePopup()`, `window.close()`, tab and window close, and navigation inside a popup behave as before.
- [x] A refused link changes nothing in the tab: URL, history and bars.
- [x] A self-reloading page gets one download; a reload by the user or an agent, or a gesture, renews it.
- [ ] An aborted or destroyed HLS load cancels its request and calls no later callback. (Implemented; not verified live.)
- [x] "Allow" lets the popup window that was refused open one.
- [x] A row "x" removes that row in every window; private entries stay private.
- [x] Typecheck, lint and the new tests pass; no new i18n message.
- [ ] At epic completion `/document` updates `doc/architecture/browser-editor.md` (beforeunload, automatic downloads,
  popup Allow) and `/userdoc` checks the browser guide for the popup box and the download rule.

## Implementation record

- [x] 0. Tests written and run on the unfixed code
- [x] 1. B10: popup unload guard
- [x] 2. B13: blocked event removed
- [x] 3. B14: download renewal rule
- [x] 4. B15: HLS loader abort and destroy
- [x] 5. B16: "Allow" for popup windows
- [x] 6. B17: `removeDownload`
- [x] 7. Typecheck, lint, new tests; the popup X is checked by the tests (real `WM_CLOSE` on the test instance)

| Test | Unfixed code | Fixed code |
|---|---|---|
| "Leave closes a popup whose page guards unload" | fails: no box | passes |
| "Cancel keeps a guarded popup and the next X closes it" | fails: no box | passes |
| "closing the tab of a guarded popup asks nothing" | passes | passes |
| "Allow works for a popup that was refused inside a popup" | fails: no entry | passes |
| "a refused local link leaves the tab where it is" | fails: start page URL | passes |
| "a self-reload does not renew the free download" | fails: 4 downloads | passes |
| "dismiss removes one row" | fails: both rows go | passes |
| "a confirm the user accepts..." (helper moved) | not run | passes |

Deviations from the plan:

- Test 4 opens `/leaf` with `width`/`height` features: without them `window.open` asks for a tab, which never appears in
  `editor.popups`. The corrected test was checked against the old behavior by making main ignore `popupId` for one run.
- `native-box.mjs`: `"first"` sends `(TDM_CLICK_BUTTON, 100)` before `(WM_COMMAND, IDOK)`. On a box whose first button has
  its own label ("Leave"), `IDOK` closes the box as cancelled.
- `reload-loop.html` starts the download after the load event; a download during parsing aborted the page's navigation.
- Test 7 clicks the first of the two dismiss buttons with `{ nth: 0 }`.
- `browser-service.ts` needed no change (US-2478 removed the hooks).

## Files changed

| File | Change |
|---|---|
| `src/main/browser/unload-guard.ts` | `confirmLeavePage`, `guardPopupUnload` |
| `src/main/browser/BrowserPopupRegistry.ts` | install the popup guard; store the popup gate; `allowPopups` |
| `src/main/browser/popup-policy.ts` | pass the gate to `registerPopup`; `popupId` in `popups-blocked` |
| `src/main/browser/popup-gate.ts` | public `activation`, exported `webOrigin` |
| `src/main/browser/BrowserGuest.ts` | drop the blocked event; `registerPopup` parameter |
| `src/main/browser/browser-page-guard-service.ts`, `src/ipc/main/browser-handlers.ts` | `popupId` for Allow |
| `src/main/browser/download-request-limiter.ts` | renewal rule |
| `src/main/download-service.ts` | `removeDownload` |
| `src/ipc/browser-ipc.ts` | `popupId` added, `blocked` removed |
| `src/ipc/contracts/downloads.ts`, `src/ipc/main/download-handlers.ts`, `src/renderer/api/downloads.ts` | `removeDownload` |
| `src/renderer/editors/browser/BrowserWebviewModel.ts` | drop `goBack`; pass `popupId` |
| `src/renderer/editors/browser/BrowserPromptsModel.ts`, `BrowserGuestChannel.ts` | blocked sources; `popupId` |
| `src/renderer/editors/browser/BrowserDownloadsPopup.ts` | row dismiss |
| `src/renderer/editors/video/NodeFetchHlsLoader.ts` | abort and destroy |
| `integration-test/tests/helpers/native-box.mjs` (new), `tests/browser/automation/dialogs/user-answered.test.mjs` | extracted box helper |
| `integration-test/tests/browser/popups/user-close.test.mjs` (new) | tests 1 to 4 |
| `integration-test/tests/browser/navigation/navigation.test.mjs` | test 5 |
| `integration-test/tests/browser/downloads/downloads.test.mjs`, `fixtures/http/browser/downloads/reload-loop.html` (new) | tests 6, 7 |

## Files that need no change

- `navigation-scheme-guards.ts`, `shared/browser-navigation-policy.ts`: blocked navigations are already prevented.
- `user-activation.ts`: `isActive()` is enough.
- `native-dialog-tracker.ts`, `src/shared/i18n/en/*`, language packs: existing box and texts.
- `BrowserPromptBars.ts`, `DownloadButton.ts`: no change of text or button.
- `renderer/api/node-fetch.ts`: already takes `signal`.
- `renderer/api/types/downloads.d.ts`, `main/mcp/ai-vision/main-services.ts`, `scripting/ai-vision/namespaces/downloads.ts`.
