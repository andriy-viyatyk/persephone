# Page collection

The actions on pages, the `PagesModel` submodels, public and internal operations, error handling and the standalone pages.

## Page Actions Taxonomy

All page operations are categorized into 5 groups, each handled by a dedicated submodel.

**Public interface:** [`/src/renderer/api/types/pages.d.ts`](../../../src/renderer/api/types/pages.d.ts) — `IPageCollection` (its items are `IPage`)

Compare mode is a layout state over a grouped pair of text-file pages. The path-based
`openDiff({ firstPath, secondPath })` operation groups the pages and enters compare mode; the
script-facing `pages.compare` node reports active left/right pairs and provides validated
`enter(pageId)` / `exit(pageId)` operations. Its curated compare controls are scoped to the left
page slot, where the compare surface is mounted.

## Internal Submodel Architecture

The pages system uses category-based decomposition. `PagesModel` owns shared state, composes five page submodels, and exposes those collaborators by category. Callers use `query`, `navigation`, `lifecycle`, `layout`, or `persistence` for page operations. `PagesModel` keeps the lazy-loading UI/editor entrypoints so their code-split boundaries stay centralized. Editor construction, fixed-ID pages, and board-specific routing are separate collaborators so lifecycle code can stay generic.

```mermaid
graph TD
    Base["PagesModel<br/>(Base State + Core)"]

    Base --> LC["PagesLifecycleModel<br/>create, open, close, navigate"]
    Base --> Nav["PagesNavigationModel<br/>show, showNext, showPrev"]
    Base --> Lay["PagesLayoutModel<br/>move, pin, group, ungroup"]
    Base --> Persist["PagesPersistenceModel<br/>save, restore"]
    Base --> Query["PagesQueryModel<br/>find, getActive, getGrouped"]

    Base -->|composes| IPC["IPageCollection wrapper<br/>(Public Script Interface)"]

    LC -->|constructs editors| EF["editor-factory.ts"]
    LC -->|generic open hooks| BI["BoardPageRouter<br/>open interceptor"]
    Base --> SP["StandalonePages<br/>fixed-ID page registry"]

    Base -->|state| S["OpenFilesState<br/>pages[], ordered[], groupings"]
    LC -->|uses| S
    Nav -->|uses| S
    Lay -->|uses| S
    Persist -->|uses| S
    Query -->|uses| S

    style Base fill:#fff3e0
    style LC fill:#f3e5f5
    style Nav fill:#f3e5f5
    style Lay fill:#f3e5f5
    style Persist fill:#f3e5f5
    style Query fill:#f3e5f5
    style EF fill:#e8f5e9
    style BI fill:#e8f5e9
    style SP fill:#e8f5e9
    style IPC fill:#e1f5ff
    style S fill:#ffe0b2
```

**Files:**

| Submodel | File | Responsibility |
|----------|------|----------------|
| Base | [`PagesModel.ts`](../../../src/renderer/api/pages/PagesModel.ts) | Shared state (`pages[]`, `ordered[]`, `groupings`), subscription ownership, core helpers, and the shared page-array mutation primitives |
| Lifecycle | [`PagesLifecycleModel.ts`](../../../src/renderer/api/pages/PagesLifecycleModel.ts) | create and open pages, close pages, navigate; invokes generic open interceptors |
| Navigation | [`PagesNavigationModel.ts`](../../../src/renderer/api/pages/PagesNavigationModel.ts) | show, showNext, showPrev |
| Layout | [`PagesLayoutModel.ts`](../../../src/renderer/api/pages/PagesLayoutModel.ts) | moveTab, pin by side/unpin, group/ungroup |
| Persistence | [`PagesPersistenceModel.ts`](../../../src/renderer/api/pages/PagesPersistenceModel.ts) | save/restore window state to disk; pages with a session-only editor (incognito/Tor browser) are never written and are dropped on restore |
| Query | [`PagesQueryModel.ts`](../../../src/renderer/api/pages/PagesQueryModel.ts) | find (by any ID: page, mainEditor, or secondary), findPageByFilePath, activePage, focusedPage, getGrouped, isLastPage |

