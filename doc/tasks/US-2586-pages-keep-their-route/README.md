# US-2586: One record for what a page inherits: privacy and route

Epic: [EPIC-278](../../epics/EPIC-278.md) (its US-2586 design is binding; differences are listed under Concerns).
Findings: BRW2-1 and BRW2-B4 ([05-browser.md](../../reviews/code-review-2026-12-24/05-browser.md)), the privacy part of
SCR2-B7 ([07-scripting-agent-surface.md](../../reviews/code-review-2026-12-24/07-scripting-agent-surface.md)). Also the
lost link of a failed first Tor start (`browser-pages.ts`). Do US-2585 first.

## Goal

What is taken out of a private or routed (Tor, proxied) browser page keeps both facts in one record. The app never
loads such content over the direct connection by itself, and its links open on the route that they came from.

**Rule:** unknown privacy or route means refuse or keep private. Never a direct connection.

## Background

- `src/renderer/api/pages/page-session-privacy.ts` owns the privacy rules (`SessionPrivacy`, `pageSessionPrivacy`,
  `isSessionOnlyPage`, `inheritedSessionPrivacy`, `resolveSessionPrivacy`). Nothing records a route.
- `PageModel.markSessionOnly` only tightens. `PageNavigator.leave()` marks a page before it leaves a private editor.
- Proxied profile pages are not private: they are saved, duplicated, moved, grouped and compared.
- `BrowserProfileNetworkModel` knows the route: `routed`, `imageRoute`, `closedImageRoute()`.
- `HttpProvider` fetches directly unless it has a `sessionHandle`. The HTML preview policy allows `http:` and `https:`.
- Three places handle route leaks alone today: `browser-page-menu.ts` (deletes `imgSrc`), `SiteActionResults.ts`,
  `BrowserPageLinkOpener.openImage`.

## The record

New `src/shared/source-session.ts` (main validates it too):

```ts
export type SourceRoute = "tor" | "incognito" | `profile:${string}` | "unknown";
export interface SourceSession { privacy?: SessionPrivacy; route?: SourceRoute }
export type SourceSessionRequest = SourceSession | false | undefined; // false: not derived from the focused page

/** For values from a file or another process. */
export function parseSourceSession(value: unknown): SourceSession | undefined;
/** Never loosens. */
export function mergeSourceSession(a?: SourceSession, b?: SourceSession): SourceSession | undefined;
```

- `parseSourceSession`: `undefined`, `null`, `false` and `{}` give `undefined`. An unknown `privacy` gives `"user"`. A
  route that is not one of the forms above gives `"unknown"`. Any other non-object gives `{ privacy: "user", route: "unknown" }`.
- `mergeSourceSession`: privacy `"user"` wins over `"agent"`; two different routes give `"unknown"`.
- `"unknown"` counts as routed: nothing remote loads and links are refused.

Rename `page-session-privacy.ts` to `page-source-session.ts`. It stays the owner of the renderer rules:

| Old | New |
|-----|-----|
| `SessionPrivacyRequest` | `SourceSessionRequest` |
| `IPrivacyPage { sessionPrivacy?, mainEditor? }` | `ISourcePage { sourceSession?, mainEditor?: { sourceSession?, state } }` |
| `pageSessionPrivacy(page)` | `pageSourceSession(page)`: merge of the page's own record and the browser editor's live `sourceSession` (fallback `privateSessionPrivacy(state)`) |
| `isSessionOnlyPage(page)` | same name: `!!pageSourceSession(page)?.privacy` |
| (none) | `mayLoadDirectly(page)`: `!pageSourceSession(page)?.route` |
| `inheritedSessionPrivacy(focused)` | `inheritedSourceSession(focused)`: the page's own record, same activation gate |
| `resolveSessionPrivacy(req, own, focused)` | `resolveSourceSession(req, own, focused)` |
| `isOwnContent` | unchanged |

The browser side of the record has one owner too:

```ts
// BrowserProfileNetworkModel
get sourceRoute(): SourceRoute | undefined {
    const s = this.model.state.get();
    if (s.isTor) return "tor";
    if (!this.routed && s.route.status === "ready") return undefined;
    return s.isIncognito ? "incognito" : `profile:${s.profileName ?? ""}`;
}
// BrowserEditor
get sourceSession(): SourceSession | undefined  // privateSessionPrivacy(state) + network.sourceRoute
```

