# 14 Board editor, board shim and board registry in the renderer (second round)

Reviewed at `a1e2d0b09`. In the first round this area was spread over
[02](../code-review-2026-12-21/02-board-platform.md), [03](../code-review-2026-12-21/03-catalogs-tools.md) and
[08](../code-review-2026-12-21/08-editors-content.md). The main-process side is in
[02-board-platform.md](02-board-platform.md) of this round. Nothing was run; every bug comes from reading code.

## Summary

**Verdict: Mixed, leaning Good. Slightly better than the first round.** The fixes of the first round hold. The bugs
below are almost all older and sit in files that nobody had read.

What is good:

- **The frame boundary is sound.** `BoardFrameSession` is the one owner of "is this frame alive". Every message is
  checked for origin, source window and frame generation, every handler sits behind one gate table, and the end of a
  frame ends its pending requests, fetches, content resources, chrome and return URLs. I found no way to spoof an origin
  or to act after dispose.
- **Toolbar and status-bar input is validated completely** (`board-chrome-protocol.ts`), SVG icons are rebuilt from an
  allowlist, and icon files cannot leave the board folder.
- **Permission display and grant agree.** Dialog, Board Info and enforcement use one `BoardGrant`, and main checks that
  what it stores is what the dialog showed.
- **`BoardFrameChrome`, `BoardSourceInbox`, `BoardPageStateStore`, `BoardsPanelDiscovery`** each have one clear job. The
  new Boards panel handles overlapping scans and root changes correctly.
- The shim, the guides and the bridge agree: a script found no member in the guides that the shim lacks.

The 3 biggest problems:

1. **`content.open()` ignores the network permission and the private session** (BED-B1). A rule was added behind a
   branch that is never reached, and no test calls `content.open()`.
2. **State that the user or the document owns is copied and then not kept in step**: toolbar values (BED-B2), the file
   path of a content board (BED-B4), what a board says before its page has loaded (BED-B3).
3. **One bridge method costs 8 code files on the frame side and 4 on the main side** (BED-1). The difference is
   hand-written forwarding.

## Coverage

- **Read in full:** all of `editors/board/` with `frame/`, `model/` and `chrome/`; all of `src/board-shim/`,
  `board-shim.ts`, `preload.ts`; `src/ipc/board-bridge/frame-protocol.ts` and `ui-catalog.ts`; `api/board-settings/`,
  `api/board-vars/`, `api/board-navigation-return.ts`, `api/boards.ts`; in `api/boards/`: custom-editor-registry,
  board-page-router, board-host-rpc, board-registry, request-board-trust, board-i18n, board-permission-copy,
  board-scaffold, board-display-text, board-editor-source, board-manifest-io, board-namespace, board-panel-discovery,
  link-handler registry, busy-boards and the small ones; all of `editors/board-info/`, except the last 85 lines of
  `BoardSourceModel` and `BoardZipVersionsModel` (skimmed); all of `src/shared/board/`.
- **Read outside the area, for traces:** `rebuild-pipe.ts`, `scheme-registry.ts`, `builtin-schemes.ts` (HTTP and Mneme),
  `SourceSync`, `TextFileIOModel`, `content-host-slot`, `host-transfer`, `editor-factory`, `MainSnapshotMirror`,
  `board-git-catalog`, `app-startup`, `BoardLifecycle`, the capability frame adapter, `board-file-access` (source
  grants), `rpc/app.ts`, `board-trust-store.ts`.
- **Not opened:** `api/dialogs/TrustBoardDialog*`, `BoardCapabilityDispatcher` beyond `dispatch`, the install, version,
  Git, publish and update files (agent 03), `port-protocol.ts` and `boot.ts` in detail (agent 02).

## Fixes of the first round

