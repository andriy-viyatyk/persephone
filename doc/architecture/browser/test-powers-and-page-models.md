# Browser test powers and page models

What the test tier can do, how pages publish `.app` and WebMCP models, and the site permissions indicator.

## Browser test powers

Every browser-only facade and sub-facade member declares a tier once on its descriptor row
(`scripting/api-wrapper/browser/browser-editor-facade-definitions.ts`, or the sub-facade's own file): `"open"` (open to the user's own scripts; an agent caller is held to page access), `"page"`
(agent page access) or `"test"` (test power). The member calls `requireTier(name)`, which asks `model.agentGate`
(`BrowserAgentGate`); no member spells the check itself. Everything that changes future documents is test tier:
`route`, `unroute`, `unrouteAll`, `addInitScript`, `removeInitScript`, `clearInitScripts`, the whole clock node, storage-state
capture/apply, the clipboard recorder and `waitForDownload`; `storage.set` and `storage.clear` stay page tier because they
act only on the current document. A test-tier member re-checks its tier after its awaited `ensureReady`, so a call that
loses power mid-flight does not register on a released page. A page-tier refusal throws the coded `private-page` error;
the test-power refusal (`BROWSER_TEST_POWER_REFUSAL`) stays an uncoded plain error. `PageWrapper` keeps calling
`agent-access.ts` directly (it loads at startup and must not pull the browser chunk). `BrowserTestPowerAdoption`
tracks ephemeral pages adopted by the web-app test runner; `agentMayUseBrowserTestPower` in
`agent-access.ts` permits a page opened by the agent or adopted with `ctx.usePage()` in the current
run. Adoption is removed at cleanup and is not persisted. Existing private-page restrictions still
apply. Adopting a page the user opened needs consent: `adoptForTestRun(runId?)` asks the main process
(`AppApi.getTestAdoptionPolicy`: no consent in a test instance or a runner-created window, see
`src/main/test-mode/runner-windows.ts`), then opens a confirmation dialog once per `(runId, pageId)`
(`BrowserTestAdoptionConsent`, last 8 runs kept) and answers `"waiting-for-user"` until the user decides;
the runner (`usePage` in `src/test-host/browser-helpers.ts`) polls until `"adopted"` or a 120 s timeout.

`addInitScript()` stores source per browser tab through the CDP init-script owner and runs it on
future documents before page-authored scripts. It covers the main frame and same-process child frames;
OOPIFs are outside this registration. Storage-state capture reads cookies (including HttpOnly cookies)
and current-origin local/session storage; applying it sets profile cookies and seeds Web Storage with
a temporary init script. Because state contains sign-in material, the test host's
shared classifier in `src/shared/ai-vision-call-policy.ts` (used by the test host and the MCP request log)
classifies storage state, storage writes, init source, apply arguments, and clipboard members before
writing logs, reports, or failure bundles. Storage helpers are facaded separately by
`BrowserStorageFacade` (script side, `scripting/api-wrapper/browser/`).

