# US-2642: Split `scripting.md`

Epic: [EPIC-286](../../epics/EPIC-286.md)

## Goal

An agent finds its answer about scripting in one read of one page of 10 to 30 KB (small neighbors excepted), and what it reads there is true today.

## Background

- `doc/architecture/scripting.md` is 129,513 bytes (1,766 lines). The limit of EPIC-286 is 40,000 bytes.
- The old name stays as a router. The new pages are in `doc/architecture/scripting/`.
- The move keeps the text as it is. A line changes only when it is wrong, repeated, or a link. `coverage.mjs` accounts for every old line.

## Implementation plan

- [x] Create the pages of the map below with a script that copies line ranges of the old page.
- [x] Apply the corrections of the table below.
- [x] Remove the repetitions and the history listed below.
- [x] Rewrite `scripting.md` as the router.
- [x] Fix the links in `doc/architecture/board-services.md`, `mcp-server.md`, `object-model.md`.
- [x] Run `coverage.mjs`, write `account/scripting.tsv`, run `node scripts/docs-check.mjs`.

### 1. Map (sizes are estimates, KB)

| New page | Question | Old sections (old lines) | Size |
|---|---|---|---|
| `scripting.md` (router) | Which page answers what | Overview first part (1-14), Security Considerations (1757-1764), "Question / Page" table | 3 |
| `scripting/globals.md` | What can a script call on the page, the log and content? | Script Globals intro, `page`, `preventOutput()`, `ui`, `io`, `app.events`, Full Node.js Access (53-209, 494-602) | 14 |
| `scripting/app.md` | What is on `app`? | `app`, `app.ui`, `app.capabilities`, `app.boards`, `app.siteExtensions`, `app.proc` (210-392) | 12 |
| `scripting/board-requests.md` | How does a script or board reach a board service or a browser session? (link to `board-services.md`) | Board module-service requests, Board browser sessions (393-493) | 8.5 |
| `scripting/libraries.md` | Library imports, script panel, autoload, type definitions | Script Library Imports, IntelliSense, Panel Library Integration, Setup Wizard (603-678), Autoload Scripts (1472-1519), Type Definitions (1520-1563) | 16 |
| `scripting/runner.md` | How does a script run? | Architecture, Execution Modes (21-52), Auto-Cleanup, Events Proxy (935-966), Script Execution to Script Triggers (1358-1471), Execution Model, Background Worker (1677-1756) | 20 |
| `scripting/editor-facades.md` | What does `page.editor` offer and how are facades built? | Overview second part (16-19), Editor Facades table and rules (679-712, 731-763, 784-808, 879-934) | 15 |
| `scripting/automation.md` | Browser, board and app-window automation; recording, mute, displays | 713-730, 764-783, 809-831, 843-878 | 11 |
| `scripting/wrappers.md` | What do `PageWrapper`, `AppWrapper`, `PageCollectionWrapper` do? | Wrapper Architecture, PageWrapper (967-1064), AppWrapper (1097-1111), PageCollectionWrapper (1343-1357) | 9 |
| `scripting/agent-call.md` | How does an agent's `call` path resolve? Timeouts, events, remote `.app` trees | AiVision path calls (1112-1178), pending calls (832-842), Remote AiVision trees: remote part (1186-1259), routing (1299-1333), `AgentTipsRegistry` (1766) | 17 |
| `scripting/agent-nodes.md` | Which special nodes does the call tree have? | Menu Bar, Settings, ClipboardHistory (1065-1096), `ui.guide` (1179-1185), argument checks, `elements`, `guides`, dialogs and menus (1253-1298), `boards` and `tools` nodes (1334-1342) | 10 |

"File Structure" (1564-1676) is removed. Each file in it has a row in `key-files/`, in the facade table, or in the type table, or its fact is in the text already
(`page-model-refs.ts`: automation page). The one fact written nowhere else (`transpile.ts` holds `isScriptLanguage`) goes into Script Triggers.

### 2. Wrong or outdated statements (checked against the source)

