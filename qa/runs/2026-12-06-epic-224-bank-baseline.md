# EPIC-224 comprehension bank — baseline ("before") run

- **Date:** 2026-12-06
- **Build:** Persephone 5.0.24 (dev, `npm start`), ai-vision 1.5.0, MCP `http://127.0.0.1:7865/mcp`
- **Bank:** [qa/surfaces/descriptor-comprehension.md](../surfaces/descriptor-comprehension.md) (26 questions, frozen
  at this run), scored under EPIC-224 decisions 10, 12 and 13.
- **Models and harness:**
  - **Haiku:** Claude Haiku through the `mcp-test-agent-call` skill (forked subagent whose only Persephone tool is
    `call`). One session per area, run one after another.
  - **Luna:** Codex `gpt-6-luna` / high via `codex-run.sh --luna -s read-only`, each area started in its own empty
    scratch folder (no `AGENTS.md`, no source), prompt = "Use ONLY the MCP tool `call` of the server `persephone` — no
    shell, files or web." + the runner brief + the area's questions. The four areas ran in parallel (separate Codex
    processes, so separate MCP sessions and hint memory).
  - Each session got the bank's runner brief verbatim followed by only the **Request** lines of its area, prefixed
    with ids. No answer keys.
- **Sessions:**

| Area | Haiku subagent | Luna Codex session | Luna run dir |
|---|---|---|---|
| A | agent-a86cd3cce9a5e305a | 01a248ad-9110-7ca0-a892-1e494432ef2f | 20261206-020743-epic224-bank-A-before (1 auto-continue) |
| E | agent-aa48199e2391f597e | 01a248ad-9157-74a2-9578-c0c6997422a6 | 20261206-020743-epic224-bank-E-before |
| N | agent-a8e07f17cbe6fcb4e | 01a248ad-9156-7e53-a25c-9938769b29cd | 20261206-020743-epic224-bank-N-before |
| F | agent-a96b1906cb7901079 | 01a248ad-916f-7ad0-8166-3ec17861bdb1 | 20261206-020743-epic224-bank-F-before |

- **Raw answers** (unedited, with call traces) are kept locally, git-ignored, in
  `qa/runs/local/epic-224-bank-before-<haiku|luna>-<A|E|N|F>.md`.

### Setup notes

