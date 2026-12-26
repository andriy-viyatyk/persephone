# US-2587: One "document left" signal per tab; crashed pages; the find bar

**Epic:** [EPIC-278](../../epics/EPIC-278.md) · **Findings:** BRW2-2, BRW2-B5, BRW2-B7, BRW2-B8 and two small items of
[05-browser.md](../../reviews/code-review-2026-12-24/05-browser.md) · **Status:** Done

## Goal

The per-document state of a browser tab ends when its document is really gone, not when a navigation starts. A crashed
page says so, recovers by Reload, F5, the address bar or an agent's navigation, and no read of it waits for ever. The
find bar belongs to the tab that is shown. Escape is not a user gesture, and no page can recognise Persephone by a
Cinema mode attribute.

## Background

Paths are under `src/` unless they start otherwise.

### Today

- `main/browser/BrowserGuest.ts` `attach()`: `did-start-navigation` (main frame, not in place) settles permission
  requests and sends `did-start-navigation` to the renderer; `render-process-gone` only settles permission requests.
- `renderer/editors/browser/BrowserWebviewModel.ts` `handleBrowserEvent`:
  - `did-start-navigation`: `siteExtensions.onNavigationStarted` (cancels actions and fetches) and `prompts.clearTab`.
  - `did-navigate`: `translation.onNavigation`, `pageRemote.onNavigation`, `siteExtensions.onNavigation`,
    `applyNavigation` (closes the find bar of the active tab, shifts tracked images), `pageRemote.onNavigationApplied`.
  - `reload`, `hardReload`, `reloadOrStop`: call `translation.onReloadStart` (and `siteExtensions.onNavigationStarted`)
    by hand.
- `BrowserFindModel.ts` has no listener of its own. `BrowserTabsModel.switchTab` calls `find.reset()`, which does not
  stop the search in the left tab; `addTab`, `closeTab` and the other close paths do nothing.
- `BrowserEditor.ts` constructor detects a change of `activeTabId` for `siteExtensions.onActiveTabChanged`.
- `views/BrowserWebviewItemView.ts` `onFoundInPage` reads `this.props.isActive`, but `onUpdate` stores new props only
  while `initialLoadPending`. A view that was built for a tab that was not yet active (`switchTab` materializes a
  restored tab before it changes `activeTabId`) ignores every find result.
- No code handles a crashed guest. `webview.executeJavaScript` on it stays pending, also after a reload (measured in the
  review). CDP commands of a crashed target are not bounded by any code of ours.
- `BrowserWebviewModel.loadReady` does nothing when `webview.getURL() === url`, so navigating a crashed tab to its own
  address would change nothing.

### Electron events per case

`did-navigate` is emitted only for a committed, cross-document, main-frame navigation that is **not an error page**. An
error page is reported by `did-fail-provisional-load` (main frame, error code other than `-3` = aborted) and by no
`did-navigate`. The download row was measured in the review; the others follow Electron's documented events. Test 3
confirms the error page row.

| Case | Events (main) | Document gone? |
|------|---------------|----------------|
| Link or address, redirect | `did-start-navigation`, `did-navigate` (once, final URL), `dom-ready` | yes, at `did-navigate` |
| Reload, back/forward across documents | same | yes, at `did-navigate` |
| Same-document change | `did-navigate-in-page` | no |
| Download link | `did-start-navigation`, `will-navigate`, `did-stop-loading`, `will-download` | no |
| HTTP 204 | `did-start-navigation`, `did-stop-loading` | no |
| `will-navigate` refuses or hands to a board | `did-start-navigation`, `will-navigate` (prevented) | no |
| Stop before commit | `did-start-navigation`, `did-fail-provisional-load` (`-3`), `did-stop-loading` | no |
| Failed load (error page) | `did-start-navigation`, `did-fail-provisional-load`, `dom-ready` | yes, at the failure |
| Crash | `render-process-gone` | yes |
| Reload after a crash | `did-start-navigation`, `did-navigate`, `dom-ready` | yes, at `did-navigate` |