### Complete mapping of the old field

Found with `grep -rnE "sessionOnly|sessionPrivacy|SessionPrivacy|SessionOnly|sessionRequest" src`. Run it again after
the change: only the rows marked "unchanged" may still match.

| Where | Old → new |
|-------|-----------|
| `ipc/capability-bus-channels.ts` (`BoundOpenDispatch`, `CapabilityInvokeContext`) | `sessionOnly` → `sourceSession?: SourceSession \| false` |
| `main/capability/capability-client.ts`, `capability-router.ts` | validate with `false` or `parseSourceSession`; a malformed value is rejected as today; still platform callers only |
| `shared/link-data.ts` (`linkToLinkData` delete, `cleanForStorage` strip) | `sessionOnly` → `sourceSession` |
| `shared/persistence.ts` `PageDescriptor` | `sessionOnly` → `sourceSession?: SourceSession`; keep `sessionOnly?` marked "legacy, read only" |
| `shared/browser-agent-access.ts` | unchanged (`SessionPrivacy`, `privateSessionPrivacy`) |
| `renderer/api/types/io.link-data.d.ts` and `assets/editor-types/io.link-data.d.ts` | `sourceSession?: { privacy?, route? } \| false` |
| `api/app.ts` (internal `openRawLink` option), `boards/board-host-rpc.ts`, `boards/board-page-router.ts`, `browser-sessions/session-rpc.ts` | pass the record (`false` stays `false`) |
| `api/capabilities/BoardCapabilityDispatcher.ts`, `CapabilitiesClient.ts`, `builtin-open-handlers.ts`, `open-dispatch-server.ts` | pass the record |
| `api/internal/RendererEventsService.ts`, `CopySourcePrivacyService.ts` (privacy only) | see Downloads and links; copy service keeps `isSessionOnlyPage` |
| `api/pages/document-pages.ts` | `pageSourceSession(page) ?? false` |
| `api/pages/IPageHost.ts`, `open-request.ts`, `PagesModel.ts` options, `PagesLifecycleModel.ts` (`PageSessionOptions.sourceSession`) | rename; the factory and editor-cache flag from US-2585 stays boolean: `sessionOnly: !!source?.privacy`; `recent.add` stays keyed on privacy; an existing page does not adopt the pipe when `source` has privacy or route |
| `api/pages/PageModel.ts` | `_sourceSession`; `markSource(record)` merges and calls `keepEditorOffDisk` only with privacy; `attach` and `getDescriptor` use it |
| `api/pages/PageNavigator.ts` | `leave()` marks with `pageSourceSession(old)` |
| `api/pages/PagesLayoutModel.ts` | `requireGroupedText` / `inheritGroupedSource` mark the grouped page with the merged record; `canTakePrivateOutput` stays privacy only (a route mark removes no draft) |
| `api/pages/page-tab-state.ts` (detach, duplicate) | unchanged meaning: forbidden only with privacy |
| `api/pages/PagesPersistenceModel.ts` | see Saved |
| `api/pages/PageTransfer.ts`, `standalone-pages.ts`, `shell/snip-to-new-page.ts`, `mcp-inspector-pages.ts`, `open-board-info.ts` | `sourceSession: false`; also see Saved for the duplicate descriptor |
| `api/window/window-screen.ts`, `scripting/ai-vision/attention.ts`, `page-compare.ts`, `PageWrapper.sessionRefused`, `PageTabView`, `category/CategoryEditorModel.ts`, `content-host/TextFileIOModel.ts` | read `sourceSession?.privacy` or `isSessionOnlyPage` |
| `content/open-actions/browser.ts`, `capability.ts`, `open-in-persephone.ts`, `page-scheme-handoff.ts` | pass the record |
| `editors/board/board-open-content.ts`, `explorer/board-tree-pages.ts`, `image/image-pages.ts`, `video/video-pages.ts`, `markdown/MarkdownBodyView.ts`, `translate/TranslateTextPageController.ts`, `shared/image-actions.ts`, `html/HtmlResourcesButtonView.ts`, `link-editor/LinkEditor.ts`, `browser/browser-pages.ts`, `browser-page-menu.ts`, `BrowserPageLinkOpener.ts`, `BrowserSitePermissionsModel.ts`, `site-extensions/SiteActionDocument.ts`, `SiteActionResults.ts` | pass the record; clipboard calls get `!!source?.privacy` |
| `scripting/api-wrapper/AppWrapper.ts`, `LogEntryHandle.ts`, `PageCollectionWrapper.ts` | `sessionRequest` returns `pageSourceSession(page) ?? false` for a board; the wrapper fills `data.sourceSession` when undefined |
| Unchanged, different meaning: `ipc/contracts/clipboard.ts`, `main/clipboard-handlers.ts`, `api/clipboard.ts`, `browser/webview-context-menu.ts` copy flag, `EditorDefinition.sessionOnly` (`editorRegistry.ts`, `register-editors.ts`), local error in `editor-draft-store.ts`, `api/editor-cache.ts` comment | |