| Old id | Verdict | Note |
|---|---|---|
| EDC-B6 (US-2532) | holds | `BoardPageStateStore` reads the id on each use. Old files under the old id stay in the cache, as recorded. |
| EDC-2 | holds | The board strategy uses `transferHostInto`; no second attach. |
| EPIC-264, US-2503 (reload) | holds | `restore()` and the hidden-handle rule ask main (`isBoardOwnerBusy`); no copy of the busy fact is trusted. |
| US-2505, PLAT-B10, B11 | holds | The change dialog passes exactly the remembered paths it showed. `BoardGrant.same` compares meaning, not key order. |
| US-2509 (trust identity) | holds | The renderer reads no trust from a manifest; a rename moves the record. |
| US-2510 (reserved names) | holds | Variables use levels without a prototype. Board settings still use plain objects (small items). |
| US-2504, US-2534 (settings store) | partly | A locked file is still taken for an empty one. Reported as NAV2-B1 and NAV2-B2 in [11-navigability.md](11-navigability.md); I confirm both. |
| US-2426 (Boards panel) | holds | One small gap: an unreadable `.boards` folder leaves the panel blank. |

All other fixes in this area hold. US-2432 (Terminal board) is content in `assets/`; I read only its toolbar calls.

## Bugs

### BED-B1: `persephone.content.open()` ignores the "internet only" permission and the private session of a link
- **Severity:** High   - **Status:** CONFIRMED   - **Origin:** older (2026-10-02, US-1596; never worked)
- **Where:** `src/renderer/content/rebuild-pipe.ts:43-55`; `src/renderer/content/builtin-schemes.ts:266-267`
  (`resolveHttp`); caller `src/renderer/editors/board/model/BoardContentResources.ts:57-68`, `:101`
- **Trigger -> result:**
  - A board with `network: "internet"` calls `content.open("http://192.168.1.1/")` or a `localhost` address. It gets the
    answer. The user accepted "Connect to public internet services; local and private network addresses are blocked".
    The rule that keeps a board without `appScripting` away from Persephone's own MCP port is skipped too.
  - The user clicks a download in a Tor or Incognito page and a board claims it. The board reads the source with
    `content.open()`. The request leaves from the user's real address and without the page's cookies. The guide says
    that it goes "through that page's browser session" (`custom-editors-advanced.md:33`). Since EPIC-252 `getFilePath()`
    refuses on such a page and tells the board to use a content resource, so this is the path a simple board has to
    take.
- **Why it happens:** `pipeFromLink` first asks `resolveRegisteredSourcePath(link)` and returns its pipe. `http` and
  `https` are registered platform schemes since EPIC-105, so this always succeeds. The code below it, which puts
  `boardNetworkPolicy` and `sessionHandle` into the provider, is never reached for an HTTP link.
  `HttpProvider.fetchResponse` then uses the plain `nodeFetch`. The caller tests only `network === false`, and
  `consumeSessionHandle` throws the unused handle away. `persephone.fetch()` is not affected: it passes the policy to
  `nodeFetch` itself.
- **Fix:** pass both options into the resolution: `resolveRegisteredSourcePath(link, { sessionHandle, boardNetworkPolicy
  })` seeds the `ILinkData`, and `resolveHttpPipeDescriptor` writes both into the provider config. Then delete the
  unreachable branch. As a second guard, `BoardContentResources.open` refuses an HTTP pipe that carries no policy. Add a
  test with a fixture board on `network: "internet"` and the local fixture server, and one from an Incognito download
  claim.

### BED-B2: Updating one toolbar control resets what the user typed or chose in all others
- **Severity:** Medium   - **Status:** CONFIRMED   - **Origin:** older (regression of EPIC-146, `551489d23`)
- **Where:** `src/renderer/editors/board/model/BoardFrameChrome.ts:92-116`;
  `src/renderer/editors/board/BoardToolbarControls.ts:189-222`, `:380-441`, `:508-518`
- **Trigger -> result:** A board declares a text box and a "Refresh" button. The user types a filter. The board calls
  `toolbar.update([{ id: "refresh", disabled: true }])`. The text box becomes empty, and if the 500 ms delay had not
  passed, the board never receives the text. A toggle, a select, a segmented control and a breadcrumb jump back in the
  same way, while the board already acted on the new value.
