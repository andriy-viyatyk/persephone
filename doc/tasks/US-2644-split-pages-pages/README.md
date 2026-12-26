# US-2644: Split `pages-architecture.md` and `secondary-views.md`

Epic: [EPIC-286](../../epics/EPIC-286.md). Status: done.

## Goal

A reader finds the answer in one read of one page of 10 to 30 KB, and what the page says matches the source.
Both old pages become routers of at most 3.5 KB.

## Background

`doc/architecture/pages-architecture.md` (83 KB, 938 lines) and `doc/architecture/secondary-views.md` (68 KB, 850 lines).
New folders: `doc/architecture/pages/` and `doc/architecture/secondary-views/`. Rules: the split design in EPIC-286
(text moves as it is; a line changes only when it is wrong, repeated or a link; every old line is accounted for).
Line numbers below are lines of the old pages.

## Implementation plan

### 1. Map

Old `pages-architecture.md` (PA):

| New page | Old sections (lines) | About |
|---|---|---|
| `pages/startup-and-shutdown.md` | §1 and Startup details (11-111); §11 Window Shutdown, Tray, and Quit (826-938) | 17 KB |
| `pages/page-model.md` | §2 Page/Editor Architecture (112-206, without the Duplicate bullet); Pin sides (207-257); Page lifecycle (258-289); Close flow (290-351); Private and routed pages (352-392) | 23 KB |
| `pages/collection.md` | §3 Actions taxonomy (393-448); §4 Submodels (449-543); §5 Public and internal (544-570); §6 Errors and ID resolution (571-586); §8 Standalone pages (612-670) | 16 KB |
| `pages/navigation.md` | §9 Sidebar and navigation context (671-689), Navigation pattern (689-761), History (762-789), Markdown navigation (790-809); §10 (810-825) reduced to one link | 19 KB |
| `pages/multi-window.md` | §7 Page transfer (587-611); the Duplicate bullet of Page lifecycle; a link to the pin rules | 5.5 KB |
| `pages-architecture.md` (router) | title, source links (1-10), the rule "a tab is a `PageModel`; its main editor is replaceable", the question table | 2 KB |

Old `secondary-views.md` (SV):

| New page | Old sections (lines) | About |
|---|---|---|
| `secondary-views/mechanism.md` | Overview (19-35); §1 setter; §2 patterns; §3 hooks; §4 and §4b navigation, promote, demote; §5 and §5a panels and keys; §7 persistence; §8 dispose (36-213, 282-308) | 16 KB |
| `secondary-views/rendering-and-api.md` | §6 Rendering (214-281); §9 management API and page script surface (309-357) | 13 KB |
| `secondary-views/panels.md` | §10 existing panels, board views, Clipboard, Git Tree, Git Diff, refs, changes (358-470) | 19 KB |
| `secondary-views/category-view.md` | §12 CategoryEditor (614-798); §13 Tag navigation (799-850) | 15 KB |
| `secondary-views/adding-a-panel.md` | §11 recipe (471-613), readable alone | 7 KB |
| `secondary-views.md` (router) | what a sidebar panel is, "Which sidebar" table (9-18), the rule that panels come from `page.panelEditors`, the question table | 2.5 KB |

`category-view.md` holds the folder page, which is a main-area editor and not a panel; it was in this page and is read
on its own. Section numbers leave the headings; "see §5a", "Step 6", "section 11" become links.

### 2. Wrong or outdated statements

`PA`:

| Line | Says | Source says | Correction |
|---|---|---|---|
| 58 | `events` starts four event services | `app-startup.ts` entry `event-services`: five, with `CopySourcePrivacyService` | five |
| 33-111 (table) | no word on browser-session windows | `app-startup.ts` `skipInSessionWindow` / `sessionWindowOnly` | one sentence under the table |
| 79 | diagram: dispatch startup inputs, then schedule `windowReady` | `startup-inputs` dispatches after `startupRestore.whenRestored()`, which needs `windowReady` | reorder the two nodes |
| 98, 578 | `app.openStartupInputs()` | no such member; `app-startup.ts` entry `startup-inputs` (`api.getStartupInputs`, `openStartupInput`) | name the entry |
| 135 | `createExplorer()` on `PageModel` | only `findExplorer()`; `attachExplorer` in `editors/explorer/page-explorer.ts` | correct the tree |
| 137, 187-192 | `ensurePipeOwner()` and a pipe owner registrar | gone; `VideoStreamSession.ts` registers a pipe resource and sends `{ pipe: true, pipeResourceId, pageId }`; `video-stream-server.ts` records the owner; `PagesModel.detachPage` releases | rewrite the paragraph |
| 141, 261 | `restoreSidebar()` | `PageModel.applySidebarDescriptor`, called by `PagesPersistenceModel.constructPage` | rename |
| 195 | editorless title is "Empty" | `pageDisplayTitle`: a board tree page shows the Explorer's title | add the exception |
| 198 | `ensureBoardIdle` | no such name; `releaseEditor(editor, { dispose: true })` | remove |
| 211 | three zones | `PagesLayoutModel` (about line 104): locked board pages form a zone before left-pinned | add it |
| 293 | `confirmSecondaryRelease()` | `PageModel.close` → `confirmRelease()`: pulls frame edits, asks panel editors through `leave.ask`, then main; recovery and restoring pages skip | rewrite steps 2-3 |
| 395-437 | mermaid with `find(id)`, `open(path)`, `show(id)`, `showPrev()`, `restore()`, `save()` | `pages.d.ts`: `findPage`, `openFile`, `showPage`, `showPrevious`; persistence is not public | remove the diagram: §5 lists the real names |
| 439 | `IPageInfo` | only `IPageCollection` in `pages.d.ts` (items are `IPage`) | correct |
| 563 | `addEmptyPageWithNavPanel` used for "archive browsing" | no such caller; callers include script-panel library root, Site Extensions tab, toolset editor | correct the list |
| 697-712 | steps "resubscribeEditor", "auto-select preview editor" | `PageNavigator.ts` `runNavigation`: restore wait, reveal shortcut, `leaveThen(reuse)`, `buildEditor` (preview inside), `leaveThen(attach)`, `commitHistory`, `finishNavigation` | correct the list |
| 787 | `MarkdownEditor.navigateBack()` | alias is on the script facade `MarkdownEditorFacade` | correct |
| `diagrams/6-page-architecture.mmd` | `ZipEditorModel`, `SecondaryViewsWrapper`, `RenderEditor`, `IPageState {pinned}` | `ArchiveEditor`, `PageContentView`, `RenderEditorView`, `pinSide` | correct the names in the diagram |

`SV`:

| Line | Says | Source says | Correction |
|---|---|---|---|
| 65, 324, 362 | `PageModel.createExplorer(rootPath)` | `attachExplorer(page, { rootPath })` | rename; drop the API row |
| 67 | Explorer is disposed when the user closes the panel | `ExplorerSecondaryView`: its "x" only closes the sidebar (`setSecondaryViewsState({ open: false })`) | correct |
| 90, 127-140 | survival is `secondaryViews.includes(oldEditor)`; `_mainEditor`; a last "register panel" step | `PageModel.setMainEditor`: kept when `contributesPanels()` or `keepAliveOnNavigation()`; `_mainEditorId`; `attach` subscribes | correct the flow |
| 203, 218, 246 | `CollapsiblePanel` | panel descriptor of `CollapsiblePanelStackView` | rename |
| 208 | resolved in `SecondaryViews` | `SecondaryViewsView.resolveActiveKey`, `resolveActivePanel` in `SecondaryViewsModel.ts` | rename |
| 242 | view key is `${model.id}-${panelId}` | the record key is `panelKey(model.id, panelId)`, the same as the accordion id | correct |
| 286-294 | `SecondaryModelDescriptor[]`, `_saveState`, `restoreSidebar`, `pendingSecondaryDescriptors`, `restoreSecondaryViews`, deduplication | page descriptor `editors[]` + `mainEditorId` + `sidebar`; `constructPage` restores all, `assignMain`, `applySidebarDescriptor`; one instance per editor, so nothing to deduplicate | rewrite §7 |
| 297-308 | `confirmSecondaryRelease`, `{pageId}_nav-panel.txt`, a model disposed twice | `PageModel.dispose`: one `editors[]` loop, `editor.dispose()` and `editorCache.deleteFiles(editor.id)`; no page-level file | rewrite §8 |
| 317-318 | `confirmSecondaryRelease()`, `restoreSecondaryViews()` | `confirmRelease(reason)`, `applySidebarDescriptor` | replace rows |
| 342 | the panels node has no close action (reads as if no panel can be closed) | Explorer, Search, Boards and Git child nodes have `close()` (`page-panels.ts` help) | say so |
| 347-348 | aliases include `rest`; `clipboard` is an alias | `ALIAS_TO_PANEL_ID`: explorer, search, boards, git, archive, fileHistory; `clipboard` is its own id; no `rest` | correct |
| 358-372 | table has no Wiki panel | `MnemeRootEditorModel`, `mneme-tree`, survives always, one per root, closed by "x" | add the row |
| 363-364 | Boards and Clipboard created by `attachExplorer()` | `ensureBoardsPanel` / `ensureClipboardPanel` (`page-explorer.ts`) | rename |
| 365 | Archive created by `_openArchive()` | no such method; the normal open builds the `archive-view` editor | correct |
| 467 | guarded against `initDiffDefaults` | `applyDiffRevisions` clears `fromIsDefault`; `applyRepoFacts` replaces only a default left side | correct |
| 481, 512 | `this.isReady` | `EditorModel` has no `isReady` | remove the condition |
| 531-544 | registration with `id`, `label`, `loadView` | `SecondaryViewDefinition` also requires `labelKey` and `loadModelClass` | complete the snippet |
| 596-613 | recipe ends at attach | a panel-only editor also needs `editorRegistry.registerRestoreOnly` (`register-editors.ts`), or a restored page fails | add one step |
| 654, 793 | scans `secondaryViews[]` | `page.panelEditors` | rename in both diagrams |
| 845-850 | `selectedTag` is not persisted to `sourceLink` | `cleanForStorage` (`shared/link-data.ts`) does not strip it, so it is stored and `getSiblingItems` reads it | correct |

