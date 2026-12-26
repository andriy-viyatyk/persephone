# Browser automation

The scripting facade, automation of pages, frames and popups, and waits. Test-only powers: [test powers and page models](test-powers-and-page-models.md).

## Scripting Facade

Scripts access browser pages via `page.editor`, which returns a `BrowserEditorFacade`. Like all editor facades, this wraps the underlying `EditorModel` subclass (`BrowserEditor`) directly; the editor then composes focused sub-models — there is no separate view-model layer.

```javascript
const browser = page.editor;
browser.navigate("https://example.com");
await browser.waitForNavigation();
const snapshot = await browser.snapshot();  // accessibility tree (YAML)
await browser.click("#submit-btn");
await browser.type("#input", "text");
const tabs = browser.tabs;                  // list of internal tabs
```

**Interface:** [`IBrowserEditor`](../../../src/renderer/api/types/browser-editor.d.ts) — navigation, query (getText, getValue, exists), interaction (click, type, select, check), wait methods, tab management, CDP access, accessibility snapshot
**Implementation:** [`BrowserEditorFacade`](../../../src/renderer/scripting/api-wrapper/BrowserEditorFacade.ts)

## Browser Automation (MCP)

Browser automation lives in `src/renderer/automation/`. Operations are separated by job: `locator.ts`
owns action resolution and delegates selector execution to `selector-execution.ts`, the single host
entry for page code that needs candidates. `page-scripts.ts` owns `resolveCandidates` and the one
selector grammar; every shared selector consumer routes through that entry. `locator-reads.ts` owns
strict locator reads and bulk capture, while `wait-for-function.ts` owns page predicate waits.
`json-value.ts` validates JSON-safe page arguments and results, and `context-loss.ts` centralizes
classification of errors caused by a changing page. `action-pipeline.ts` owns the shared action steps;
`mouse.ts` composes locator clicks, hover, check and uncheck, and `drag.ts` composes drags; `pointer-actions.ts` owns the low-level `mouseDown`, `mouseMove`, `mouseUp`, and `wheel`
operations plus shared pointer state and dispatch helpers. `keyboard.ts` and `forms.ts` perform keyboard and form input
(`input.ts` dispatches the key events, `key-chord.ts` parses key texts);
`focus.ts` focuses an actionable element in its own document without pointer input;
`queries.ts` handles evaluation, queries, and waits; `page-events.ts` reads readiness, dialogs,
console, and page errors; `navigation.ts` owns navigation and response waits; `page-state.ts` owns
screenshots, viewport, and network state; and `synthetic.ts` contains the explicit legacy synthetic
input path. `page-scripts.ts` holds shared in-page snippets for visibility checks, frame offsets,
and selector resolution, plus one library of page helpers (`DESCRIBE_ELEMENT_SOURCE`, `NODE_IDENTITY_SOURCE`,
`HIT_TEST_SOURCE`) that actionability, the hit-target recheck and the lost-click recorder all interpolate instead of
carrying their own copies. `src/shared/locator-grammar.ts` declares the grammar validation tokens (engine names,
role name and attributes, regex-flag and `nth=` integer patterns) once; the object-locator compiler uses them
directly and `page-scripts.ts` interpolates them as source text into the page parser. The selector host entry
supplies Chromium accessibility facts for `role=` selectors while leaving parsing and matching in `resolveCandidates`. `input-session.ts` owns the
common CDP input session and coordinate mapping.
Board-only dialog actions are kept with the board editor in `editors/board/board-dialogs.ts`.

Browser pages (`BrowserTargetModel`), trusted board frames (`BoardTargetModel`), and the app window
(`AppTargetModel`) implement narrow target seams from `types.ts`: `IAutomationTarget` supplies CDP
access and readiness, while synthetic input, navigation, and tab capabilities are separate
interfaces. Operations accept only the capabilities they need. `IAutomationTarget.automationCapabilities`
(`forcedHover`, `verifiesClicks`, `guardsNativeDrag`) declares what the host can do, so `action-pipeline.ts`,
`mouse.ts` and `drag.ts` ask the target instead of comparing `target.id`; browser pages and boards set the first two,
the app window sets only `guardsNativeDrag`. `AutomationSurface` in
`automation/` composes those operations for `BrowserEditorFacade`, `BoardEditorFacade`,
and `window.screen`; it owns shared readiness, activity-lease, and tip-recording behavior.
`BROWSER_AUTOMATION_MEMBERS` describes the shared operation set. Browser pages add navigation, tab,
query, viewport, and dialog members; boards add board state and frame selection; the app target has
no browser navigation or tab API.