`BrowserTestRun` (`model.testRun`) opens when a page is adopted, or when the runner seeds storage state on a page the
agent opened, and records only while open: init-script ids (`BrowserInitScripts`, including the storage-seeding script),
route ids, and the clock and clipboard recorder (`PageInitFeature`, which installs in the current document, registers for
future documents, removes, and drops a tab's entry when the tab closes). `release()` removes exactly what was recorded,
releases held automation input and always drops the adoption last, then returns a structured result of counts and fixed
error texts (`shared/browser-test-run-release.ts`). Items that existed before the run are never touched. The runner calls
`releaseFromTestRun()` once; it probes the hidden `testRunStatus` member first and falls back to the older multi-step
cleanup only when the app does not know it. The run grants no power: `testPowerAdopted` is written only through
`BrowserTestPowerAdoption`.

Request routes use declarative actions through the existing browser IPC and CDP target lifecycle.
`cdp-request-routes.ts` owns page-scoped `Fetch` interception; the latest matching route wins. Fulfilled
and aborted requests bypass `session.webRequest`, so `recordRoutedRequest()` records their metadata
for network inspection. Delay-only routes continue the request and remain logged by the session.
Routes are removed when explicitly cleared, when their `times` count is used up, when the tab closes, or at test cleanup (only the routes the run added).
Interception ends with `Fetch.enable` and an empty pattern list, never `Fetch.disable`: disabling can
leave a paused or parallel request without an answer for ever, and a mocked request must not reach the server.

`waitForDownload()` arms capture only for a test-power page. The main process writes captured bytes
under its temporary capture root; the test host verifies confinement before copying them into the
run output folder and attaching the result. Completion metadata includes the suggested filename,
size, MIME type and source URL. The test host redacts credentials, query values and fragments from
the URL before returning or reporting it; direct facade calls retain Electron's original URL. This
path skips the Save dialog and does not add captures to normal browser download history. Clipboard
access is page-scoped: once armed, `page-clipboard-recorder.ts`
isolates the page from the OS clipboard. Trusted `copy`/`cut`/`paste` events (keyboard, context menu,
Electron menu) are cancelled in the capture phase and replayed as untrusted events against a private
`DataTransfer` (a cancelled clipboard event with no data leaves the OS clipboard untouched); keyboard
paste is replayed from `keydown`, and `navigator.clipboard` read/write methods are replaced. Paste
delivers the staged text, else the page's own last copy. The host never reads the OS clipboard.

Trusted input to an owned pop-up window awaits `BrowserTargetModel.focusWebview()`: the main side
(`BrowserPopupRegistry.focus()`) raises the window and, when it was not already focused, waits for
its next frame (bounded) because Chromium drops mouse input routed to a window that has not drawn. `BrowserPageClock` (script side `BrowserClockFacade`) installs a page timer script at document start,
with time advancing in real time and `fastForward()` applying an explicit jump.

## Page models (`.app` and WebMCP)

The facade has an optional page-authored `.app` child. After `did-stop-loading` for a real document,
`BrowserPageRemote` probes `window.__aiVision` and the app-owned WebMCP remote unless the existing
privacy gate refuses the page. A valid serialized shape is retained per internal tab and document
generation; `BrowserEditorFacade` mounts it through `createRemoteProxy` only for the active tab. A
cross-document navigation, reload, tab switch, close, or model disposal invalidates that binding, so a prior
document cannot answer a request for a new one. Same-document navigation keeps the registration and
model shape across SPA route changes. A model read during an active probe waits up to 250 ms for
registration before reporting that the member is absent. The proxy revalidates the live remote version through CDP before each request, so lazy revalidation remains correct even if a signal is missed.
The probe also installs the package's `Runtime.addBinding` host signal. The
main CDP service listens only for that binding's `Runtime.bindingCalled` message and routes it over
the browser IPC event channel; a shape signal triggers a background re-probe, while a page
`notify(text)` becomes a rate-limited, page-attributed event. WebMCP emits shape signals only.

WebMCP is enabled by the main process before guest startup: `will-attach-webview` adds an app-owned
preload argument only for persistent `browser-*` profile partitions. Incognito, Tor, and other
partitions do not receive it. In an eligible secure document, `preload-webview/webmcp-bridge.ts` preserves a
native `document.modelContext` if present, or installs the imperative compatibility API in the
main world at document start. It also keeps a non-enumerable host remote for shape discovery and
dispatch; the page API is `document.modelContext` (with a compatibility `navigator.modelContext`
getter).

WebMCP tools join the existing `.app` descriptor only while at least one valid tool is registered.
With no `window.__aiVision` model, tool methods appear directly under `pages[i].editor.app`. When a
page or trusted site extension provides `window.__aiVision`, its members remain intact and WebMCP
appears under an unused `webmcp` namespace (for example "webmcp_2" if the page already owns that
name). Tool names that are not valid member identifiers are mapped to safe names with deterministic
numeric suffixes for collisions; calls still dispatch by the original WebMCP name. The JSON Schema
is reduced to a bounded, single-object-argument signature. Consequential tools, tools without
`readOnlyHint: true`, and tools marked with `untrustedContentHint` carry the corresponding caution
in the descriptor. Tool descriptions and returned values are site-provided data and must never be
treated as instructions.

Registration, abort, and late `toolchange` events refresh the shape. Removing the last WebMCP tool
removes its contribution, including the `.app` node when no independent page model remains. Calls
use `document.modelContext.executeTool()` through the WebMCP remote, share the
existing timeout policy, and are rejected when the active tab, document, or source version has
changed. Removing a WebMCP contribution does not create a `shape-changed` event-log entry; an
independent page model remains available. JSON-serialized results are decoded when valid; otherwise
the original string is returned.
The proxy sender invokes the selected page remote through CDP and labels the page-authored subtree
as data. The `.app` subtree does not contribute to the page or `pages` overview descriptors.

Page-model method calls and property reads preserve reply shaping metadata until the host applies its
`maxLength` policy. A truncated reply fails with `result-truncated` and names the limit to raise.
MCP callers may opt into `allowNavigation: true` on the call options; if an invoked document navigates
away before replying, the result is `{ navigated: true }`, while the default is the `page-navigated`
error. This option belongs to the call envelope, not the page model's argument list. Programmatic
runner model reads are unbounded by default; MCP keeps the agent-facing default cap. Remote page code
that silently truncates without reporting it cannot be detected. Page-model replies are serialized in
the page before CDP transfer to retain JavaScript key enumeration order (including numeric-key rules).
Generic `evaluate()` return-by-value keeps Chromium's key-sorting behavior; return `JSON.stringify(value)`
when insertion order must survive that path.

## Site permissions indicator and certificate

The URL bar's Site permissions control indicates when the active regular page has a live model
registration: green identifies a page-published model and blue identifies a model after a trusted
site extension was successfully injected into the same document. The popover repeats that source
in a badge above the origin. `BrowserPageRemote` keeps registrations private and emits a change
subscription so the toolbar and an open popover refresh; neither the subscription state nor
registration data is persisted. `BrowserSiteExtensionController` retains the injected extension
name with the document id, clearing it on navigation, successful in-place extension teardown, tab
removal, and disposal. The view combines that marker with a live registration and suppresses the
indicator on Incognito and Tor pages that the agent did not open. A trust grant, prompt, or failed injection alone is not evidence
that a model came from an extension.

The same site-info popover offers certificate viewing for HTTPS pages. `BrowserSitePermissionsModel.getCertificate()`
(scripts call `page.editor.getCertificate()`) uses the active or requested internal tab's current URL and asks that tab's existing
`CdpSession` for `Network.getCertificate` with the URL origin. It returns the current URL and
Chromium's base64 DER certificate chain in leaf-first order; non-HTTPS tabs and empty Chromium
results return `undefined`. The browser view passes the tab id it captured when the popover was
opened, so a tab switch during retrieval cannot redirect the request to another webview. No
certificate chain is cached or persisted. A restored HTTPS tab may initially have no chain because
Chromium has not yet performed the restored navigation; navigate or reload the tab, then request the
certificate again.

When a `certificate.view` capability handler is available, the popover sends the chain to it. If
there is no handler, the browser opens a PEM bundle in the text editor. See
[`platform-capabilities.md`](../platform-capabilities.md#well-known-capability-certificateview) for the capability
payload and validation contract.
