# US-2443: "Session only" pages for content opened out of a private page

Epic: [EPIC-252](../../epics/EPIC-252.md). Finding: BRW-B2 in
[05-browser.md](../../reviews/code-review-2026-12-21/05-browser.md). Decision D5.

## Goal

Content opened out of an Incognito or Tor page opens as usual, but the new page is **session only**: its address, content
and drafts are never written to disk, and agents get the same answer for it as for the private page it came from.

## Background

### Confirmed by code trace (the bug exists)

- `PagesPersistenceModel.isPersistedPage` drops only pages whose editor declares `sessionOnly`, and only the browser row
  does (`register-editors.ts`). Every derived page (monaco, link view, image, board, video) is saved to
  `openFiles<N>.json`.
- `PagesLifecycleModel.addEditorPage` calls `changeContent`, so `TextFileIOModel.doSaveModifications` writes the private
  content to `cache/<editorId>.txt` through the `CacheFileProvider` pipe.
- `PagesLifecycleModel.openFile` calls `recent.add(filePath)`; for a claimed download `filePath` is the private URL.
- `ImageEditor.restore` caches a non-file image as `cache/<id>.img`; `BoardEditorModel.ensureContentPath` writes a
  non-local source to `cache/<id>/<name>`.
- Page titles "Source: ...", "DOM: ...", "... Resources" carry the private page's title or URL into the tab strip and the
  agent page list. Private browser pages already suppress this (`browserPageTitle` in `browser-state.ts`).

### Existing pieces to reuse

- `isPrivateBrowserSession` / `agentMayAccessBrowserPage` (`src/shared/browser-agent-access.ts`).
- `editorRegistry.isSessionOnly`, `PagesPersistenceModel.isPersistedPage` (also filters groupings and active page).
- `PageWrapper.aiRestricted` (the call tree refuses every member below a restricted node) and `isAgentCaller`
  (`scripting/script-origin.ts`).
- `windowScreenRefusal` (`api/window-screen.ts`).
- `isPrivatePageSession` through `pageOwnerOf(...).isPrivate` in main.

## Design

### Owner module

New `src/renderer/api/pages/page-session-privacy.ts`. It imports only `shared/` modules, `file-path` and types (no
browser chunk, no `pages` singleton). Every rule below lives there; call sites do not re-spell it.

```ts
/** "user": from a private page the user opened (agents refused). "agent": from a private page the agent opened. */
export type SessionPrivacy = "user" | "agent";       // declare in shared/browser-agent-access.ts, re-export here
/** `false`: "not derived from the focused page". It never clears an existing flag. */
export type SessionPrivacyRequest = SessionPrivacy | false | undefined;

// shared/browser-agent-access.ts
export function privateSessionPrivacy(state: IBrowserAccessFlags | undefined): SessionPrivacy | undefined {
    if (!isPrivateBrowserSession(state)) return undefined;
    return state?.openedByAgent ? "agent" : "user";
}

// page-session-privacy.ts
export function pageSessionPrivacy(page): SessionPrivacy | undefined  // page.sessionPrivacy, else a private browser editor
export function isSessionOnlyPage(page): boolean                      // the ONE predicate
export function isOwnContent(source): boolean                         // never inherits (below)
export function inheritedSessionPrivacy(focused): SessionPrivacy | undefined
export function resolveSessionPrivacy(requested: SessionPrivacyRequest, ownContent: boolean, focused): SessionPrivacy | undefined
    // requested === false -> undefined; a value -> that value; else ownContent ? undefined : inheritedSessionPrivacy(focused)
```

`inheritedSessionPrivacy(focused)` returns **`focused.sessionPrivacy`** (the flag on the page, not a private browser
editor) and only when `navigator.userActivation.isActive`. So with a private browser page focused, sidebar, bookmark
and other links keep today's behavior; every route out of a browser page is explicit.

`isOwnContent` takes what the creating function knows before it builds anything: a plain local path or folder, an empty
new document, or a browser editor.

### The fact on the page

`PageModel.sessionPrivacy?: SessionPrivacy` (private setter) and `markSessionOnly(privacy)`. It only ever tightens
(`"user"` wins over `"agent"`); there is no way to clear it. It is written into `PageDescriptor.sessionOnly` so
`isPersistedPage` drops the page.

### Order: known before the first write

Every creating function calls `resolveSessionPrivacy` **at its start**, before any await, and calls
`fs.keepCacheInMemory(editor.id)` before the first `changeContent()`, `restore()` or `addPage` (whose `saveState` also
writes). It hands `resolved ?? false` to `addPage`, so the answer is not computed twice. `PageModel.attach` repeats the
cache block and deletes cache files only as a second layer (editor switches, anything missed).

