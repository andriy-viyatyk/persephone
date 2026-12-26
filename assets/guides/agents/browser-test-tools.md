---
title: "Browser test tools: downloads, routes, storage, clipboard, clock"
audience: both
summary: "Capture a download, add init scripts and request routes, read cookies and set web storage, observe the page clipboard and fake the clock on a browser page that an agent or a test opened."
---

# Browser test tools

Return to [Browser automation](./browser.md). These members exist on browser pages only, not on boards or
`window.screen`.

| Member | Purpose |
|---|---|
| `waitForDownload` | Capture the file that a page click downloads. Test power: agent-opened or test-adopted pages only. |
| `addInitScript`, `removeInitScript`, `clearInitScripts` | Register scripts for future documents in one browser tab, remove them by ID, or clear that tab's registrations. Test power: agent-opened or test-adopted pages only. |
| `route`, `unroute`, `unrouteAll` | Configure and remove declarative request routes on test-power browser pages. |
| `storageState`, `storage` | Capture current-origin Web Storage and cookies applicable to the current URL; clear or set page local/session storage. |
| `clipboard` | `arm()`, `readText()`, and `writeText(text)` observe this page's text/plain writes and stage one-shot test reads or keyboard paste. Test-power pages only; host reads never access the OS clipboard. |
| `clock` | `install({ now? })`, `fastForward(ms)`, and `uninstall()` control fake page time and timers. Test-power pages only. |

## Capturing a download in a web-app test

`waitForDownload()` is a test power, available only on a browser page opened by the agent or
adopted with `ctx.usePage()`. Start its promise before clicking the page control, then await it:

```js
const pending = site.waitForDownload();
await site.click("#export");
const file = await pending; // { suggestedFilename, path, size }
```

The default wait is 10 seconds. It accepts a positive finite `timeout` up to 595 seconds and
captures files up to 32 MiB. Under the test runner, `path` points into the run's `downloads/`
folder and the file is attached to the reports. Captures stay out of recent downloads and the
normal download UI, including for an agent-opened incognito page.

There is currently a small dispatch race between the wait and click MCP requests. If the click
reaches the page before the wait IPC is armed, that download follows the ordinary path (including
a Save dialog in an attached normal app) and the wait times out. Keep the wait promise first and
the click immediately after it.

## Init scripts at document start

On browser pages, `addInitScript(source, { tabId? })` registers source and returns an opaque ID;
`removeInitScript(id, { tabId? })` returns whether it removed a registration, and
`clearInitScripts({ tabId? })` returns the number removed. Source is limited to 1,000,000 characters
and each tab to 50 registrations. Code runs unchanged before page scripts on future documents,
including reloads and cross-origin navigation, in the main frame and same-process child frames;
OOPIFs are excluded. It does not run in the current document. The tab closing clears its scripts.
DevTools detaches CDP, pausing scripts until the next automation call restores registrations before
it runs. Example: `const id = await pages[pageId].editor.addInitScript("window.testMode = true");`

Init scripts are a test power: they need a page opened by the agent (pages.showBrowserPage over MCP, ctx.openBrowser()) or adopted with ctx.usePage(); a page the user opened is refused until the user approves the adoption prompt, and user-opened incognito/Tor pages cannot be adopted.

## Storage state

`storageState()` captures `{ cookies, origins }`: cookies applicable to the active tab's current URL
from its browser profile/partition (including HttpOnly cookies), and local/session storage for the
current HTTP(S) origin. Opaque and non-HTTP(S) documents return no storage origins or URL-scoped
cookies. `storage.clear({ prefix?, area? })` and `storage.set(key, value, { area? })` operate on the
current page; area defaults to local and supports session. storage.clear and storage.set follow normal page access (they act on the current document, like evaluate()); storageState() is a test power.
Storage state is sensitive. Applying it to a persistent profile can overwrite and persist that
profile's cookies for the domain. Persistent profiles remain supported; use `incognito: true` for a
disposable session or a dedicated profile when persistence is needed. Test-runner access and
one-navigation application are documented in [web-app regression tests](./web-app-tests/index.md).
State files contain sign-in tokens and belong only in an existing git-ignored local folder.
`storageState()` is available only on pages opened by the agent (`pages.showBrowserPage` over MCP,
`ctx.openBrowser()`) or adopted with `ctx.usePage()`; user-opened incognito/Tor pages cannot be adopted, and adopting another page the user
opened asks the user once per test run.

## Page-scoped test clipboard

`editor.clipboard.arm()` installs a main-world recorder in the current document and for later
documents in the selected tab. Arm it before the page copy action; it cannot recover an earlier
copy. `readText()` returns only text/plain observed from this page's `copy` / `cut` handlers or
successful `navigator.clipboard.writeText()` / `write()` calls. It returns `null` until a write is
observed and never reads the OS clipboard. `writeText(text)` stages one value for the page's next
`navigator.clipboard.readText()` or trusted Ctrl+V / Windows Shift+Insert. Paste dispatches an
untrusted synthetic event; if the page does not cancel it and focus is on an editable input,
textarea, or contenteditable, `document.execCommand("insertText")` performs the text insertion.
Rich-HTML paste is not emulated. After `arm()` the page's clipboard is isolated from the OS
clipboard: copy, cut and paste from the keyboard, the context menu or the Edit menu, and
`navigator.clipboard` reads and writes, never touch it. A paste with nothing staged delivers the
page's own last copy. The API requires a page opened by the agent or adopted with `ctx.usePage()`; user-opened
incognito/Tor pages remain refused.

## Page fake clock

`editor.clock.install({ now? })` installs fake `Date`, `Date.now()`, `performance.now()`,
timeouts, intervals, and animation-frame callbacks in the current document and registers the same
source before future documents. This is a test power (agent-opened or test-adopted pages only). `now` accepts a `Date`, epoch milliseconds, or parseable date
string; omission captures the current time. Fake time continues with real elapsed time, and due
callbacks run automatically. `fastForward(ms)` adds finite, non-negative milliseconds and runs due
callbacks in due-time and registration order. `queueMicrotask` remains native.

For application startup, create an `about:blank` page, install the clock, then navigate:

```js
const site = await ctx.openBrowser("about:blank");
await site.clock.install({ now: "2026-01-01T00:00:00Z" });
await site.navigateAndWait("http://localhost:5173");
await site.clock.fastForward(4 * 60 * 1000);
```

Installing after load affects later global lookups but does not migrate native timers already
scheduled or references captured before installation. Each covered same-process frame gets an
independent clock; host controls affect the main frame. Workers, OOPIFs, network timing, CSS
animations, and painting are not controlled. `uninstall()` restores current-document globals,
cancels fake timers, and removes the future-document registration. The test runner uninstalls the clock a run
installed on an adopted page when it releases the page; run-owned pages close during cleanup.

## Request routes

`route(urlOrRegex, response, options?)`, `unroute(pattern?)`, and `unrouteAll()` provide
declarative request routing on those same test-power pages. Routes are page-scoped and newest-match
wins. See [Browser request routing](./browser-request-routing.md) for filters, response formats,
CORS, limits, cleanup, and target coverage.