- **Why it happens:** a user change is written only into the descriptor of the control's view record. `updateToolbar`
  builds the new list from the model's items, which still hold the values of the last `set()`, and `renderCatalog` gives
  every record its item again. Before EPIC-146 a patch was merged into the record's own descriptor. The guide promises:
  "Values are host-owned, so a board does not need to echo an action before calling `update()`"
  (`toolbar-and-footer.md:46`).
- **Fix:** let the model own the value. `BoardFrameChrome.setControlValue(owner, id, value)` changes the item, and the
  record calls it before it emits (for a text box on each keystroke, before the delay). The record then keeps no second
  copy.

### BED-B3: Status text, tab mute button and working state are lost when a board sets them while it loads
- **Severity:** Medium   - **Status:** CONFIRMED   - **Origin:** older (2026-11-11; the toolbar half was fixed then)
- **Where:** `src/ipc/board-bridge/frame-protocol.ts:230-232`;
  `src/renderer/editors/board/frame/BoardFrameSession.ts:306-311`;
  `src/renderer/editors/board/frame/board-frame-composition.ts:57-64`
- **Trigger -> result:** A board calls `persephone.setStatusText("12 items")`, `page.setMuted(false)` or
  `setWorking(true)` in its top-level script, as the example for `setMuted` in `board-ui.md` does. The text or button
  appears for a moment and then disappears for good.
- **Why it happens:** these events are sent at once. When the document's `load` fires, `handleLoad` retires the previous
  frame generation, and `chrome.retireFrame` plus `setWorking(false)` clear everything stamped with it, which includes
  what the new document just said. The shim holds back events for exactly this reason, but only the five toolbar and
  status-bar events are in `BOARD_TO_HOST_EVENTS_AFTER_LOAD`. `saveHandler` has its own repair (`save.handlerSync`).
- **Fix:** add `statusText.set`, `muted.set` and `working` to the set, and correct its comment (it waits for the port
  init, not for `load`). `saveHandler` could join too and `save.handlerSync` go. Guardrail 6 applies: bump the bridge
  version.

### BED-B4: A content board keeps the old file path after Save As or a rename
- **Severity:** Medium   - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `src/renderer/editors/board/BoardEditorModel.ts:533-538`, `:630-634`; `BoardContentEditorModel.ts` has no
  override; reader `src/renderer/api/pages/PagesQueryModel.ts:33-42`
- **Trigger -> result:** Make a new Excalidraw drawing and save it as `a.excalidraw`. Open `a.excalidraw` from the
  Explorer. A second tab opens with a second document for the same file; whichever saves second gets the "changed on
  disk" question. After renaming an open file from its tab, the page is found only under the old name: opening the new
  name makes a second tab, and creating a new file under the old name brings the wrong tab forward. After a reload
  `getFilePath()` gives the board the old path, or nothing.
- **Why it happens:** the base class answers `state.filePath ?? contentHost.filePath`. The board class replaces this
  with `state.filePath ?? sourceLink.filePath`, both written once at the open. Save As and rename write only into the
  text host. The board follows the host for the title (`onHostStateChanged`) but not for the path.
- **Fix:** `BoardContentEditorModel.currentFilePath()` returns the host's path when there is a host. Do not store
  `state.filePath` for content boards. A new drawing then also stops counting as a "plain board page" once it is saved,
  so the manifest name can no longer be put over its file name.

### BED-B5: "Open Image in New Tab" fails for JPEG, WebP, GIF and SVG images in a board
- **Severity:** Medium   - **Status:** CONFIRMED   - **Origin:** older (2026-11-27, US-2247)
- **Where:** `src/renderer/api/boards/board-host-rpc.ts:76-83`, `:218-236`; `src/main/board-host/rpc/app.ts:87`;
  `src/board-shim/board-context-menu.ts:60-71`
- **Trigger -> result:** Right-click a JPEG that a board shows from its folder or from a `blob:` URL -> **Open Image in
  New Tab** -> "Failed to open image: The Board does not own this link scheme."
