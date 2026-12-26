# Key files: scripting

Script execution, script wrappers and facades, `call` nodes and the script type definitions. Design: [scripting](../scripting.md). [All areas](../key-files.md).

| Purpose | Files |
|---|---|
| Script API types | `/src/renderer/api/types/*.d.ts` |
| Board vars script types (`IBoardVars`) | `/src/renderer/api/types/board-vars.d.ts` |
| Board lifecycle script types (`IBoards`) | `/src/renderer/api/types/boards.d.ts` |
| Process execution (script-facing types `IProc`/`IExecuteHandle`) | `/src/renderer/api/types/proc.d.ts` |
| Renderer AiVision root and namespace descriptors (the renderer side of path calls, including bounded `script.execute`/`script.result` handles) | `/src/renderer/scripting/ai-vision/` |
| Renderer alert watcher (mount-time subscription that forwards each new error/warning toast into the AiVision event log) | `/src/renderer/scripting/ai-vision/alert-watch.ts` |
| Renderer MCP call attention (blocking surfaces and inline Log View dialog notices) | `/src/renderer/scripting/ai-vision/attention.ts` |
| Shared browser-like AiVision members (common automation descriptor for browser, board, and app-window hosts) | `/src/renderer/scripting/ai-vision/browser-automation-members.ts` |
| Member groups of a descriptor table (rows in the order of the group list; a row without a known group fails at module load) | `/src/renderer/scripting/ai-vision/member-groups.ts` |
| Programmatic call result-size policy (unbounded defaults for `app.call()` and board `persephone.call()`; explicit bounds remain honored) | `/src/shared/ai-vision-call-limits.ts` |
| Page content-pipe AiVision status node (`stages` and `summary`) | `/src/renderer/scripting/ai-vision/content-pipe.ts` |
| Renderer dialog AiVision adapters (safe fields, button actions, cancellation, password privacy) | `/src/renderer/scripting/ai-vision/dialogs/` |
| Trust-dialog agent guidance (permission lines and when an agent may accept a board it is building) | `/src/renderer/scripting/ai-vision/dialogs/trust-board.ts` |
| Renderer AiVision event log: a 200-entry ring per window with producers for navigation, activation, dialogs and alerts | `/src/renderer/scripting/ai-vision/event-log.ts` |
| Which page models a call knows, so `shape-changed` / `board-reloaded` reach only their readers (`ModelReads`) | `/src/renderer/scripting/ai-vision/model-reads.ts` |
| Help below a refused or help-only node (`resolveHelpAlways`, `declareRefusedChild`, `declareHelpOnlyNode`), renderer and main | `/src/shared/ai-vision-refused-help.ts` |
| Renderer popup-menu AiVision adapter (`menus[0]`, nested item paths, click/close) | `/src/renderer/scripting/ai-vision/menus/` |
| Agent board API method nodes (including board service request, start and stop operations) | `/src/renderer/scripting/ai-vision/namespaces/boards.ts` |
| Editor-registry call-tree node (`editors`, `editors["<id>"]`), with the browser page's help before one is open | `/src/renderer/scripting/ai-vision/namespaces/editors.ts` |
| Toolset and site-extension catalog call-tree descriptors | `/src/renderer/scripting/ai-vision/namespaces/catalog.ts`, `/src/renderer/scripting/ai-vision/namespaces/site-extensions.ts` |
| Clipboard AiVision namespace (opt-in stored history discovery, paged previews, payload reads, and explicit destructive removal) | `/src/renderer/scripting/ai-vision/namespaces/clipboard.ts` |
| Renderer AiVision `events` namespace (`recent`, `since`, `count`, and bounded cursor-based `wait`) | `/src/renderer/scripting/ai-vision/namespaces/events.ts` |
| Menu Bar AiVision descriptor (live folders/selection, strict ID-based open, and curated Menu Bar elements) | `/src/renderer/scripting/ai-vision/namespaces/menu-bar.ts` |
| Settings AiVision descriptor (catalog sections/keys, lifecycle-aware highlighting, browser-profile projections, and call-only self-severing guards) | `/src/renderer/scripting/ai-vision/namespaces/settings.ts` |
| Agent Tools call-tree node (discovery, execution, toolsets, scaffold, unregistration, and toolset catalog) | `/src/renderer/scripting/ai-vision/namespaces/tools.ts` |
| Agent-visible alert AiVision node (list/count/dismiss projection over the renderer alert bar) | `/src/renderer/scripting/ai-vision/namespaces/ui-alerts.ts` |
| Renderer AiVision UI walkthrough (`ui.guide.step` / `end`) and its curated-control provider | `/src/renderer/scripting/ai-vision/namespaces/ui-guide.ts` |
| Curated element visibility and named highlight protocol | `/src/renderer/scripting/ai-vision/namespaces/ui.ts` |
| Renderer AiVision page-activation observer (mount-scoped page-model subscription and `page-activated` producer) | `/src/renderer/scripting/ai-vision/page-activation.ts` |
| Renderer AiVision page-attention state (agent-addressed page tracking, closed-page pruning, and synchronous activation suppression) | `/src/renderer/scripting/ai-vision/page-attention.ts` |
| Short address (host and path, no query or fragment) of a browser page in the `pages` list and the root overview | `/src/renderer/scripting/ai-vision/page-address.ts` |
| Page compare-mode AiVision node (active pairs, enter/exit actions, and page-scoped compare controls) | `/src/renderer/scripting/ai-vision/page-compare.ts` |
| Page editor-switches AiVision node (current editor, toolbar-identical options, verified switching, and switch control elements) | `/src/renderer/scripting/ai-vision/page-editor-switches.ts` |
| Sidebar panels AiVision node `page.panels`: live panels, bare ids, width, Explorer expand and collapse | `/src/renderer/scripting/ai-vision/page-panels.ts` |
| Sidebar panel nodes, one class per panel kind, with their records and element tables | `/src/renderer/scripting/ai-vision/panels/` |
| Real `elements` / `highlight` members: the helpers and the page-node base | `/src/renderer/scripting/ai-vision/element-highlights.ts`, `/src/renderer/scripting/api-wrapper/ElementEditorFacade.ts` |
| Who may use a private page: the one rule behind `Page.restricted()` and the members a script reads directly | `/src/renderer/scripting/page-caller-access.ts` |
| Pending `call` results (run ids, result/dialog/time race, expiry, `script.result`) | `/src/renderer/scripting/ai-vision/pending-calls.ts` |
| The agent's `call` view of `ui`: `notify` answers when the toast is on screen, the user's answer is kept for `script.result` | `/src/renderer/scripting/ai-vision/call-ui-view.ts` |
| Unknown option names of an agent's `call` (the table by member path, the near-name rule, the warning text) | `/src/renderer/scripting/ai-vision/call-options.ts` |
| Remote `.app` call timeout and agent-visible timeout errors shared by the browser and board facades | `/src/renderer/scripting/ai-vision/remote-app-call.ts` |
| Agent `app.window` view (guarded `screen` for agent callers) | `/src/renderer/scripting/api-wrapper/AgentWindowView.ts` |
| Script-facing `app` wrapper: one getter per namespace of `IApp`; a type check in the file fails the build when one is missing | `/src/renderer/scripting/api-wrapper/AppWrapper.ts` |
| Archive editor facade (entry listing, open, cautioned extract) | `/src/renderer/scripting/api-wrapper/ArchiveEditorFacade.ts` |
| Board manifest facade projections (normalized manifest and nested declarations copied into isolated script-facing snapshots) | `/src/renderer/scripting/api-wrapper/board-manifest-projection.ts` |
| Board editor facade: metadata, trust and render state, secondary views, automation, trusted-board `.app`, manifest snapshot, reload; grants no trust | `/src/renderer/scripting/api-wrapper/BoardEditorFacade.ts` |
| Board Info editor facade: install and properties snapshots, Git refs and status, discard, Publish, Push and Release | `/src/renderer/scripting/api-wrapper/BoardInfoEditorFacade.ts` |
| Browser editor facade: navigation, inner tabs, guest fullscreen, automation, certificates, chrome elements, page `.app` dispatch | `/src/renderer/scripting/api-wrapper/BrowserEditorFacade.ts`, `/src/renderer/scripting/api-wrapper/browser/browser-editor-facade-definitions.ts`, `/src/renderer/scripting/ai-vision/browser-playwright-aliases.ts` |
| Editor facade registration table and registration bootstrap (maps editor IDs to lazy facade factories before page lookup) | `/src/renderer/scripting/api-wrapper/editor-facade-registry.ts`, `/src/renderer/scripting/api-wrapper/register-editor-facades.ts` |
| Shared editor-facade identity, attachment checks, and AiVision descriptor assembly | `/src/renderer/scripting/api-wrapper/EditorFacadeBase.ts` |
| Env vars editor facade (namespaces, profiles, variables, lock status; a locked file returns no variables) | `/src/renderer/scripting/api-wrapper/EnvVarsEditorFacade.ts` |
| File Diff editor facade (revision identity and shared text controls) | `/src/renderer/scripting/api-wrapper/FileDiffEditorFacade.ts` |
| Folder View editor facade (current root, capped item list) | `/src/renderer/scripting/api-wrapper/FolderViewEditorFacade.ts` |
| Image editor facade (source and annotation state/actions, bounded composed-PNG read, PNG/original export, image-edit handoff, and clipboard actions) | `/src/renderer/scripting/api-wrapper/ImageEditorFacade.ts` |
| Script `io` namespace | `/src/renderer/scripting/api-wrapper/IoNamespace.ts` |
| Shared Log View entry handle for text, markdown, Mermaid, grid, and progress outputs | `/src/renderer/scripting/api-wrapper/LogEntryHandle.ts` |
| Log View editor facade — the agent output channel (`push`, `dialogResult`), reachable as `pages.logView` | `/src/renderer/scripting/api-wrapper/LogViewEditorFacade.ts` |
| Mneme configuration facade (connection, roots, model, reindex state and model-backed actions) | `/src/renderer/scripting/api-wrapper/MnemeConfigEditorFacade.ts` |
| Mneme root facade (root/search/filter state, result snapshots and search actions) | `/src/renderer/scripting/api-wrapper/MnemeRootEditorFacade.ts` |
| Script-facing page collection wrapper (tab-ordered page projection and folder/workspace-aware page summaries) | `/src/renderer/scripting/api-wrapper/PageCollectionWrapper.ts` |
| Script-facing page wrapper and editor facade factory (`workspaceFolder`, `listAddress`, `toJSON` summary, `GenericEditorFacade` fallback) | `/src/renderer/scripting/api-wrapper/PageWrapper.ts`, `/src/renderer/scripting/api-wrapper/GenericEditorFacade.ts` |
| Toolset editor facade (registered toolset identity/validation state and open/refresh actions) | `/src/renderer/scripting/api-wrapper/ToolsetEditorFacade.ts` |
| Tools & Editors hub facade (active tab state and tab selection) | `/src/renderer/scripting/api-wrapper/ToolsHubEditorFacade.ts` |
| Video/audio editor facade (model state, live media state, model-owned play/pause/seek and source actions) | `/src/renderer/scripting/api-wrapper/VideoEditorFacade.ts` |
| Script autoloading | `/src/renderer/scripting/AutoloadRunner.ts` |
| Page script execution and script-library actions | `/src/renderer/scripting/run-page-script.ts`, `/src/renderer/scripting/script-library-actions.ts` |
| Script execution and line offset | `/src/renderer/scripting/script-engine.ts` |
| Script globals and generated execution prefixes | `/src/renderer/scripting/script-globals.ts` |
| Script origin predicates (`isAgentCaller`, `originOpensAgentPages`, `scriptRunOrigin`) | `/src/renderer/scripting/script-origin.ts` |
| A script's `ui`: lazy facade, Log View page, console forwarding | `/src/renderer/scripting/script-ui.ts` |
| A script's `console`: native, captured for agent runs, forwarded to the Log View | `/src/renderer/scripting/script-console.ts` |
| How a script value becomes text (results, console arguments, main-process script logs) | `/src/shared/script-values.ts` |
| A script's `app.ui`: what it raises names the script's page; agents get private toasts without text | `/src/renderer/scripting/api-wrapper/ScriptUiView.ts` |
| Script library preparation and cache invalidation (re-required modules are removed from both `require.cache` and their parent's `children`) | `/src/renderer/scripting/ScriptLibrary.ts`, `/src/renderer/scripting/library-require.ts`, `/src/renderer/scripting/ScriptContext.ts` |
| Script execution orchestration and unhandled-rejection window | `/src/renderer/scripting/ScriptRunner.ts` |
| TypeScript transpilation | `/src/renderer/scripting/transpile.ts` |
| Async worker (renderer) | `/src/renderer/scripting/worker/WorkerRunner.ts` |
| Script facade of the grid editor (`page.editor`): rows as a copy, cell, row and column edits, search, CSV options | `/src/renderer/scripting/api-wrapper/GridEditorFacade.ts` |
| Script facade of the text editor: cursor, selection, find, encryption, save, rename and the script panel | `/src/renderer/scripting/api-wrapper/TextEditorFacade.ts` |
| Read-mostly facades of rendered views: HTML, SVG, Markdown and Mermaid (source or rendered output, curated elements) | `/src/renderer/scripting/api-wrapper/HtmlEditorFacade.ts`, `/src/renderer/scripting/api-wrapper/SvgEditorFacade.ts`, `/src/renderer/scripting/api-wrapper/MarkdownEditorFacade.ts`, `/src/renderer/scripting/api-wrapper/MermaidEditorFacade.ts` |
| Link editor facade (read-only link snapshots, categories, tags; delete without a dialog) | `/src/renderer/scripting/api-wrapper/LinkEditorFacade.ts` |
| About and MCP Inspector editor facades | `/src/renderer/scripting/api-wrapper/AboutEditorFacade.ts`, `/src/renderer/scripting/api-wrapper/McpInspectorFacade.ts` |
| Script `ui` facade over a Log View page: logging, dialogs, rich output, console forwarding | `/src/renderer/scripting/api-wrapper/UiFacade.ts` |
| `StyledTextBuilder`: fluent builder of styled text (`styledText`) | `/src/renderer/scripting/api-wrapper/StyledTextBuilder.ts` |
| Script errors and results as text: script-only stack frames, `toScriptError`, `convertToText` | `/src/renderer/scripting/script-utils.ts` |