`TranscriptController.ts` has an unrelated local `SourceSession` interface; no import conflict, no change.

## Implementation plan

### 1. Record, rules, storage

- [ ] Add `shared/source-session.ts`, rename the rules module, apply the mapping table.
- [ ] **Saved** (`PagesPersistenceModel.ts`):
  - `isPersistedPage`: `!(descriptor.sourceSession?.privacy || descriptor.sessionOnly) && no session-only editor`.
    A route alone is saved.
  - `constructPage`: `page.markSource(parseSourceSession(desc.sourceSession ?? (desc.sessionOnly ? { privacy: desc.sessionOnly } : undefined)))`.
  - `createRestoreFailedPage`: the same mark (the placeholder keeps the descriptor, but must not look unmarked).
- [ ] `PageTransfer.ts`: the duplicate builds a new descriptor from chosen fields; copy `sourceSession` into it.

### 2. Links: one place before an editor is chosen

- [ ] Top of `resolveHttp` (`content/builtin-schemes.ts`), before the `http.request.open` branch:

```ts
const source = resolveSourceSession(data.sourceSession, false, pages.query.focusedPage);
const named = data.browserMode !== undefined && data.browserMode !== "internal";
if (source?.route && !named && !data.sessionHandle) {
    data.sourceSession = source;
    // A request with a method, headers or body cannot be carried by a browser page.
    if (data.target === "http.request.open" || (data.method && data.method !== "GET") || data.body !== undefined) { /* notice: browser.linkRouteUnavailable */ return; }
    data.pipeDescriptor = resolveUrlToPipeDescriptor(data.url!, data) ?? undefined;
    if (data.pipeDescriptor) data.pipe = context.createPipe(data.pipeDescriptor);
    data.action = { kind: "browser" };
    return;
}
```

  `data.target` and `fallbackTarget` (image, JSON, video, a board mask) are ignored here. Use the existing `notice` open
  action for the refusal. `content` may import `pages` as `open-actions/browser.ts` does; `npm run lint` must show no cycle.
- [ ] `content/resolvers.ts`, file fallback, before `app.fs.stat`: with a routed record, a remote path
      (`isRemoteFileUrl(url)` or a leading `\\` or `//`) is refused with the same notice. Relative and local links are
      unchanged.
- [ ] Explicit destinations: `os-default`, `incognito`, `profile:X` are followed; `internal` stays on the route. Boards
      cannot set `browserMode` (`board-host-rpc.ts` does not pass it).
- [ ] `openBrowserAction` (`content/open-actions/browser.ts`): a routed record with no named mode calls
      `pages.openUrlInBrowserTab(url, { external: true, sourceSession })`.
- [ ] `openUrlInBrowserTab` (`editors/browser/browser-pages.ts`) is the one owner of "same route". When the record has a
      route and the caller named no `incognito` or `profileName`:

| Route | Action |
|-------|--------|
| `tor` | a tab in a connected Tor page with the same `openedByAgent` (`record.privacy === "agent"`), else `showBrowserPage({ tor: true, url, openedByAgent })` |
| `incognito` | `{ incognito: true, openedByAgent }` |
| `profile:<name>` | the name must be `""` or exist in the `browser-profiles` setting; then `{ profileName: name }` without `external` (with `external` the name is ignored when matching) |
| `unknown`, or a missing profile | `ui.notify(t("browser.linkRouteUnavailable"), "warning")`, return `undefined` |

  A refusal of `showBrowserPage` (no Tor program, proxy failure) is already notified. A record without a route keeps the
  current Incognito behavior.