| Old line | Page says | Source says | Correction |
|---|---|---|---|
| 57-98 | `IPage` without `loadError`, `history`, `save()` | `api/types/page.d.ts` `IPage` has all three | Add them |
| 202, 208 | Only MCP scripts use the standalone `mcp-ui-log`; a script gets "a script-grouped Log View page" | `script-ui.ts` `openFacade`: every run uses `getOrCreateMcpLogViewEditor()`; it is grouped with the script page only when the log was not open and the page is not private | State this |
| 206 | Log View title is a date and time | `api/pages/standalone-pages.ts` `MCP_UI_LOG_TITLE` = `MCP Log.log.jsonl` | Fix |
| 208 | The editor module is loaded on demand through `editorRegistry` | `api/mcp/log-view-access.ts` imports `LogViewEditor` and uses `pages.standalonePages.requireTextPage` | Fix |
| 212-244 | `IApp` without `languages` | `api/types/app.d.ts` | Add the member |
| 285-289 | `image.edit` and `diagram.edit` are platform providers backed by editor declarations | `shared/platform-capabilities.ts` `PLATFORM_CAPABILITIES` has only `text.open` and `content.view`; the two others are declared in `assets/boards/excalidraw/board-manifest.json` | Fix |
| 330-331 | "legacy `openBoard` intent option ... removed" | History | Remove |
| 490 | "The bridge is version 1.69.0" | `shared/board-bridge-version.ts`: 1.91.0; browser sessions were added in 1.69.0 | "added in bridge 1.69.0" |
| 505 | `ArchiveTransformer: new (entryPath)` | `api/types/io.d.ts`, `content/transformers/ArchiveTransformer.ts`: `(archivePath, entryPath)` | Fix |
| 501-511 | `IIoNamespace` without `registerProvider`, `registerScheme` | `api/types/io.d.ts` | Add them |
| 619-620 | `customRequire` is the `require` of every module; transitive library modules stay cached until dirty preparation | `script-globals.ts` `MODULE_CONTEXT_PREFIX` binds `ScriptContext.moduleRequire`, which resolves relative ids against the module and re-requires library files fresh; `customRequire` evicts every library target | Fix |
| 669-673 | Bundled examples: `script-panel/all`, `plaintext`, `json`, `utils` | `assets/script-library/` also has `autoload/register-all.ts`, `file-scripts/file-properties.ts`, `script-panel/xml/` (2) | Add them |
| 953 | `releaseList` is shared down to the facades | `editor-facade-registry.ts` `create()` passes no release list | Stop the chain at `PageWrapper` |
| 997-999 | `grouped` getter snippet | `PageWrapper.grouped`: refuses a private-session page for an agent, requires a group when the partner has no editor, else `inheritGroupedSource` | Update the snippet |
| 1047-1049 | Panel aliases include `clipboard` and `rest` | `ai-vision/page-panels.ts`: aliases `explorer`, `search`, `boards`, `git`, `archive`, `fileHistory`; extra getters `clipboard`, `link-category`, `link-tags`, `link-hostnames`, `mneme-tree`; no `rest` | Fix |
| 1057 | `isOpen` and `width` are read-only | `PagePanelsNode` has a `width` setter and `PAGE_PANELS_MEMBERS` marks it writable | Only `isOpen` is read-only |
| 1101 | No wrapper has an `implements` clause | `PageWrapper implements IAiVisible, Omit<IPage, "editor" \| "grouped">` | Fix |
| 1103-1110 | A hand-written wrapper can miss a namespace; `_AppWrapperCoversIApp` checks all of `IApp` | `AppWrapper.ts` defines getters from `appServiceDescriptors`; `_AppWrapperCoversFixedIApp` checks `IApp` without those keys. Agent callers get their own `window`, `capabilities` and `ui` views | Rewrite these sentences |
| 1165-1168 | List of event producers | `ai-vision/event-log.ts` also records `session-locked` and `session-unlocked` | Add them |
| 1196 | `BoardAiVisionRegistrationMsg.reason` | No such symbol; the frame message is `aiVision.register` (`ipc/board-bridge/frame-protocol.ts`) with `reason` | Fix the name |
| 1418, 1679 | Only `"agent"` sets `isMcp` | `ScriptContext`: `isMcp = isAgentCaller(origin)`, so `"agent"` and `"board"` | Fix |
| 1426 | `ScriptRunner` passes `{ tipCollector }` as the call context | `ScriptContext` always builds `{ origin, tipCollector }`; the runner passes `tipCollector` as an option | Fix |
| 1411, 1430 | `dispose()` releases ViewModels | It runs the release list: event subscriptions and file watches | Fix |
| 1427, 1689 | `require` always clears the module from `require.cache` | `customRequire` evicts only `library/` targets and files inside the library folder | Fix |
| 1510 | Deferred in `app.initEvents()` with `setTimeout(1500)` | `api/app-startup.ts` task `mneme-and-autoload-startup` (deferred, `delayMs: 1500`, not in session windows), after startup restore | Fix |
| 1518 | `AutoloadReloadButton` in `MainPageView.ts` | `ui/app/AppHeaderView.ts` (`autoload-reload` button) | Fix |
| 1526 | Globals in `index.d.ts`: no `io` | `api/types/index.d.ts` declares `io`; `page` is `IPage \| undefined` | Fix |
| 1528 | `IPageInfo` | No such type | Remove |
| 1520-1560 | Type table | Missing: `about-editor`, `automation`, `downloads`, `editors`, `element-highlights`, `events`, `fs`, `generic-editor`, `image-editor`, `io*.d.ts`, `languages`, `mcp-inspector-editor`, `menu-folders`, `page-editor-switches`, `page-history`, `page-tab`, `proc`, `recent`, `settings`, `shell`, `site-extensions`, `themes` | Add one row for each |
| 1755 | `runAsync` loads `WorkerRunner` "same pattern as `app.fetch`" | `AppWrapper.fetch = app.fetch`, no dynamic import | Remove the comparison |