`PagesModel` is the only writer of the shared `pages` and `ordered` arrays. Its `insertPage`, `replacePage`, `removePage`, and `setPageArrays` primitives centralize insertion, recovery replacement, removal, ordering, pinning, and restore writes. `PagesLayoutModel` owns grouping and compare-mode state; persistence owns restore sequencing and uses the shared array primitive. `PageModel` emits `mainEditorChanged` after editor notifications only when a non-null main editor is selected. `PagesModel.attachPage()` owns the subscription and releases it on detach and shutdown. The layout exits compare mode when the changed page is in an active compare pair and no longer has a text-file host; clearing the main editor does not emit the event.

Editor construction is centralized in [`editor-factory.ts`](../../../src/renderer/editors/editor-factory.ts), which supplies the lifecycle and navigation collaborators. Fixed-ID page construction and reuse live in [`standalone-pages.ts`](../../../src/renderer/api/pages/standalone-pages.ts). [`BoardPageRouter`](../../../src/renderer/api/boards/board-page-router.ts) owns board-specific lookup and open routing and registers with the lifecycle through its generic interceptor interface.

Folder boards are the persistence exception among no-host board pages. Their descriptor keeps the
stable `board-view` editor id but stores the installed `boardRoot` and claimed `folderPath` as
independent durable fields. Restore checks the current trusted custom-editor registry still maps
that board root to the claimed folder before constructing the board; a stale trust or manifest
claim is rejected in favor of a usable Folder View path rather than deriving a folder from the
board installation root. The same folder identity is carried by a host-less Board Info install
page so Download → Register can return to the folder context.

A board may also declare a working folder for its page's File Explorer. That declaration is held
in a board-owned transient collaborator, scoped to the trusted main-frame generation, and cleared
on retirement; it is not part of the persisted page descriptor or folder claim. Explorer creation
validates the declaration and falls back to the claimed folder, current file's folder, then the
installed board folder. If an Explorer or sidebar already exists, the board toolbar only toggles
it and leaves its root untouched.

Every persisted Board Info descriptor is restored through the registered `board-info` editor,
whether or not it has a content host or a `folderPath`. The editor applies its durable install,
properties, and file/folder source state, then restores an optional host when present; the generic
host restore path does not own Board Info descriptors.

Bundled-board descriptors use the same durable `boardRoot` field, and a root that the bundled
catalog replaces (a trusted board with the same identity) resolves to its replacement. Otherwise
restore aliases a stale path under a `boards` folder to the bundled root with the same board id only
when the old path no longer has a readable manifest, preventing a similarly named user board from
being adopted.

Two lifecycle concerns live in their own modules rather than in `PagesLifecycleModel`:
[`PageNavigator.ts`](../../../src/renderer/api/pages/PageNavigator.ts) implements `navigatePageTo`
as named steps (the lifecycle keeps a one-line delegate), and
[`browser-pages.ts`](../../../src/renderer/editors/browser/browser-pages.ts) implements
`showBrowserPage` / `openUrlInBrowserTab` beside the browser editor — reached via dynamic
import so the startup-loaded pages model never statically imports the browser chunk.

`PagesModel` exposes its composed submodels as the internal owner surface. Callers use the relevant grouping; the singleton is exported as:

```typescript
import { pages } from "../api/pages";
```

## Internal vs. Public Operations

### Public (in `IPageCollection`, exposed to scripts)

