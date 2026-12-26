---
title: "Boards — bridge version history: browser automation (1.59.0 to 1.63.0)"
audience: agent
summary: "Bridge 1.59.0 to 1.63.0: trusted input, selectors and locators, locator reads, init scripts, routes, downloads, storage state, clock and clipboard calls, and attachTestExtension script folders."
---

# Boards — bridge version history: browser automation

Older entries of the [bridge version history](bridge-versions.md), moved here unchanged.

Bridge `1.63.0` lets `pages[i].editor.attachTestExtension()` accept `scriptPath` as an ordered
array of absolute files or a folder of direct `.js` / `.JS` files, in addition to one file. Board
`persephone.call()` forwards the option through its existing browser-editor route. Files in a folder
load in plain filename order and all selected files run in one scope.

Bridge `1.62.0` treats a trusted click as delivered when the target closes during the release command,
adds `hoverFirst` to click options (default true; automatic hover reveal runs only after a not-visible
actionability result), and applies CSS `:hover` to browser and board guests until the next pointer action.
Trusted browser and board left-clicks also check that the page dispatched a `click` event by default;
pass `{ checkClick: false }` for press-driven pages. A missing event is reported as the coded
`click-not-dispatched` error, with replaced press/release targets named when they differ.
Board calls also expose `mouseDown(target, options?)`, `mouseMove(target, options?)`,
`mouseUp(target?, options?)`, and `wheel(delta, target?, options?)`. Buttons stay held across calls;
move events retain the full CDP button mask so page state can be inspected before release. Locator
targets use actionability checks, coordinate targets use the selected board frame's viewport CSS
pixels, and wheel deltas pass through unchanged. The runner releases held buttons for adopted pages.
Browser page-model access through `pages[i].editor.app` also stays available across same-document
SPA navigation while the page runtime survives; reads wait briefly for an already-running probe.

Bridge `1.61.0` exposes browser-editor `addInitScript(source, options?)`, `waitForDownload(options?)`, and
`route(urlOrRegex, response, options?)`, `unroute(urlOrRegex?)`, and `unrouteAll()`;
`removeInitScript(id, options?)`, and `clearInitScripts(options?)` through
`window.persephone.call()`. Init scripts are scoped to one browser tab and run before scripts in
future documents; they do not run in the current document. Source is limited to 1,000,000
characters and each tab can hold 50 registrations. They cover the main frame and same-process child
frames, not OOPIFs. DevTools detaches CDP, pausing scripts until the next automation call restores
registrations. `waitForDownload()` is limited to agent-opened or test-adopted pages, waits up to
595 seconds, and reports the page-supplied filename plus the captured file path and size. Request routes
are declarative, page-scoped, and limited to test-power pages; the newest matching route wins. Since 1.74.0 the init-script members are test powers too. See
[Browser test tools](../browser-test-tools.md) for lifecycle details.
The browser editor also exposes `storageState()` and page-scoped `storage.clear()` / `storage.set()`.
Hidden `adoptForTestRun(runId?)` (answers `"adopted"` or `"waiting-for-user"` while the user decides),
`releaseFromTestRun()`, and `applyStorageStateForTestRun(state)` members
support the web-app test runner through the same call tree. Storage state contains sensitive cookie
and origin data; see the browser and web-app test guides for access and persistence behavior.
The browser editor also exposes `clipboard.arm()`, `clipboard.readText()`, and
`clipboard.writeText(text)` for page-scoped test clipboard observation and input. This is part of
Bridge `1.61.0`; it does not require a version bump. `readText()` reports only text observed from
the page's own writes and never reads the OS clipboard.
The browser editor also exposes `clock.install({ now? })`, `clock.fastForward(ms)`, and
`clock.uninstall()` through `window.persephone.call()`. Install before navigation when application
startup must use fake page time; fast-forward runs due page timers. This extends Bridge `1.61.0`; since 1.74.0 the clock is a test power.