### What each collaborator does, before and after

"Start" = `did-start-navigation`, "commit" = `did-navigate`.

| Collaborator | Before | After |
|--------------|--------|-------|
| Translation | cleared at commit, and at a Reload/Stop button press | cleared on `documentLeft` only |
| Page model (`pageRemote`) | cleared at commit; probed at `dom-ready` and load stop | the same, through `documentLeft`; also cleared on error page and crash |
| Site extensions | actions and fetches cancelled at start (also download, 204, refused link); document id +1 at commit; injected at `dom-ready` | cancel, forget and id +1 together on `documentLeft`; injection unchanged. A running action returns `not-current` |
| Prompts and popup bar (renderer) | cleared at start | cleared on `documentLeft` |
| Permission requests (main) | denied at start and crash | denied at commit, error page, crash and guest disposal |
| Find bar | closed at commit of the active tab | closed on `documentLeft` of the active tab and on every change of the active tab |
| Bookmarks tracked images | shifted at commit | unchanged (this is not a clearing of document state) |

Per case: download, 204, refused link and stop now change nothing (before: actions and prompt were lost). Redirect,
reload and back/forward act once, at commit. Error page and crash clear everything.

### Permission answers stay with their document

- A request stores the origin that asked (`promptForRequest`), and the decision is saved for that origin only.
- While a slow navigation runs, the old document is alive, so its bar stays and its answer is valid for it.
- `did-navigate` is emitted inside the browser process when the navigation commits. The new document can ask only after
  that, so its own commit cannot deny its request. The listener settles **before** it sends the event to the renderer,
  and main to renderer messages are ordered, so the renderer removes the old bars before it gets a new request.
- A late answer for a settled request finds no entry in `pending` and returns `false`.
- Popups and unregistered pages get no prompt bar (`createBrowserPermissionPromptHandler` answers only `kind: "tab"`), so
  `popup-policy.ts` and `BrowserPopupRegistry.ts` need no change for prompts. `BrowserPopupGate.onNavigated` already runs
  at commit.

### Owners

- "The document is gone": `BrowserEditor.documentLeft` (`Subscription<string>`, the tab id). Sent only by
  `BrowserWebviewModel.handleBrowserEvent`.
- "The shown tab changed": `BrowserEditor.activeTabLeft` (`Subscription<string>`, the id of the left tab), sent by the
  existing `state.subscribe` of the constructor.
- "The tab's page crashed" (UI, address bar): `BrowserTabData.crashed`, written only by `BrowserWebviewModel`.
- "Refused, the page crashed" (every main read): new `main/ipc/page-crash.ts`.

## Implementation plan

### 1. Main: the events

- [ ] `ipc/browser-ipc.ts` `BrowserEventType`: replace `"did-start-navigation"` with `"did-fail-navigation"` and
  `"guest-crashed"`. Delete `isSameDocument` from `BrowserEventData` (search for other users first; there is none
  besides the removed event).
- [ ] `main/browser/BrowserGuest.ts` `attach()`:

```ts
on("did-navigate", (_event, url) => {
    settlePermissionRequestsForWebContents(this.webContents); // before the event below
    this.popups.onNavigated(url);
    this.sendEvent("did-navigate", { ... });
});
// An error page replaces the document without `did-navigate`. -3 (aborted: stop, download) keeps it.
on("did-fail-provisional-load", (_event, errorCode: number, _description, _url, isMainFrame: boolean) => {
    if (!isMainFrame || errorCode === -3) return;
    settlePermissionRequestsForWebContents(this.webContents);
    this.sendEvent("did-fail-navigation", {});
});
on("did-start-navigation", (_event, _url, inPlace: boolean) => {
    if (!inPlace) this.navigationGeneration++;
});
on("render-process-gone", () => {
    settlePermissionRequestsForWebContents(this.webContents);
    if (this.disposed) return;
    this.navigationGeneration++;
    this.pressed = null;
    if (this.htmlFullscreen) this.setHtmlFullscreen(false); // Electron may not send leave-html-full-screen
    this.sendEvent("guest-crashed", {});
});
```

  No filter on `details.reason`: whatever ended the process, the tab shows nothing. A guest that is removed on purpose is
  covered by `disposed` here and by the reset in `detach` (step 3).

