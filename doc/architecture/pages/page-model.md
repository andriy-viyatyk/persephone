# Page and editor model

What a `PageModel` holds, pin sides, the page lifecycle and close flow, and the private and routed page rules. Opening another file in a page is in [navigation.md](navigation.md).

## Page/Editor Architecture

**Diagram:** [`diagrams/6-page-architecture.mmd`](../diagrams/6-page-architecture.mmd)

Every tab is a `PageModel` — a stable container that owns the browsing context (sidebar, secondary
views) and may contain an `EditorModel` as its main content. The page remains a real tab when its
main editor is absent.

```
PageModel (one per tab — stable identity, never changes during navigation)
├── id: string                          // stable UUID — tab key, cache key
├── state: TOneState<IPageState>        // tab/layout fields and editor membership version
├── restore: PageRestore                // deferred restore attempt, readiness, state, typed retry
├── recovery?: RecoveryPlaceholder      // retained descriptor and cache protection after failed session restore
├── isInert                             // true while a recovery placeholder owns the page
├── history: PageHistory                // page-wide Back/Forward stacks and replay
├── mainEditor: EditorModel | null      // the actual editor instance
├── editors: EditorModel[]              // attached editors; panelEditors is the sidebar projection
├── secondaryViewsModel                 // sidebar open/close/width (model lives in api/pages)
├── activePanel: string                 // which panel is expanded
├── releaseEditor(editor, { dispose })  // detach, then optionally dispose
├── promoteToMain(editor)               // toggle an attached editor into or out of the main role
├── assignMain(id)                      // assign persisted main-editor identity during restore
├── findExplorer()                      // the page's ExplorerEditor, if any
├── findEditorByFilePath(path)          // existing editor on this page for a file (navigation reuse)
├── toggleNavigator() / canOpenNavigator() // sidebar toggle (creates Explorer if needed)
├── close()                             // checks unsaved changes, calls onClose
├── dispose()                           // disposes all owned resources
└── saveState() / applySidebarDescriptor() // persistence

EditorModel (the content inside a page — replaceable during navigation)
├── id: string                          // editor instance identity
├── editorId: string                    // registered editor identity
├── state: TOneState<IEditorState>      // editor state; text content lives in contentHost
├── page: PageModel | null              // back-reference to containing page
├── contentHost: TextFileModel | null   // file-backed content for text-bearing editors
├── filePath / sourceLink / language    // canonical getters, host-backed where applicable
├── pipe: IContentPipe                  // content source
├── modified: boolean                   // has unsaved changes
├── setPage(page) / onMainEditorChanged() // lifecycle hooks
├── onReopen()                          // optional REOPEN_TRAIT hook: retry when openFile reuses this page
├── beforeNavigateAway(newEditor)       // secondary survival check
├── survivesNavigation(sourceLink)      // skip save-prompt when editor stays on page
├── keepAliveOnNavigation()             // stay attached with no view (busy Board handle)
├── restore() / dispose()               // editor lifecycle
└── getRestoreData() / applyRestoreData() // serialization
```

**Source:** [`PageModel.ts`](../../../src/renderer/api/pages/PageModel.ts), [`PageRestore.ts`](../../../src/renderer/api/pages/PageRestore.ts), [`RecoveryPlaceholder.ts`](../../../src/renderer/api/pages/RecoveryPlaceholder.ts), [`StartupPageRestore.ts`](../../../src/renderer/api/pages/StartupPageRestore.ts), [`PageRecovery.ts`](../../../src/renderer/api/pages/PageRecovery.ts), [`EditorModel.ts`](../../../src/renderer/editors/base/EditorModel.ts)

`PageModel` owns page identity, attached editor membership, the main-editor selection, navigation-related page context,
secondary-view state, and the page descriptor. Restore attempts and failed-session recovery are separate collaborators:
`PageRestore` owns deferred restore status, its `ready` promise, cancellation, attempt identity, the typed Retry
callback, and hooks that run after successful restore; `RecoveryPlaceholder` owns the retained descriptor, retry
coordination, close authorization, and cache-file protection. The page exposes `restore` and optional `recovery`.
`isInert` is true whenever recovery is present; collection, tab, and navigation entry points use that single
predicate to keep a failed-restoration placeholder from being edited, moved, or pinned. Its descriptor remains
available through `recovery.descriptor` and `getDescriptor()` so the placeholder can survive another restart.