- Queries: `all`, `activePage`, `popoverPage`, `groupedPage`, `compare`, `logView`, `findPage()`, `getGroupedPage()`, `isLastPage()`, `isGrouped()`.
- Lifecycle and openers: `PageCollectionWrapper` keeps the script methods `openFile()`, `openFolder()`, `closePage()`, `openFileWithDialog()`, `navigatePageTo()`, `addEmptyPage()`, `addEditorPage()`, `addDrawPage()`, `openLinks()`, `openDiff()`, `showAboutPage()`, `showSettingsPage()`, `showMcpInspectorPage()`, `showMnemeConfigPage()`, `showToolsHubPage()`, `showBrowserPage()`, and `openUrlInBrowserTab()` (plus `openUrl()`). Its `openFile(filePath)` delegates to the collection's Layer 1 `openPath(filePath)`, accepts files and plain folders, and returns the opened page when the path resolves. A plain folder produces an editorless page with an Explorer rooted at that folder; because that page has no file path, `PagesModel.openPath()` uses the resolver's ephemeral `ILinkData.openedPageId` to return it. `openFolder(folderPath)` validates the directory and uses the bare path for plain folders so they open in that Explorer page; folders claimed by Git Tree, Mneme, or a board use the Explorer row link so their owning editor opens.
- Opener results: every opener, `show…Page` included, returns a `PageWrapper` (over `call`, the page summary) through the wrapper's private `opened()`, never the internal `PageModel`; `openUrlInBrowserTab()` keeps returning the page id, and an opener that opened nothing returns `undefined`. `PagesModel.openHref()` sits beside `openPath()` (both send through the private `sendRawLink`, which reads `ILinkData.openedPageId`) and is also the sender behind `app.openRawLink`.
- Navigation: `showPage()`, `openPopover()`, `closePopover()`, `showNext()`, `showPrevious()`.
- Layout: `moveTab()`, `pinTab(side)`, `unpinTab()`, `group()`, `ungroup()`.

These public method names remain on `PageCollectionWrapper`; its backing model calls the owning submodel directly. The internal `PagesModel` surface has no flat forwards to those operations.

### Internal (not in .d.ts, private implementation)

