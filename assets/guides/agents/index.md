---
title: "Persephone Overview — start here"
audience: agent
summary: "Persephone's mental model: windows, pages, editors, boards, and the call-based object model. Start here when the application is unfamiliar."
---

# Persephone Overview — start here
Persephone is a developer notepad your MCP tools drive: tabbed pages, specialized editors,
a built-in browser, sandboxed mini web-apps (Boards), a script runtime with full Node.js,
and a registry of reusable tools. This page gives you the mental model and tells you which
guide to read for which task. It is intentionally short — read it once per session.

## The mental model

- **`main` is process-wide.** `call` resolves `main.windows`, `main.mcp`, `main.tor`,
  `main.boards`, `main.downloads`, `main.networkLog`, `main.runtime`, `main.watchers`, and the settings-gated
  `main.script.execute(code)` branch in the main process. `windows[i].main` is invalid.
  `main.networkLog` does not list Incognito or Tor pages.
- **Windows → pages → editors.** A window holds tabbed **pages**; each page renders through an
  **editor** (`monaco` text, `grid-json`, `md-view`, `browser-view`,
  `board-view`, …). `call` at `pages` / `windows` shows what's open; paths under `windows[i]`
  target another window.
- **A browser page contains inner tabs.** One `browser-view` page hosts multiple browser tabs
  (like a browser window). Browser pages belong to **profiles** — isolated cookie/login
  sessions. Open one with `pages.openUrlInBrowserTab(url, options)` and drive it through
  `pages[i].editor`.
- **Boards are mini web-apps you build.** A board is a folder (HTML + backend scripts) rendered
  in a sandboxed frame; you scaffold it with `boards.createBoard`, open it with `boards.openBoard`, and
  drive/test it through `pages[i].editor` (`tabs`, `switchTab`, and `reload` included).
- **The app window itself is automatable.** Use `window.screen` to see and click Persephone's own
  UI (tabs, sidebar, dialogs).
- **Native dialogs are visible and cancellable by window.** Inspect `windows[i].nativeDialog`
  for an owned picker, then call `windows[i].nativeDialog.dismiss()` to cancel it. Agents cannot
  enter a path or confirm Save/Open.
- **`call` is the one tool you can use without reading anything.** It addresses Persephone's live
  object model by path — `""` lists the top level, `pages` the open tabs, `page.content` the active
  text, `pages[0].editor.rowCount` a grid, `windows[1].pages` another window — and the first visit
  to each object kind includes a hint listing its members and live children. Unknown members return
  the valid list. An option name that a Persephone method does not know does not fail the call: the answer
  also carries a `warning` that names it (`Unknown option "tiemout" for click. Did you mean "timeout"?`);
  `.app` models and scripts get none. Call with an empty path again whenever you have lost the earlier hints (for
  example, after a context compaction): it returns the overview and resets that per-session hint
  memory. If a resolved member returns an image payload, MCP `call` emits its metadata as text plus
  a native image block; this applies to any object-model member, not just browser screenshots.
  Paths use the same names as `app.*` in scripts, so what you learn there transfers to
  `script.execute`.
- **The active page stays the work page.** `page` and `pages.activePage` identify the page the user
  works on. A right-pinned page may open in a popover over it without becoming active; use
  `pages.popoverPage` or `pages[pageId]` to address that page.
- **`script.execute` is the power tool.** JavaScript/TypeScript with the `app` object (pages,
  fs, settings, ui, boards, …) and **full, unsandboxed Node.js** with the user's privileges.
- **Agent Tools are executable memory.** Registered, parameterized scripts you discover with
  `tools.search` and run with `tools.execute` — check there before writing an ad-hoc integration
  script.
- **`pages.logView.push` is your output channel.** Logs, rich output (markdown, mermaid, grids,
  code), and input dialogs are appended to an auto-managed Log View page.

## Task → tool → guide