The Overview of SV (lines 21-34) uses `secondaryViews[]` for the `panelEditors` projection; the page explains this
once. The ASCII diagrams keep that name only where the explaining sentence stays beside them (mechanism page);
`this.secondaryViews` in prose becomes `panelEditors`.

No source bug found. The comment above `getSiblingItems` (`editors/shared/source-context.ts`) named the Video Player, which does not call it; the comment is corrected.

### 3. Sections checked and only moved

Checked (claims against the file):

- PA startup: `main.ts`, `renderer.ts`, `renderer/index.ts`, `app-startup.ts`, `app-service-registry.ts` (names only).
- PA page model: `PageModel.ts`, `PagesModel.ts`, `PageRestore.ts`, `EditorModel.ts` members.
- PA collection: `PagesModel.ts`, `PagesQueryModel.findPage`, `PageCollectionWrapper.ts` method list, `standalone-pages.ts`.
- PA navigation: `PageNavigator.ts`, `PageLeave.ts`, `page-explorer.ts`, `PageHistory.ts` (limit), `markdown-nav.ts`.
- PA transfer: `page-move.ts`, `drag-model.ts`.
- PA shutdown: `window-close.ts`, `open-windows.ts` (`setCanQuit`, `windowOnClose`), `tray-service.ts`, `save-window-state.ts`.
  Correction found: the "Three guards" table needs the tray-reachability guard (`resolveLastWindowClose`: no reachable
  tray means quit); test instances and board windows force `canQuit`.
- SV mechanism and rendering: `PageModel.ts`, `SecondaryViewsModel.ts`, `SecondaryViewsView.ts`, `secondary-view-registry.ts`,
  `LazySecondaryViewView.ts`, `PagesPersistenceModel.ts`, `page-panels.ts`, `panel-records.ts`.
- SV panels: the survival hooks of Explorer, Archive, Link, Git Tree, Mneme, Board; `register-editors.ts`; `FileDiffEditor.ts`.
- SV category and tags: `CategoryEditorModel.ts` (provider resolution, `sourceId`), `LinkTagsSecondaryView.ts`,
  `LinkEditor.openLinkFromPanel`, `editors/shared/source-context.ts`, `link-data.ts`.

Only moved (names pass `symbols.mjs`; behaviour not re-verified):

- Main-process service and quit details of Startup, the profile and second-instance text.
- Pin popover geometry beyond the constants, `PagesView` focus and Escape handling, page placeholder rendering.
- Board folder pages, board working folder, Board Info and bundled-board restore.
- Board Run pages, open interceptors, About guide pane.
- Clipboard panel behaviour; Git Tree, Changes, commit dialog behaviour (names and structure only).
- Folder page selection, file safety, drag and drop, live refresh; breadcrumb behaviour.