### 3. Checked and only moved

Checked (claim against file):

- Run modes, runner, engine, context, triggers: `ScriptRunner.ts`, `script-engine.ts`, `shared/script-compiler.ts`, `ScriptContext.ts`, `script-globals.ts`, `script-ui.ts`, `script-console.ts`, `script-utils.ts`, `script-origin.ts`, `editors/base/TextPageKeymap.ts`, `run-page-script.ts`.
- Library, panel, wizard, autoload: `ScriptLibrary.ts`, `library-require.ts`, `ScriptPanel.ts`, `ScriptPanelView.ts`, `LibrarySetupDialog.ts`, `library-service.ts`, `library-intellisense.ts`, `AutoloadRunner.ts`.
- Globals and `app`: the `.d.ts` files, `IoNamespace.ts`, `AppWrapper.ts`, `boards.ts`, `shared/platform-capabilities.ts`.
- Board service limits and codes: `shared/capability-limits.ts`, `ipc/module-service-channels.ts`, `module-service-host/lifecycle.ts`.
- Facade table (entry by entry): `register-editor-facades.ts`, member names of each facade; `ElementEditorFacade.ts`, `EditorFacadeBase.ts`, `automation-methods.ts`.
- Wrappers: `PageWrapper.ts`, `PageCollectionWrapper.ts`, `page-caller-access.ts`, `ai-vision/page-panels.ts`, `panels/`.
- Call path: `ai-vision/root.ts`, `call.ts`, `api/mcp/call-command.ts`, `main/mcp/tools/call-tools.ts`, `pending-calls.ts`, `shared/automation-timeouts.ts`, `ai-vision-timeout.ts`, `ai-vision-call-policy.ts`, `ai-vision-main-roots.ts`, `event-log.ts`.
- Worker: `WorkerRunner.ts`, `main/processes/worker-host.ts`, `ipc/worker-channels.ts`.

Only moved (not checked in phase 1, because they describe behavior inside one owner module or in the `ai-vision` package and need a running app or the package source to judge):
site-extension trust and request rules; `IFetchOptions` routing; capability routing lifecycle; most board service prose (channels between boards, speech and translation interfaces);
window recording, mute, keep-awake and displays; Board Info Git and publish actions; image `read()` and annotations; `$describe`, `help`, `group` and result shaping of the `ai-vision` package;
Settings highlight and scroll behavior; ClipboardHistory payloads; `guides` search ranking; dialog and menu adapters; locator grammar details.