- **Why it happens:** the menu converts such an image to a `data:` URL with its own type. US-2247 added a scheme check
  that lets only `data:image/png;base64,` through. The branch that opens any `data:image/` in the Image Viewer follows
  after it.
- **Fix:** allow `data:image/` when `editor` is `image-view`, in both places, through one function in
  `src/shared/board/`.

### BED-B6: A board without any permission can read the user's Mneme documents
- **Severity:** Medium (privacy)   - **Status:** CONFIRMED   - **Origin:** older (US-1596)
- **Where:** `src/renderer/editors/board/model/BoardContentResources.ts:84-91`
- **Trigger -> result:** Mneme is connected. A board whose dialog said "No permissions requested" calls
  `content.open("mneme://notes/index.md")` and gets the text. With `network: "internet"` it can send it away. It has to
  know or guess the path; it cannot list.
- **Why it happens:** the provider types `http`, `data`, `mneme` and `guide` pass without a file check, on the idea that
  only `file` has a path to authorize. `openRawLink` does refuse `mneme:` for boards. Neither the permission table nor
  the list of supported links in the guide names Mneme.
- **Fix:** allow `mneme` only for the page's own source and its delivered context items, or with `fileSystem: "full"`.

### BED-B7: A catalog event at startup can make boards restore as the wrong editor
- **Severity:** Medium (rare)   - **Status:** PLAUSIBLE: the path is complete in code, but I could not measure how often
  the later refresh ends too late   - **Origin:** older
- **Where:** `src/renderer/api/boards/custom-editor-registry.ts:421-434`, `:512`;
  `src/renderer/api/app-startup.ts:146-184`; readers `src/renderer/editors/board/index.ts:85`, `:161-173`
- **Trigger -> result:** Persephone starts with open board pages while the Git catalog loads in the background. A folder
  board comes back as a plain Explorer page, and a stream board (video, PDF) as a simple board without
  `host.streamUrl()`. The wrong form is then saved with the session.
- **Why it happens:** each catalog update starts `refresh()` again. A refresh that was overtaken returns without writing
  its entries. `ensureInitialized` awaits only its own refresh and then sets `initialized = true`, also when that
  refresh wrote nothing. The restore step continues with an empty registry until the newer refresh is done.
  `BoardInfoEditorModel.register` (`:671`) relies on `await refresh()` in the same way.
- **Fix:** an overtaken `refresh()` returns the promise of the newest one, so "awaited" means "entries are current". The
  same rule helps every caller.

### BED-B8: A board page that cannot show its board has no way out, and a disabled bundled board shows a dead "Trust board" button
- **Severity:** Low   - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `src/renderer/editors/board/BoardEditorView.ts:252-274`;
  `src/renderer/api/boards/request-board-trust.ts:47`
- **Trigger -> result:** Disable Excalidraw in the hub while a drawing is open. The page says "This board is not
  trusted", which is wrong, and **Trust board** does nothing. The page also has no editor switch, because the toolbar
  belongs to the running board. Opening the file again only shows this page. The same dead end exists when the board
  folder was deleted. The user must close the tab and open the file once more; unsaved text is asked about, so nothing
  is lost.
- **Why it happens:** a disabled bundled board is "not permitted", which the view shows as "untrusted".
  `requestBoardTrust` answers `false` at once for a bundled board. The three placeholder views do not contain
  `SwitchWidgetView`.
- **Fix:** a separate "disabled" branch with an **Enable** button (`setBundledDisabled(id, false)`), and
  `PageToolbarView` above all three placeholders.

### BED-B9: Board properties call a bundled board "Not trusted" and offer an Unregister that does nothing
- **Severity:** Low   - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `src/renderer/editors/board-info/BoardInfoEditorView.ts:239-243`, `:478-488`;
  `BoardInfoEditorModel.ts:583-596`; `src/renderer/api/boards/board-lifecycle.ts:61`