### 2. Main: reads of a crashed page

- [ ] `shared/browser-page-globals.ts`: `export const PAGE_CRASHED_MESSAGE =
  "The web page crashed: its process is gone. Call reload() or navigate(url), then try again.";` (agent and script error
  text, not translated).
- [ ] New `main/ipc/page-crash.ts`:

```ts
import type { WebContents } from "electron";
import { PAGE_CRASHED_MESSAGE } from "../../shared/browser-page-globals";
import { onWebContentsGone } from "./webcontents-lifetime";

/** Runs `work`, which asks the page's process; fails instead of waiting when that process is or goes away. */
export function whileAlive<T>(contents: WebContents, work: () => Promise<T>): Promise<T> {
    if (contents.isCrashed()) return Promise.reject(new Error(PAGE_CRASHED_MESSAGE));
    return new Promise<T>((resolve, reject) => {
        const stop = onWebContentsGone(contents, () => reject(new Error(PAGE_CRASHED_MESSAGE)),
            { events: ["render-process-gone", "destroyed"] });
        work().then((value) => { stop(); resolve(value); }, (error) => { stop(); reject(error); });
    });
}
```

- [ ] `main/cdp/cdp-service.ts` `cdpSend`, browser branch (this also covers popups): after the destroyed check,
  `return whileAlive(wc, async () => { ...attach, restore, collector, send as today... })`. `cdpOwnedFrames`, browser
  kind: wrap `cdp.children.ownedFrames()` in the same way.
- [ ] `main/cdp/cdp-page-events.ts` `pageEventsForTarget`: first line
  `if (!target.isBoard && wc.isCrashed()) return pageEventState(key, target);`. So `automationBegin`, `snapshot` and
  `dialogs` do not ask a dead process, and an agent's `navigate`/`reload` passes `automationBegin`.
- [ ] `main/cdp/cdp-lifecycle.ts` `cdpAttach`, browser kind: `if (wc.isCrashed()) return false;`.
- [ ] `main/cdp/cdp-page-test-features.ts` `browserTarget`: `if (webContents.isCrashed()) throw new Error(PAGE_CRASHED_MESSAGE);`.
- [ ] `main/cdp/cdp-waits.ts`:
  - `armResponseWait`: the same throw after the destroyed check.
  - `armNavigationWait`: after `urlMatches` and the destroyed check, `if (wc.isCrashed()) return armRecoveryWait(...)`.
    New function in the same file: no CDP; it registers a `navigationWaits` entry (`cancel`, `clearKey` as today) and
    listens on `wc`: `did-navigate` (keeps url and `httpResponseCode`), `did-stop-loading` (resolves `{ url, status }`
    when a `did-navigate` was seen and `urlMatches(url)`), main-frame `did-fail-provisional-load` other than `-3`
    (rejects `Main-frame navigation failed: <description>`), `render-process-gone` / `destroyed` (rejects
    `PAGE_CRASHED_MESSAGE`), and the same timeout error as today. `finish` removes every listener. All `waitUntil` values
    resolve at load stop.
  - A wait that is armed and whose page then crashes: add
    `onWebContentsGone(wc, () => finish(new Error(PAGE_CRASHED_MESSAGE)), { events: ["render-process-gone"] })` in
    `armNavigationWait` and dispose it in `finish`.
- [ ] `main/browser/browser-service.ts` `collectDom` and `collectLoadedResources`:

```ts
collectDom(key: string) {
    const guest = browserGuests.get(key);
    if (!guest || guest.webContents.isDestroyed()) return collectDom(undefined);
    return whileAlive(guest.webContents, () => collectDom(guest));
}
```