- [ ] `BrowserEditor.matches`: accept `tor`. `if (options.tor) return s.isTor && s.torStatus === "connected" && !!s.openedByAgent === !!options.openedByAgent;`
- [ ] Lost link: `startTorNavigation` becomes `editor.tor.openWhenConnected(url)`. `BrowserTorModel` keeps `pendingUrl`;
      `init()` navigates it and clears it on success, so Reconnect opens it. A navigation typed by the user clears it.
      It is not saved.
- [ ] `RendererEventsService.handleOpenUrl` (Monaco Ctrl+click, a link click in a preview, any `window.open` of the app
      window): when `pages.query.focusedPage` has a route, pass `sourceSession: pageSourceSession(focused)`. No activation
      gate: `window.open` has used the activation.
- [ ] Callers that know their page pass its record, so they do not depend on focus: `MarkdownEditor.followLink`, the
      `MarkdownBlockView` context menu "Open in new Tab" (new prop), `LinkEditor.openLink` / `openLinkFromPanel`,
      `link-item-actions.ts`, the Markdown image "open" action, `HtmlEditorView` "Open in Browser".

### 3. What a routed page draws and loads

`mayLoadDirectly(page)` is asked at these owners only.

| Path | File | Change |
|------|------|--------|
| HTML preview | `editors/html/HtmlBodyView.ts` `applyContent` | no `setHtmlPreview`, no iframe `src`; show `editors.notShownRouted`. Checked on every apply, so a later mark counts. `HtmlEditor` image export refuses the same way. `main/app/html-preview-protocol.ts` unchanged |
| Markdown (preview, About/guide view) | `markdown-sanitize.ts`, `MarkdownBodyView.bodyOrigin` | third origin `"routed"`: the untrusted rules, and `isAllowedResourceUrl` is false for web URLs; `canRenderDiagrams` false. A route wins over `"untrusted"` |
| Markdown in the Log View | `log-view/items/MarkdownOutputView.ts`, `log-entry-view-factories.ts` | origin comes from `ctx.model.page`, not the fixed `"local"` |
| Mermaid | `mermaid/MermaidEditor.ts` `renderRequest` and `renderForAction`, `log-view/items/MermaidOutputView.ts` | do not call mermaid; show `editors.notShownRouted` (an image shape can fetch) |
| Link list tiles, tooltips, link dialog, pinned and category panels | `LinkEditor.imageProxy` | `this.embedding?.imageRoute() ?? pageImageRoute(this.page)`; a new `pageImageRoute(page)` in `routed-src.ts` returns `mayLoadDirectly(page) ? null : closedImageRoute()`. No page yet means closed; re-read on attach |
| Category page over a link list | `category/CategoryEditor.ts` `categoryItemsViewProps` | pass `imageProxy: pageImageRoute(page)`; it passes none today |
| Favicons | `LinkEditor.isPrivatePage` | no favicon save request for a routed page; shown icons come from the local cache |
| Image viewer | `image/image-pages.ts` | an `http(s)` URL with a routed record and no `sessionHandle` goes to `openUrlInBrowserTab` (covers "Open image in new tab" of a link list) |
| Video | link pipeline (step 2); `openSiteActionVideo` stays refused | none |
| Capabilities | `CapabilitiesClient.invokeOutcome` | routed record: `diagram.edit` is refused; `text.open` and `content.view` skip providers from boards that are not bundled. `image.edit` gets a data URL, unchanged |
| Page text to another page | `BrowserPageLinkOpener.openText` | bypass `text.open` with privacy **or** route |
| Script output, Compare, translation, grouped | rules above | carry the record |
| Grid, SVG view, Monaco text, archive images | - | no network; no change |

The components that now show a message get it from the existing empty or error state of each view. No new component.

### 4. `BrowserPageLinkOpener` is the only way out of a browser page

- [ ] Add `openResources(tabId)` (the body of `showResources`), `openPageSource(tabId, "source" | "dom")` and the
      dispatch of site-action results; `get sourceSession()` replaces `get privacy()`.
- [ ] `browser-page-menu.ts` and `webview-context-menu.ts` only build menu items. The two copies of
      `fetch(location.href)` become one; a failure notifies `browser.pageSourceFailed`.
