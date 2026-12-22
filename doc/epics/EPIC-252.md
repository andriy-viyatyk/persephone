# EPIC-252: Privacy and security fixes from the 2026-12-21 review

## Status

**Status:** Completed
**Created:** 2026-12-22
**Completed:** 2026-12-22

## Overview

The [2026-12-21 code review](../reviews/code-review-2026-12-21.md) lists six privacy and security defects (section 2.2,
roadmap item 0.2 plus CAT-B7 and BRW-B2). This epic fixes them. Each fix gives a rule one named owner, so that a new
caller gets the protection without knowing about it.

## Goals

- An agent cannot read, count or clear the network log of an Incognito or Tor page.
- `Authorization`, `Cookie` and `Proxy-Authorization` never follow a redirect to another origin.
- A `.env*` file, in any letter case, is never published with a board, a toolset or a site extension.
- Rendered Markdown that did not come from a local file cannot make the app window request a `file:` or network-share
  resource, through any attribute.
- Persephone never starts a program from the current folder when it looks up an executable by name.
- A page opened out of a private browser page is never written to disk, and agents get the same answer for it as for the
  private page.

## Linked Tasks

| Task | Title | Findings | Status |
|------|-------|----------|--------|
| US-2438 | Keep private pages out of the agent-readable network log | BRW-B1 (part of BRW-1) | Done |
| US-2439 | Drop credentials on a redirect to another origin | CORE-B11, MAIN-B13 | Done |
| US-2440 | One publish exclusion rule that ignores case | CAT-B7, CAT-6 | Done |
| US-2441 | One content-origin policy for rendered Markdown | EDC-B8, EDC-B9, EDC-7 | Done |
| US-2442 | Executable lookup searches PATH only | MAIN-B20 | Done |
| US-2443 | "Session only" pages for content opened out of a private page | BRW-B2 | Done |

## Decisions

- **D5** (section 6 of the review): pages opened out of a private page are allowed but never saved, with a page-level
  "session only" flag. The review's recommendation, used because the user started the work without changing it.
- **D8:** Sonnet agents investigate and implement; Opus reviews every plan and every code diff.
- BRW-1 is done only as far as BRW-B1 needs: an owner fact on each log and a separate reader for agents. The class split
  and the session request hook stay in roadmap item 2.2.

Decisions made during the work, most conservative option each:

- **US-2438:** `main.networkLog` hides every private page, also one the agent opened itself: main has no "opened by an
  agent" fact. The agent keeps `page.editor.networkRequests()` for its own pages.
- **US-2439:** the shared rule is `redirectHop` (`src/shared/http-redirect.ts`). It also serves `session-src`, a third
  follower with the same leak. Custom token headers and `Referer` still follow, as with `fetch` and curl.
- **US-2440:** the refusal now covers boards and site extensions, `.env.example` included. A `.env*` file that a catalog
  folder already tracks blocks Push and Release until the local file is deleted or renamed. The plan also found that a
  folder holding only `.env` was published by default, in lower case too.
- **US-2441:** untrusted Markdown shows Mermaid blocks as code, because Mermaid's image shape loads any address in the
  app window. An unsaved page in the Markdown editor counts as local: its text comes from the user, a script or an agent.
- **US-2442:** relative paths in `terminal.command`, `tor.exe-path` and `vlc-path` are refused. Programs the user or a
  board names (`app.proc`, `persephone.execute`, toolsets) keep their documented lookup.
- **US-2443:** a session-only page cannot be moved to another window or duplicated, has no quit prompt, and stays session
  only after Save As. An already open single-instance board that receives a private link is not marked: it is the user's
  own long-lived page. Script output of a session-only page never goes into a grouped page that holds the user's own
  document. An explicit "Add to bookmarks" on a private page still saves the bookmark, as the user asked for it.

## Notes

### 2026-12-22

- Epic created. Tasks are independent and are planned in parallel.
- Checks: see [completed.md](completed.md). Not verified by a test: "Open terminal" with a real terminal window, the Linux
  parts of US-2442, Tor pages (they share the predicate with Incognito), the `session-src` redirect path, and the
  session-only routes View Actual DOM, Open SVG, Open Image, certificate viewer, scheme hand-off, site action results and
  "Open in Persephone" of a private download.
- What stays open by design: `execute_script` and `main.script` run unsandboxed code and can reach private pages on
  purpose; a board that receives a private link may store it in its own storage.
- Two older tests were fixed on the way: Settings scroll-spy (the bundled Terminal board adds a section) and the link
  editor view-mode test (a click during a toolbar layout change).