- [ ] `main/browser/BrowserGuest.ts` `enterFullscreen`: wrap the whole body in `whileAlive(this.webContents, ...)`
  (its first frame loop has no time limit).

### 3. Renderer: the signal and the crashed tab

- [ ] `editors/browser/BrowserEditor.ts`: next to `tabReleased` add
  `readonly documentLeft = new Subscription<string>();` and `readonly activeTabLeft = new Subscription<string>();`,
  dispose both with `this.own`. The constructor subscription becomes:

```ts
let shownTab = state.get().activeTabId;
this.own(state.subscribe(() => {
    const left = shownTab;
    shownTab = state.get().activeTabId;
    if (shownTab !== left) this.activeTabLeft.send(left);
}));
```

  Extend the ordering comment: site extensions subscribe to `documentLeft` before the page model (constructor order).
- [ ] `editors/browser/browser-state.ts` `BrowserTabData`: `crashed?: boolean;` (not restored). `BrowserEditor.updateTab`:
  copy `crashed`. `applyRestoreData`: `crashed: false` in the tab map and in the single-tab branch.
- [ ] `editors/browser/BrowserWebviewModel.ts`:
  - `handleBrowserEvent`: delete the `did-start-navigation` case. Add a helper and use it:

```ts
private leaveDocument(tabId: string, crashed: boolean): void {
    if (!this.model.findTab(tabId)) return;
    this.model.updateTab(tabId, crashed ? { crashed, loading: false, audible: false } : { crashed });
    this.model.documentLeft.send(tabId);
}
```

```ts
case "did-navigate":
    this.leaveDocument(internalTabId, false);
    this.applyNavigation(internalTabId, data, false);
    this.model.pageRemote.onNavigationApplied(this.model.pageRemote.hasRegisteredTab(internalTabId), data.url);
    break;
case "did-fail-navigation": this.leaveDocument(internalTabId, false); break;
case "guest-crashed": this.leaveDocument(internalTabId, true); break;
```

  - `applyNavigation`: delete the `find.close()` block.
  - `reload`: `webview.reload()` throws before the first `dom-ready`, so first:
    `if (this.model.activeTab?.crashed && !this.isReady(activeTabId)) { wv.src = this.model.activeTab.url; return; }`.
  - `reloadOrStop` becomes `if (loading) wv.stop(); else this.reload();`. Delete `resetTranslationForReload`, and the
    translation and site extension calls in `reload` and `hardReload`.
  - `load`: after the held check, `if (this.model.findTab(tabId)?.crashed) { webview.src = url; return; }` (assigning
    `src` loads also when the address is the same, and also before the first `dom-ready`).
  - `detach`: `if (this.model.findTab(tabId)?.crashed) this.model.updateTab(tabId, { crashed: false });`.
- [ ] `editors/browser/BrowserPromptsModel.ts`: subscribe `model.documentLeft` to `clearTab`; delete the `sameDocument`
  parameter.
- [ ] `editors/browser/site-extensions/BrowserSiteExtensionController.ts`: delete `onNavigationStarted`; make
  `onNavigation` and `onActiveTabChanged` private and subscribe them in the constructor to `documentLeft` and
  `activeTabLeft`.
- [ ] `editors/browser/translation/BrowserTranslationController.ts`: delete `onReloadStart`; merge `onPageNavigation`
  into a private `onNavigation` subscribed to `documentLeft`. `activate`: first line returns when
  `this.editor.findTab(tabId)?.crashed`.
- [ ] `editors/browser/page-model/BrowserPageRemote.ts`: subscribe in the constructor; `onNavigation(tabId)` becomes
  private and returns nothing (the caller uses `hasRegisteredTab`, which survives `clear`).
- [ ] `editors/browser/BrowserFindModel.ts`:

```ts
constructor(private readonly model: BrowserEditor) {
    model.documentLeft.subscribe((tabId) => {
        if (tabId === model.state.get().activeTabId && this.state.get().findBarVisible) this.close();
    });
    model.activeTabLeft.subscribe((tabId) => {
        if (!this.state.get().findBarVisible) return;
        this.stopSearch(tabId);
        this.state.set(DEFAULT_FIND_STATE);
    });
}
close = (): void => { this.stopSearch(this.model.state.get().activeTabId); this.state.set(DEFAULT_FIND_STATE); };
private stopSearch(tabId: string): void {
    if (this.model.webview.isReady(tabId)) this.model.webview.get(tabId)?.stopFindInPage("clearSelection");
}
```

  Delete `reset`. The bar closes and the text is not carried over (as `switchTab` behaves today).
- [ ] `editors/browser/BrowserTabsModel.ts` `switchTab`: delete the `find.reset()` line.
- [ ] `editors/browser/views/BrowserWebviewItemView.ts`:
  - `onFoundInPage`: `if (this.model.state.get().activeTabId === this.tabId)`. Delete `isActive` from
    `BrowserWebviewItemProps` and both places that pass it.
  - `BrowserWebviewItemView.onMount`: bind `!!this.model.findTab(this.tabId)?.crashed`; when true,
    `this.setHtmlFullscreen(false)` and `this.model.webview.exclusiveAccess.hide(this.tabId)`.
  - New `CrashedPageView` in the same file (model: `ProfileNetworkErrorView`): `createPanelElement` with
    `name: "browser-page-crashed"`, absolute on all sides, `zIndex: 5`, `background: "dark"`, column, centered; the text
    `t("browser.pageCrashed")` and a `ButtonView` `name: "browser-page-crashed-reload"`, label
    `t("browser.toolbarReload")`, `onClick: model.webview.reload` (the panel is visible only on the active tab). When it
    mounts and `document.activeElement` is that tab's webview, focus the button, so F5 works from the host.
  - `BrowserTabPageView`: a second `SubtreeSwap` (`crashSwap`) on `this.root`, filled while `tab.crashed`.
- [ ] `editors/browser/BrowserTargetModel.ts`: `ensureReady` returns at once for a crashed tab (a tab that crashed before
  `dom-ready` never becomes ready). `insertText`: `if (this.model.findTab(targetTab)?.crashed) throw new Error(...)` with
  `PAGE_CRASHED_MESSAGE`.
- [ ] `editors/browser/site-extensions/site-model-call.ts` `callSiteModelMethod`: a crashed tab throws
  `codedError("page-navigated", PAGE_CRASHED_MESSAGE)`; add to the race a promise that rejects with the same error when
  `model.documentLeft` sends this tab and `findTab(tabId)?.crashed`; unsubscribe in `finally`.
- [ ] `editors/browser/browser-page-menu.ts`:
  `const hasPage = !!webview && !!pageUrl && pageUrl !== "about:blank" && !tab?.crashed;`.
- [ ] `shared/i18n/en/browser.ts`, one new key, and the same key in every pack of `assets/languages/`:
  `pageCrashed: { message: "This page crashed.", note: "Shown over a web page whose process stopped; a Reload button follows." }`.

### 4. Escape is not a gesture

- [ ] `main/browser/user-activation.ts` `noteKey`:
  `if (input.type === "keyDown" && input.key !== "Escape" && !event.defaultPrevented) this.note();` and say in the comment
  that Escape does not count, as in Chrome. Tabs and popups both use this method.

### 5. No marker attribute on every page

- [ ] `preload-webview/cinema-mode.ts`: the marker becomes a property that page scripts cannot see (the preload runs with
  context isolation):

```ts
/** Set on <html> in the preload's isolated world once this runtime manages a document; a parent frame looks for it. */
const RUNTIME_MARKER = Symbol.for("persephone.cinema");
const runsCinema = (target: Document): boolean => RUNTIME_MARKER in target.documentElement;
```

  `initializeCinemaMode`: `(document.documentElement as unknown as Record<symbol, boolean>)[RUNTIME_MARKER] = true;`.
  Replace both `childDocument.documentElement.hasAttribute(RUNTIME_MARKER)` with `runsCinema(childDocument)`.
  Verify live that a parent frame still sees the property of a same-origin child that runs the preload (no second Cinema
  button). If it does not, keep the attribute, do not add another channel, and record it here.