- [ ] `openResources` keeps deleting `imgSrc` when routed, so a link file that the user saves and reopens does not
      load them.
- [ ] `SiteActionResults.ts` becomes a caller of the opener (or moves into it); `SiteActionDocument.ts` stops passing
      `routedPage`. The refusals of link and video results on routed pages keep their messages.

### 5. Downloads

- [ ] Claimed downloads: `main/downloads/download-service.ts` adds `ownerEditorId` to `eOpenClaimedBrowserDownload`
      (`ipc/contracts/downloads.ts`; an extra field on an existing event). `handleClaimedBrowserDownload` takes
      `pageSourceSession` of that editor's page. If the page is gone and a `sessionHandle` exists: `{ route: "unknown" }`,
      plus privacy `"user"` for a private owner.
- [ ] Downloads popup: `DownloadEntry.routed?: true`, set in main with `browserNetworkService.isRoutedSession` or a Tor
      partition. `views/BrowserDownloadsPopup.ts` "open in Persephone": the owner editor's record when the popup knows
      it (private), else `{ route: "unknown" }` for a routed entry. So a downloaded HTML file from Tor or a proxy does
      not load over the direct connection.

### 6. Script whose page closed (SCR2-B7)

- [ ] `scripting/ScriptRunner.ts` `runWithResult`: `const atStart = pageSourceSession(page.page);` before the run. After
      it, if `pages.query.findPage(pageId)` is gone and `atStart` is set, open the output with
      `addEditorPage(..., { sourceSession: atStart })`, not with `requireGroupedText`.

### 7. Agents and boards

- [ ] `PageWrapper` page summary adds `routed: true` when the page has a route (no profile name); one sentence in
      `PAGES_HELP`. No new member.
- [ ] No `window.persephone` member exposes the record: no `BOARD_BRIDGE_VERSION` change. A board's opens carry the
      record of its page, as today for privacy.

### 8. Messages (`src/shared/i18n/en/`)

| Key | English | Note |
|-----|---------|------|
| `editors.notShownRouted` | Not shown: this content came from a Tor or proxied page, and showing it could use your direct connection. | HTML preview and diagrams |
| `browser.linkRouteUnavailable` | Not opened: the link cannot be opened on the route of the page it came from. | refused link |
| `browser.pageSourceFailed` | Could not read the page source: {error} | View Source / Actual DOM |

Language packs are filled at epic completion.

## Tests

New file `integration-test/tests/browser/profiles/routed-content.test.mjs`. Move the shared helpers of
`route.test.mjs` (`startProxy`, `withServers`, `withProfile`, `inApp`, `settle`, `VISIBLE`) into
`profiles/helpers.mjs`; `route.test.mjs` imports them. All names and URLs are fake; a direct load is seen as a hit on
the direct target at `127.0.0.1`, a routed load as an entry in `proxy.requests` for `route-test.invalid`. The derived
page is made with "View Source" of a proxied page; the test then sets its text, so the browser page itself never asks
for the watched URLs.

| Test | Steps | Assertion (all fail today) |
|------|-------|----------------------------|
| `routed content: the HTML preview of a page source loads nothing` | set `<img src="{target}/preview.png">`, switch to HTML preview, wait | `target.hits` has no `/preview.png`; the message is visible. Today: one hit |
| `routed content: Markdown draws no remote image` | set `![x]({target}/md.png)`, language markdown, preview | no `/md.png` hit |
| `routed content: a link list draws no remote thumbnail` | "Show Resources", set an `imgSrc` to `{target}/thumb.png`, tiles view; also open its category page | no `/thumb.png` hit |
| `routed content: an image link opens in the profile's browser page` | link list with `http://route-test.invalid/pic.png`, double-click it | `proxy.requests` has `/pic.png`; a browser page of the profile shows it; no image page. Today: an image page, nothing at the proxy |
| `routed content: a restart keeps the route` (`requires: ["launch"]`) | make the text page, restart, preview | no hit; the page summary says `routed` |
| `routed content: output of a script whose page closed stays routed` | run a script page with the record that closes itself and returns a link list or HTML; preview the output | output summary says `routed`. Today: a loose unmarked page |

