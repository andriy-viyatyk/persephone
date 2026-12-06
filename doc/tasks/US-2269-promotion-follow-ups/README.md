# US-2269: Promotion follow-ups (tracking)

## Status

**Status:** Planned — tracking only
**Priority:** Low
**Created:** 2026-12-02

## Goal

Track what was left open when [US-2265](../completed.md) (Promote Persephone) closed on 2026-12-02: submissions
waiting for maintainers, two small actions for the user, and optional promotion ideas. Close this task when the
waits are resolved and the optional ideas are either done or dropped.

## Background

US-2265 listed Persephone and ai-vision in MCP directories and awesome lists, set GitHub topics and Website links on
the four repos, added `llms.txt` to the site, refreshed the article "One tool, not hundreds"
(https://andriy-viyatyk.github.io/ai-vision/mcp-at-scale/) and republished it on dev.to
(https://dev.to/andriyviyatyk/one-tool-not-hundreds-mcp-for-large-apps-32n). Its full summary, including what was
skipped and why, is the US-2265 row in [`completed.md`](../completed.md).

Rules carried over from US-2265:

- The user publishes. The agent prepares PRs, posts and forms; the user reviews and clicks Submit/Publish/Create.
- Hacker News is out (Show HN refused for a new account; HN bans AI-written text). No second Reddit post about
  ai-vision.
- dev.to and Hashnode posts disclose AI help. The dev.to account uses the basic Markdown editor: front matter
  `published: true` + **Save changes** publishes; large animated GIFs are shrunk by dev.to's image proxy, so use a
  still image linked to the site's MP4.

## Implementation Plan

### 1. Waiting on others — check now and then

- [ ] awesome-mcp-servers PR https://github.com/punkpeye/awesome-mcp-servers/pull/21275 merged (bot check passed)
- [ ] awesome-mcp-devtools PR https://github.com/punkpeye/awesome-mcp-devtools/pull/514 merged (ai-vision,
      section Libraries; the list merges in bursts)
- [ ] awesome-claude-code issue https://github.com/hesreallyhim/awesome-claude-code/issues/3773 reviewed (bot
      validation passed; maintainer reviews best effort)
- [x] Glama TDQS rating of the `call` tool finished — **A, 4.7/5**, scored 2026-11-30 (Disambiguation 5, Naming 5,
      Tool Count 3 — one tool is "borderline thin" but judged deliberate, Completeness 5); the score badge reads
      "rated A" (https://glama.ai/mcp/servers/andriy-viyatyk/persephone/score)

### 2. Small actions for the user

- [ ] Turn on **Auto-Release** on Glama's Releases tab, so every GitHub release is rebuilt and re-checked
- [ ] Commit the ai-vision npm keywords (`mcp`, `model-context-protocol`, `ai-agents`, `llm-tools`, `tool-calling`,
      uncommitted in `C:\projects\ai-vision\package.json`); they reach npm with the next ai-vision publish

### 3. Optional ideas — do or drop

- [ ] Hashnode copy of "One tool, not hundreds" (same Markdown, canonical to the site page)
- [ ] Article: WebMCP (`document.modelContext`) in a desktop browser — agents call page tools instead of clicking
      screenshots (the only organic third-party reply so far was about this)
- [ ] Article: boards — agent-built HTML/JS viewers instead of hand-written tool UIs
- [ ] Newsletter pitches (two sentences + link): Console.dev, JavaScript Weekly, TLDR
- [ ] `persephone-boards`: starter template, 5–10 "good first issue" board ideas, CONTRIBUTING.md
- [ ] MCP Discord `#showcase`: a demo with a concrete question that invites critique (user's own words)
- [ ] Keep the site's `public/llms.txt` current when site pages are added or renamed

## Concerns

- Nothing here changes Persephone's code. A maintainer may ask for changes on a PR; answer it then.
- Site media (the article's MP4/GIF/JPG) is not in git; it comes from the site repo's `media` release
  (`npm run media`).

## Acceptance Criteria

- [ ] Every item above is done, or marked dropped with a reason

## Files Changed

| File | Change |
|---|---|
| `doc/tasks/US-2269-promotion-follow-ups/README.md` | This tracking document |
| `doc/active-work.md` | Planned entry |

No application source changes.