### 6. Developer documentation

- [ ] `doc/architecture/browser-editor.md`: `documentLeft` / `activeTabLeft` in "composes the focused feature models";
  the prompt paragraph ("A prompt lives as long as its document") names commit, error page and crash; a short paragraph
  on crashed pages (`page-crash.ts`, the panel, recovery). `doc/architecture/key-files.md` area page: `page-crash.ts`.

## Tests

New module `integration-test/tests/browser/document-life/document-life.test.mjs`, with its own loopback server
(`node:http`): `/page` (heading, `#download` link to `/file`, `#nothing` link to `/204`, `#broken` link to `/broken`,
repeated word `needle` three times), `/file` (`Content-Disposition: attachment`; a test instance saves it without a
dialog), `/204`, `/broken` (`request.socket.destroy()`). The site extension is attached with `attachTestExtension` and
publishes one action, as in `temporary-site-extensions.test.mjs`. A crash uses `inMain` and finds the guest by a unique
query string, awaits `render-process-gone` after `forcefullyCrashRenderer()`. Every test that crashes opens its own page.

1. **"a download link and a 204 keep the site's actions"**: click `#download`, wait for the download to complete; click
   `#nothing`, wait for load stop. Assert `editor.siteActions` still has the action and `runSiteAction` answers.
   Unfixed: `siteActions` is `[]`.
2. **In `browser/permissions/permissions.test.mjs`** (before the last test), "a download link keeps the permission
   request": `withFreshPage`, fixture `prompt-life.html` with a new `<a id="download" href="/download?name=keep.txt">`;
   click Request, wait for the bar, click the link, wait for the download, `allowPrompt`. Unfixed: the bar is gone and
   the page shows `denied`.
3. **"a failed load ends the site's actions"**: click `#broken`; wait until `siteActions` is `[]`. This passes on the
   unfixed code; it guards the error page path, which `did-navigate` alone does not cover.
4. **"a crashed page says so, refuses reads, and Reload brings it back"**: crash. Assert: `browser-page-crashed` is
   visible; `siteActions` is `[]`; `editor.evaluate("1")` with a 10 s call timeout fails with "crashed"; the page menu row
   `view-actual-dom` is disabled. Click `browser-page-crashed-reload`; wait for the heading; the panel is gone and
   `evaluate` answers. Unfixed: no panel appears.
5. **"an agent's navigate and reload recover a crashed page"**: crash, `editor.navigate(sameUrl)`, wait for the heading;
   crash again, `editor.reload()` returns with status 200. Unfixed: the heading never comes back (same address is
   skipped).
6. **"the find bar closes when another tab is shown"**: open the find bar (`pressLayoutKey`, as in
   `navigation.test.mjs`), type `needle`, wait for the counter `1 of 3`; `editor.addTab(url)`; assert no `find-bar`.
   Switch back, open and search again, close the active tab with `editor.closeTab()`; assert no `find-bar`. Unfixed: the
   bar stays with the old counter after `addTab`.
7. **"the find counter works in a restored tab"** (`requires: ["launch"]`): page with two tabs, `ctx.restartApp()`,
   switch to the tab that was not active, open find, type `needle`, wait for `1 of 3`. Unfixed: the counter stays empty.
8. **`browser/popups/popups.test.mjs`, "Escape is not a gesture"**: emit `before-input-event`
   (`{ type: "keyDown", key: "Escape" }`, fake event) on the guest from `inMain` (as in `navigation.test.mjs`), then
   `editor.evaluate("window.open('/popup-target', '_blank'); 1")`. Assert: no new tab and `popup-blocked-bar` is visible.
   Unfixed: a tab opens.
9. **`browser/page-tools/page-tools.test.mjs`, "a page cannot see that Cinema mode runs"**: on `cinema.html` wait for
   `video[data-cinema-attached]`, then assert that no attribute name of `document.documentElement` contains
   `persephone`. Unfixed: `data-persephone-cinema`.