In `tests/browser/tor/tor.test.mjs` (fake Tor, `requires: ["launch"]`):

| Test | Steps | Assertion |
|------|-------|-----------|
| `a link from a Tor page's source opens in a Tor page` | source of a Tor page, link to `{target}/from-tor.json`, open it | `socks.targets` contains it, `target.hits` empty. Today: direct hit |
| `a link for a new Tor page survives a failed first start` | fake Tor fails once, open the link, press Reconnect (`tor-overlay-retry`) | the URL loads. Today: blank tab |

Existing tests: "route state: site action results of a proxied page stay on its proxy" keeps its expectations.
`downloads.test.mjs` and `page-tools.test.mjs` session-only cases keep theirs; rewrite only if they read the descriptor
field. Run single tests only: the new ones and these.

Not tested, with reason: claimed downloads and routed entries in the popup (need a claiming board plus a proxy; check by
smoke test); WebRTC and preconnect (the preview is not loaded at all).

One test was added: `routed content: a page taken out of a proxied page stays routed when duplicated or moved`. The
second Tor test opens the new Tor page with `showBrowserPage`, the owner of the lost link.

### Results before the fix (2026-12-24, dev, 0 skipped)

| Test | Result |
|------|--------|
| `routed content: the HTML preview of a page source loads nothing` | fail: direct hit `/preview.png` |
| `routed content: Markdown draws no remote image` | fail: direct hit `/md.png` |
| `routed content: a link list draws no remote thumbnail` | fail: direct hits `/category.png`, `/thumb.png` |
| `routed content: an image link opens in the profile's browser page` | fail: an image page opens |
| `routed content: a restart keeps the route` | fail: direct hit `/restart.png` |
| `routed content: output of a script whose page closed stays routed` | fail: direct hit `/script.png` |
| `routed content: a page taken out of a proxied page stays routed when duplicated or moved` | fail: both load directly |
| `a link from a Tor page's source opens in a Tor page` | fail: direct hit `/from-tor.json` |
| `a link for a new Tor page survives a failed first start` | fail: after Reconnect the URL is never asked for |
| `route state: ...` (guards, after the helpers move) | 4 pass; the one that US-2590 rewrites fails, as that task expects |

### Result after the fix (2026-12-24, dev, 0 skipped)

All tests of the table above pass, and the `route state` guards. Added:

| Test | Result |
|------|--------|
| `routed content: bookmarks of a proxied page open on its route` | pass |
| `routed content: a source opened through a session is not fetched without one after a restart` | pass (the image case failed before the `ImageEditor` change) |
| `routed content: ordinary files still draw their remote images` (guard) | pass |

## Edge cases