- **Trigger -> result:** Open Excalidraw -> **…** -> Board properties. The page shows a yellow "Not trusted" next to its
  granted permissions. **Unregister** asks for confirmation, then empties the page. The board is still there.
- **Why it happens:** `isTrusted` is true only for a user-trusted board, and `unregister` returns `true` for a bundled
  one without doing anything. `props.isBundled` exists but only hides a deprecation warning.
- **Fix:** for `isBundled` show "Bundled with Persephone" and replace the button by **Disable**.

### BED-B10: One argument that cannot be copied, passed at startup, breaks the whole bridge of a board
- **Severity:** Low   - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `src/board-shim/main-port-channel.ts:30-34`, `:85-103`; `src/board-shim.ts:90-99`
- **Trigger -> result:** A top-level script calls `persephone.storage.set("k", reactiveProxy)` or passes a function in
  an options object. No error comes back. All other calls made at startup hang, and `getFilePath()`, `host.getContent()`
  and `content.open()` never answer. The same call made a second later rejects with a clear message.
- **Why it happens:** calls before the port arrives are queued. `replace()` posts the queue in a loop; the first
  `DataCloneError` leaves the loop, so the rest of the queue is lost, `connected` is not sent, and `handshake.settle()`
  after it never runs.
- **Fix:** test the message when it is queued (`structuredClone` as `service-api.ts` does) and reject that call; put a
  `try/catch` around each queued post.

### BED-B11: Two frames of a content board do not see each other's edits
- **Severity:** Low (no shipped board does this)   - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `src/renderer/editors/base/content-host-slot.ts:222-246`;
  `src/renderer/editors/board/frame/content-host-bridge.ts:64-71`
- **Trigger -> result:** A content board has a sidebar view that edits with `host.setContent()`. The main view gets no
  `onContentChange`, its `host.getContent()` still returns the old text from the shim's cache, and its next write
  removes the edit.
- **Why it happens:** the echo guard belongs to the document slot, not to the frame that wrote. It hides the change from
  every frame.
- **Fix:** pass the writing frame through `applyBoardContent(content, frame)`, and send the change to all other frames.

### BED-B12: The built-in right-click menu dies when a board redraws its body
- **Severity:** Low   - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `src/board-shim/board-context-menu.ts:264-289`, `:423-425`
- **Trigger -> result:** Right-click once, let the board run `document.body.innerHTML = ...`, right-click again ->
  nothing appears, and the native behavior is suppressed too. It lasts until the board reloads.
- **Why it happens:** the menu element is created once inside `body` and reused without checking that it is still in the
  page.
- **Fix:** `if (ctxMenuEl?.isConnected) return ctxMenuEl;`

### BED-B13: Catalog screenshots show their placeholder at the wrong time
- **Severity:** Low   - **Status:** PLAUSIBLE: the condition is inverted; the exact picture was not looked at   -
  **Origin:** older
- **Where:** `src/renderer/editors/board-info/BoardScreenshotView.ts:57-68`, `:94-99`
- **Trigger -> result:** With an image, the grey board icon is meant to be hidden but is asked to be visible; without
  one, the other way round. The image also has an inline `display: block`, which beats its `hidden` attribute, and
  `hidden` has no effect on an SVG element. So an icon sits beside each screenshot, and a failed image leaves a broken
  picture instead of the icon alone.
- **Fix:** append only the element that is to be shown (`replaceChildren`).

## The key question: one more method on `window.persephone`

| Step | Answered in the host window (`page.setTitle`, `487b8ab07`) | Answered in main (`openTerminal`, `7f6942788`) |
|---|---|---|
| Contract | `ipc/board-bridge/frame-protocol.ts` | `ipc/board-bridge/port-protocol.ts` |
| Shim | `board-shim/<area>-api.ts` (new area: also `board-shim.ts`) | same |
| Routing | `frame/board-host-router.ts`, `frame/board-frame-composition.ts` | none (new area: `rpc/table.ts`) |
| Feature | `frame/<x>-bridge.ts`, `model/<X>.ts`, `BoardEditorModel.ts` | `main/board-host/rpc/<area>.ts` |
| Version | `shared/board-bridge-version.ts` | same |
| **Code files** | **8** | **4 to 6** |