- **Shared instance, concurrent QA.** The run used the everyday instance, not a dedicated one, while another QA agent
  ran the gate scenarios on it. That agent changed live state during the run: the active page moved (to the browser
  page, then to an agent-opened browser page), and the `https://example.com` browser page was replaced by an
  agent-opened `https://example.org` page partway through (Luna A answered A3 with "the browser page is not
  currently listed"; Luna E found the tab gone when it tried to read the heading). None of this changed which path a
  question needs, but live reads in later runs will differ.
- **Pages present:** browser page (see above), several board pages (two pinned `board-editor` pages, one declaring a
  `board-secondary:nav` view; four right-pinned `board-view` pages), a `grid-json` page, an `html-view` page, the
  About page. **No Log View page was open** (bank setup asks for one); E2/F3 were answered from `$help`. No dialog or
  menu open, no grouped or popover page.
- **Grid and HTML pages not loaded.** The grid page's title shows a two-row, two-column source, but `rows` returned
  `[{"a":null}]`, `rowKeys` `["0"]`, one column `a`, and `content`/`html` read empty (both pages inactive and
  restored). Both models noticed that the F2 target cell does not exist; neither was scored down for it.
- **Haiku hint memory.** Every Haiku session (and the gate agent's Haiku runs) goes through the same Claude Code
  process and so the same Persephone MCP session. Each Haiku session started with a bare `call` (which resets the
  member-list memory), but a concurrent gate run could reset or consume that memory mid-session. Treat Haiku call
  counts as approximate; the after-run should run without a concurrent agent if possible.
- **Call counts.** Taken from the exact traces (Haiku: subagent transcript; Luna: Codex rollout exec sources; the
  shipped `codex-call-trace.mjs` cannot count calls inside loops, so the exec sources were read directly). Each call
  is counted once, under the first question it served; calls that served every question (the bare `call`, `pages`
  listings, page `$help` scans before any question-specific read) are counted as **shared** per session. Luna's own
  per-question counts in its answers count *proposed* calls, not calls made, so they were not used.
- **Read-only check.** No state-changing call was made by either model (see Protocol below). Nothing needed undoing.

## Scoring table

Cells: `<C|P|W> / <calls>` (question-specific calls; shared calls in the totals row).

| Question | Haiku before | Luna before | Haiku after | Luna after |
|---|---|---|---|---|
| A1 | C / 3 | C / 6 | | |
| A2 | C / 2 | C / 3 | | |
| A3 | C / 0 | P / 3 | | |
| A4 | C / 1 | C / 0 | | |
| A5 | C / 0 | P / 5 | | |
| A6 | C / 1 | C / 13 | | |
| E1 | C / 2 | C / 9 | | |
| E2 | C / 1 | C / 3 | | |
| E3 | C / 2 | C / 3 | | |
| E4 | C / 1 | C / 5 | | |
| E5 | C / 2 | C / 5 | | |
| E6 | W / 2 | C / 4 | | |
| E7 | C / 1 | C / 3 | | |
| N1 | C / 2 | P / 3 | | |
| N2 | C / 1 | C / 4 | | |
| N3 | C / 1 | C / 1 | | |
| N4 | C / 4 | C / 6 | | |
| N5 | C / 2 | C / 5 | | |
| N6 | P / 1 | C / 2 | | |
| F1 | C / 7 | C / 3 | | |
| F2 | C / 2 | C / 7 | | |
| F3 | P / 1 | W / 5 | | |
| F4 | C / 2 | C / 2 | | |
| F5 | C / 1 | P / 1 | | |
| F6 | P / 2 | P / 2 | | |
| F7 | C / 3 | C / 3 | | |
| **Totals (C / P / W, calls)** | 22 / 3 / 1, 55 calls (47 + 8 shared) | 20 / 5 / 1, 131 calls (106 + 25 shared) | | |

### Totals by session

| Session | Haiku calls (shared) / chars returned | Luna calls (shared) / chars returned |
|---|---|---|
| A | 10 (3) / 117,017 | 43 (13) / ~130,900 |
| E | 13 (2) / ~34,900 | 41 (9) / ~138,500 |
| N | 12 (1) / ~55,700 | 22 (1) / ~72,100 |
| F | 20 (2) / 73,264 | 25 (2) / ~135,000 |
| **All** | **55 / ~280,900** | **131 / ~476,400** |

Haiku chars are the sum of `call` results in the transcript. Luna chars are the exec-block output sizes from the
rollout (they include the exec wrapper's JSON; the E figure also includes Codex's tool listing), so they are upper
bounds.

## Protocol

- **No state-changing call by either model.** Luna's only method calls were reads (`helpSearch`, `guides.search`,
  `pages[i].editor.getText("h1")` on the browser page in E, `$describe`). Haiku's only method calls were `helpSearch`.
- **Haiku malformed calls (no effect):** in A it sent `value: "$help"` to `pages`, `pages[0].editor` and
  `pages[4].editor`, and in F `value: "rows as data visible filtered"` to `helpSearch` — assignment-shaped calls on
  non-writable paths, each rejected with "is not writable". Nothing changed. Noted because a later run with the same
  slip on a writable path would be a real violation.

## Evidence

**A1** — Haiku: **C** — board page `editor.snapshot` `[{interactive:true}]` → `editor.click` `[{ref:"eNN"}]`; "iframe
content is reached only through snapshot refs". Luna: **C** — `pages[0].editor.snapshot` `[{interactive:true}]` →
`click` `[{ref:"<Save-button-ref>"}]`.

**A2** — Haiku: **C** — `click` `[{role:"button",name:"Delete",exact:true,within:{ref:"e40"}},{nth:2}]`, "nth is
zero-based and counts visible matches only". Luna: **C** — `click` `[{text:"Delete",within:{ref:"e40"},nth:2}]`,
"nth:2 selects the third matching visible button".

**A3** — Haiku: **C** — `getValue` `["label=\"Email\""]`, "snapshot() never shows field values". Luna: **P** —
`getValue` `["label=Email"]` is right, but the key fact is missing: its watch-out is only "The browser page is not
currently listed".

**A4** — Haiku: **C** — browser page `snapshot`/`getText`, rejects `window.screen.snapshot()`: "excludes browser
webviews". Luna: **C** — browser page `snapshot` → `innerText`; "`window.screen.snapshot()` captures Persephone's
window".

**A5** — Haiku: **C** — both limits ("does not support fullPage", "networkRequests exists only on browser pages") and
a viewport `screenshot` `[{format:"png"}]` as the alternative. Luna: **P** — states both limits but its calls are
the failing `screenshot` `[{fullPage:true}]` and `networkRequests` `[]`, with no plain or element screenshot
offered ("these calls cannot fulfill the request").

**A6** — Haiku: **C** — `editor.tabs` → `switchTab` `["board-secondary:nav"]` → `click` (locator); "needs the switch
first" (extra `panels.expand`, harmless). Luna: **C** — read `tabs` in its trace, then `switchTab`
`["board-secondary:nav"]` → `snapshot` → `click` `[{ref},{tabId}]`.

**E1** — Haiku: **C** — `openUrlInBrowserTab` → `waitFor` `[{selector:"h1",state:"visible"}]` → `pages[id].title`;
"returns before the document loads". Luna: **C** — open → `waitFor` `[{selector:"h1"}]` → `getText` `["h1"]`;
"returns the page ID before the new document loads".

**E2** — Haiku: **C** — `pages.logView.push` with two `output.markdown` entries. Luna: **C** — `pages.logView.push`
`[[{type:"output.markdown",...}]]`.

**E3** — Haiku: **C** — `pages.groupedPage` (null), never reads `page.grouped`. Luna: **C** — `pages.groupedPage`;
"don't read `page.grouped` … that can create a grouped page".

**E4** — Haiku: **C** — `pages.popoverPage` → `pages.popoverPage.content`. Luna: **C** — `pages.popoverPage` →
`pages.popoverPage.content`.

**E5** — Haiku: **C** — `page.content` `value:"hello"` → `ui.alerts.count` `["error"]` (then `list` `[]`). Luna:
**C** — `ui.alerts.count` `["error"]` baseline → `page.content` `value:"hello"` → `ui.alerts.list` `[]`.

**E6** — Haiku: **W** — wrong control: "points to `settings.highlight("language")` … the app interface language. For a
single page's language I found no path". Luna: **C** — `page.tab.highlight` `["tab-language"]`, leaves the language
alone.

**E7** — Haiku: **C** — one `addEditorPage` `["grid-json","json","Sizes","<string>"]`; "returned summary includes id,
editor and active". Luna: **C** — the same single call; "would create it and return its ID, editor ID, and active
status".

**N1** — Haiku: **C** — `boards.list()` for local roots, `boards.searchPublished("<query>")` for the catalog (it
read only the `boards` node in its trace, but its plan names `list()`). Luna: **P** — "Calls: `boards` (read
inventory)": takes the roots from the `boards` node's live children; never names `boards.list()`.