### How a page gets the flag

1. **Explicit (routes that know their source):** a `sessionOnly?: SessionPrivacy | false` value on the open options,
   `ILinkData`, `PageOpenRequest` and the internal capability invoke options.
2. **Safety net:** a creating function with no explicit value, content that is not its own, a flagged focused page and a
   recent user action inherits (link list, markdown links, "open image", table-to-grid, paste, compare).

**Agent opens never inherit.** Every wrapper that opens pages passes `false` for an agent caller (step 2), because the
user may be typing in a private page while the agent works.

**Boards cannot say `false` or anything else.** The bridge `openRawLink` builds its `ILinkData` from named parameters,
`openContent` passes fixed arguments, and `board-capability-frame-adapter.ts` builds the invoke options from named
fields; none may spread board input. The one spread path is a link item: `linkToLinkData` (`shared/link-data.ts`)
deletes `sessionOnly`, so a link file or a site-extension link list cannot carry it.

### What "session only" means

| Writer | Rule | Where |
|---|---|---|
| Window state (page, groupings, active page) | page dropped | `isPersistedPage` |
| Text drafts, script panel, board page state, image annotations | kept in memory | `fs.ts` |
| Image `.img` cache | not written | `ImageEditor` |
| Board `ensureContentPath` of a non-local source | refused with an Error | `BoardEditorModel` |
| `recentFiles` | not added | `openFile`, `TextFileIOModel` |
| Favicon cache | not requested | `LinkEditor.isPrivatePage` |
| Move to another window, Duplicate, tab drag data | refused / not offered | `page-tab-state.ts`, `PageTabView` |
| Editor switch, navigating the same page | flag stays (it is on the page) | no code |
| Explicit Save / Save As | writes the file the user named; page stays session only; not added to recent | |
| `page.grouped` output of a session-only page | an empty or new grouped page inherits; output never goes into a grouped page that holds the user's own document (a new one is opened) | `PagesLayoutModel.requireGroupedText`, `inheritGroupedPrivacy` |
| Markdown body resources | a flagged page is always `"untrusted"` | `bodyOrigin` (US-2441) |

Decisions, most conservative option each:

- **Move and Duplicate are refused** for a flagged page. Both restore the copy from cache files or from a descriptor, so
  carrying the content would need either a disk write or a new transfer protocol. Refusing writes nothing and loses
  nothing. Private *browser* pages are not flagged and keep today's behavior.
- **Save As does not clear the flag.** Clearing it would have to rewrite drafts, history and the agent rule at once.
- **No quit prompt.** The tab shows the existing Incognito icon with a tooltip. Closing a modified tab still asks, as
  today.
- **Show Resources keeps the cURL lines with cookies.** The page is never saved and agents are refused. Writing them
  needs an explicit Save by the user.
- **A generic link** (no chosen profile) opened from a session-only page goes to an Incognito browser page. An explicit
  "Open in profile X" or "Open in default browser" is the user naming the destination and stays as today.
- **Titles** of pages made from a private page carry no page title or URL ("Source", "DOM", "Resources", "Image",
  "Certificate"), as private browser tabs already do.

### Agents

- A page with privacy `"user"` is restricted exactly like a user's private browser page. `PageWrapper.aiRestricted`
  returns the refusal (covers the call tree). Because `execute_script` reads wrapper members directly, the same
  refusal is thrown (`codedError("private-page", ...)`) by the wrapper's content members when
  `isAgentCaller(origin)`; `title` returns `"Private page"` instead of throwing so page listings work.
- Privacy `"agent"` stays readable.
- `window.screen` refuses while a **visible** page has privacy `"user"`. An `"agent"` flagged content page does not
  refuse: its content is already readable by the agent. The existing stricter rule for private browser pages is
  unchanged.
- The check stays in the two existing gates (`PageWrapper`, `windowScreenRefusal`); no new call sites.

### What cannot be closed (document, do not try)

- The user's own scripts read any page and can write it anywhere. `execute_script` has full Node and DOM access, so an
  agent that sets out to scrape the DOM or app memory is not stopped by any of these checks.
- A board's own storage (`persephone.storage`, files the board writes) is the board's own behavior.
- Other programs: the OS default browser, the OS clipboard and clipboard history.
- A safety-net open that starts more than a few seconds after the user's last input, with no explicit mark, is not
  inherited. All routes out of a browser page are explicit.