```text
call -> AutomationSurface -> operation module -> CDP session for resolved element -> result
```

The path-based `call` route and scripting facades use the same operation layer. `call-tools.ts`
turns screenshot payloads into native MCP image blocks with metadata. Before an action, a target's
`ensureReady` makes its content available (a browser tab's webview is loaded, a board's secondary view
panel is opened); it does not activate the page. `window.screen` targets the calling app window.

### Pages that are not visible

Chromium draws no frame for a webview or iframe inside `display: none`: input waits seconds for each step, and a
wheel, a screenshot or a `role=` query is never answered. So an operation draws its page **behind** the visible one.
The active page, what it shows and the user's focus stay as they are, and an operation on a visible page is not touched.

| Rule | Owner |
|---|---|
| Which hidden slots are drawn behind (leases, counted per page and inner-tab id) and how such a slot is placed: its own place, `z-index: -1`, no pointer events, `aria-hidden`, `data-offstage` | `components/page-manager/offstage-leases.ts`; `AppPageManagerView` and `PageManagerView` apply it (a right-pinned page takes the popover's place) |
| What a target needs to be drawn | `IAutomationTarget.acquireRender` (`BrowserTargetModel`: app page and inner tab; `BoardTargetModel`: app page; a pop-up window and the app window need none) |
| Lease, readiness, focus guard and the wait for the first frames, for every operation of `AutomationSurface.run` except a timed wait, a response wait and the reads of recorded events (requests, console, errors, dialogs, `handleDialog`). Navigations, `waitForNavigation` and `waitForURL` do not wait for frames: a pending load would hold the frame check | `automation/render-lease.ts` |
| The user's focus: keys take the focus from another guest first, and the focus goes back after the operation | `automation/user-focus.ts` |
| A wheel, screenshot or `role=` query that gets no answer (a minimized or covered window, or a busy page) fails with `page-not-rendered` at the operation timeout, but not before 2 s | `answerFromDrawnPage` in `automation/render-lease.ts` |
| A guest of a minimized window is not throttled while an operation runs | `main/cdp/cdp-guest-rendering.ts` |

Code that reacts to a frame, such as `dismissOverlays`, the popover's close, the URL bar's first focus and a board
frame's focus on load, ignores an element that is drawn behind (`isDrawnBehind`, `core/utils/offstage.ts`; the mark
itself is in `shared/offstage-slot.ts`): automation's input is not the user's. A board screenshot is cut out of the window, so
a board that is not visible is refused with `page-not-visible`, also while another operation draws it behind; main
refuses a capture without the board's own rectangle.

### Frame sessions

One `ChildSessions` (`src/main/cdp/cdp-child-sessions.ts`) per `CdpTarget` owns the flattened frame
sessions of a debugger attach. It is the only code that calls `Target.attachToTarget`, and nothing
detaches a session: Chromium ends it with its frame. Snapshots, waits and board calls therefore share
one session per frame.

- `session(targetId)` attaches once; concurrent calls share the promise, and a failed attach is not remembered.
- `Target.detachedFromTarget`, or the end of the debugger attach, ends a session once. `CdpTarget` drops
  its enabled domains and `onEnded` listeners are told.
- `CdpTarget.send()` rejects a pending command when its session ends. Chromium never answers such a
  command, so child-session commands must go through it, not through `debugger.sendCommand`.
- `ownedFrames(rootSessionId?)` is the one ownership walk. It never goes up through a webview, so the
  app window does not own a tab's frames, private and Tor tabs included.

A board call resolves which frame target a registration drives (`cdp-service.ts`, by the `?v=` nonce)
and asks `ChildSessions` for its session. When the command finds that session gone, or the frame's
document replaced, it waits up to 5 seconds for the current frame and runs once more; an `Input.*`
command that may have been delivered is not repeated. Any other error goes to the caller at once.

### Target resolution and privacy

`pages[pageId].editor` addresses a specific browser or board page. `pages.openUrlInBrowserTab(url,
{ profileName })` chooses or opens a page in a profile; an empty profile selects the default.
`window.screen` addresses the calling app window and `windows[i].window.screen` another app window.

