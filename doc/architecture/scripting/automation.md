# Automation and Window Control

Covers the automation members of the `browser-view` and board facades and of `window.screen` (test powers, locators), and the `app.window` members for recording, mute, keep-awake, displays and fullscreen.
The facade table is in [editor-facades.md](editor-facades.md).

Browser test powers are exposed only for pages the agent opened or the current web-app test run
adopted with `ctx.usePage()` (a user-opened page asks the user once per run), subject to the existing private-page restriction. Each browser member declares one tier (`open`, `page` or `test`) on its
descriptor row, enforced through `BrowserAgentGate` (`open` is open to the user's own scripts; an agent caller is held to page access); init scripts, the clock, routes, storage state, the clipboard recorder
and downloads need test power. `addInitScript()` runs on future documents. `storageState()` captures cookies and current-origin Web Storage; applying
state can change the profile cookie jar. Treat storage state, storage writes, init source, and apply
arguments as secrets: the test host redacts them from logs, reports, and failure bundles. The storage
helpers operate on the selected page's local or session storage.

`route()` and `unroute()` accept declarative URL patterns and response actions; they are page-scoped,
and the newest matching route wins. A pattern string follows the one URL rule of
[waits](../browser/automation.md#page-events-waits-and-navigation). `waitForDownload()` returns the filename, captured path, and size;
the runner copies the capture under that test run's output folder and attaches it to the report.
`page.editor.clipboard` observes only text copied by the page and can stage text for the page's next
paste; it does not read the OS clipboard. `page.editor.clock` installs fake page time and supports
explicit fast-forwarding. These methods are implemented by small collaborators composed by
`BrowserEditorFacade`, with CDP ownership in `src/main/cdp/` rather than another branch in the facade.

Browser and board automation facades, together with `app.window.screen`, share the target-neutral
operations through `AutomationSurface` in `/src/renderer/automation/`. The shared member names live once in `AUTOMATION_METHOD_NAMES` (`automation/automation-methods.ts`); `applyAutomationMethods` adds the one-line delegation to `BrowserEditorFacade` and `BoardEditorFacade`, `WindowScreen` extends `AutomationMethods`, and the signatures are declared once in `IAutomationMethods` (`api/types/automation.d.ts`). The surface
centralizes readiness, activity leases, and browser tip recording. The underlying work is split
among `selector-execution.ts`, `page-scripts.ts`, `locator.ts`, `locator-reads.ts`,
`wait-for-function.ts`, `action-pipeline.ts`, `mouse.ts`, `drag.ts`, `keyboard.ts`, `forms.ts`, `queries.ts`, `page-events.ts`,
`navigation.ts`, `page-state.ts`, and `synthetic.ts`; `pointer-actions.ts` owns low-level trusted
pointer operations and held-button state, `input-session.ts` owns the CDP input session, and
`frame-geometry.ts` maps points of elements in frames. Targets implement narrow
capability interfaces in `automation/types.ts` so an operation depends only on the host methods it
uses. Browser pages add navigation and inner-tab management; boards add frame selection and board
lifecycle state; `window.screen` is the complete current application-window host and has no browser
navigation or page-tab operations. Accessibility refs are scoped by the host that minted them in
`/src/renderer/automation/ref.ts`.

Board automation waits for its selected frame before running frame operations. The board target
uses the renderer `BoardFrameRegistry` to wait for a loading main or secondary frame, while main's
CDP service retries a command when reload replaces the registered frame. Board `reload()` skips
that precondition because reload itself creates the next frame; it waits for the new main frame and
reports `frameReady` so callers can poll readiness after a timeout.

Locator strings use one grammar owned by `resolveCandidates` in
`/src/renderer/automation/page-scripts.ts`; `selector-execution.ts` is the single host entry for
running page-side candidate resolution, including its Chromium accessibility preflight for
`role=`. Supported engines are CSS (also `css=`), `text=`, `role=`, `label=`, `placeholder=`, `testid=`, `title=`,
`alt=`, and `ref=`. Every engine enters open shadow roots (`composed-tree.ts`), never closed ones. `>>` chains steps, while CSS steps can use `:has-text("…")` and `:visible`.
A `frame=` step enters an `<iframe>` ([Selectors in frames](../browser/automation.md#selectors-in-frames)).
Values match case-insensitive substrings by default and quoted `"…"s` is exact; in `text=` a quoted
value without a suffix is exact too, and `testid=` is always exact. `/pattern/flags` uses a regular
expression in `label=` and in a role name only; the other engines read it as plain text. String `nth=N` selects in the raw ordered candidate list (negative values
count from the end); action option `{ nth }` selects among visible action matches, read option `{ nth }` selects among all
matches. Selection is `selectTargets` in `page-scripts.ts` (purposes `action`, `read`, `first`); the host entries
are `runOnLocator`, `runOnReadMatches` and `locateElementObject` in `locator.ts`. Grammar validation tokens live
in `/src/shared/locator-grammar.ts`. Object locators are normalized into the same grammar and do not have a separate resolver.

`locator-reads.ts` owns `count`, `isVisible`, `isEnabled`, `isChecked`, `innerText`,
`allInnerTexts`, `boundingBox`, and bulk `query`; single-element reads enforce strictness, while
`query` captures selected fields in one page evaluation. `wait-for-function.ts` owns
`waitForFunction`, with JSON argument/result checks in `json-value.ts` and navigation context-loss
classification in `context-loss.ts`. Page-model helpers are implemented by `src/site-extension-helpers.ts`;
`runtime.ref()` markers become ordinary automation refs through `page-model-refs.ts`. Shared
visibility and controlled-input primitives are in `src/shared/automation-page-primitives.ts`.
The app-window host also exposes `clickAt({ x, y })` and
`dragTo({ from, to })` in renderer viewport CSS pixels from the top-left; coordinate clicks bypass
locator actionability, while coordinate drags use the shared trusted drag dispatch.

`window.screen.recording` is a separate app-window capability alongside those automation
operations. Script `start({ region, openPlayer?, hideStatusChrome? })` begins capture immediately for the full window,
active page, or active editor area; page and editor crops stay bound to the page selected at start.
When `hideStatusChrome` is true, recording controls and the MCP indicator are hidden for capture
and their prior visibility is restored when the session ends or errors.
The returned state reports
`idle`, `ready`, `recording`, or `paused`; `pause()`, `resume()`, `stop()`, and `cancel()` control the
same per-window recorder used by the header. `stop()` returns the temporary recording path, duration,
MIME type, and decoded frame dimensions. `openPlayer` defaults to false for scripts; completed files
remain in the app data recordings folder until saved or discarded. Closing the last player page for
an unsaved recording discards it; startup cleanup removes leftovers after seven days. The adapter is
`/src/renderer/api/window/window-screen.ts` and the shared capture state machine is
`/src/renderer/api/window/window-recording.ts`.

`app.window.getGlobalMuteSnapshot()` reads the current global mute holders and each managed
webContents' local and effective mute states across application windows. The snapshot includes a
revision, active flag and holder labels. `app.window.releaseAllGlobalMute()` releases every board
mute lease across all windows and returns the resulting snapshot; it is the same global override
used by the header mute indicator.

`app.window.keepScreenAwake` is a read-only boolean showing whether the user enabled temporary,
app-wide display-sleep prevention for the current run. The quick-settings switch owns changes; the
main process owns the blocker and broadcasts its authoritative state to every renderer window.

`app.window.getDisplays()` returns a live display snapshot with zero-based indexes, Electron display
IDs, DIP bounds/work areas, scale factors, and primary/current flags. Use an index only with a fresh
snapshot: indexes and IDs can change when display topology changes. `moveToDisplay(target, options)`
centers the window in the target work area and returns its actual display index, bounds, maximized
state, and native fullscreen state. Targets are an index, `primary`, `largest`, `smallest`, or
`other` (the first display other than the current one); largest/smallest compare DIP bounds area.
Omitted maximize/fullscreen options preserve the prior intent, and an explicit option overrides it.
`setFullScreen(on)` awaits the native state transition, while `getFullScreen()` reads actual native
state, including state induced by a browser guest. Guest HTML fullscreen has separate browser editor
methods and is exited as part of a window move; when fullscreen was guest-owned and the caller omits
the fullscreen option, the move re-requests the previously fullscreen video after relocation.
