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

**Interface:** [`IBrowserEditor`](../../../src/renderer/api/types/browser-editor.d.ts) — navigation, query (`getText`, `getValue`, `count`), interaction (`click`, `type`, `select`, `check`), wait methods, tab management, accessibility snapshot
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
input path. `page-scripts.ts` holds shared in-page snippets for visibility checks and selector resolution, plus
one library of page helpers (`DESCRIBE_ELEMENT_SOURCE`, `NODE_IDENTITY_SOURCE`, `HIT_TEST_SOURCE`,
`MISS_REASON_SOURCE`) that actionability, the hit test around a frame and the lost-click recorder interpolate instead
of carrying their own copies. `src/shared/locator-grammar.ts` declares the grammar validation tokens (engine names,
role name and attributes, regex-flag and `nth=` integer patterns) once; the object-locator compiler uses them
directly and `page-scripts.ts` interpolates them as source text into the page parser. The selector host entry
supplies Chromium accessibility facts for `role=` selectors while leaving parsing and matching in `resolveCandidates`. `input-session.ts` owns the
common CDP input session; `frame-geometry.ts` maps points of elements in frames.
Board-only dialog actions are kept with the board editor in `editors/board/board-dialogs.ts`.

Browser pages (`BrowserTargetModel`), trusted board frames (`BoardTargetModel`), and the app window
(`AppTargetModel`) implement narrow target seams from `types.ts`: `IAutomationTarget` supplies CDP
access and readiness, while synthetic input, navigation, and tab capabilities are separate
interfaces. Operations accept only the capabilities they need. `IAutomationTarget.automationCapabilities`
(`forcedHover`, `verifiesClicks`, `guardsNativeDrag`, `rootFrameDepth`) declares what the host can do, so `action-pipeline.ts`,
`mouse.ts` and `drag.ts` ask the target instead of comparing `target.id`; browser pages and boards set the first two,
the app window sets only `guardsNativeDrag`. `AutomationSurface` in
`automation/` composes those operations for `BrowserEditorFacade`, `BoardEditorFacade`,
and `window.screen`; it owns shared readiness, activity-lease, and tip-recording behavior.
`BROWSER_AUTOMATION_MEMBERS` describes the shared operation set. Browser pages add navigation, tab,
query, viewport, and dialog members; boards add board state and frame selection; the app target has
no browser navigation or tab API. The member list of a browser page is grouped; `wait`, `waitForSelector`,
`exists` and the Playwright names stay callable and are not listed
([rules](../../standards/ai-vision-descriptors.md#3-one-owner-per-fact)).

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
| Which hidden slots are drawn behind (leases, counted per page and inner-tab id) and how such a slot is placed: its own place, `z-index: -1`, no pointer events, `aria-hidden`, `data-offstage`. A slot that gets hidden also loses the focus while the window has none | `components/page-manager/offstage-leases.ts`; `AppPageManagerView` and `PageManagerView` apply it (a right-pinned page takes the popover's place) |
| What a target needs to be drawn | `IAutomationTarget.acquireRender` (`BrowserTargetModel`: app page and inner tab; `BoardTargetModel`: app page; a pop-up window and the app window need none) |
| Lease, readiness, focus guard and the wait for the first frames, for every operation of `AutomationSurface.run` except a timed wait, a response wait and the reads of recorded events (requests, console, errors, dialogs, `handleDialog`). Navigations, `waitForNavigation` and `waitForURL` do not wait for frames: a pending load would hold the frame check | `automation/render-lease.ts` |
| The user's focus: keys take the focus from another guest first, and the focus goes back after the operation | `automation/user-focus.ts` |
| A wheel, screenshot or `role=` query that gets no answer (a minimized or covered window, or a busy page) fails with `page-not-rendered` at the operation timeout, but not before 2 s | `answerFromDrawnPage` in `automation/render-lease.ts` |
| A guest of a minimized window is not throttled while an operation runs, and then the page sees itself visible. `evaluate` and `waitForFunction` (`asItIs`), a timed wait and a response wait wake nothing | `main/cdp/cdp-guest-rendering.ts` |

Code that reacts to a frame, such as `reportFramePress` (`view/frame-press.ts`), the page popover's close, the URL bar's first focus and a board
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
summaries. The app window follows the access rule of the pages that it shows (`pageAgentRefusal`): it is refused to an
agent while a visible page is private to the user (their Incognito or Tor page, or one opened out of it), or while a
dialog, menu or notification of a private page is on screen, because its snapshot would include them. A private page
that the agent opened does not refuse it. `privateOverlayRefusal` (same file as `windowScreenRefusal`) names what lies
over the page in front (dialog, menu, toast, a user's private popover); a board screenshot is a clip of the app window,
so `BoardEditorFacade` gives its `AutomationSurface` that rule as `captureAccess` for an agent caller. Inactive pages are hidden and absent from the AX tree. Agent-origin scripts (`script.execute`, a board's `persephone.call`, an agent-run `runScript()`) meet the same boundary: `ScriptContext` records the origin in `IAiCallContext`, `isAgentCaller` (`scripting/script-origin.ts`) names an agent caller, `BrowserAgentGate.require` enforces tier `open` as `page` for one, and `AutomationSurface.access` gates the shared automation members. `app.window.screen` for an agent caller is a guarded `WindowScreen` (`api/window/window-screen.ts`, rule `windowScreenRefusal`). A script still has full Node.js and the user's privileges; the gate covers the script API surface only.

### Shared input and actionability

The shared resolver in `locator.ts` accepts a selector string, a locator object or a snapshot ref. Action operations use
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
legacy DOM/value compatibility path; trusted dispatch failures do not fall back silently. On the synthetic path a
field of a frame that takes text by insertion (`slowly`, contenteditable) is typed into in its own document,
because the host's `insertText` goes to the main document. Each element ref resolves its CDP input session:
browser main frames use the webview session, OOPIF refs use their flattened frame session, board refs use their
registered board-frame session, and app refs use the app-window or resolved frame session. A point of an element
in a frame is mapped through the frames around it ([Selectors in frames](#selectors-in-frames)). The app target's
webview boundary remains separate: its snapshot includes the active page subtree allowed by the target but excludes
browser webviews and their frames.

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
cancelled. A drag into or out of a cross-site frame is refused. Browser and board left clicks also check that
the trusted release dispatched a `click`; if press and release hit different elements, or the
expected click does not arrive, the error identifies the change. A click for which the page got no event at all is
also `click-not-dispatched`, unless the silence proves nothing: the element under the point is in another window than
the recorder's (a child frame), is a frame or is disabled, or that window has a capture listener that could stop the event before the recorder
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
untrusted `input`/`change`; custom dropdowns use trusted click and keys. Each requested string is matched as
an option value, then as an option label (white space normalized). A miss comes back from the page as data and
the host lists the options, except for a control that `looksLikeSecretField` (`secret-field.ts`) names. It waits for a visible,
stable and enabled element, without the pointer hit test. Ctrl+C/V use the OS clipboard without save/restore.

Trusted pointer movement applies native `:hover` in the browser guest. Explicit hover forcing covers
targets that need a persistent pseudo-state for subsequent actionability checks; it is best-effort
and does not turn a successful native hover into a failed action.

Selector strings support CSS (also `css=`) plus the `text=`, `role=`, `label=`, `placeholder=`, `testid=`,
`title=`, `alt=`, and `ref=` engines. Chaining and filters are parsed only by `resolveCandidates`;
object locators are normalized to that grammar before execution. Chromium's accessibility tree
provides role/name facts, matching the snapshot source. `locator-reads.ts` owns immediate read
cardinality rules and bulk field capture. `wait-for-function.ts` evaluates serialized predicates in
the target page and applies JSON-value validation and context-loss handling through the shared
helpers. These owners are also used by browser, board, and app-window facades via
`AutomationSurface`.

Every engine enters open shadow roots, never closed ones. `composed-tree.ts` is the page code for that tree:
the roots below a scope, one order (a host, its light children, then its shadow content), CSS combinators
over a boundary, and the shown text of an element that holds a root. In a document without an open root each
engine asks the document natively; the only extra work is one walk over its elements. The hit test (`HIT_TEST_SOURCE`) goes
up from the hit node through its slot, parent or host; a closed root's host counts for an element inside it.
A selector that looks like a snapshot ref (`e12`, `[ref=e12]`, …) and matches nothing is answered with the
ref form (`refSelectorHint`), by an action at once. `waitFor({ selector })` and `waitForSelector` take every
locator form; a ref whose element is gone counts as detached or hidden. `waitFor` `text` and `textGone` read the main
document only: `body.innerText` and then the text of each open root on its own.

### Selectors in frames

A `frame=` step enters an `<iframe>`: the steps after it run in the document of the frame. It works in every member
that takes a selector. A selector without it reads the main document, unless it starts with the `ref=` of an element
in a frame.

| Rule | Owner |
|---|---|
| Splitting a chain at `frame=`, its parse errors | `page-scripts.ts` (parser), `locator-grammar.ts` (`FRAME_STEP_NAME`) |
| The document a selector runs in (`frame=` steps and a leading `ref=` of an element in a frame), its messages, the "page has frames" hint | `frame-scope.ts` |
| Which document an `<iframe>` holds and whether the host may read it | `frame-documents.ts` |
| The frames around an element, the mapping of a point to the session and to the page, "covered" at every level | `frame-geometry.ts` |

`selector-execution.ts` is the one host entry. It enters the frames and then runs the rest of the chain with
`Runtime.callFunctionOn` on the frame's document, in the session that holds it. A frame that is not there is "not
found yet": a wait and an action retry, `count` is 0. A board and the app window enter a frame only under the
same rule as a [snapshot](#snapshots-and-refs). In a frame, `role=` reads the whole accessibility tree of the
document (`getFullAXTree`), because `queryAXTree` gets no answer for a frame that is not drawn (scrolled out of
view); only `[include-hidden]` still asks the query.

A point is mapped level by level from the content quad of the `<iframe>` (`DOM.getBoxModel`) against the size of the
frame's viewport, so borders, padding, scrolling, nesting, scaling, rotation and zoom are in it. Chromium answers the
quad of a node inside a zoomed frame divided by that zoom; the ratio of `devicePixelRatio` corrects it. Refs and
selectors use the same mapping. An element is in a frame when its window is deeper than the target's main document
(`rootFrameDepth`: 1 for a board, which is an iframe of the app window). At every level the point must reach the
`<iframe>`, or the action waits and reports what covers it. The lost-click recorder is armed in the window of the
element. `boundingBox` and an element screenshot map the element's box the same way (`boxInPage`).

A code string of `evaluate()` runs once through `Runtime.evaluate`. Only when that gives a `SyntaxError`, the
code has the word `await`, and `Runtime.compileScript` rejects the string (so nothing of it has run), it runs
again with `replMode`, the DevTools console's way, and `queries.ts` awaits the last value in a second step. A
string that compiles never runs twice. It runs in the main document, as `waitForFunction` does.

### Snapshots and refs

`snapshot({ root, interactive, maxNodes, maxChars, values })` formats AX trees; `values: false` leaves
field values and editable text out. Password fields are masked: Chromium does it for `type="password"`,
and a revealed one is recognized only by its `autocomplete`, `name` or `id` (`secret-field.ts`), so
`values: false` is the sure way. `root` scopes it with any locator or `{ ref }`, also a ref inside a frame (a selector
enters a frame only with `frame=`), `interactive` keeps actionable elements plus context, and `maxNodes` and
`maxChars` cap output.
Oversized results end in `# Shortened ... Not shown: ...` with a recovery hint; omitted dialog or
landmark refs can be used as a new root. Clickable roleless controls carry `[cursor=pointer]`.

The pipeline reads the session's AX tree, then every frame below the start node, recursively, and prints
each one indented below its frame line. `frame-documents.ts` owns the question "which document does this
element hold, and may this host read it": `DOM.describeNode` gives the `frameId`; a frame of another
process is read in its own session (matched by id against `CdpSession.ownedFrames()`, which is asked only
when a frame is met), a frame of the same process with `Accessibility.getFullAXTree({ frameId })` in the
session of its parent. An empty container leaf (`region`, `group`, ...) is asked too, because an author
role replaces the frame role.

Main answers the access rule with the owned frames: a browser page reads all its frames; a board and the
app window read a same-process frame only when the parent document could (`contentDocument`). A board's
frames of another process are not entered by the board; the app window reads every frame session below it (board
frames, the HTML preview and frames in them). A tab's content is never in the app window snapshot.

Sibling frames are read in parallel under one 1.5 second limit each, so the limit is paid once per nesting
level. A tree is used only when its password fields were masked inside that limit, and no printed name
repeats a secret of any frame. A frame that is not read says why on its line (no URL or title).

Refs of the host's own session are `e123`, refs of another session `f1-e456`: the prefix names a CDP
session, not a frame. `ref.ts` owns the numbers (a session keeps its number while it lives, and a number
is not given twice) and dispatches DOM work through the session of the ref. A full snapshot drops the
frames that are gone; a scoped one (`root`, any locator or a ref, also inside a frame) drops nothing.
Replaced documents/nodes make refs stale, and refs from another host are rejected.
Text-node refs are coerced to their displaying element for element operations. The snapshot sends no
`Target.*` command of its own.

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
and `waitForURL` accepts a URL string or regular expression. `src/main/cdp/url-pattern.ts` owns the one rule of
`waitForURL`, `waitForResponse` and `route` for a string: the exact URL or a glob (`*` within a path segment,
`**` anything, `\*` a literal asterisk); one that starts with `/` is compared with the path of any host, with the
query and hash only when the pattern has them. A wait's timeout error names the pattern and counts what did not
match, without a URL of the page. A URL that already matches, fragment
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
response URL (URL string or regular expression, see above) and resolves at response headers unless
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