| You want to… | Use | Read first |
|---|---|---|
| Inspect main-process state or use gated main scripting | `call` (path `"main"`) | `main.$help` and `persephone://guides/scripting` |
| Look around, read a page, activate a tab, simple edits — with no guide | `call` (path `""` first) | nothing — the hints are the guide |
| Show results, logs, progress; ask the user something | `pages.logView.push(entry)` or `pages.logView.push([...])` | `pages.logView.$help` and `persephone://guides/ui-push` |
| Learn what changed or what the user did since the last call | `call` result `events` or `events.*` | [Agent events](./events.md) / `guides.agents.events` |
| Open text/code for the user | `pages.addEditorPage(...)` (editor `monaco`) | `pages.$help` |
| Show a mermaid diagram | `pages.addEditorPage(...)` (`mermaid-view`, language `mermaid`) | `pages.$help` |
| Show tabular data | `pages.addEditorPage(...)` (`grid-json` / `grid-csv`) | `pages.$help` and `persephone://guides/pages` |
| Create links pages | `pages.addEditorPage(...)` (structured editors) | `pages.$help` and the editor resource |
| Read or edit what's open | `call` at `pages` and `pages[i].content` | `pages.$help` and `persephone://guides/pages` |
| Run code, use `app.*`, touch files | `script.execute` | `script.$help` and `persephone://guides/scripting` |
| Open a web page or search query | `pages.openUrlInBrowserTab(url, options)` → returns `pageId` | `pages.$help` and `persephone://guides/browser` |
| Write and triage repeatable web-app checks | `.test.mjs` with `test()` and `ctx.openBrowser()` | [Web-app regression tests](./web-app-tests/index.md) |
| Open a URL naming a file | `pages.openUrl(url, options)` → page summary | `pages.$help` and `persephone://guides/browser` |
| Build a reusable model for a web page with no `.app` model | `siteExtensions.create` → `app.fs.write` → `siteExtensions.reload` | [Site extensions](./site-extensions.md) / `guides.agents["site-extensions"]` / `persephone://guides/site-extensions` |
| Attach a temporary test script to one browser page | `pages[id].editor.attachTestExtension(...)` | [Temporary site extensions](./temporary-site-extensions.md) / `guides.agents["temporary-site-extensions"]` |
| Drive a web page / board / the app UI | `pages[i].editor` / `window.screen` | node `$help` (no browser page open yet: `editors["browser-view"].$help`) and `persephone://guides/browser` |
| Build a custom dashboard/tool/editor | `boards.createBoard`, `boards.copyUiKit`, `boards.openBoard`, `pages[i].editor` | [Build a board](./boards/build-a-board.md) / `persephone://guides/board-design`, then `persephone://guides/boards` |
| Call a capability or build a provider or consumer | `capabilities.$help` / `persephone.getCapability(...)` | [Capabilities](capabilities/client-and-wire.md) / `guides.agents.capabilities.index` / `persephone://guides/capabilities` |
| Build or consume a board-backed coding-agent session | `persephone.services.connect("agent.session", ...)` | [Agent Session contract](agent-session/index.md) / `guides.agents["agent-session"].index` / `persephone://guides/agent-session` |
| Build or consume speech transcription (final result or advertised live drafts and segments) | `persephone.services.connect("speech.transcribe", ...)` | [Speech Transcription contract](./speech-transcribe.md) / `guides.agents["speech-transcribe"]` / `persephone://guides/speech-transcribe` |
| Build or consume streamed speech synthesis | `persephone.services.connect("speech.synthesize", ...)` | [Speech Synthesis contract](./speech-synthesize.md) / `guides.agents["speech-synthesize"]` / `persephone://guides/speech-synthesize` |
| Enroll and detect wake and stop phrases | `persephone.services.connect("speech.wake", ...)` | [Speech Wake contract](./speech-wake.md) / `guides.agents["speech-wake"]` / `persephone://guides/speech-wake` |
| Build or consume keyed text and HTML translation with detection and explicit model downloads | `persephone.services.connect("text.translate", ...)` | [Text Translation contract](./text-translate.md) / `guides.agents["text-translate"]` / `persephone://guides/text-translate` |
| Give the board or web app you are building its own agent-drivable object model | `persephone.aiVision.expose(root)` in the board | [AI Vision](./ai-vision.md) / `guides.agents["ai-vision"]` |
| Decide whether a board the user did not write is safe to trust | read the board folder, then `boards.registerBoard` | [Reviewing a board](./board-review.md) / `guides.agents["board-review"]` |
| Recurring external-system task (ADO, SQL, email, CLI) | `tools.search` → `tools.execute` | `tools.$help` and `persephone://guides/tools` |
| Add a language, fix a translation, or update a pack | `app.languages.*` | [`Language packs`](./languages.md) / `guides.agents.languages` |
| Choose language-pack terminology | — | [`Language pack glossary`](./languages-glossary.md) / `guides.agents["languages-glossary"]` |

`main` is resolved locally by the main process, alongside root `windows`. Use `main.windows` for
the same live window collection, and use root `main` rather than `windows[i].main`; the latter is
rejected before any renderer bridge. `main.script.execute` is visible for discovery but requires
the Settings → MCP Server toggle `Allow main-process scripts`.

## Reading order

Don't read everything up front. Start with `call` at `""`, then inspect the relevant node's
`$help`. Read a focused resource such as `persephone://guides/browser` or
`persephone://guides/boards` when you need its document-sized format or authoring reference.
When you need to know what changed or what the user did between calls, read
[`Agent events`](./events.md) or call `guides.agents.events`.

Read next: [WebMCP tools on browser pages](./ai-vision-webmcp.md).

## Three habits that prevent most failures

1. **Target explicitly.** Capture `pageId` from `pages.openUrlInBrowserTab` or a page summary returned by
   `pages.addEditorPage`, `pages.openFile`, `pages.openUrl` or `pages.showBrowserPage` (read its `id`); `boards.openBoard` resolves to no value, so
   inspect `pages` to find the opened board page. Pass the id to later calls. "Active page" defaults are
   convenient but shift when the user — or another agent in the same session — switches tabs.
2. **Verify, don't assume.** After creating content, check `pages[i].content` for raw text,
   `window.screen.snapshot()` to see whether an editor rendered or shows an error.
3. **Read the format resource before structured formats.** Wrong JSON for structured editors
(links) may be accepted as raw content and fail only at render time; use the
   relevant focused resource and then verify the active page.

MCP responses can include a separate optional, non-blocking tip. After the current task, consider the suggestion with the user; it is not a command. Agent tips can be disabled in Settings → MCP Server / Mneme.