### 4. Repetitions and history

- The two global-injection mechanisms and the `ui` binding are told at 616-624, 1681-1690. Keep once in `runner.md`; `libraries.md` links.
- `SCRIPT_GLOBALS` sentence at 1364 and 1681: keep once.
- Always-fresh modules at 620, 1427, 1689, 1692 and context coexistence at 1432, 1691: keep once.
- History: 330-331, 1103 ("nothing stopped").

## Result

- `coverage.mjs`: 1409 lines, 1263 kept, 108 removed (mostly "File Structure"; the rest repetitions and headings), 38 reworded, 0 without an account.
- `docs-check`: no problem in the files of this task. `symbols.mjs`: no unknown name.
- 30 wrong or outdated statements corrected or removed (the table above, one per row).

Sizes in bytes: router 2004; globals 13994; app 12544; board-requests 8184; libraries 14117; runner 21083; editor-facades 13717; automation 8847; wrappers 8309; agent-call about 15000; agent-nodes about 8700.

Checked in phase 2 in addition, by source search (names and defaults in "only moved" sections), all agreed with the page:
`node_modules/ai-vision/dist/core`: `events.js` (3 newest events, ring cap 200), `hint.js` (`childrenLimit`, `childrenMore`, `$describe`, member `group`), `result-shaper.js` (`maxLength` 20000);
`namespaces/events.ts` (wait 50 s, max 110 s); `node-fetch.ts` (redirects, Tor or proxy) and `shared/http-redirect.ts` (headers dropped on a change of origin);
`main/media/recording-service.ts` (7 days); `ImageEditorFacade.ts` (2048); `alert-watch.ts` (error and warning only); `board-info-editor.d.ts` (Git action names); `window.ts` (keep screen awake, global mute).

## Concerns

- `key-files/scripting.md` has no rows for the individual facade files, `UiFacade.ts`, `StyledTextBuilder.ts` or `script-utils.ts`. The facade table and the new pages name them; adding rows is work for the key-files owner.
- No other open question.

## Acceptance criteria

- Every page is under 40,000 bytes; the router is at most 3.5 KB; no new page is below about 5 KB.
- `coverage.mjs scripting <new files>` ends with 0 lines without an account.
- `node scripts/docs-check.mjs` reports nothing for these files (links into pages of other split tasks excepted).

## Files changed

| File | Change |
|---|---|
| `doc/architecture/scripting.md` | Router |
| `doc/architecture/scripting/*.md` | 10 new pages |
| `doc/architecture/board-services.md`, `mcp-server.md`, `object-model.md` | Link targets |

No source file changes.

## Links for the last pass

- `doc/architecture/overview.md:206`, `:309`: `scripting.md` stays valid (router); `:206` can point to `scripting/runner.md`.
- `doc/agents-common.md:138`: stays valid. `:287`: `architecture/scripting.md` -> `architecture/scripting/globals.md`.
- `doc/architecture/key-files/scripting.md:3`: stays valid (router).
- `doc/architecture/content-pipeline.md:651`: `./scripting.md` -> `./scripting/globals.md` (`io`).
- `.agents/skills/document/SKILL.md:27`, `.agents/skills/review/SKILL.md:22`: name `scripting.md` and `scripting/`.
- From the new pages into other split pages (anchor removed, router file name kept):
  - `scripting/globals.md`: `../pages-architecture.md` (was `#8-standalone-pages`).
  - `scripting/app.md`: `../browser-editor.md` (was `#site-extensions`).
  - `scripting/app.md`: `../capabilities.md` for `theme.edit` -> `../platform-capabilities.md#well-known-capability-themeedit`.
  - `scripting/runner.md`: `../content-pipeline.md` -> `../text-documents.md#following-moved-file-sources`.
  - `scripting/globals.md`, `app.md`, `editor-facades.md`: `../content-pipeline.md`, `../capabilities.md`, `../editors.md` (no anchor).

## Second reading

The "only moved" sections and the parts of them that phase 2 did not check, read against `src/` and `node_modules/ai-vision`.