Both also need `bridge-versions.md`, the guide page of the area and a test. **Three files can go on the frame side**:
the router entry, the edit in the composition and, for the simple ones, the bridge class. See BED-1.

## Refactorings

### BED-1: Frame features register their own handlers
- **Priority:** P2   - **Effort:** M
- **Where:** `src/renderer/editors/board/frame/board-host-router.ts` (574 lines), `board-frame-composition.ts`,
  `page-state-bridge.ts`, `page-title-bridge.ts`, `working-folder-bridge.ts`, `notify-bridge.ts`,
  `shared-state-bridge.ts`
- **Problem:** The router names each of 46 messages three times (key, an unused first argument, the forwarded method)
  and forwards to one of 15 features, which must be listed in `BoardHostFeatures`, built in the composition and passed
  in. Three bridges (`PageStateBridge`, `PageTitleBridge`, `WorkingFolderBridge`) only forward to a model class. What a
  reviewer needs from this file, the gate of each message, is spread over 440 lines.
- **Refactor:** one exhaustive table `FRAME_GATES: { [M in keyof BoardToHostRequests | keyof BoardToHostEvents]: Gate }`
  (about 60 lines, the security decision in one view). `BoardFrameEndpoint.handle` and `on` look the gate up and refuse;
  the generation check moves there too. Each feature calls `endpoint.handle(...)` in its constructor, as every shim area
  already does with `hostFrame`. Delete `board-host-router.ts` and the three forwarding bridges.
- **Payoff:** a new method is contract, gate row, shim, feature, version: 5 files. A missing gate is a compile error,
  today it is `undefined` and means "everyone". About 500 lines go.
- **Risk / contracts:** keep the rejection log texts and the `untrusted` code; keep `undelivered` for `contentOpen` and
  `fetch`. Steps 6 and 3 of the recipe in `how-to-add.md` change.

### BED-2: One source of truth for a board page's document path
- **Priority:** P2   - **Effort:** S   - **Where:** `BoardEditorModel.ts:92-111`, `:533-538`, `:588-634`,
  `BoardContentEditorModel.ts`, `BoardStreamEditorModel.ts`
- **Problem:** the path lives in `state.filePath`, `state.sourceLink` and the host, plus `contentPath` and
  `contentCached`. The materialized copy also has no guard: two frames that call `getFilePath()` together download twice
  and leak one pipe.
- **Refactor:** `model/BoardContentFile.ts` with `currentPath()`, `ensureLocalPath()` (one shared promise),
  `persisted()` and `dispose()`, built like the other collaborators; the content board gives it the host's path. This is
  the second half of EDC-8.
- **Payoff:** removes BED-B4 and its class; four `sourceLink` / `filePath` rules get one name. `BoardEditorModel`
  shrinks for the first time since the split (918 lines in the first round, 922 now; guardrail 3).
- **Risk / contracts:** persisted field names stay; `getFilePath()` of simple boards must stay byte-identical.

### BED-3: The toolbar's current values live in `BoardFrameChrome`
- **Priority:** P2   - **Effort:** S   - **Where:** `model/BoardFrameChrome.ts`, `BoardToolbarControls.ts:51-62`, `:272-441`
- **Problem:** the cause of BED-B2: two copies of a control's value, and the model holds the older one. `inBoardMenu`
  and `atStart` are written twice as well.
- **Refactor:** as in the fix of BED-B2; the view record becomes a pure renderer of the model's item. The two predicates
  move to `board-chrome-protocol.ts`.
- **Payoff:** an agent that reads the toolbar state through the model also sees what the user sees.
- **Risk / contracts:** keep the 500 ms delay for the message to the board, not for the model.

### BED-4: Board Info as sections
- **Priority:** P3   - **Effort:** M   - **Where:** `board-info/BoardInfoEditorView.ts:216-490` (`renderProperties`, 275
  lines), `BoardInfoEditorModel.ts:77-142`, `:431-544`