### Results

| Test | Before the fix | After the fix |
|------|----------------|---|
| 1. download link and 204 keep the actions | fails: `siteActions` is `[]` after the download (the 204 step is not reached) | passes |
| 2. download link keeps the permission request | fails: the page shows `denied` | passes |
| 3. failed load ends the actions | passes (guard) | passes |
| 4. crashed page, Reload | fails: no crash panel | passes |
| 5. agent's navigate and reload | fails: the same address is not loaded again | passes |
| 6. find bar and other tabs | fails: the bar stays after `addTab` of an address that does not commit, and (seen separately) after `closeTab` | passes |
| 7. find counter in a restored tab | **passes: the bug does not exist** (guard) | passes |
| 8. Escape is not a gesture | fails: a tab opens, no blocked bar | passes |
| 9. Cinema mode cannot be seen | fails: `data-persephone-cinema` | passes |

Also after the fix: a new test in `page-tools`, "a video in a same-origin frame gets one cinema button" (the parent sees the
symbol marker of the child), and the unchanged Cinema tests of `page-tools` and the two permission tests named below pass.
Test 2 failed once after the fix: the download stayed "downloading" for more than 10 s after its request had completed. It passed
in five more runs; the cause is not proven (likely the scan of the finished file by Windows), and the download waits now allow 30 s.