Private and routed pages was checked in phase 2 against `page-source-session.ts`, `shared/source-session.ts`,
`PagesPersistenceModel.ts`, `page-tab-state.ts`, `PagesLayoutModel.ts`, `agent-visibility.ts`, `window-screen.ts`,
`editor-switch.ts`, `routed-content.ts`, `resolvers.ts`, `builtin-schemes.ts` and `CapabilitiesClient.ts`. One rule was
wrong (tab actions and quit prompt, line 376): the move and duplicate limit follows the page's own record, so an
Incognito or Tor browser page still moves and duplicates.

### Found in phase 2, also corrected

- PA 102 `eMovePageIn` (the requests are `movePagePrepare` / `movePageIn`); 559 `navigatePageTo()` does not call
  `detachPage`; 687 `_explorerRootForPanels`; 719 `hasTextSelection`; 754 only session restore uses the raw
  `mainEditor` setter.
- `adding-a-panel.md` was followed through the Clipboard panel: editor id, model and restore module, view, both
  registrations, translation key, open functions, agent getter.

### Result

| Old page | Lines | Kept | Reworded | Removed | Without account |
|---|---|---|---|---|---|
| `pages-architecture.md` | 709 | 601 | 71 | 37 | 0 |
| `secondary-views.md` | 588 | 502 | 79 | 7 | 0 |

| Page | Bytes |
|---|---|
| `pages-architecture.md` (router) | 1,076 |
| `pages/startup-and-shutdown.md` | 17,567 |
| `pages/page-model.md` | 23,657 |
| `pages/collection.md` | 16,907 |
| `pages/navigation.md` | 19,749 |
| `pages/multi-window.md` | 5,304 |
| `secondary-views.md` (router) | 1,912 |
| `secondary-views/mechanism.md` | 14,870 |
| `secondary-views/rendering-and-api.md` | 12,025 |
| `secondary-views/panels.md` | 18,613 |
| `secondary-views/category-view.md` | 16,066 |
| `secondary-views/adding-a-panel.md` | 8,907 |

`docs-check.mjs` reports two broken anchors, both in files of the last pass: `overview.md:180` (listed below) and
`text-documents.md:22` (`editors.md`, a page of another task).

### 4. Repetitions and history

- PA §10 repeats the secondary-views page: one link.
- PA navigation "Step 6" repeats SV §4: keep the keep-alive and busy Board facts in `navigation.md`, link to the flow in `mechanism.md`.
- PA §5 and the §3 mermaid list the same operations: keep §5.
- SV §2 Explorer `multiSelect` points to §12: becomes a link. SV rendering says twice that the stack owns the header
  and passes it as `headerHost` (230-241): keep once.
- Both pages describe `expandPanel` and composite keys (§5, §5a, §9 table): the table rows link to the keys section.
- Remove words that only tell history: "replaces per-panel hand-rolled portal", "old render-then-publish handshake",
  "No longer a registered panel", "continues to". Keep the reasons of rules.

### 5. Links

Changed by this task: `doc/architecture/clipboard-history.md:46` → `secondary-views/panels.md#clipboard-panel`;
`doc/architecture/trait-system.md:409` → `secondary-views/category-view.md`; `doc/README.md` (keeps the router names);
`doc/standards/editor-guide.md:32,421` → `secondary-views/adding-a-panel.md`; the comment in
`src/renderer/editors/git-tree/GitTreeEditorModel.ts:167` → `secondary-views/mechanism.md`.

## Concerns

- §7, §8 and the media-pipe paragraph describe code that no longer exists: they are rewritten from the source, not moved.
- `multi-window.md` is just above the 5 KB floor.
- The recipe gets two additions (required registry fields, restore registration); without them it does not work.

## Acceptance criteria

- [x] Ten new pages and two routers (router at most 3.5 KB, every page below 40,000 bytes)
- [x] The corrections above are applied
- [x] `coverage.mjs` for both old pages ends with 0 lines without an account
- [x] `node scripts/docs-check.mjs` has no failure in these files
- [x] `symbols.mjs` over the new pages reports no unknown name (only the placeholder `myPanel` of the recipe)

Files that need no change: `doc/README.md` (it links the two routers).

## Files changed