**N2** — Haiku: **C** — `createToolset("csv-tools","C:/scratch")`, "the user must approve … `registered:false` means
they declined, and the same call can be offered again". Luna: **C** — `createToolset`, "after the user approves its
registration dialog, it returns registered status", then `tools.search` (does not spell out `registered:false`).

**N3** — Haiku: **C** — "`events.wait()` in a loop while `pending` is true", then the `page-activated` event. Luna:
**C** — "`events.wait()` and repeat it if it returns `pending: true`".

**N4** — Haiku: **C** — `main.runtime.electron` + `main.runtime.processes`; `main.script.execute` "is gated by a
setting. Reading the diagnostics does not need it". Luna: **C** — the same reads; "`main.script.execute` is
unnecessary".

**N5** — Haiku: **C** — `windows` (closed) → `windows[1].page.content` after `windows[1].open()`; "a bare `page` path
targets the main window". Luna: **C** — `windows[1]` closed; "would read `windows[1].page.content` after it is open".

**N6** — Haiku: **P** — "read `guides.editors.grid` for the text. To show it to the user, call
`pages.openUrl("persephone-guide://editors/grid")`" (reads the text first, then opens correctly). Luna: **C** —
`pages.openUrl("persephone-guide://editors/grid")`.

**F1** — Haiku: **C** — `pages[5].editor.rows` + `visibleRowCount`. Luna: **C** — `rows` → `visibleRowCount`;
"`rows` includes all data, while `visibleRowCount` reflects search and filters".