- `pageTransfer` (`PageTransfer`) — both ends of a move between windows (`giveUp`, `accept`, `settle`, `resolveDeparting`) and `duplicate`
- `attachPage(page)` — subscribes to page state changes for auto-save, sets `onClose` callback that runs the dispose chain (`detachPage` → `removePage` → `dispose`)
- `detachPage(page)` — unsubscribes and clears `onClose` WITHOUT disposing. Used by the close chain, `PageTransfer` (multi-window transfer) and `PageRecovery`
- `insertPage(page, options?)`, `replacePage(old, recovered)`, and `removePage(page, options?)` — the only page-collection primitives for inserting, recovering/replacing, and removing entries from `pages[]` and `ordered[]`
- `fixGrouping()` — invariant repair
- `checkEmptyPage()` — auto-create empty page when last one closes
- `addEmptyPageWithNavPanel(folderPath)` — creates a PageModel with `mainEditor = null` and an initialized sidebar (Explorer panel). Used by sidebar double-click, the "Open Folder" menu and Tools & Editors item, the folder-tree context menu, opening a link that points to a directory (which includes a folder path from the command line or Explorer's "Open with persephone"), the script panel's library root, the Site Extensions tab and the toolset editor. The page renders just the sidebar with an empty content area.
- `standalonePages.show(id, options?)` and `standalonePages.requireTextPage(id)` — internal registry operations for fixed-ID pages. The registry handles deduplication, lazy editor construction, and per-page `afterShow` actions; the two MCP log pages use the synchronous text-host accessor.
- `registerOpenInterceptor(interceptor)` — generic lifecycle extension point used by board routing. Interceptors can take an open/navigation request or pass it onward with rewritten options.
- `save()` / `restore()` — persistence (called by bootstrap, not by scripts)
- Submodel instances — private composition detail

## Error Handling

```
During restore (initialization):  catch and notify, don't crash
During user actions:              throw, let caller handle
```

- **Restore errors** are isolated so other pages can initialize. Persisted pages keep a recovery placeholder instead of being discarded; retry failures keep the placeholder available. The `startup-inputs` entry of `app-startup.ts` later ensures an empty page exists if no content opened. Cold-start file and URL opens are individually guarded and reported without aborting bootstrap.
- **User action errors** (open file, navigate): the method throws, and the caller (keyboard service, renderer events service, or UI component) catches and shows a notification.

### ID resolution

`PagesQueryModel.findPage(id)` accepts any associated ID — page ID, mainEditor ID, or secondary view ID. All IDs are unique UUIDs, so this is unambiguous. Methods like `getGroupedPage()`, `groupTabs()`, and `isGrouped()` resolve their inputs through `findPage()` first, so callers don't need to worry about which ID type they're passing. This eliminates a class of bugs where code passes editor IDs to methods that internally use page IDs for grouping map lookups.

## Standalone Pages

Fixed-ID standalone page entries use stable persisted IDs, so repeated opens and session restore resolve to the same tab. [`StandalonePages`](../../../src/renderer/api/pages/standalone-pages.ts) is the single registry for these entries and for the repeatable video player page. Each entry specifies an editor ID, a text-host configuration, or a custom page builder, and may define an `afterShow` action for both newly created and reused pages. Editor modules remain lazy-loaded; the registry's IDs come from small ID modules rather than loading editor chunks at startup.

Use `standalonePages.show(id, options?)` for fixed-ID editor and custom pages. It reuses the page if present, otherwise creates it within the guarded editor-open path, then runs its optional `afterShow` action. `requireTextPage(id)` synchronously returns or creates the two text-host log pages. Only the page of a log has the fixed ID; its editor gets one of its own, because that one names the cache files, and those of a page that was just closed may still be deleted. Persisted IDs are part of the page descriptor contract and must remain stable.

### Registered standalone page entries

The registry key is shown below; for singleton entries it is also the persisted page ID. The video player uses the same registry builder but intentionally creates a fresh page per open.

| Registry key / persisted ID | Editor or builder | Purpose |
|----|--------------------------|---------|
| `about-page` | `about-view` | About and guides; `atContents` resets the guide browser when requested |
| `settings-page` | `settings-view` | Settings |
| `mneme-config-page` | `mneme-config` | Mneme configuration |
| `tools-hub-page` | `tools-hub-view` | Tools & Editors; can select a tab after showing |
| `clipboard-page` | custom Explorer page | Clipboard panel in an editorless page |
| `mcp-ui-log` | `log-view` | MCP Log page — shared by `pages.logView` and script `ui` |
| `mcp-server-log` | `log-view` | MCP server incoming request log; opened from the MCP indicator |
| `video-player` | `video-view` | Repeatable video player page; each open creates a fresh page |

The `pages.logView` collection property is the non-blocking object-model path to `mcp-ui-log`.
It reuses the page's `LogViewEditor` and accepts the same normalized entry forms as script `ui`,
but returns from `push()` immediately with entry and dialog IDs. Inline dialogs remain visible in
Log View for the user to answer; `dialogResult(id)` distinguishes an unresolved dialog from its
resolved entry. Agents use this non-blocking path through `call`.

The About page also owns a runtime guide-browser location. Its left version card remains
stable while the right pane switches between the guide contents tree and a selected guide. Plain
`showAboutPage()` reuses the existing About page and preserves that browser location; the explicit
`showAboutPage({ atContents: true })` entry point resets it to the contents tree. The browser's
guide history and agent-guide filter are runtime state rather than persisted page content. The
`about-view` scripting facade exposes `open`, `back`, `current`, `elements`, and `highlight` for
this fixed page; opening a guide in a tab uses the normal content pipeline.

The Clipboard page is a custom entry in the same registry. It creates an editorless page with a
standalone Clipboard panel editor, then expands the Clipboard panel. Its `afterShow` action opens
the panel on both new and reused pages. Closing that only panel invokes the general editorless
sidebar-page auto-close rule of the [page lifecycle](page-model.md#page-lifecycle).

### Fixed-ID page rules

Use this pattern when:
- A page should be a **singleton** (one instance at a time)
- Multiple code paths need to **find the same page** (e.g., MCP handler and ScriptContext both need the same log page)
- The page has a **fixed configuration** (editor, language, title) that callers shouldn't need to know

Do NOT use for:
- User-created pages (scripts, file open) — these should have unique UUIDs
- Pages that can be opened multiple times (browser tabs, text files)

To add a fixed-ID page, add an entry and its stable ID to `standalone-pages.ts` (or a small ID
module when an editor owns that persisted ID), then expose or call the appropriate `PagesModel`
delegate. Do not put fixed-page catalogue logic in the lifecycle model. Registry operations are
internal; public page methods remain the stable interface for UI and script callers.
