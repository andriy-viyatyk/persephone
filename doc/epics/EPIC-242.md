# EPIC-242: Automation surface owner

## Status

**Status:** Completed
**Created:** 2026-12-11
**Completed:** 2026-12-11

## Overview

Roadmap item **2.5** of the [2026-12 refactoring review](../reviews/archive/refactoring-review-2026-12.md), plus the privacy
bug US-2361 that EPIC-240 recorded. The automation method set (about 40 methods) is declared in three `.d.ts`
interfaces and delegated by hand in three host classes; `AutomationSurface` sits in `scripting/` although `api/` uses
it. The main-owned root names are spelled in five places, "a pending script result" still has an inline producer,
`PageWrapper` reads a captured editor for some members and the live one for others, and the board manifest projection
lists its fields four times.

US-2361 runs first because it is why the epic runs now: an agent-origin script (`script.execute`) reaches
`app.pages[i].editor` directly, so the browser facade's tier-`open` members and the shared automation members drive a
user-opened Incognito/Tor page that the `call` tree refuses. Confirmed live on 2026-12-11 (`getText`, `getValue` of a
password field, `evaluate` and `snapshot` all answered), and `app.window.screen.screenshot()` from an agent script
captured the window while the private page was visible.

Findings: SCR-2, SCR-6, SCR-7, SCR-8, SCR-9, SCR-11 ([06](../reviews/archive/refactoring-2026-12/06-scripting-ai-vision.md)),
and US-2361.

## Policy

- **Agent paths and user paths.** The access rule stays `agentMayAccessBrowserPage` (`agent-access.ts`); the browser
  editor's owner of it stays `BrowserAgentGate`. A script's origin decides which side it is on: MCP `script.execute`
  (and a board's `persephone.call("script.execute")`) is an agent; the user's own scripts (F5, autoload) keep working on
  the user's own private pages. No new access rule.
- **Refusal texts stay verbatim** (`privateBrowserRefusal`, the window-screen refusal, `BROWSER_TEST_POWER_REFUSAL`).
- **Script signatures, member names and descriptor text** stay as they are in the refactor tasks (SCR-2, SCR-8, SCR-9).
- **Scope of the gate.** The gate covers the script API surface. A script still has full Node.js (`require`) and the
  user's privileges (`script.execute` carries that caution); that is not an API path and is out of scope.

## Goals

- US-2361: no agent path (the `call` tree, an agent-origin script, a page script an agent runs) reads or drives a user's
  private browser page, or captures it through `window.screen`.
- One declaration of the automation method set (`api/types/automation.d.ts`) and one delegation home in `automation/`;
  `AutomationSurface` moves to `src/renderer/automation/` and owns the agent access hook (SCR-2).
- The main-owned root names in one shared table; `WINDOW_MEMBER_NAMES` derived; `RESERVED_ROOT_NAMES` gone (SCR-6).
- One producer and one check for a pending script result (SCR-7).
- `PageWrapper` resolves its editor from the page on every member (SCR-8).
- One ordered board manifest field table and one `copyDefined` (SCR-9).
- The SCR-11 small items.

## Linked Tasks

| Task | Title | Findings | Status |
|------|-------|----------|--------|
| [US-2361](../tasks/US-2361-agent-scripts-private-pages/README.md) | Agent-origin scripts reach user private pages | US-2361 | Done |
| [US-2365](../tasks/US-2365-automation-surface-owner/README.md) | Automation method set declared once; `AutomationSurface` in `automation/` | SCR-2 | Done |
| [US-2366](../tasks/US-2366-main-root-names/README.md) | Main-owned root names in one table | SCR-6 | Done |
| [US-2367](../tasks/US-2367-scripting-small-items/README.md) | Pending script result producer and small items | SCR-7, SCR-11 | Done |
| [US-2368](../tasks/US-2368-page-wrapper-live-editor/README.md) | `PageWrapper` reads the live editor | SCR-8 | Done |
| [US-2369](../tasks/US-2369-board-manifest-fields/README.md) | Board manifest script fields in one table | SCR-9 | Done |

Order: US-2361 first; then US-2365; US-2366, US-2367, US-2368 and US-2369 after it (US-2368 after US-2361, which also
edits `PageWrapper`).

## Notes

### 2026-12-11
- Epic created by the roadmap autorun (Opus owner; Sonnet agents investigate and implement, per D6).
- US-2361 reproduced live before any change: a user-origin script opened an Incognito page (not agent-opened); the
  `call` tree listed it as restricted, but an MCP `script.execute` read its URL, `getText("h1")`, the password input's
  value, `evaluate` and `snapshot`; `app.window.screen.screenshot()` in the same kind of script returned an image while
  the private page was visible.
- US-2368: after `page.editorSwitches.switchTo(...)` or a navigation that replaces the main editor, `page.content`, `language`, `title`, `data` and the rest now follow the new editor instead of the one the script started with.
- US-2361 verified live after the fix: on a user-opened Incognito page every script-API member (url, title, tabs,
  storage, clock, getCertificate, addTab, the automation members) throws `private-page`; `window.screen` (snapshot,
  screenshot, click, clickAt, `recording.start`) refuses for agent callers while it is visible; an agent-called
  `runScript()` (page and text facade) is refused, while the user's F5 run of the same script still reads the page; an
  agent-opened Incognito page stays readable. `$describe` of browser, board, screen, root and page changed only in the
  three help lines that state the rule.
- Decisions taken in the user's place (most conservative option, or the roadmap's recommendation):
  - A board's `persephone.call("script.execute")` counts as an agent caller (refused on user private pages), but pages
    it opens are not "agent-opened"; bridge bumped to **1.76.0**.
  - Tier "open" browser members are open only to the user's own scripts; an agent caller needs page access on them too.
    `releaseFromTestRun` stays ungated (runner cleanup; a user private page can never be adopted).
  - `app.window` for an agent caller is a Proxy view whose `screen` carries the window-screen rule; the user's scripts
    get the real window.
  - `app.call()` refuses main-owned first segments (`windows`, `main`, `guides`) with a clear error instead of an
    unknown-member error (US-2366).
  - Board Info keeps its own key order through per-field ranks in the one manifest field table (US-2369).
- US-2365 to US-2369 verified live: browser, board, screen and root `$describe` byte-identical after the move;
  `getManifest()` of 7 boards and the Demo Board's Board Info `properties` identical before and after US-2369; pending
  `script.execute` marker and `script.result` unchanged; `openFolder` on a plain folder opens a workspace page.
- Found out of scope: US-2370 (Planned) `script.execute` re-runs a failing expression script; US-2303 reproduced again
  (a Board Info tab became "Empty" after a renderer reload).
- Epic end: `npm run build-prod` passed; dev server restarted; UI tests core/scripting, core/mcp, browser and
  boards/bridge: 158 passed, 0 failed, 2 skipped. /review (one comment fix in `FileTreeProvider.ts`), /document and
  /userdoc ran as Sonnet agents. No catalog messages changed, so no translations.