| Page | Old statement | Correction | Source symbol |
|---|---|---|---|
| `board-requests.md` | Channel reserved for high-volume provider traffic of a later phase | It carries that traffic | `providerDispatch.handleRendererRequest` |
| `board-requests.md` | Close codes listed in part | Adds `quit`, `permission-denied`, `service-not-declared`, `channel-closed` | `STOP_REASON_CODE`, `SERVICE_CHANNEL_CODES` |
| `board-requests.md` | Interface `{ id, version, title? }`; other ids exactly `author/name` | Adds `openTypes`, `terminal`; `uses` also takes `audio` and dot ids | `validServiceInterfaceId` |
| `board-requests.md` | `services.list` returns trusted providers | Only of the granted versions | `servicesList` |
| `board-requests.md` | Grant rechecked per open and method call; window "may start" hidden | A session closes when the grant no longer matches; hidden unless `visible: true` | `BoardBrowserSessions.recheck`, `parseBoardSessionOpenOptions` |
| `board-requests.md` | Navigation lock | The first load after the opening URL is not checked | `BrowserSessionNavigationLock` |
| `board-requests.md` | `speech.transcribe` result | A `live: true` request gets draft and segment messages first | `guides/agents/speech-transcribe.md` |
| `automation.md` | `"…"s` exact and `/pattern/flags` regex everywhere | Quoted `text=` is exact too, `testid=` always exact; regex only in `label=` and role names | `parseValue(source, allowRegex)` |
| `app.md` | Capability opens in the caller's window | A link opened by the link pipeline may go to another window | `board-link-window-router.ts` `acquire` |
| `app.md` | `remove(id)` | A catalog extension published from this computer keeps its folder | `confirmAndRemoveSiteExtension` |
| `app.md` | Request rules cover frame requests | Not the tab's own main document | `site-extension-request-service.ts` |
| `editor-facades.md` | Git methods list | Adds `listPushChanges()` | `BoardInfoEditorFacade` |
| `editor-facades.md` | Publish limited to registered sources | Enabled sources | `requireEnabledSource` |
| `editor-facades.md` | Broken "Because ..." sentence | Fixed | `shapeResult` |
| `agent-nodes.md` | Scroll-spy selects the topmost section | The last one at the bottom | `ScrollSpy.topmostVisibleSectionId` |
| `agent-nodes.md` | `clipboard` root exists while enabled | Also needs a platform with clipboard history | `featureUnavailableReason("clipboard.history")`, `root.ts` |
| `agent-nodes.md` | `pinned-editors` migrates losslessly into Top | Only when `editor-categories` is not stored yet | `normalizeEditorCategories` |
| `agent-nodes.md` | `click(label)` on a menu | `click(idOrLabel)` | `resolveItem` |
| `agent-nodes.md` | `<board-id>` not explained | It comes from the board's folder name | `boardGuideIdFromRoot` |
| `agent-call.md` | `$describe` stays complete | No children cap; `maxLength` still cuts | `buildDescription`, `shapeDescription` |
| `agent-call.md` | `events.wait` cursor per board frame | Per board editor, shared by its frames | `boardEventCursor` |
| `agent-call.md` | A refresh records `shape-changed` | Only when the shape differs | `AiVisionBridge` |
| `agent-call.md` | `cdp-service.ts` filters the binding call | `cdp-ai-vision-binding.ts` | `ensureAiVisionBinding` |
| `agent-call.md` | Truncation keeps complete entries | Short entries whole, long ones cut | `Shaper.share` |

Unchecked:

- The claims about the Speech to Text and Agent Chat catalog boards, with their required Persephone version (other repository).
- `agent-call.md`: the package's path rules since 2.0, the runner's prose fallback, removal of tip data from the request log.
- `agent-nodes.md`: synchronous native dialogs blocking main, omission of absent tool result fields.

Possible source bugs:

- Locator `text=`, `placeholder=`, `title=`, `alt=` read `/pattern/` as plain text; `guides/agents/browser-automation.md` implies a regex.
- `ImageEditorFacade` `read` help tells agents to raise `maxLength`; `shapeResult` returns a top-level image whole.
- The `events.wait` cursor is per board editor although its comment says per frame, so a main view and a secondary view share it.