- **Problem:** `BoardPropsInfo` copies about 45 manifest and registry fields one by one, and the view renders them in
  one method. Every state change, each window focus and each service status rebuild the whole page. A new manifest field
  is edited in four places.
- **Refactor:** `BoardPropsInfo` holds `manifest: NormalizedBoardManifest` and the few facts that are not in it (trust,
  install, source, service). The view becomes a list of section functions `(info) => HTMLElement | undefined`.
- **Payoff:** a manifest field shown in Board Info is one section edit. BED-B9 becomes one condition in the header
  section.
- **Risk / contracts:** the Board Info facade for agents reads `props`; keep its projected names.

I looked at `HostFrameChannel` (shim) and `BoardFrameEndpoint` (host). They are mirror images of about 200 lines each,
but their liveness rules differ on purpose. Merging them is not worth it.

## Open refactorings of the first round

| Old id | State | Note |
|---|---|---|
| EDC-2 | done | `transferHostInto` with rollback |
| EDC-8 | open | Shared state and content path are still in `BoardEditorModel`. Do the content path first (BED-2). Shared state is small and works. |
| Small items of 08 | open | `chrome-bridge.ts:117` still says "30 seconds" for the 3-second discard. `BoardWebview.ts:64` and `BoardEditorView.ts:122` still start without a `catch`, so a failed start leaves a blank page. The orphan comments at `BoardEditorModel.ts:64`, `:540-548` and the broken characters at `BoardContentEditorModel.ts:23` are still there. |

## Small items

- `themes` permission: a board without it can still switch the app theme by sending the `theme.cycle` event or a
  synthetic Ctrl+Alt+] key (`frame-behaviours.ts:27-33`, `board-host-router.ts:466`, no gate). Harmless, but not what
  the dialog says.
- `board-context-menu.ts:191`: Copy and Cut are offered for a password field and copy the clear text; the native menu
  does not.
- `BoardWorkingFolder.set` waits for `stat` and then writes; an earlier slow call can win over a later one (guardrail
  13).
- `board-settings-bridge.ts:97`: one failed read during the Excalidraw migration is remembered for the whole session, so
  every later read of `library-path` rejects. Clear the promise on failure.
- `BoardSettingsStore.ts:101`: invalid JSON at the first read stays an error for all boards until the window reloads,
  also after the user has repaired the file. `BoardSettingsFile` levels are plain objects, so a setting named
  `constructor` always fails.
- `BoardStatusBarItems.ts:13-19`: `button` and `icon` of `RecordView` are never read. `BoardToolbarControls.ts:163` is
  unreachable.
- `board-display-text.ts:87`: the `_manifest` parameter is unused, so the `manifests` map in `BoardsTreeView` has no
  effect. A board without language packs is listed by its folder name in the Boards panel and by its manifest name on
  its tab.
- `BoardsPanelEditorModel.ts:94-103` spells its own path containment (always case-insensitive); `isBoardPanelRootInside`
  is the named rule.
- `board-permission-copy.ts:9,11,18,45`: `LEGACY_PERMISSION_EXPLANATION`, `FULL_ACCESS_DETAIL` and the two English toast
  functions have no caller.
- `icons-api.ts:3` and `board-file-icons.ts:16` hold the same limit of 500 twice.
- `cloneBoardJson` (`themes-api.ts:22`) and `cloneJson` (`board-host-rpc.ts:27`) are one function written twice. A theme
  method is named in three lists (`themes-api.ts`, `board-call-route.ts`, `invokeThemeMethod`).
- Docs: `bridge-versions.md` has no entry for `1.78.0`; `storage.delete`, `storage.keys` and `getTokens` are in no
  guide; `toolbar-and-footer.md` says that `preserveColors: true` renders through an image, but the code always rebuilds
  the SVG inline.
- `BoardEditorState.contentHostError` says "missing / unreadable", but an unreadable file never sets it (CORE2-B4); only
  a missing provider does.