Bridge `1.60.0` resolves selectors through one shared path. The existing `text=` selector now
works for synthetic typing and focus, file input selection, and snapshot roots through board calls.
Browser page-model refs are converted to ordinary automation refs before results reach board calls.
Selector strings also support `role=`, `label=`, `placeholder=`, `testid=`, `title=`, and `alt=`
alongside CSS and `text=`. For example, use `role=button[name="Save"]` or `label=Email`;
role and name come from Chromium's accessibility tree, and role name matching normalizes whitespace
and supports substring, case-sensitive exact (`"Save"s`), and `/pattern/flags` forms. Role state
filters support checked, disabled, expanded, level, pressed, and selected; role matches exclude
ignored accessibility nodes unless `[include-hidden]` is specified. `testid=` compares `data-testid`
exactly, and quoted `text=` retains exact matching. Selector strings run in the selected board
frame's main frame; snapshot refs may address joined frame content. Fullscreen remains CSS-only.
Selector strings support `>>` chaining, CSS `:has-text("...")` and `:visible` suffix filters,
and signed `nth=N` steps. Locator objects accept exactly one of `role`, `label`, `placeholder`,
`testId`, `title`, `alt`, `text`, or `selector`, with `name`, `exact`, `within`, `hasText`,
`visible`, and `nth` modifiers. Regex role names use JSON-safe `{ regex, flags? }` objects.
For example, `ref=e12 >> text=Save` scopes to a main-frame ref and `ref=` must be the first step;
frame refs remain available through the direct `{ ref }` form. Snapshot roots and wait selector
APIs remain selector/ref-only. Persephone 5.0.27 lifts these frame and wait limits and lets selectors enter
open shadow roots, with no bridge change: see [Frames and shadow DOM](../browser-frames.md).

Bridge `1.60.0` also exposes `count`, `isVisible`, `isEnabled`, `isChecked`, `innerText`,
`allInnerTexts`, `boundingBox`, `query`, and `waitForFunction` through `window.persephone.call()`.
Locator reads resolve through the same selector engines. Single-element reads use strict matching;
pass `{ nth }` to choose a zero-based match. Reads count all matches, hidden ones included. `query` defaults to role, name, trimmed text, visible,
enabled, checked, tag, and ref, and captures at most 200 matches in document order. `value` and
`attributes` are opt-in because they expose page data; raise the outer call `maxLength` for large
results. Role and name are Chromium accessibility facts and may be null when no exposed AX node
exists. Returned refs are ordinary snapshot refs and remain valid while their element stays in the DOM.
Snapshot pointer-generic names may include descendant text even when query's AX name is empty. Selector
engines retain their own query ordering and visibility rules. `boundingBox` uses main-viewport CSS
pixels; OOPIF refs were unsupported until Persephone 5.0.27. `waitForFunction` accepts a function or source string, JSON-safe
args and results, rAF or numeric polling, and a timeout capped at 28 seconds. It runs caller-authored
JavaScript in the board page and can mutate page state; over `persephone.call()` provide a source
string because call arguments must be JSON. This wait does not extend the outer request timeout.

Bridge `1.59.0` extends trusted board input with `focus(locator)` and `focus: "focus"` on
keyboard actions, relative and timed drags, and `clickAt` / `dragTo` in the selected board-frame
viewport. It also scrolls targets within nested containers before hit testing and reports the
nearest clipping container when a target remains clipped. Browser page-model replies observed through
`persephone.call()` now report navigation during invocation as `page-navigated`, fail reported length
cuts with `result-truncated`, and preserve page-side object key order. These additions are available
through `persephone.call()` and `$help` / `$describe`; no manifest permission is required. Browser
editor calls also accept hidden Playwright aliases with browser-specific unknown-name suggestions,
and trusted automation right-clicks leave Persephone's browser menu closed by default unless
`nativeMenu: true` is passed.