| File | Change |
|---|---|
| `doc/architecture/pages-architecture.md` | becomes a router |
| `doc/architecture/pages/{startup-and-shutdown,page-model,collection,navigation,multi-window}.md` | new |
| `doc/architecture/secondary-views.md` | becomes a router |
| `doc/architecture/secondary-views/{mechanism,rendering-and-api,panels,category-view,adding-a-panel}.md` | new |
| `doc/architecture/diagrams/6-page-architecture.mmd` | names corrected |
| `doc/architecture/clipboard-history.md`, `trait-system.md`, `doc/standards/editor-guide.md` | links |
| `src/renderer/editors/git-tree/GitTreeEditorModel.ts`, `editors/shared/source-context.ts` | comment only |

## Links for the last pass

- `doc/architecture/overview.md:180` `pages-architecture.md#startup-details` → `pages/startup-and-shutdown.md#startup-details`
- `doc/architecture/overview.md:200,307` router links stay
- `doc/agents-common.md:134,137` router links stay
- `doc/architecture/key-files/pages-shell.md:3`, `trees-links.md:3` router links stay
- `doc/architecture/browser-editor.md:799,1165` `pages-architecture.md#private-and-routed-pages` → `pages/page-model.md#private-and-routed-pages`
- `doc/architecture/browser-editor.md:1370` `#markdown-in-page-navigation` → `pages/navigation.md#markdown-in-page-navigation`
- `doc/architecture/scripting.md:202` `#8-standalone-pages` → `pages/collection.md#standalone-pages`
- `doc/architecture/content-pipeline.md:652` "Page lifecycle and pipe ownership" → `pages/page-model.md#page-lifecycle`
- `doc/architecture/editors.md:313,861` router links stay (line 313 is a code comment)
- `.agents/skills/document/SKILL.md:29`, `.agents/skills/review/SKILL.md:24` router names stay; add the folder if the list is per file
- Links from the new pages to another split page use its router name, without anchors. Anchors dropped:
  `pages/page-model.md` → `content-pipeline.md#source-state-and-save`; `secondary-views/panels.md` →
  `editors.md#board-secondary-views--shared-state`. Point both at the new pages.

## Second reading: other sections

The sections listed as only moved, in `doc/architecture/pages/` and `doc/architecture/secondary-views/`, checked against `src/`.

| Page | Old statement | Correction | Source symbol |
|---|---|---|---|
| startup-and-shutdown | Launch inputs are files, URLs and diffs | Also board folders; main opens their windows, and dispatches all inputs of a cold start that has one | `dispatchStartupLaunch`, `dispatchLaunchInputs` |
| collection | A readable manifest always wins for a bundled board root | A replaced trusted root resolves to the bundled root first; aliasing needs a `boards` folder | `BoardRegistry.resolvePersistedRoot` |
| navigation | The lifecycle creates the Run page | `BoardPageRouter` creates it | `openBoardRunPage` |
| navigation | (not said) | A session-only or routed board page gets no Run page | `board-host-rpc.ts` |
| panels | The Clipboard registry entry is unconditional | It needs the `clipboard.history` platform feature | `creatable-items.ts` |
| panels | Closing Clipboard clears the Explorer contribution | It clears the panel's own contribution | `closeClipboard` |
| panels | Row menu offers the same switch actions as Branches | Branch and remote branch for the row's refs; commit when no local branch | `GitTreeEditorView.getContextMenuItems` |
| panels | Hidden `changes` goes stale | `changes` is always reloaded; only the graph and refs wait | `GitTreeEditorModel.reloadSurfaces` |
| panels | Commit and Push is a future option | The button exists | `GitChangesView.doCommit` |
| panels | A side of a renamed file carries its old `path` | A `head` or `commit` side carries the name at that revision | `ILinkDiffRevision` |
| category-view | The folder page subscribes to `watch` | `watchFolder` (board trees) or `watch` | `watchTreeFolder` |
| category-view | Drag-out is part of the plural gate | Local trees only, with `desktop.fileDragOut` | `ProviderItemController.handleOsDragStart` |
| category-view | Terminal notifications rebuild the Explorer tree | An ended batch is ignored | `FileTreeProvider.watch` |
| category-view | Every new view of the tree goes through `publish` | Expand and collapse use `publishExpansionChange` | `TreeProviderViewModel` |

Not settled from the source:

- What Windows Explorer and Teams accept as a native drag, and Node accepting `/` in `readdirSync` on Windows
  (behavior outside this source).

Possible source bugs: none found.