Browser targets are checked for `isIncognito`, `isTor`, and ephemeral `openedByAgent` provenance.
User-owned private pages are inaccessible; an agent-opened private page is accessible to that agent
until restored. An Incognito page is reused only for links of the same owner (`BrowserEditor.matches`), and a script's link
event that names a page (`browserPageId`) needs access to it. The rule lives in `editors/browser/agent-access.ts` (its pure predicates in
`shared/browser-agent-access.ts`, which the test runner also uses on `pages.all` flags; a thrown page-tier refusal carries the
code `private-page`; the test-power refusal stays uncoded) and also guards AiVision page
summaries. The app window is refused to an agent while a visible page is in Incognito or Tor mode
(also one the agent opened) or was opened out of a user's private page, or while a dialog, menu or
notification of a private page is on screen, because its snapshot would include them. Inactive pages are hidden and absent from the AX tree. Agent-origin scripts (`script.execute`, a board's `persephone.call`, an agent-run `runScript()`) meet the same boundary: `ScriptContext` records the origin in `IAiCallContext`, `isAgentCaller` (`scripting/script-origin.ts`) names an agent caller, `BrowserAgentGate.require` enforces tier `open` as `page` for one, and `AutomationSurface.access` gates the shared automation members. `app.window.screen` for an agent caller is a guarded `WindowScreen` (`api/window/window-screen.ts`, rule `windowScreenRefusal`). A script still has full Node.js and the user's privileges; the gate covers the script API surface only.

### Shared input and actionability

The shared resolver in `locator.ts` accepts a CSS selector or snapshot ref. Action operations use
strict actionable resolution: they require one visible match unless a zero-based `{ nth }` selects
among visible matches. Selection is one rule: `selectTargets` (`page-scripts.ts`, in the resolver source)
with purposes `action` (visible matches, strict unless `{ nth }`), `read` (all matches, hidden included; `{ nth }`
indexes all of them) and `first` (the legacy first match). `runOnLocator` / `runOnReadMatches` /
`locateElementObject` (`locator.ts`) are the host entries and own the ref-or-selector branch; ref + `nth` is
`refSelectsElement`. Before trusted actions it checks attachment, visibility, stability over two
animation frames (three box measurements, with a bounded timer fallback), enabled state, and hit-testing
at the dispatch point. Transient failures retry on timers to the operation timeout (5 seconds by
default), and the timeout error names the last reason. A node that was removed or a document that was
replaced under a selector query counts as "not yet" (`isTransientLocatorError`, `context-loss.ts`; the
`waitFor` loop uses the same rule); a closed page fails at once. `{ force: true }` skips all checks. `requestAnimationFrame` also settles the pointer move
before a press; selector and text waits do not poll with it (`waitForFunction` does by default).

Key texts have one parser (`parseKeyChord`) for the trusted and the synthetic path: modifier and key
names in any case, with aliases; a name it does not know is an error. `keyDown()` and `keyUp()` take one
key. `InputRouteState` keeps held keys per registration, over all its frames, and `dispatchMouseEvent`
adds the held modifiers to every mouse event. The click that only focuses a target before `type()` or a
key action is sent without them.

The way of a trusted key is decided in two places. `input.ts` asks for Electron `sendInputEvent` for a chord with
Control, Alt or Meta, for those keys themselves, and for F5 and F12,
and main (`keyBelongsToFrame`, `cdp/cdp-key-input.ts`) refuses it, so that the key goes through CDP, when
it is for another process's frame: the target element is in a frame session, or the focus is in such a frame.
A chord that main takes itself (`app-shortcuts.ts`, the Voice Typing shortcut) stays on the Electron route.

Trusted CDP mouse and keyboard input is the default. `{ synthetic: true }` explicitly chooses the
legacy DOM/value compatibility path; trusted dispatch failures do not fall back silently. Each
element ref resolves its CDP input session: browser main frames use the webview session, OOPIF refs
use their flattened frame session, board refs use their registered board-frame session, and app
refs use the app-window or resolved frame session. Same-process ancestor frame offsets are applied
by the target. The app target's webview boundary remains separate: its snapshot includes the active
page subtree allowed by the target but excludes browser webviews and their frames.

`actOn` (`action-pipeline.ts`) runs click, check, uncheck, hover, focus, typing, keys with a target and element screenshots: wait until
the target can be used, run the action's step, and never retry an error of that step, because input may
already have reached the page. Before a click or check presses, it moves the pointer, settles for one
animation frame, re-hit-tests and re-resolves a replaced target or one that moved away from the
dispatch point (up to three rounds). This lets hover handlers finish replacing or moving the target
before press. Hover has no recheck.

`check()` and `uncheck()` wait with the action timeout and then confirm the checked state. A control
that is hidden or covered but has a label is pressed through the label, avoiding links and buttons inside
it; "disabled" is always asked of the control. An element screenshot also waits, accepts a disabled or
covered element, and captures a box that is still moving after `SCREENSHOT_STABLE_WAIT_MS`.

A drag resolves the source and the destination, then checks that the source did not move
(scrolling to the destination can move it). When the two cannot be visible together, it presses on the
source and resolves the destination with the button held. A started HTML5 drag that is not dropped is
cancelled. Browser and board left clicks also check that
the trusted release dispatched a `click`; if press and release hit different elements, or the
expected click does not arrive, the error identifies the change. A click for which the page got no event at all is
also `click-not-dispatched`, unless the silence proves nothing: the target or the element under the point is in a child
frame or is disabled, or the page has a capture listener on `window` that could stop the event before the recorder
(`silenceMeansNoClick` in `lost-click.ts`). A release that closes its own popup
counts as delivered when the guest context disappears at the release boundary. `checkClick: false`
opts out for pages that intentionally act on press. This post-release check is not used for `clickAt()` or
`window.screen`.

`hover()` moves the trusted pointer and best-effort forces CSS `:hover` on the target and
composed ancestors in browser pages and boards. The forced state is cleared on the next pointer action because DOM node IDs can become invalid
after a document query. Hover also records that the emulated pointer rests in the page
(`InputRouteState.markPointerInPage`); the one release then moves it out with a `mouseMoved` to `(-1, -1)` after
`CSS.disable`, so Chromium drops the real `:hover` and the page sees `mouseleave`. `click()` uses
`hoverFirst: true` by default: after an initial not-visible result it reveals the target once and retries; `hoverFirst: false`
opts out. `mouseDown`, `mouseMove`, `mouseUp`, and `wheel` expose trusted low-level pointer actions
to browser pages, board pages, and `window.screen`; held buttons are released when the automation
session or test page is cleaned up.

`type()` focuses by trusted click, waits while the field is read-only (`waitUntilEditable`; the click can unlock
it; an element that can never take text fails at once), replaces existing content, and inserts through CDP for text-like
inputs and contenteditable. For text inputs, selection runs on the resolved element in its own
frame; `clear()` uses the same selection path. Mapped `slowly` characters produce key events; native date/time/color/
range controls use validated value assignment and untrusted `input`/`change`; file inputs use
`setInputFiles`. `select()` changes native `<select>` values programmatically and dispatches
untrusted `input`/`change`; custom dropdowns use trusted click and keys. It waits for a visible,
stable and enabled element, without the pointer hit test. Ctrl+C/V use the OS clipboard without save/restore.

Trusted pointer movement applies native `:hover` in the browser guest. Explicit hover forcing covers
targets that need a persistent pseudo-state for subsequent actionability checks; it is best-effort
and does not turn a successful native hover into a failed action.

Selector strings support CSS plus the `text=`, `role=`, `label=`, `placeholder=`, `testid=`,
`title=`, `alt=`, and `ref=` engines. Chaining and filters are parsed only by `resolveCandidates`;
object locators are normalized to that grammar before execution. Chromium's accessibility tree
provides role/name facts, matching the snapshot source. `locator-reads.ts` owns immediate read
cardinality rules and bulk field capture. `wait-for-function.ts` evaluates serialized predicates in
the target page and applies JSON-value validation and context-loss handling through the shared
helpers. These owners are also used by browser, board, and app-window facades via
`AutomationSurface`.

### Snapshots and refs

`snapshot({ root, interactive, maxNodes, maxChars, values })` formats AX trees; `values: false` leaves
field values and editable text out. Password fields are masked: Chromium does it for `type="password"`,
and a revealed one is recognized only by its `autocomplete`, `name` or `id`, so `values: false` is the
sure way. It can scope to a CSS
selector or `{ ref }`, keep actionable elements plus context with `interactive`, and cap output.
Oversized results end in `# Shortened ... Not shown: ...` with a recovery hint; omitted dialog or
landmark refs can be used as a new root. Clickable roleless controls carry `[cursor=pointer]`.

The pipeline reads the current frame's AX tree, asks main for the owned frames and their sessions
(`CdpSession.ownedFrames()`), reads each frame's AX tree through its session and merges it under the
iframe placeholder. A frame that does not answer within 1.5 seconds is left out. A board is one local
document, so its frames are not walked. The snapshot sends no `Target.*` command of its own.
Main-frame refs are `e123`; iframe refs are `f1-e456`. `ref.ts`
dispatches DOM work through the session that minted each ref. A snapshot rooted in a frame retains
the host's existing frame-session map; a snapshot that discovers frames replaces that target's map.
Replaced documents/nodes make refs stale, and refs from another host are rejected.
Text-node refs are coerced to their displaying element for element operations.

### Page events, waits, and navigation

`cdp/cdp-page-events.ts` records dialogs, console records and page errors, with the dialog policy, in
one state per registration key (per window for the app window). The state belongs to the page or board,
not to a session: when a frame gets a new session the state moves to it, pending dialogs of the old
document are settled, and console messages that Chromium sends again are not stored twice. A browser
page's state lasts as long as its guest and debugger attach; a board's lasts as long as its editor,
through frame reloads and window moves.

An automation activity begins before an operation. Dialog preflight handles a pending dialog under
the configured policy or blocks the operation in manual mode. During automation and a two-second
grace period, the configured policy (`dismiss` by default) handles dialogs and records them; a dialog opened while
the agent is idle stays user-controlled. `dialogs()` reports pending and handled records; a record
closes as described in [JavaScript dialogs](navigation-and-popups.md#javascript-dialogs).

Under `manual`, main sends the window that drives the page one notice with the registration key and no
text (`BrowserChannel.pageDialogWaiting`). A forwarded agent `call` keeps a `PageDialogScope`
(`automation/page-dialog-scope.ts`): `AutomationSurface.run` adds the browser tab of every operation that holds
the activity lease, after the access check. The notice for a tab of the scope ends the call's wait
([Pending calls](../scripting/agent-call.md#pending-calls)).

Navigation waiters arm against main-process Page lifecycle events before triggering navigation. The wait's
clock starts first, so arming is inside the timeout (`cdp-pending-wait.ts`); a response wait (`cdp-waits.ts`) does
not wait longer than `FRAME_ANSWER_LIMIT_MS` for a frame that does not answer. After arming they
await the selected `load`, `domcontentloaded`, or `networkidle` condition.

A navigation wait has three owners. `cdp-navigation-wait.ts` arms and attaches it and keeps the registry;
`cdp-navigation-tracker.ts` reads the events and decides which document is the result and when it is ready;
`cdp-in-flight-requests.ts` holds what `networkidle` still waits for. A caller that starts a navigation
(`navigateAndWait`, `back`, `forward`, `reload`) first stops a load that still waits for its response
(`webContents.stop()`; CDP holds commands to the page until such a load commits), and the tracker takes only the
navigation with its own `loaderId`: the first `Page.frameStartedNavigating` after the arm step that the page did
not announce with `Page.frameRequestedNavigation`. A cancelled document request ends the wait with the cause (204
or 205, a download after `Page.downloadWillBegin`, or a stopped or replaced load); once the wait has its document, a
cancelled later navigation of that page does not end it; Chromium then fires no `load` for the document, so
`Page.frameStoppedLoading` counts as its load. The status belongs to the
committed document, so a same-document change keeps it. `networkidle` needs `load`; the request of a child frame
is dropped when the frame leaves the session (`Page.frameDetached`), and a response with all its `Content-Length`
bytes is finished. Requests inside a cross-site frame are not counted.

`navigateAndWait`, `back`, `forward`, and `reload` return `{ url, status }`; HTTP errors resolve with status,
main-frame network failures reject. `reload` always starts a reload, including while the page is loading, and
waits for the selected lifecycle event. `waitForNavigation` can adopt an in-progress navigation,
and `waitForURL` accepts an exact string or regular expression. A URL that already matches, fragment
included, still waits for `waitUntil`, and events of child frames do not count for the page. Selector and text waits use 100 ms
timers, not animation-frame polling. Their default is 10 seconds; explicit MCP wait deadlines add
five seconds and cap at 600,000 ms so the wait's own error can arrive first. A timeout that is not a
number becomes the default of its kind (`clampAutomationTimeout`).

`window.screen` console/error reads cover Persephone's renderer. JavaScript dialogs are read and answered on
browser pages and boards only, and only a browser page takes a dialog policy. Browser-only viewport emulation changes page metrics inside the
existing webview bounds.

### Network response inspection

`networkRequests()` returns the browser page's bounded request log. Response bodies are opt-in
with `includeBodies`; the main process retrieves them from CDP only while Chromium still retains
the response, and only for requests observed after automation first initializes that tab. The
default body limit is 64 KiB and the maximum is 1 MiB. Binary response bodies are
returned as base64, and oversized or unavailable bodies are omitted or marked truncated. This
response-body path is browser-page-only; body capture is not enabled for boards or `window.screen`.

`waitForResponse()` is available on browser pages, boards, and `window.screen`. It matches a final
response URL (exact string or regular expression) and resolves at response headers unless
`includeBody` is requested, in which case it waits for completion and returns a bounded optional
body. Arm the wait before the action that causes the request. These bodies may contain sensitive
page data, so the API does not log or persist them. A response wait follows the page's frame sessions
and, on a board, fails when the board frame is replaced. Unlike `networkRequests()` body enrichment,
this wait can return a body for browser pages, boards, and `window.screen`.

## Real popup ownership and automation

`BrowserPopupRegistry` in `src/main/browser/BrowserPopupRegistry.ts` is the main-process owner of
real BrowserWindow pop-ups created by browser guests. It assigns opaque runtime IDs, keeps the root
guest key and sender, and records each immediate opener WebContents and opener ID. Nested windows
remain owned by the root browser page. `BrowserGuest` registers a kept window only after the
Node-integration policy allows it; `popup-policy.ts` retains the navigation guards, dialog guard, mute
setup, origin title, size clamp, rate limit, nested-window activation gate, and recursive registration. Popup lifecycle events are
sent through the `BrowserGuest` resolved by root key. Disposing that guest closes its popups. A popup
has its own gesture activation and popup gate, and its close by the user is guarded as described in
[Reload and the `beforeunload` guard](navigation-and-popups.md#reload-and-the-beforeunload-guard).

`BrowserPopupModel` in the renderer subscribes to the existing `BrowserGuestChannel` event stream
and keeps a page-local projection outside browser tab state and restore data. It verifies that the
root tab and immediate opener still belong to the page, and translates a live popup ID to the same
`${editorId}/${id}` key used by tab CDP. `BrowserTargetModel` routes existing automation operations
through that key; the main CDP service resolves it by first checking registered tab guests and
then the popup registry. The browser target's internal automation tab list includes live pop-ups
for network log lookup, while the public `tabs` property and tab strip contain only actual tabs.
Network logging uses the same WebContents-ID resolver and is cleared with CDP target state on close.

Agent close requests use typed browser-service invoke handlers that validate the sender, owning
root registration, and popup ID. They call `BrowserWindow.close()` and wait up to three seconds for
`closed`, allowing `beforeunload`; a refusal leaves the popup live. Tab release, changed WebContents,
page teardown, and sender destruction destroy owned pop-ups. A popup's WebContents destruction
destroys its descendants. Registry cleanup is idempotent and clears CDP and network state. The
renderer's existing browser-page privacy check guards popup discovery, close, and automation.
Popup state is never persisted. Temporary site extensions remain tab-scoped. Popup navigation
continues through guarded page actions such as `evaluate()` rather than adding a separate navigation
command.

## Automation pitfalls

**MCP navigation waits use main-process lifecycle events.** Arm the navigation waiter before triggering navigation, then await `load`, `domcontentloaded`, or `networkidle`. Do not replace the event waiter with renderer `readyState` polling; see [Browser automation](#browser-automation-mcp).

Browser facade automation records successful qualifying operations for an opted-in MCP request
using the selected internal tab's live pre-action URL. The renderer checks HTTPS, the agent-tip
setting, and valid or conflicted extension claims before returning private observations to main.
Paths and queries remain in bounded session memory and are never shown to the agent.