- **An already open single-instance board** that receives a private link is not flagged: it is the user's own long-lived
  page, and one link would remove it from restore for good. The received URL is not part of the persisted page state:
  `BoardSourceInbox.enqueue` keeps it in the in-memory `pending` queue (with a session handle it also sets
  `sourceRestoreBlocked`), and `openFile` returns at the interceptor "take" result before `recent.add`. What the board
  then stores is its own behavior. The same applies to a capability handler page that is reused.
- A tab title made from a file name (claimed download) stays visible in the tab strip.
- Route: a link followed from a Tor page's Resources list opens over a direct connection, as today (route handling is
  BRW-B6, roadmap, not this task).

## Implementation plan

Two hand-offs, each leaving the tree working. Run `npm run typecheck` after each step (through the lock wrapper).

## Hand-off A: the fact, every writer, agents, open paths, claimed download

### Step 1: the fact, and every writer respects it

- [x] `src/shared/browser-agent-access.ts`: add `SessionPrivacy` and `privateSessionPrivacy`.
- [x] New `src/renderer/api/pages/page-session-privacy.ts` as above.
- [x] `src/shared/persistence.ts`: `PageDescriptor.sessionOnly?: "user" | "agent"`.
- [x] `PageModel.ts`:
  ```ts
  private _sessionPrivacy?: SessionPrivacy;
  get sessionPrivacy(): SessionPrivacy | undefined { return this._sessionPrivacy; }
  markSessionOnly(privacy: SessionPrivacy): void {
      if (this._sessionPrivacy !== "user") this._sessionPrivacy = privacy;
      for (const editor of this.editors) fs.keepCacheInMemory(editor.id);
      this.state.update((s) => { s.version++; });   // repaints the tab
  }
  ```
  In `attach()` (second layer): if `_sessionPrivacy`, call `fs.keepCacheInMemory(editor.id)` and
  `void fs.deleteCacheFiles(editor.id)`. In `getDescriptor()` add
  `...(this._sessionPrivacy ? { sessionOnly: this._sessionPrivacy } : {})`. Add `readonly sessionPrivacy?` to
  `IPageHost.ts`.
- [x] `PagesPersistenceModel.ts`: `isPersistedPage` also returns false for `descriptor?.sessionOnly`; `constructPage`
  calls `page.markSessionOnly(desc.sessionOnly)` when present, before attaching editors.
- [x] `api/fs.ts`: add `keepCacheInMemory(id)` and `isCacheInMemory(id)` (a lower-cased id set plus a
  `Map<fileName, string>`). `saveCacheFile`, `getCacheFile`, `deleteCacheFile` use the map for such ids;
  `deleteCacheFiles` also clears the map entries; `copyCacheFiles` is unchanged.
- [x] `content/providers/CacheFileProvider.ts` `writeBinary`: `if (appFs.isCacheInMemory(this.pageId)) return;`
- [x] `editors/image/ImageEditor.ts` `cacheImageBuffer`: same early return with `this.id`.
- [x] `editors/board/BoardEditorModel.ts` `ensureContentPath`: after the plain-file branch, before `readBinary`:
  `if (appFs.isCacheInMemory(this.id)) throw new Error("This page is session only, so its content is not copied to disk. Read it with a content resource.");`
- [x] `PagesLifecycleModel.openFile`: `if (filePath && !isSessionOnlyPage(addedPage)) recent.add(filePath);`
- [x] `editors/content-host/TextFileIOModel.ts` (`saveFile` and `applyRenamedPath`): skip `recent.add` when
  `isSessionOnlyPage(this.model.page)`.
- [x] `editors/link-editor/LinkEditor.ts`: `isPrivatePage` returns
  `!!this.imageProxy?.private || isSessionOnlyPage(this.page)`.
