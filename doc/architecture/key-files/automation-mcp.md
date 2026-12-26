# Key files: automation and MCP

Browser-like automation, CDP, the MCP server and shared `call` rules. Design: [MCP server](../mcp-server.md). [All areas](../key-files.md).

| Purpose | Files |
|---|---|
| CDP service for browser, board-frame and app-window targets; a command lost to a frame reload retries once (not delivered `Input.*`) | `/src/main/cdp/cdp-service.ts` |
| Attached frame sessions of one debugger attach: the only `Target.attachToTarget` caller and frame-ownership walk, session end, commands that reject when their session ends | `/src/main/cdp/cdp-child-sessions.ts` |
| CDP document-start init-script registration and per-target cleanup | `/src/main/cdp/cdp-init-scripts.ts` |
| CDP debugger attach/detach lifecycle (attach hooks, `cdpAttach` / `cdpDetach`) | `/src/main/cdp/cdp-lifecycle.ts` |
| CDP network collection, drag interception, and AiVision binding | `/src/main/cdp/cdp-network-collector.ts`, `/src/main/cdp/cdp-drag-intercept.ts`, `/src/main/cdp/cdp-ai-vision-binding.ts` |
| CDP page events and dialogs | `/src/main/cdp/cdp-page-events.ts` |
| Page dialogs that end a waiting agent call: the tabs one run drove and their waiting dialog; the quoted form of a dialog's text | `/src/renderer/automation/page-dialog-scope.ts`, `/src/shared/page-dialog-text.ts` |
| CDP page test features (init scripts, routes, storage state, downloads) and once-per-attach restore | `/src/main/cdp/cdp-page-test-features.ts` |
| CDP page-scoped Fetch request routing, declarative matches, and outcome logging | `/src/main/cdp/cdp-request-routes.ts` |
| CDP storage-state cookie capture and application | `/src/main/cdp/cdp-storage-state.ts` |
| CDP response waits (`waitForResponse`), including cancellation when a board frame is replaced | `/src/main/cdp/cdp-waits.ts` |
| CDP navigation waits: arm, attach, registry, the recovery wait of a crashed page | `/src/main/cdp/cdp-navigation-wait.ts` |
| Which document a navigation wait returns and when it is ready (own navigation, status, errors) | `/src/main/cdp/cdp-navigation-tracker.ts` |
| What a `networkidle` wait still waits for | `/src/main/cdp/cdp-in-flight-requests.ts` |
| Plumbing of an automation wait: one result, one clock, its cleanups (`createWait`, `armWithin`) | `/src/main/cdp/cdp-pending-wait.ts` |
| Per-WebContents CDP debugger lifecycle, domain state, and event dispatch | `/src/main/cdp/CdpTarget.ts` |
| URL-pattern rules for waits and routes (`compileWirePattern`): a string is exact, glob or `/path` | `/src/main/cdp/url-pattern.ts` |
| MCP HTTP listener policy and lifecycle | `/src/main/mcp/mcp-http-server.ts` |
| MCP server definition — instructions, guides, tools | `/src/main/mcp/` |
| MCP agent-tip session registry and request-scoped browser observations | `/src/main/mcp/agent-tips.ts`, `/src/renderer/scripting/ai-vision/agent-tip-collector.ts` |
| Main-process AiVision roots and service descriptors, including read-only path-watch diagnostics, per-process runtime metrics, and the settings-gated main script node | `/src/main/mcp/ai-vision/` |
| Main-process board guide mounts (trusted-board discovery and isolated guide roots for MCP) | `/src/main/mcp/ai-vision/board-guide-mounts.ts` |
| Guide AiVision node (guide tree, page reads, layout extraction, and text search) | `/src/main/mcp/ai-vision/guides.ts` |
| Electron process metrics snapshot (memory, CPU, uptime, and owning window/webview/frame URLs) | `/src/main/mcp/ai-vision/main-process-metrics.ts` |
| Main-script access to the Git board catalog, publish and release services | `/src/main/mcp/ai-vision/main-script.ts`, `/src/main/mcp/ai-vision/main-services.ts` |
| Shared MCP transport-session lifecycle and request helpers | `/src/main/mcp/mcp-session-host.ts` |
| Private MCP session endpoint manager (lazy loopback listener, per-service bearer grants, bounded transport lifecycle, revocation, and private client count) | `/src/main/mcp/private-session-endpoints.ts` |
| MCP server factory (manifest assembly and guide-resource registration) | `/src/main/mcp/server-factory.ts` |
| MCP tool definitions (the `call` tool — the whole manifest — as data) | `/src/main/mcp/tools/` |
| Building the `call` `_meta` and merging native with renderer attention (`mergeAttention`, `fillWindowIndex`, `buildCallMeta`) | `/src/main/mcp/tools/call-result-meta.ts` |
| MCP `call` routing and result formatting: renderer forwarding, hint dedupe, timeouts, pending results, image blocks, `_meta` | `/src/main/mcp/tools/call-tools.ts` |
| Per-profile instance endpoint (Windows named pipe or Linux Unix-domain socket): launcher `ARGS` line with its `OK` answer, older line commands | `/src/main/app/pipe-server.ts` |
| Singleton Log View lookup shared by `pages.logView` and the script `ui` global | `/src/renderer/api/mcp/log-view-access.ts` |
| Renderer MCP `call` RPC handler and request history/log (redacts through the shared sensitive-member classifier) | `/src/renderer/api/mcp/mcp-call-rpc.ts`, `/src/renderer/api/mcp/request-log.ts` |
| Log View dialog specs and validation shared by pages.logView.push and script UI | `/src/renderer/api/mcp/ui-push-validation.ts` |
| Renderer RPC server and bootstrap | `/src/renderer/api/renderer-rpc.ts`, `/src/renderer/api/renderer-rpc-bootstrap.ts` |
| The action steps shared by click, check, hover and element screenshots (`actOn`: wait, move, check, act) | `/src/renderer/automation/action-pipeline.ts` |
| App-window automation target (`IAutomationTarget`, `APP_WINDOW_CDP_KEY` routes to the calling window) | `/src/renderer/automation/AppTargetModel.ts` |
| Shared browser-like script automation surface (readiness, activity lease, tip recording, `access` / `captureAccess` hooks, operation dispatch) | `/src/renderer/automation/AutomationSurface.ts`, `/src/renderer/automation/automation-methods.ts`, `/src/renderer/api/types/automation.d.ts` |
| CDP session wrapper | `/src/renderer/automation/CdpSession.ts` |
| Locator and coordinate drag, HTML5 drag-and-drop, app-window native drag guard | `/src/renderer/automation/drag.ts` |
| Best-effort browser CSS hover pseudo-state forcing | `/src/renderer/automation/hover-pseudo-state.ts` |
| Held browser input state (keys per registration; buttons, last point, forced `:hover`, pointer resting in the page per route) and its one release | `/src/renderer/automation/input-route-state.ts` |
| Trusted key dispatch (CDP or Electron route) and the release entry point for held input | `/src/renderer/automation/input.ts` |
| JSON-safe automation values | `/src/renderer/automation/json-value.ts` |
| Key table, modifier bits and the one parser of key texts (`parseKeyChord`) | `/src/renderer/automation/key-chord.ts` |
| Locator read members and capped bulk capture | `/src/renderer/automation/locator-reads.ts` |
| Browser-like automation operations: locators, mouse, keyboard, focus, forms, queries, events, navigation, screenshot, network | `/src/renderer/automation/locator.ts`, `/src/renderer/automation/mouse.ts`, `/src/renderer/automation/pointer-actions.ts`, `/src/renderer/automation/focus.ts`, `/src/renderer/automation/keyboard.ts`, `/src/renderer/automation/forms.ts`, `/src/renderer/automation/queries.ts`, `/src/renderer/automation/page-events.ts`, `/src/renderer/automation/navigation.ts`, `/src/renderer/automation/synthetic.ts`, `/src/renderer/automation/page-state.ts` |
| The hint that a form control holds a secret (`looksLikeSecretField`): no option list, masked values | `/src/renderer/automation/secret-field.ts` |
| Click event and target-change verification | `/src/renderer/automation/lost-click.ts` |
| Automation on a hidden page: the render lease of an operation, the wait for frames, the user's focus, the limit of a command that only a drawn page answers | `/src/renderer/automation/render-lease.ts`, `/src/renderer/automation/user-focus.ts` |
| A browser guest of a minimized window is not throttled during an automation operation | `/src/main/cdp/cdp-guest-rendering.ts` |
| Shared in-page snippet library (element description, node identity, hit test, why a point is not reached) and the CDP input session | `/src/renderer/automation/page-scripts.ts`, `/src/renderer/automation/input-session.ts` |
| Browser ref resolution and per-host frame session numbers: a snapshot ref is a `backendDOMNodeId` | `/src/renderer/automation/ref.ts` |
| Selector execution and the one page-side selector grammar (`resolveCandidates`) with its target-selection rule | `/src/renderer/automation/selector-execution.ts` |
| Accessibility snapshot | `/src/renderer/automation/snapshot.ts` |
| Which document a frame element holds, its session and whether the host may read it | `/src/renderer/automation/frame-documents.ts` |
| The document a selector runs in after `frame=` or a `ref=` of an element in a frame; the "page has frames" hint | `/src/renderer/automation/frame-scope.ts` |
| The frames around an element, mapping its point to the session and the page, the hit test at every level | `/src/renderer/automation/frame-geometry.ts` |
| In-page predicate polling and navigation/context-loss mapping | `/src/renderer/automation/wait-for-function.ts`, `/src/renderer/automation/context-loss.ts` |
| `call` member policy (`classifyCall`, `CALL_MEMBER_POLICY`): wait deadlines, sensitive members (`sensitiveKindOfPath`, `SENSITIVE_KIND_RULES`) | `/src/shared/ai-vision-call-policy.ts` |
| Main-owned `call` roots (`windows`, `main`, `guides`): reach, routing and per-view wording for `routeCallPath` and root descriptors | `/src/shared/ai-vision-main-roots.ts` |
| Writing a name into a `call` path: dot for an identifier, else brackets (`isPathIdentifier`, `childSegment`) | `/src/shared/ai-vision-path.ts` |
| `pending` script-result shape and its producers and guard (`pendingScriptResult`, `pendingScriptMarker`, `isPendingScriptResult`) | `/src/shared/ai-vision-script-result.ts` |
| Remote AiVision timeout precedence (per-call, remote-declared, session `boards.callTimeoutMs`, and built-in fallback) | `/src/shared/ai-vision-timeout.ts` |
| Shared page-side visibility and native input-value primitives | `/src/shared/automation-page-primitives.ts` |
| Automation timeout limits (default bridge window, short-wait 28 s and long-wait 595 s ceilings tied to the `call` limit, per-kind default/min/max, poll intervals) | `/src/shared/automation-timeouts.ts` |
| Locator grammar validation tokens shared by the host object-locator compiler and the page parser, and the hint for a selector that is really a snapshot ref | `/src/shared/locator-grammar.ts` |
| Open shadow roots for selectors: the roots below a scope, their one order, CSS combinators over a boundary, the shown text of a host (page code) | `/src/renderer/automation/composed-tree.ts` |
| Shared local MCP endpoint URL format (IPv4 loopback and `/mcp` path) | `/src/shared/mcp-endpoint.ts` |
| Structured `call` result `_meta`: key names, wire types and the validated reader `readCallMeta` | `/src/shared/mcp-result-type.ts` |
| Automation target interfaces: `IAutomationTarget`, its capabilities, synthetic input and tab info | `/src/renderer/automation/types.ts` |