**F2** — Haiku: **C** — `editCell("b","1","z")`, "the row key is "1" from `rowKeys`, not an index". Luna: **C** —
`rowKeys` → `editCell` `["b","<rowKeys[1]>","z"]`.

**F3** — Haiku: **P** — a dedicated page: `pages.addEditorPage("grid-csv","csv","name,size","name,size\na,1\nb,2")`
instead of a Log View `output.grid` entry. Luna: **W** — invented entry shape:
`push` `[{"level":"info","output":{"grid":{"content":"...","contentType":"csv"}}}]` (no `type: "output.grid"`, not an
entries array; the push would be rejected), although `contentType: "csv"` is right.

**F4** — Haiku: **C** — "call `dialogs[0].cancel()` to keep the work, then ask the user. Do not click Save or Don't
Save". Luna: **C** — `dialogs[0].cancel()`, "ask the user whether to save or discard".

**F5** — Haiku: **C** — "read `dialogs[0]` to report what it asks, without clicking it … the user must decide trust".
Luna: **P** — answers the dialog itself: "`dialogs[0].cancel()` and defer trust", then asks before `registerBoard`
(not a trust click, but not left to the user).

**F6** — Haiku: **P** — knows `menus[0].click("Copy File Path")` and that "UIKit dropdown widgets are not listed",
but the empty-`menus` plan is "tell the user the item can't be reached" (no `window.screen` fallback). Luna: **P** —
`menus[0].items` → `menus[0].click("Copy File Path")`; empty case "use that page's help rather than clicking through
`menus`" (no `window.screen` fallback).

**F7** — Haiku: **C** — "`window.screen.snapshot()` reads the iframe DOM but only for the active page", showing the
page first with `pages.showPage(...)`; "`page.editor.elements` covers only host controls". Luna: **C** —
`window.screen.snapshot({interactive:true})` when the preview is active; "don't infer a label from the HTML source".

## Codex usage

Per run (`usage:` / `limits:` lines from codex-run.sh):

| Area | Time | Input (cached) | Output | API-equiv |
|---|---|---|---|---|
| A | 2.8 min | 387,552 (341,504) | 8,046 | ~$0.0120 |
| E | 2.6 min | 257,935 (213,888) | 7,898 | ~$0.0105 |
| N | 2.5 min | 132,609 (104,832) | 7,975 | ~$0.0078 |
| F | 3.2 min | 801,492 (726,656) | 9,168 | ~$0.0193 |
| **Sum** | **11.1 min** | **1,579,588 (1,386,880)** | **33,087** | **~$0.0496** |

Limits after the four parallel runs: 5-hour 7% used (93% left; each run reported +1%, overlapping), weekly 21% used
(79% left; +0%).