- [x] `editors/markdown/MarkdownBodyView.ts` (US-2441's function, read it in the working tree):
  ```ts
  // before
  function bodyOrigin(filePath: string | undefined): MarkdownOrigin {
      return filePath ? markdownOriginForPath(filePath) : "local";
  }
  // after
  function bodyOrigin(filePath: string | undefined, sessionPrivacy: SessionPrivacy | undefined): MarkdownOrigin {
      if (sessionPrivacy) return "untrusted";
      return filePath ? markdownOriginForPath(filePath) : "local";
  }
  ```
  Both callers (the constructor of `MarkdownBlockView` and `blockProps()`) pass `this.model.page?.sessionPrivacy`.
- [x] `page-tab-state.ts`: `detach` and `duplicate` in `tabMenuAvailability` are false, and `canBeginDetach` /
  `canDuplicateModel` return false, when `page.sessionPrivacy` is set.
- [x] `ui/tabs/PageTabView.ts`: in `handleDragStart` set the `application/persephone-tab` data only when
  `!page.sessionPrivacy`; `handleDragEnd` returns early when it is set (in-window reorder still works through the trait
  data). In `updateView` add or remove, inside `titleLabel` before `titleText`, a span
  `data-name="tab-session-only"` holding `IncognitoIcon.createElement()` with `title = t("shell.sessionOnlyPage")`
  (size it like `encryptionIcon` in `PageTabView.css`; no color literals).
- [x] `src/shared/i18n/en/shell.ts`: `sessionOnlyPage: { message: "Session only: this page is not saved and will be gone when Persephone closes." }`.

### Step 2: agents

- [x] `editors/browser/agent-access.ts`: add
  ```ts
  export const SESSION_ONLY_REFUSAL = "This page was opened out of an Incognito or Tor page by the user. Agent access is disabled for privacy protection; open your own private page and open content from it, pages that come from your pages are yours to read.";
  ```
- [x] `scripting/api-wrapper/PageWrapper.ts`: one choke point, the page lookup.
  ```ts
  /** Lookup with no check: identity and tab facts only. */
  private get rawPage(): PageModel | undefined { return pages.query.findPage(this.pageId); }
  private get refused(): boolean { return this.rawPage?.sessionPrivacy === "user"; }
  /** Everything else. A new member that reads through this, mainEditor or contentEditor is covered. */
  private get page(): PageModel | undefined {
      if (this.refused && isAgentCaller(this.callContext?.origin)) throw codedError("private-page", SESSION_ONLY_REFUSAL);
      return this.rawPage;
  }
  ```
  `mainEditor` and `contentEditor` already read `this.page`, so content, filePath, pipe, language, editor, data,
  runScript, save, and the members that use `page` directly (workspaceFolder, editorSwitches, history, panels, grouped)
  are covered without further calls. Only these use `rawPage` and must not throw: `ready`, `pinned`, `pinSide`, `tab`,
  `hasEditor` (`!!this.rawPage?.mainEditor`), `modified` (same lookup as `contentEditor`, over `rawPage`), `title`
  (returns `"Private page"` for a refused agent caller), `aiRestricted` and `browserState`.
  - `aiRestricted()` returns `SESSION_ONLY_REFUSAL` when `this.refused`, else today's result.
  - `aiSummary()` when `this.refused`: `{ kind, id, title: "Private page", pinned, pinSide, active }` only.
    `aiChildren()` when `this.refused`: `[]`.
  - `aiChildren()` of an ordinary page: the `.grouped` summary prints `"Private page"` when
    `grouped.sessionPrivacy === "user"`, never the raw title.
  - `PageCollectionWrapper.aiChildren`: when `restricted` for a flagged page, print `"Private page"` and do not read
    `page.editor` or `page.workspaceFolder`.
- [x] **Agent opens pass `false`** (`isAgentCaller(this.callContext.origin)`):
  - `PageCollectionWrapper`: `openFile`, `openFolder`, `addEmptyPage`, `addEditorPage`, `addDrawPage`, `openLinks`,
    `openDiff`, `openUrl`, `openUrlInBrowserTab` pass `sessionOnly: false` to the lifecycle / `openPath` /
    `openRawLink` / `openDiff` / `addDrawPage` call (each gets the optional value in step 4).
  - `AppWrapper.ts`, agent caller only: `openRawLink` passes `false`; `createEventsProxy` sets
    `data.sessionOnly = false` in `sendAsync` of `openRawLink` and `openLink` when it is undefined; `capabilities` is
    a view whose `invoke` adds `sessionOnly: false` to the internal options.
  - `LogEntryHandle.openInEditor` (script-only method) always passes `sessionOnly: false`.
  - `openUrlInBrowserTab` never inherits when `openedByAgent`.
- [x] `api/window-screen.ts` `windowScreenRefusal`: in the loop, before the browser-editor test:
  ```ts
  if (page.sessionPrivacy === "user") return "Persephone's own window cannot be automated while a visible page was opened out of a private page. Whole-window snapshots and actions would expose it. Hide that page, then retry.";
  ```

### Step 4: open paths, pipeline and claimed downloads

- [x] `api/types/io.link-data.d.ts`: `sessionOnly?: "user" | "agent" | false`. `shared/link-data.ts`:
  `cleanForStorage` strips it, `linkToLinkData` deletes it from the spread link.
- [x] `open-request.ts`: add `sessionOnly` to `PageOpenRequest` and copy it in `createPageOpenRequest`.
- [x] `PagesLifecycleModel.ts`, with one options type `{ sessionOnly?: SessionPrivacyRequest }`:
  - `addPage(editor, existingPage?, onPageCreated?, options?)`: resolve first
    (`resolveSessionPrivacy(options?.sessionOnly, isOwnContent(editor), focused)`), then mark the new `PageModel`
    **before** `attach`.
  - `addEditorPage(..., editorSettings?, options?)`, `openLinks(links, title?, options?)`: resolve at the start;
    `keepCacheInMemory(editorModel.id)` before `restore()` / `changeContent()`; pass `resolved ?? false` to `addPage`.
  - `openFile`: resolve from `options.sessionOnly` at the start (own content: folder or plain local path);
    `keepCacheInMemory(editor.id)` right after `constructEditorFromFile`, before `restore()`; same before the restore
    in `retryOpen` when `page.sessionPrivacy` is set.
  - `addEmptyPage(options?)`, `addDrawPage(dataUrl, title?, options?)`, `openDiff(params, options?)` take and pass the
    value. `addDrawPage` / `openImageForEdit` send it in the capability options.
  - `movePageIn` and `duplicatePage` pass `false` (a flagged page is never moved or duplicated).
- [x] `PagesModel.openPath(filePath, options?)` puts the value on its link data.
- [x] `PageNavigator.ts`: after the leave confirmation, `if (options?.sessionOnly) page.markSessionOnly(options.sessionOnly);`
  and `buildEditor` calls `keepCacheInMemory` before each `restore()` when the page is flagged (pass the flag in).
- [x] Single-instance boards: `openSingleInstanceBoard` does **not** flag an existing page. A new board page takes the
  value through `openFile` / `addPage` (`addBundledBoardPage`, `openBoardHandlerPage`).
- [x] `api/pages/standalone-pages.ts`: every `addPage` call passes `false` (app pages, Log View).
- [x] `editors/image/image-pages.ts` and `PagesModel.openImageInNewTab`: 4th parameter `{ sessionOnly? }`; resolve at
  entry (own content: a plain local path), `keepCacheInMemory(editor.id)` before `editor.restore()`, pass to `addPage`,
  skip `cacheBlobUrl` when set.
- [x] `api/shell/snip-to-new-page.ts`: take `inheritedSessionPrivacy(focused)` before `startScreenSnip` (the snip
  outlasts the activation window) and pass `?? false`.
- [x] Explicit marks where the source page is known and work may be late:
  `TranslateTextPageController.ts` (source page of the translation), `editors/board/board-open-content.ts` and the
  `data:image` branch in `api/boards/board-host-rpc.ts` (the board's own page): `pageSessionPrivacy(sourcePage)`.
- [x] `PagesLayoutModel.requireGroupedText`: `const sessionOnly = pageSessionPrivacy(sourcePage)` first; pass it to
  `addEmptyPage` for a new grouped page, or `markSessionOnly` an existing one, before anything is written.
- [x] `editors/browser/browser-pages.ts` `openUrlInBrowserTab(url, options)`; `options.sessionOnly` is the request:
  ```ts
  const inherited = options?.openedByAgent ? undefined
      : resolveSessionPrivacy(options?.sessionOnly, false, model.query.focusedPage);
  if (inherited && !options?.incognito && options?.profileName === undefined) {
      options = { ...options, incognito: true, ...(inherited === "agent" ? { openedByAgent: true } : {}) };
  }
  ```
- [x] `content/open-actions/browser.ts`: pass `data.sessionOnly` into `openUrlInBrowserTab`; when it is a value,
  `browserMode` undefined or `"internal"` never goes to the OS browser. `browserPageId`, `os-default`, `incognito` and
  `profile:` are unchanged.
- [x] Capability invoke carries the value to the page it creates:
  `CapabilitiesClient.ts` `InternalCapabilityInvokeOptions.sessionOnly` → `ipc/capability-bus-channels.ts`
  (`CapabilityInvokeContext`, `BoundOpenDispatch`) → `main/capability-client.ts` (honored only when
  `bound.caller.kind === "platform"`, like `linkHandler`) → `main/capability-router.ts` →
  `open-dispatch-server.ts` → `builtinOpenHandlers` handler (`addEditorPage`) or
  `BoardCapabilityDispatcher.openReservation` → `openBoardHandlerPage` (new page only). The board frame adapter never
  sets it.
- [x] Claimed download:
  - `src/main/download-service.ts`: add `...(owner.isPrivate ? { privateOwnerId: owner.editorId ?? "" } : {})` to
    `eOpenClaimedBrowserDownload`. Do not use the presence of `sessionHandle`: routed profile sessions have one and are
    not private.
  - `src/ipc/contracts/downloads.ts`: `privateOwnerId?: string`.
  - `RendererEventsService.handleClaimedBrowserDownload`: `privateOwnerId !== undefined` means private; privacy is
    `"agent"` only when a browser editor with that id is found in `pages` and its state has `openedByAgent`, else
    `"user"`. A download from an ordinary session passes `false`.

## Hand-off B: browser routes, bridge version, tests, docs

### Step 3: the routes out of a browser page

- [x] `editors/browser/BrowserPageLinkOpener.ts`: becomes the exit point for derived content.
  ```ts
  get privacy() { return privateSessionPrivacy(this.model.state.get()); }

  async openText(options: { content: string; language: string; title: string; privateTitle: string }) {
      const { content, language, title, privateTitle } = options;
      const sessionOnly = this.privacy;
      if (!sessionOnly) { await app.capabilities.invoke("text.open", { content, language, title }); return; }
      pages.lifecycle.addEditorPage(EditorId.monaco, language, privateTitle, content, undefined, { sessionOnly });
  }
  ```
  A private source bypasses the `text.open` capability on purpose: a board registered for it could store the content.
  - `openImage`: `pages.openImageInNewTab(srcURL, this.privacy ? "Image" : undefined, sessionHandle, { sessionOnly: this.privacy })`
    (this also covers direct Incognito images, which have no handle).
  - `handOff`: a remembered "allow" stays silent, as today. Both the silent path and the prompt answer call
    `openPageSchemeCandidate(url, this.privacy)`.
- [x] `content/page-scheme-handoff.ts`: `openPageSchemeCandidate(url, sessionOnly?)` → `createLinkData(url, { sessionOnly })`.
- [x] `browser-page-menu.ts`: View Source and View Actual DOM call
  `model.pageLinks.openText({ content, language: "html", title: "Source: " + ..., privateTitle: "Source" })` (and
  "DOM"). `showResources`: `const sessionOnly = model.pageLinks.privacy;` and
  `pages.lifecycle.openLinks(links, sessionOnly ? "Resources" : title + " \u2014 Resources", { sessionOnly })`.
- [x] `webview-context-menu.ts`: View Source, View Actual DOM and Open SVG call `openText` the same way (SVG: both
  titles `untitled.svg`).
- [x] `BrowserSitePermissionsModel.ts` certificate view: on a private page use title `"Certificate"`; the PEM fallback
  calls `this.editor.pageLinks.openText`. The `certificate.view` invoke passes `sessionOnly` (the privacy) in its
  internal capability options.
- [x] `SiteActionResults.ts`: `SiteActionResultHooks` gets `sessionOnly?: SessionPrivacy`; pass it to `openLinks`,
  `addEditorPage`, `openSiteActionVideo` and, for `kind: "url"`, to
  `app.events.openRawLink.sendAsync(createLinkData(result.url, { sessionOnly }))`. `SiteActionDocument.ts` fills it from
  `privateSessionPrivacy(this.deps.model.state.get())` in both call sites; on a private page the result title becomes
  `"Result"`.
- [x] `PagesModel.openSiteActionVideo` and `editors/video/video-pages.ts`: pass `{ sessionOnly }` to `addPage`.
- [x] `editors/browser/BrowserDownloadsPopup.ts`: `openInPersephone(savePath, this.privateOwnerId ? "user" : undefined)`
  (keep the existing field access of that view). `content/open-in-persephone.ts`: take `sessionOnly` and send
  `createLinkData(filePath, { sessionOnly })` through `openRawLink` when set. Here the file is local, so only the
  explicit value marks the page.

### Step 5: bridge version, tests, docs

- [x] `src/shared/board-bridge-version.ts`: next version (1.79.0 unless taken), history line: "pages opened out of an
  Incognito or Tor page are session only; `persephone.call()` refuses the user's ones with `private-page`;
  `window.persephone` is unchanged." Same note in `assets/guides/agents/boards/bridge-versions.md` (precedent: 1.76.0).
- [x] UI tests (below).
- [x] Epic completion: `/document`, `/userdoc`, translations of `shell.sessionOnlyPage`.

## UI tests

Part of hand-off B.

Area `browser/page-tools` (`integration-test/tests/browser/page-tools/page-tools.test.mjs`, restart steps written like
`core/session`, `{ requires: ["launch"] }`). New fixture
`integration-test/fixtures/http/browser/page-tools/private-source.html` with the text `us2443-private-content` and an
image link to `resources.svg`.

The test drives menus as a user does. While a private browser page is visible `window.screen` is refused, so those
clicks use `ctx.script` with DOM `.click()` on `[data-name="toolbar-more"]`, then on the `[data-name="page-menu"]` row.

1. **Agent-opened Incognito page:** open the fixture with `openBrowserPage(ctx, url + "?m=us2443-private-url", { incognito: true })`.
   Use View Source, activate the browser page again, use Show Resources. Expect titles `Source` and `Resources…` without
   the URL, content readable (agent-owned), `[data-name="tab-session-only"]` in both tabs.
2. **Inherited:** on the Resources page (browser hidden, `window.screen` allowed) click the image link; the new page has
   the session-only icon.
3. **Control:** View Source of an ordinary page with a different marker.
4. Wait until the saved session contains the ordinary page and none of the private ids (and over one second more, for
   the draft debounce). `ctx.restartApp()`. Expect the ordinary page restored, the others gone, and no file under the
   profile's data folder (`path.dirname(app.fs.resolveDataPath("openFiles0.json"))`, recursive: `openFiles*`, `cache/`,
   `recentFiles.txt`) containing either private marker.
5. **User's page is refused:** open "Browser Incognito" through `[data-name="page-tabs-add"]` with DOM clicks, type the
   fixture URL into the `url-input` field (native value setter, `input` event, Enter `keydown`), View Source. Expect
   `ctx.call('pages["<id>"].content')` and `ctx.script` `return app.pages.findPage("<id>").content` to fail with the
   private-page text, the listed title to be `Private page`, and `window.screen.snapshot` to be refused while the page
   is visible.

Area `browser/downloads`: **claimed download from an Incognito page.** New fixture board
`integration-test/fixtures/boards/download-claim/` with `browserUrlMasks` for the marker path, trusted with
`trustFixtureBoard`. In an agent-opened Incognito page click a link to the fixture `/download` URL carrying the marker.
Expect the board page to open with the session-only icon; after restart it is gone and `recentFiles.txt` and
`openFiles0.json` lack the marker. Untrust the board in `finally`.

Why they fail without the fix: the derived pages are written to `openFiles0.json` and `cache/`, come back after the
restart, the URL is in `recentFiles.txt`, and step 5 returns the content.

## Concerns

All resolved above (decisions under "What session only means" and "What cannot be closed"). Two things to watch:

- `navigator.userActivation.isActive` must be true after a CDP click from `window.screen`; test step 2 proves it. If it
  is not, stop and report: do not drop the condition.
- `PageModel`, `PagesLifecycleModel` and `BoardEditorModel` are large files (guardrail 3): rules go into
  `page-session-privacy.ts`; only the field, the option and one-line calls go into them.

## User-visible changes

- Pages opened out of Incognito or Tor pages show an Incognito icon, are not restored after restart or language reload,
  are not listed in recent files, and cannot be moved to another window or duplicated.
- Their titles no longer contain the private page's title or URL.
- A link followed from such a page (without choosing a profile) opens in Incognito.
- Agents are refused the user's ones.
- New message: `shell.sessionOnlyPage`.
- Guides at epic completion: `assets/guides/editors/browser/index.md` (the paragraph on private pages),
  `assets/guides/agents/pages.md` (private pages), `assets/guides/agents/browser.md`,
  `assets/guides/agents/boards/bridge-versions.md`, `whats-new.md`. Developer docs: `browser-editor.md`,
  `pages-architecture.md`, `key-files.md`.

## Acceptance criteria

- [x] Every route (View Source, View Actual DOM, Show Resources, Open SVG, Open Image, board scheme hand-off, site action
  result, claimed download, private download "open") gives a session-only page.
- [x] No file in the data folder holds the private URL or content, before or after restart.
- [x] Ordinary pages' View Source is still restored.
- [x] Agents are refused a user's session-only page (call tree, `execute_script` wrapper, `window.screen`) and can read
  their own.
- [x] A page an agent opens is never flagged; an existing single-instance board is never flagged; a flagged page's Markdown is `untrusted`.
- [x] The two UI test modules pass; typecheck and lint pass.

## Changes after the review

- Script output of a session-only page replaced and marked a grouped page of the user's own, which would have lost its
  draft. It now opens a new grouped page. Test: "script output of a session-only page never goes into the user's own
  grouped document".
- `ImageActions` (open in image view, edit in drawing editor) and Show Resources of the HTML editor name the source page
  explicitly instead of relying on the focused page.
- A browser session's "Open in browser tab" passes `false`.

## Deviations in hand-off B

- The page-tools test serves its private page from a loopback server inside the test, with markers made at run time,
  instead of a `private-source.html` fixture: a fixture (and its work copy in the profile) would itself hold the marker.
- The disk scan covers the whole profile folder. Files the running app keeps locked cannot be read; the test accepts only
  `LOCK` files and the ordinary pages' partition (`Partitions/browser-default/`) in that list.
- The private-page test is `pages opened out of an Incognito page are session only and never written to disk`; the shared
  scan is `integration-test/tests/helpers/profile-scan.mjs`.
- `BrowserPageLinkOpener.privacy` also honours a flag on the page itself (`pageSessionPrivacy`), and every browser route
  passes `false` for an ordinary page, so a focused session-only page cannot mark it.
- `SiteActionResults` passes `sessionOnly` through `app.openRawLink`, which already takes it.
- UI-tested routes: View Source, Show Resources, a link clicked on the Resources page, claimed download. View Actual DOM,
  Open SVG, Open Image, the certificate viewer, scheme hand-off, site action results and "Open in Persephone" of a
  private download are implemented without their own test.

## Files changed

| File | Change |
|---|---|
| `src/shared/browser-agent-access.ts`, `src/shared/persistence.ts`, `src/shared/link-data.ts` | privacy type and fields |
| `src/shared/board-bridge-version.ts`, `src/shared/i18n/en/shell.ts`, `src/ipc/contracts/downloads.ts`, `src/ipc/capability-bus-channels.ts` | version, message, payloads |
| `src/main/capability-client.ts`, `src/main/capability-router.ts`, `src/renderer/api/capabilities/` `CapabilitiesClient.ts`, `open-dispatch-server.ts`, `BoardCapabilityDispatcher.ts`, `builtin-open-handlers.ts` | carry the value |
| `src/renderer/api/pages/page-session-privacy.ts` (new) | the rules |
| `src/renderer/api/pages/` `PageModel.ts`, `IPageHost.ts`, `PagesLifecycleModel.ts`, `PagesPersistenceModel.ts`, `PagesLayoutModel.ts`, `PageNavigator.ts`, `open-request.ts`, `page-tab-state.ts`, `standalone-pages.ts`, `PagesModel.ts` | flag, inheritance, refusals |
| `src/renderer/api/` `fs.ts`, `window-screen.ts`, `types/io.link-data.d.ts`, `internal/RendererEventsService.ts`, `shell/snip-to-new-page.ts`, `boards/board-page-router.ts`, `boards/board-host-rpc.ts` | cache, screen rule, routes |
| `src/renderer/content/` `providers/CacheFileProvider.ts`, `open-actions/browser.ts`, `page-scheme-handoff.ts`, `open-in-persephone.ts` | writers and routes |
| `src/renderer/editors/browser/` `BrowserPageLinkOpener.ts`, `browser-page-menu.ts`, `webview-context-menu.ts`, `browser-pages.ts`, `agent-access.ts`, `BrowserSitePermissionsModel.ts`, `SiteActionResults.ts`, `SiteActionDocument.ts`, `BrowserDownloadsPopup.ts` | explicit routes |
| `src/renderer/editors/` `content-host/TextFileIOModel.ts`, `image/ImageEditor.ts`, `image/image-pages.ts`, `board/BoardEditorModel.ts`, `board/board-open-content.ts`, `link-editor/LinkEditor.ts`, `video/video-pages.ts`, `markdown/MarkdownBodyView.ts`, `monaco/contributions/translate/TranslateTextPageController.ts` | writers and marks |
| `src/renderer/ui/tabs/PageTabView.ts`, `PageTabView.css` | icon, drag |
| `src/renderer/scripting/api-wrapper/` `PageWrapper.ts`, `PageCollectionWrapper.ts`, `AppWrapper.ts`, `LogEntryHandle.ts` | agent rule, agent opens |
| `src/main/download-service.ts` | private owner on the claimed download |
| `assets/guides/agents/boards/bridge-versions.md` | version note |
| `integration-test/tests/browser/page-tools/`, `tests/browser/downloads/`, two fixtures | tests |

## Files that need no change

- `register-editors.ts`, `editorRegistry.ts`: the browser's `sessionOnly` declaration stays as is.
- `PagesModel.attachPage` / `removePage`, `RecoveryPlaceholder`, `PageRecovery`: a flagged page is never restored.
- `main/page-move.ts`, `main/drag-model.ts`: `movePageOut` returns null and the page stays.
- `main/open-windows.ts`, the `windows` agent node and the Open Tabs list: they read saved window state, which has no
  such pages.
- `GlobalEventService.ts`: an OS drop opens only existing local files, so dragging a private link onto the app opens
  nothing.
- `browser-search-history.ts`, `recent.ts`, `network-logger.ts`: already private-safe or handled at the caller.
- `popup-policy.ts`, `BrowserPageLinkOpener.openLink`: popups and new tabs stay inside the private session.
- There is no "save page as PDF" route in the browser editor.