| Case | What happens |
|------|--------------|
| Session file without the field | page is unmarked, as before. An older build never recorded a route, so it cannot be recovered |
| Legacy `sessionOnly` in a descriptor (a move between builds) | read as privacy; not saved |
| Unknown route value | routed; links refused; nothing remote loads |
| Older build reads a new file | it ignores the field and loads directly. Downgrade limit; no schema bump (a bump would drop the whole session) |
| Move to another window, duplicate | the descriptor carries the record |
| Navigate a routed text page to an own local file | the mark stays (only tightens), as privacy does today |
| User's own text takes output of a routed page | the page becomes routed; its draft is still written |
| Route fails or app restarts before the route is ready | the browser page is `failed` or `arming`: content taken from it is routed |
| Proxy removed from the profile later | the link opens in that profile with its current network: the user's settings choice |
| Profile deleted | link refused; the record still blocks direct loads |
| Restored Tor page (disconnected) | not used for links; a new Tor page is made |
| Several windows | the record travels with the page; link opening looks for a page in the own window, else makes one |
| User saves the content to a file and opens the file | own content: loads normally (the user's action) |
| User switches a routed page to an installed board editor | the user's choice; the board gets the text (open risk) |

## Concerns (resolved)

- Differences from the epic design: the value `"unknown"` in `SourceRoute`; `ownerEditorId` and `DownloadEntry.routed`
  for downloads; diagrams are not drawn on routed pages; bundled boards stay capability providers except
  `diagram.edit` (else the Drawing editor would be unusable); link and video results of site actions stay refused.
- A content policy for the preview was rejected by the epic.
- `handleOpenUrl` uses the focused page. It only adds a route, so a wrong guess can only restrict.
- Before writing code, check the sanitizer schema for loading attributes that `applyUntrustedResourcePolicy` does not
  list (`href` on SVG `image`, `xlink:href`); the `"routed"` origin must block them too.

## Acceptance criteria

- No request reaches the direct target from content of a proxied or Tor page: preview, Markdown, diagrams, link lists,
  image and data links.
- Every `http(s)` link from such content opens on the same route or is refused with a message.
- The record survives duplicate, move, restart; private pages are still not saved.
- A link for a new Tor page opens after Reconnect.
- `npm run typecheck`, `npm run lint` and the new tests pass with 0 skipped.

## Files changed

| File | Change |
|------|--------|
| `src/shared/source-session.ts` (new), `persistence.ts`, `link-data.ts`, `i18n/en/{editors,browser}.ts` | record, messages |
| `src/renderer/api/pages/page-source-session.ts` (renamed) and the files of the mapping table | field, rules |
| `src/ipc/capability-bus-channels.ts`, `contracts/downloads.ts`, `api-param-types.ts` | types |
| `src/main/capability/*`, `main/downloads/download-service.ts` | validation, download fields |
| `content/builtin-schemes.ts`, `resolvers.ts`, `open-actions/browser.ts` | routed links |
| `editors/browser/{browser-pages,BrowserEditor,BrowserTorModel,BrowserProfileNetworkModel,BrowserPageLinkOpener,browser-page-menu,webview-context-menu}.ts`, `views/BrowserDownloadsPopup.ts`, `site-extensions/SiteAction{Document,Results}.ts` | route, opener |
| `editors/{html,markdown,mermaid,log-view,link-editor,category,image}` files of step 3 | no direct loads |
| `api/capabilities/CapabilitiesClient.ts`, `api/internal/RendererEventsService.ts`, `scripting/ScriptRunner.ts`, `scripting/api-wrapper/PageWrapper.ts`, `PageCollectionWrapper.ts` | rules |
| `api/types/io.link-data.d.ts`, `assets/editor-types/io.link-data.d.ts` | field |
| `integration-test/tests/browser/profiles/{routed-content.test.mjs,helpers.mjs,route.test.mjs}`, `tor/tor.test.mjs`, `tor/fake-tor.mjs` (fail-once) | tests |
| `doc/architecture/browser-editor.md`, `pages-architecture.md` | by `/document` |

## Files that need no change

`main/app/html-preview-protocol.ts`, `content/providers/HttpProvider.ts`, `session-src`, `editors/svg/*`, `editors/grid/*`,
`editors/monaco/*`, `editors/video/*` players, `shared/link-open-menu.ts`, `ipc/contracts/clipboard.ts`,
`main/clipboard*`, the board bridge and `BOARD_BRIDGE_VERSION`.

## Deviations (implementation)

- `LinkEditor.imageProxy`: an embedded editor takes only the embedding's route (`null` for a direct browser page);
  `pageImageRoute` is used only without an embedding. With the `??` form a direct page's bookmarks would be closed.
- `content/builtin-schemes.ts` and `resolvers.ts` read the focused page through `app.pages`: a static import of
  `api/pages` from `builtin-schemes.ts` made an import cycle.
- `text.open` / `content.view` on routed content: the provider main picks is kept when it is platform or bundled,
  otherwise the best platform or bundled one is asked for by name.
- A link list embedded in a browser page takes that page's record (`LinkEditorEmbedding.sourceSession`); the context
  menu event carries it (`ContextMenuEvent.sourceSession`) to the "Open in ..." items that subscribers add.
- `HtmlBodyView` shows nothing while its page is not known.
- The page under `doc/architecture/key-files/pages-shell.md` for the renamed rules module was updated here.
- A source opened through a session is never fetched without one (`HttpProvider`): the stored descriptor holds
  `viaSession: true` instead of the handle, and a read without a handle fails with `editors.sourceSessionEnded`
  (a cached copy is shown where there is one). `ImageEditor` rebuilds its pipe from the stored source, and a
  board refuses a restored session-bound source. A session file written before this change has no `viaSession`:
  its sources load directly, as before.
- `mayLoadDirectly` is false for an unknown page; `MermaidEditor` renders again when its page is set.