**Added later: the same address after a failed load.** `loadReady` skipped an address equal to `getURL()`, which on an
error page is the address that failed, so typing it again (or an agent's `navigate`) did nothing. `BrowserWebviewModel` keeps
`errorPages` (set by `did-fail-navigation`, cleared by `did-navigate` and `detach`) and loads the address then. Test 3 now
also repairs the server and navigates to the same address: red before this change, green after it.

Changes to the tests as planned above:

- Test 6 adds the new tab with the `/204` address. A tab that commits a page closes the bar on the unfixed code too
  (`applyNavigation`).
- Test 6 and 7 accept any current match (`[1-3] of 3`): incremental typing moved it to `2 of 3`.
- Test 7 builds the view of the hidden tab first (an agent's `evaluate` with `tabId`). The finding's cause is not real:
  `VanillaView.update` stores the new props itself, so `onFoundInPage` reads the current `isActive`. Removing `isActive`
  (step 3) is only a cleanup.

Run also, unchanged: the three Cinema tests of `page-tools` (frames included), and the two tests of
`permissions.test.mjs` "a new document removes the prompt" and "main takes down the prompt of a crashed page". No
existing test is rewritten.

Not testable: the highlights that stay in a left tab are drawn by Chromium and are not in the DOM; a slow navigation
with a late answer depends on timing (the ordering argument is in Background).

## Edge cases

- **Restart, move to another window, Duplicate:** a new webview loads the page; `crashed` is reset.
- **Route not ready or failed, Retry:** the views are unmounted; `detach` resets `crashed`.
- **Crash in a background tab:** its state is cleared; the panel shows when the tab is shown. The page tab's sound mark
  is recomputed.
- **Several tabs of one site** can share a process: each guest reports its own crash.
- **Crash during load:** `loading` is set to false; `did-stop-loading` may or may not follow and changes nothing.
- **A recovery that does not commit** (address answers 204 or a download): the panel stays, correctly.
- **Popups:** a popup that crashes stays as an empty window that the user closes; agent calls on its id fail with the
  crash message (`cdpSend`). Popups of a crashed tab are not touched.
- **Pointer lock and full screen** end with the crash (main releases the window, the view removes its stretch).
- **Tor and Incognito:** the same behavior; nothing is loaded that the user or agent did not ask for, and a reload uses
  the same partition and route.
- **A held or never loaded tab:** unchanged.

## Concerns (resolved)

- **Deviation from the design:** `documentLeft` is also sent for an error page, because Electron sends no `did-navigate`
  for it. Without this, actions, the page model, prompts and translation would survive on the error page, a step back
  from today.
- **Deviation from the design:** besides the renderer's `crashed` flag, main has one owner for refusing reads
  (`page-crash.ts`), because popups and CDP do not pass through the tab state.
- **Event signature:** if test 3 fails because `did-fail-provisional-load` does not fire for an error page, subscribe
  `did-fail-load` with the same two conditions.
- **A translation or site action now lives through a slow navigation** until it commits. That is right: its page is
  still there.
- **Overlap with other tasks:** US-2586 moves View Source and View DOM out of `browser-page-menu.ts`; keep only the
  `!tab?.crashed` condition of `hasPage`. US-2589 edits `permission-policy-service.ts`, which this task does not.

## Acceptance criteria

- [ ] A download link, a 204 and a refused link keep the site's actions and an open permission request.
- [ ] A new document, an error page and a crash end them; a site extension is injected again in the new document.
- [ ] A crashed page shows the panel; Reload, F5, the address bar and an agent's `navigate`/`reload` recover it.
- [ ] No agent or menu read of a crashed page waits for ever; the error says that the page crashed.
- [ ] The find bar never shows the numbers of another tab, also after a restart.
- [ ] Escape does not allow a popup, a new tab or a hand-off.
- [ ] No `persephone` attribute on a page's `<html>` (or the reason is recorded).
- [ ] `npm run typecheck`, `npm run lint`, `npm run i18n:check` pass; the tests above pass with 0 skipped.

## Files changed

| File | Change |
|------|--------|
| `src/main/ipc/page-crash.ts` | new: `whileAlive` |
| `src/shared/browser-page-globals.ts` | `PAGE_CRASHED_MESSAGE` |
| `src/ipc/browser-ipc.ts` | event types |
| `src/main/browser/BrowserGuest.ts` | commit, error page, crash |
| `src/main/browser/browser-service.ts` | DOM and resource reads |
| `src/main/browser/user-activation.ts` | Escape |
| `src/main/cdp/cdp-service.ts`, `cdp-page-events.ts`, `cdp-lifecycle.ts`, `cdp-page-test-features.ts`, `cdp-waits.ts` | crashed target, recovery wait |
| `src/preload-webview/cinema-mode.ts` | marker |
| `src/renderer/editors/browser/BrowserEditor.ts`, `browser-state.ts`, `BrowserWebviewModel.ts` | signals, `crashed` |
| `src/renderer/editors/browser/BrowserFindModel.ts`, `BrowserTabsModel.ts`, `BrowserPromptsModel.ts`, `BrowserTargetModel.ts`, `browser-page-menu.ts` | subscribers, guards |
| `src/renderer/editors/browser/site-extensions/BrowserSiteExtensionController.ts`, `site-model-call.ts` | subscribers, guard |
| `src/renderer/editors/browser/translation/BrowserTranslationController.ts`, `page-model/BrowserPageRemote.ts` | subscribers |
| `src/renderer/editors/browser/views/BrowserWebviewItemView.ts` | crash panel, find results |
| `src/shared/i18n/en/browser.ts`, `assets/languages/*` | `browser.pageCrashed` |
| `doc/architecture/browser-editor.md`, key-files page | documentation |
| `integration-test/tests/browser/document-life/document-life.test.mjs`, `permissions/permissions.test.mjs`, `popups/popups.test.mjs`, `page-tools/page-tools.test.mjs`, `fixtures/http/browser/permissions/prompt-life.html` | tests |

## Files that need no change

`popup-policy.ts`, `BrowserPopupRegistry.ts`, `popup-gate.ts`, `permission-policy-service.ts`,
`webcontents-lifetime.ts`, `BrowserBookmarksModel.ts` (its probe has a time limit), `webview-context-menu.ts` (no menu
opens on a crashed page), `BrowserEditorView.ts`, `BrowserGuestMessageRouter.ts`, `SiteActionDocument.ts` (`cancel`
already ends a running action). No `window.persephone` change, so no bridge version bump.