There are two distinct retry operations. `PagesLifecycleModel.retryOpen(page, options)` rebuilds content after a
deferred open failed and is installed as `page.restore.retry` for the loading shell. `PageRecovery.retry`
reconstructs a page from `page.recovery.descriptor` after session restore failed; `RestoreFailedEditor` invokes this
path by default, but a startup placeholder retries through `StartupPageRestore.retryPage` from both of its buttons.
The former retries an editor restore on an existing page, while the latter replaces the recovery placeholder.
A document that was never read is neither: `pageLoadState(page)` (`api/pages/page-load-state.ts`) joins the restore
status with the main editor's `loadError`, and `retryPageLoad` picks the right retry
([source state](../text-documents.md#source-state-and-save)).
`PageWrapper.ready` remains the script-facing readiness name and forwards to `page.restore.ready`.

`PageModel`'s attached-editor operations are typed: `releaseEditor(editor, { dispose })` detaches before optionally
disposing, `promoteToMain(editor)` toggles an attached editor into or out of the main role, and `assignMain(id)` sets
the persisted main-editor identity during reconstruction. There is no string-keyed transient store on the page.
Board Run ownership is kept by `BoardPageRouter`; the page retains the typed `lockedBoardRoot` layout field.

A pipe-backed video stream registers its pipe itself: `VideoStreamSession` (`editors/video/`) calls
`registerPipeResource(resourceId, pipe, { kind: "video-session" })` and then `api.createVideoStreamSession` with
`{ pipe: true, pipeResourceId, pageId }`; HTTP and local-file sessions send the URL or file path with the `pageId`.
In main, `video-stream-server.ts` registers the resource with `boardPipeService.registerResourceIfUnowned` and
unregisters it when the session is deleted. `PagesModel.detachPage()` releases what a page holds:
`api.unregisterBoardPipePage`, `api.deleteVideoStreamSessionsByPage` and `invalidatePagePipe`.

An editorless page is a first-class, session-only tab: `mainEditor` and `mainEditorId` are `null`,
the tab title is `"Empty"` (except a page whose Explorer shows a board tree, see `pageDisplayTitle`), and the page can still be shown, moved, pinned, grouped, navigated, or
closed. `PageModel.detach(editor)` removes the current main editor and nulls `mainEditorId` while
preserving the page and its sidebar — it deliberately does NOT dispose, so the caller decides
(`releaseEditor(editor, { dispose: true })` does both); a later `navigatePageTo(pageId, filePath)` can
attach content again.
Consumers that operate on tabs must therefore use the `PageModel` identity rather than treating a
missing main editor as a missing page.

A text document reaches the window's pages through its page: `page.documentPages` (`api/pages/document-pages.ts`,
set by `PagesModel.attachPage`) shows the page, writes the session and opens Compare with the disk version. The text
host does not import `api/pages`.

### Pin sides and the right-page popover

`pinSide` is `"left"`, `"right"`, or `undefined`. The `pinned` boolean remains a compatibility
property for a left-pinned tab only; it is derived from `pinSide === "left"`. `pages[]` is ordered
as contiguous zones: a locked board page first, then left-pinned, unpinned and right-pinned. Reordering is allowed within a
zone, and pinning moves a page to the edge of its destination zone. Right-pinned pages are not
members of `ordered[]`, cannot be grouped, closed, or transferred to another window, and
`showPage(id)` opens their popover instead of activating them. Unpinning returns the page to the
normal tab zone and makes it active.

`activePage` continues to mean the page being worked on beneath any popover. `focusedPage` is a
derived interaction target: it is the page currently shown in the right-page popover, or
`activePage` when the popover is closed. Keyboard commands and other operations aimed at the page
receiving user interaction use `focusedPage`; navigation and script/MCP active-page queries retain
`activePage` semantics. The transient `popoverPageId` is window state, while each page's
`popoverSize` is persisted in CSS pixels: the size the user dragged to. It does not follow window resizes; the 80% width and full-height limits only clamp what is drawn, so the chosen size returns when the window grows again. Without a saved size the popover opens at half the page area. Ending a drag within 2% of the maximum height saves `fullHeight: true`: the popover then fills the page area's height and follows window resizes, until a drag makes it shorter again.

The right strip is rendered in the header and clicking its tabs toggles the popover. The tab-state
helpers in [`page-tab-state.ts`](../../../src/renderer/api/pages/page-tab-state.ts) derive active,
grouped, sound, popover, and menu-availability values for tab and sidebar views, and provide the
shared drag, pin, group, close, detach, and duplicate guards used by the page models. Views read
these projections; page models apply the same guards to their mutations. `PagesModel` owns popover
size writes and the focus transition after the view updates its manager and listeners.

The popover uses the existing stable page slot, with CSS geometry and invisible resize strips on its left edge,
bottom edge and bottom-left corner (`PageSlot.ensurePopoverResizeHandles`; the slot clips with
`overflow: clip` plus a clip margin so the strips can straddle the border, and a drag covers the page
area with a transparent shield so a webview under the pointer cannot take the drag); it does not
create a second page view or move the slot, so board iframes and browser webviews keep their live
documents. `PagesView` handles click-away, focus transfer, and Escape dismissal around the host.

Several page concerns live in focused modules rather than in `PageModel`:
[`editor-switch.ts`](../../../src/renderer/editors/base/editor-switch.ts) implements the
switch-widget transition (`switchMainEditor` — the page keeps a dynamic-import delegate, so
the board/registry switching machinery stays out of the page model);
[`page-explorer.ts`](../../../src/renderer/editors/explorer/page-explorer.ts) provisions the
sidebar Explorer (`toggleNavigator`, auto-init beside a mandatory sidebar — constructing an
`ExplorerEditor` is an editor concern, so it lives beside the editor);
[`PageHistory.ts`](../../../src/renderer/api/pages/PageHistory.ts) owns each page's bounded Back
and Forward stacks, captures navigations, replays destinations through the page navigator, and
provides the persisted snapshot. `PageHistoryControls` in `api/internal/` applies the user-input
policy shared by editor-toolbar controls and shell gestures. The pure
[`page-tab-state.ts`](../../../src/renderer/api/pages/page-tab-state.ts) helpers project page and
editor state for tab views and centralize the tab-action predicates used by views and page models.

The lazy `secondaryViewsModel` uses the cached learned sidebar width only for newly constructed
pages. Session restore and cross-window page transfer construct a restore-mode `PageModel`, so
their persisted sidebar width remains authoritative; a new page keeps the default until its
sidebar is first created. The same boundary applies to duplicated pages, which are fresh page
descriptors rather than restored sidebar state.

### Page lifecycle

- **Created:** `new PageModel()` + `page.mainEditor = editor` + `editor.setPage(page)` (or `mainEditor = null` for empty pages with sidebar only)
- **Initialized:** `editor.restore()` loads content; `page.applySidebarDescriptor()` restores the sidebar (called by `PagesPersistenceModel.constructPage`)
- **Deferred restore:** editors may opt in through `deferRestoreOnOpen`. Fresh file opens then add
  the page immediately and start restore asynchronously; `page.restore.ready` settles when that attempt
  completes. Await it before work that depends on restored content. It rejects on restore failure
  or cancellation. Editors that do not opt in preserve restore-before-add behavior.
- **Loading UI:** while `pageLoadState(page)` is not `ready`, `PageContentView` shows a loading shell instead of
  the editor, with pipe stage status; after a successful restore the sidebar stays. For a fresh deferred open, the tile's close icon cancels its restore; an error
  replaces the loading message with the failure and offers Retry. A persisted page that fails
  restoration instead keeps its tab and descriptor behind `page.recovery`, with Retry and Close
  actions. The intended editor is shown after restore succeeds.
- **Pipe status badge:** while a pipe reports connecting/active work, the editor status bar
  (`EditorStatusBarView`, the footer) shows its status and any known byte progress. Successful reads show a brief completion label; errors remain
  visible until dismissed. Opening the badge's popover shows the provider and transformer stages
  with their current status details.
- **Active/Inactive:** `showPage(pageId)` moves a normal page to the end of `ordered[]`; a
  right-pinned page opens in the popover and remains outside `ordered[]`.
- **Next/previous tab:** `showNext()` and `showPrevious()` cycle through `pages[]` in visible
  tab-strip order, skipping right-pinned pages. This is separate from `ordered[]`, which tracks
  activation order.
- **Navigation:** `await page.setMainEditor(newEditor)` — full lifecycle swap (beforeNavigateAway, dispose old, notify secondaries)
- **Reopen:** `PagesLifecycleModel.openFile()` shows an existing page and invokes its main editor's optional `onReopen(pipe?)` hook with the newly resolved pipe. The hook returns `true` to take ownership; otherwise the lifecycle disposes the pipe. Editors can use this to retry a failed source without replacing the page. A text document that failed to load, or was missing, is loaded again.
- **Closed:** `page.close()` → checks unsaved → `onClose()` → `detachPage` → `removePage` → `page.dispose()` (see [Close flow detail](#close-flow-detail))

An editorless page that has contributed panels is closed automatically when its composed panel set
transitions from non-empty to empty. The check runs after the current dispatch settles, and is
guarded by both a new main editor and a panel reappearing during that boundary. This is a general
sidebar-only page invariant; an editorless page that never had a panel is not closed by this rule.

### Close flow detail

1. `page.close()` runs one close at a time.
2. A recovery placeholder asks through `recovery.authorizeClose`. A page that `canCloseNormal` refuses stays open. A
   page that is still restoring cancels the restore and closes without a question.
3. `confirmRelease(reason)`: a right-pinned page refuses; pending editor edits are pulled (`pullEditorsEdits`); every
   attached non-main editor with `needsReleaseConfirmation` is asked through `page.leave.ask()`, then the main editor.
4. `onClose()`, set by `attachPage()` in `PagesModel`: `detachPage(page)` → `removePage(page)` (cancels
   `page.leave`, removes the page from `pages[]` and `ordered[]`) → `page.dispose()` → `checkEmptyPage()`.
5. `page.dispose()` disposes every attached editor, deletes its cache files and disposes the sidebar model.

For multi-window transfer the source disposes the page as well, with its cache ids protected and every editor marked `movedOut` (see [Multi-Window Page Transfer](multi-window.md)).

Plain board pages participate in this same release gate. The board frame reports `modified` state
and registers an asynchronous save callback; close, navigation, editor switch, and explicit board
reload use the normal Save / Don't Save / Cancel prompt. Save failure, rejection, timeout, or Cancel
keeps the page open. The board owns its non-file draft persistence, so window close does not add a
second app-level confirmation protocol.

**Native placeholder rendering:** Pages are hosted by `AppPageManagerView` in
`src/renderer/components/page-manager/`. The native view owns one stable `data-name="page-slot"`
placeholder per page and appends each placeholder directly to its manager root. A page view is
constructed only after its page becomes active (or has been active before), or is first drawn
behind for automation, then its root is mounted directly in the placeholder. A hidden placeholder
is `display: none`, except while an automation operation works on it
([Pages that are not visible](../browser/automation.md#pages-that-are-not-visible)). `PageSlot` has one native arm, and `PageManagerView` uses the
same native slot contract for browser internal tabs. Native
page views dispose synchronously after the placeholder is detached. This prevents iframes,
webviews, and canvas elements from reloading when pages are closed, reordered, grouped, or
ungrouped. Placeholders are never reparented (moved between containers) — grouping is achieved
purely via CSS absolute positioning among siblings in the same container. `GroupContainer` has
a handle of its own (`GroupSplitter`), because the kit's splitter needs panels that lie beside it in the document; `SplitLayout`
owns the pane ratio, resize observation and absolute positions in the same folder.
`PageSlot` treats page-view construction and mounting as one rollback scope: if `onMount()`
fails, the partially built view and its registered resources are rolled back before the error is
re-thrown.

**Main editor view keyed by model id:** `PageContentView` owns a `RenderEditorView` for the
current editor model (`src/renderer/ui/app/PageContentView.ts`). Its identity includes the model
instance ID and whether the editor uses the background ornament. Navigating to another model
disposes and recreates the editor view; updates for the same model are forwarded to
`AsyncEditorView`, which loads and mounts the editor module's required native `View`. This keeps
Monaco and other stateful editor bodies from being reused with the wrong model.

`PageContentView` uses `display: contents`, so its `SecondaryViewsView` root and `contentRoot`
are direct flex siblings in the page slot. `Pages.css` does not reorder those children; DOM order
is therefore layout order, with the sidebar before the editor. When a sidebar is created after the
content is already mounted, `PageContentView.sync()` inserts it before `contentRoot`; when there
is no content root yet, the null insertion target retains normal append semantics.

When a state notification retires an editor view, the host root is detached immediately and the
captured view is disposed through `afterDispatch()` after the outermost notification and any nested
updates settle. `PageModel` separately tracks promises for asynchronous editor disposal and awaits
that set during page teardown; the dispatch boundary provides ordering, not completion of async
cleanup. On a close path, the empty-page replacement check likewise runs from the caller after
page disposal has settled.

`PageModel.disposed` is a one-shot subscription that fires at the start of true page disposal,
before editors and secondary views are torn down. Subscribers use it to release page-scoped
requests and other transient ownership; every subscriber must retain and invoke its unsubscribe
function when the request settles. It is distinct from the close event, which can precede a page
that survives navigation.

### Private and routed pages

A page opened out of a browser page, or out of a page derived from one, carries one record, `PageModel.sourceSession`
(`shared/source-session.ts`): `privacy` (`"user"` or `"agent"`, from Incognito and Tor) and `route` (`"tor"`,
`"incognito"`, `"profile:<name>"` or `"unknown"`, from Tor and proxied pages, and from a page whose route is not ready).
`api/pages/page-source-session.ts` owns the rules. The record only tightens and is never cleared; a value that is not
understood counts as private and routed. Privacy is shown by an icon on the tab.

One `sourceSession` field carries it on `ILinkData`, the capability context, page descriptors and the page-creating
functions:

| Value | Meaning |
|---|---|
| record | Mark the new page |
| `false` | Not derived from the focused page |
| `undefined` | Inherit the focused page's record while a user action is recent (not for plain local paths or empty documents) |

A function that creates a page out of another passes `pageSourceSession(page) ?? false`, and resolves the request
before its first `await` and first write. `linkToLinkData` removes the field, so a stored link cannot set it.

**Privacy** (`isSessionOnlyPage`):

- **Disk.** The page is left out of the window state file and recent files. The `editor-factory.ts` constructors take
  `sessionOnly` and call `editorCache.keepInMemory` before the first write; `EditorDraftStore` then writes no file.
- **Tab actions.** A page that carries the record with `privacy` has no move to another window and no duplicate
  (`page-tab-state.ts`); an Incognito or Tor browser page itself still moves and duplicates through its in-memory
  descriptor. Quitting does not ask about these pages (only about unsaved downloads of a private browser page,
  `api/pages/session-loss.ts`).
- **Grouped output.** It goes only into an empty or already private page, which is marked first.
- **Agents.** A `"user"` page is listed as "Private page" and its members refuse with `private-page`; the app window
  cannot be automated while one is visible. Dialogs, popup menus and toasts it raises (or raised while it is in front)
  are marked once (`api/dialogs/agent-visibility.ts`): an agent sees that they exist and their severity, may only cancel
  a dialog, and cannot use window screen automation while one is on screen.

**Route** (`mayLoadDirectly`): the app loads nothing of the page's content over the direct connection by itself. HTML
preview and diagrams are not drawn, Markdown and link lists request no remote media, thumbnail or favicon, content is
not handed to a board or capability provider that could load from it, and an `http(s)` link opens in a browser page on
the same route or is refused. An installed board (not bundled) on such a page is a question: a file that its mask
claims opens in a built-in editor (`content/resolvers.ts`), the user is asked before a switch to it, and a script's or
agent's switch fails with `routed-page` (`editors/base/editor-switch.ts`; `api/boards/routed-content.ts` owns which
boards pass). A record that a new page only inherits from the focused page counts
too. A destination that the user names for one link is followed. The record of a proxied
profile's page is saved with the page, so a restart keeps the route.
