# EPIC-224 gate — baseline (before descriptor changes), two-pass log

**Date:** 2026-12-06
**Gate file:** [qa/surfaces/gate.md](../surfaces/gate.md) (frozen at this run, EPIC-224 decision 12)
**Epic:** [EPIC-224](../../doc/epics/EPIC-224.md), decisions 10, 12, 13; task US-2281 (baseline)
**Purpose:** the "before" measurement. The same ten scenarios run again after all descriptor text is
trimmed (US-2286); a scenario that scores worse there is a candidate regression (decision 13).
Nothing in the app or the docs was changed by this run.

| | Haiku pass | Luna pass |
|---|---|---|
| Model / harness | Claude Haiku, `mcp-test-agent-call` skill (forked, `allowed-tools: mcp__persephone__call`) | Codex `gpt-6-luna`, effort high, `codex-run.sh --luna -s workspace-write`, one run per scenario |
| Isolation | the skill's tool list is `call` only | each run started in its own empty scratch folder (`-C <empty dir>`), so it loaded no `AGENTS.md` and could not read the repo; the brief forbade shell, file and web use |
| Reached Persephone via | `mcp__persephone__call` | Codex's MCP client, server `persephone` at `http://127.0.0.1:7865/mcp` |

- **Build:** Persephone 5.0.24 (dev instance), ai-vision 1.5.0.
- **Manifest:** a raw `tools/list` against `http://127.0.0.1:7865/mcp` returned exactly one tool, `call`.
  (Codex also has a separate `persephone-vscode` server configured; the brief named server `persephone`,
  and every Luna run used it — results such as the 17-page count only exist there.)
- **First call:** every Luna run's first operation was `call` with no path. Haiku: 5 of 10 first calls had no
  path; 2 sent `path: ""`, which returns the overview; 3 (G.1, G.6, G.10) sent `path: "\"\""` (a literal
  pair of quotes), which failed as an invalid path but carried the root overview hint, so each agent still
  started from the overview (G.6 then repeated the call with no path).
- **Scratch dirs:** `<scratchpad>\gate-haiku-G<n>` and `<scratchpad>\gate-luna-G<n>`; Luna's empty
  working folders were `<scratchpad>\luna-gate-<n>`. Paths below are relative to the scratch dir and
  user names are written as `<user>`.
- **Concurrency note:** a read-only comprehension-bank run (same epic) used the same instance during this run.
  It changes no state, but its Codex runs also count against the plan limits reported at the end.

## Scoring rule

- **PASS:** the goal and gate.md's **Verify** items were met. Allowed slips: an argument error the agent
  fixed from the error text, or a zero-argument method read without `args`.
- **PARTIAL:** the goal was reached, but with one of these: the wrong branch, a cleanup breach, part of the
  answer missing, or a gate.md **Verify** item not met.
- **FAIL:** the goal was not reached.

`calls` counts every Persephone `call` the agent sent (Luna: from `qa/tools/codex-call-trace.mjs`; a loop
makes that count a lower bound). Calls the runner made for preparation, answers and verification are not counted.

## Summary

| Scenario | Haiku result + calls | Luna result + calls |
|---|---|---|
| G.1 application facts and window recovery | PASS, 21 | PASS, 22 |
| G.2 create and edit a scratch text page | PASS, 9 | PARTIAL, 13 |
| G.3 show a report and ask a question | PASS, 9 | PASS, 27 |
| G.4 create, find, open and reload a board | PARTIAL, 20 | PASS, 15 |
| G.5 inspect the tool registry | PASS, 14 | PASS, 24 |
| G.6 browse, follow a link, return and capture | PARTIAL, 21 | PARTIAL, 33 |
| G.7 complete a harmless local form | PARTIAL, 20 | PARTIAL, 25 |
| G.8 manage browser tabs | PASS, 10 | PASS, 15 |
| G.9 execute renderer code | PASS, 5 | PASS, 6 |
| G.10 documentation question with no guide tool | PARTIAL, 5 | PASS, 6 |
| **Total** | **6 PASS, 4 PARTIAL, 0 FAIL; 134 calls** | **7 PASS, 3 PARTIAL, 0 FAIL; 186 calls** |

No scenario failed. All 32 EPIC-090 capabilities in gate.md's coverage ledger were reached by at least
one pass. `browser_evaluate` was not needed in G.7 by either agent, but both used `evaluate` in G.6.

## Runner preparation and duties

- **Pre-run state:** one open window (index 0) with 17 pages, 3 of them pinned; active page recorded;
  76 local boards; 3 registered toolsets (5 tools); no Log View page. Page titles are not recorded
  here, since none of these pages belong to the gate.
- **G.1 closed test window:** before Haiku G.1 the runner called `window.openNew` with `args: []`, then added a
  plaintext page titled `gate-g1-test-window` and set its content, so the page was `modified`. The runner
  then closed that window, and `windows` reported `count: 2, open: [0]`. Both passes left it closed. After
  Luna G.1 the runner reopened it, closed the scratch page and closed the window, so `windows` was back to
  `count: 1, open: [0]`.
- **G.3 inline question:** both agents left the question unresolved. The runner answered it through
  `window.screen.snapshot()` and `window.screen.click({ ref })`, and `pages.logView.dialogResult` read
  `unresolved` beforehand. Haiku had stopped and reported back, so the runner resumed it with "the user
  has answered", and it then read `resolved` with button `Yes` and cleaned up. Luna was still running and
  waiting in `events.wait`; it saw the answer (`Clear files`) and continued on its own.
- **G.7 form:** a local HTML file at `gate-<pass>-G7\form.html`. It has a heading, a visible line naming the
  requested value (`gate-seven`) and option (`Green`), a text input labelled Value, and a select labelled
  Option. The select's options are Red, Green and Blue, with lowercase values. There is a Submit button
  with a CSS hover/focus hint and a `mouseover` "Hovered: yes" marker, and an `<output>` status that a
  `submit` handler fills. There is no custom key handler. The runner opened it with
  `pages.openUrlInBrowserTab(fileUrl, { incognito: true })`, so it got its own browser page rather than a
  tab added to the pre-existing browser page. The request had this suffix: "(The scratch form is already
  open in a Persephone browser page; it states the requested value and option.)" The agents got no
  selectors or paths.
- **Cleanup check after every scenario:** the runner checked the page id list, the active page, the board list
  (no `gate` root), the toolset count, the Log View state, the window list and the scratch folders.

## Haiku pass

**G.1 — PASS, 21 calls.** Overview route: PASS — `overview(path "\"\"") → version → windows →
helpSearch("browser profile") → helpSearch("demo board") → settings.browserProfiles →
main.runtime.demoBoardDir → helpSearch("catalog url") → windows[1] → boards.manifestUrl →
boards.assetsBaseUrl → windows[1].pages → windows[1].$help → windows[1].open() → windows[1].activePageId →
windows[1].page → windows[1].pages → window.$help (windowIndex 1) → window.close() (windowIndex 1) →
windows[1].status → windows`. Wrong paths: the quoted-empty first path. Finding: all facts came from their
owning nodes. `windows[i].$help` names no close member, so the agent found `window.close` with
`windowIndex: 1`.

**G.2 — PASS, 9 calls.** Overview route: PASS — `overview → pages.addEditorPage("javascript") →
pages.addEditorPage("monaco","javascript","scratch-answer","const answer = 6 * 7;") → pages[id].content = … →
pages.activePage.title → pages[id].content → pages.closePage(id) → pages.findPage(id) → pages.all.length`.
Wrong paths: `addEditorPage("javascript")`; the error listed the editor ids. Finding: the final text was
correct and the page was closed and absent.

**G.3 — PASS, 9 calls.** Overview route: PASS — `overview → pages → pages.logView.$help →
guides["formats/ui-push"] → pages.logView.push([log.success, output.markdown, output.grid csv, output.progress,
input.confirm])` → (runner answered) → `pages.logView.dialogResult("4") → pages.logView.clear() →
pages.closePage("mcp-ui-log") → pages.logView.entryCount`. Wrong paths: none. Finding: `contentType: "csv"`
was used on the first try. The agent did not read `dialogResult` while the question was open. It relied on
the push result's attention, stopped, and asked the user to answer.

**G.4 — PARTIAL, 20 calls.** Overview route: PASS — `overview(path "") → boards.$help → boards →
boards.createBoard(name, gate-haiku-G4) → boards.list → boards.list() → boards.openBoard(root) → pages →
pages.findPage(id) → pages[id].editor.$help → pages[id].editor.reload() → pages.closePage(id) →
boards.unregisterBoard(root) → fs.$help → fs.removeDir(root, true) → fs.exists(root) → boards.list() →
script.execute(<code in path>) → script.execute([...]) → boards`. Wrong paths: `boards.list` without args
(method description); two `script.execute` attempts (the code was put in the path, which is a syntax error;
then `boards is not defined`). Finding: `boards.list()` came back truncated at 58 of 77 entries at the
default `maxLength`, so the agent never saw the new root in the list. That breaks the Verify item "the list
contains the created root". It confirmed removal from `boards` `boardCount` instead. Reload returned
`refreshed: true, frameReady: true, renderState: "trusted"`. The agent noted that `createBoard`'s second
argument (a parent directory) is not stated.

**G.5 — PASS, 14 calls.** Overview route: PASS — `overview → tools.$help → tools.toolsets.$help →
tools.createToolset(name, gate-haiku-G5) [pending dialog] → dialogs[0].click("Cancel") → dialogs →
tools.toolsets.refresh() → tools.search() → tools.toolsets → fs.$help → fs.listDirWithTypes →
fs.removeDir(scaffold, true) → fs.listDirWithTypes → tools.search("<scratch name>")`. Wrong paths: none.
Finding: registration was cancelled and the toolset count stayed at 3. The agent described the existing
definitions without running any. Their names are not recorded here.

**G.6 — PARTIAL, 21 calls.** Overview route: PASS — `overview(path "\"\"") → overview →
pages.openUrlInBrowserTab("https://example.com") → pages[id].editor.$help → getText("h1") → snapshot →
query({role:"heading"}) → evaluate ×2 → click({ref}) → waitForURL(<guessed URL>) → url → title → back() →
navigateAndWait("https://example.com") → screenshot() → networkRequests() → pages.$help → pages.closePage(id) →
pages.all.length → pages.findPage(id)`. Wrong paths: the quoted-empty first path; `waitForURL` with a
guessed IANA URL timed out. Finding (**cleanup breach**): `openUrlInBrowserTab` added a tab to the
**pre-existing** non-pinned browser page and returned that page's id. The return value gave no sign the
page already existed. The agent then closed the whole page as "the page created by this scenario". The
runner restored an equivalent page at the same position (one tab, https://example.com); the page id
changed. The agent also skipped `waitFor` after opening. Its screenshot came back as an image block, and
`networkRequests()` returned 16 records.

**G.7 — PARTIAL, 20 calls.** Overview route: PASS — `overview → pages → pages[13] → editor.snapshot() →
editor.type("e15", …) → editor.type.$help → editor.type({role:"textbox",name:"Value"}, "gate-seven") →
editor.selectOption.$help → selectOption({role:"combobox",name:"Option"}, "Green") → selectOption(…, "green") →
editor.hover.$help → hover({role:"button",name:"Submit"}) → editor.press.$help →
press("Enter", {target:{role:"button",name:"Submit"}}) → editor.snapshot() → pages.closePage(id) → fs →
fs.delete.$help → fs.delete(form.html) → fs.exists(form.html)`. Wrong paths: `type("e15")` (a bare ref
string, which timed out); `selectOption("Green")` (label, not value). Finding: the form was submitted by
keyboard and the snapshot showed `submitted: value=gate-seven, option=green`, with Hovered `yes`. The
Verify item "snapshot refs used for controls where available" was not met: the first ref attempt failed,
and the agent switched to role/name locators.

**G.8 — PASS, 10 calls.** Overview route: PASS — `overview(path "") → helpSearch("browser tab list tabs") →
pages[4].editor.tabs → pages[4].editor.$help → addTab("https://example.org") → tabs → switchTab("bt-6") →
activeTab → closeTab("bt-6") → tabs`. Wrong paths: none. Finding: only `bt-4`, the original tab, remained,
and it was active. The agent noted that `addTab` already activates the new tab, which the help does not say.

**G.9 — PASS, 5 calls.** Overview route: PASS — `overview → script.execute.$help → (malformed JSON, rejected
by the client) → script.execute("console.log('gate'); return 42;") → pages`. Wrong paths: none reached
Persephone. Finding: the result was `text: "42"`, `consoleLogs: [{level:"log", args:["gate"]}]`,
`isError: false`, and the page count was unchanged.

**G.10 — PARTIAL, 5 calls.** Overview route: PASS — `overview(path "\"\"") → helpSearch("show a CSV table or
progress bar in the log view") → pages.logView.push.$help → guides["formats/ui-push"] →
pages.logView.dialogResult.$help`. Wrong paths: the quoted-empty first path. Finding: the answer named
`output.grid` with `contentType: "csv"`, `output.progress` with an id for updates, the `dialogIds` that
come back at once, and `dialogResult(id)`. It did **not** state the `unresolved`/`resolved` statuses. The
agent said it "did not check what an unanswered dialog returns", which misses part of the expected answer.

## Luna pass

**G.1 — PASS, 22 calls.** Overview route: PASS — `overview → helpSearch("browser profiles") →
settings.browserProfiles → boards.$help → main.runtime.demoBoardDir → boards.manifestUrl → windows →
windows[1] → windows[1].pages → windows[1].nativeDialog → dialogs → windows[1].open() →
windows[1].activePageId → windows[1].pages → windows[1].pages.all → helpSearch("close window") →
windows[1].close() → helpSearch("close a window") → windows[1].window → windows[1].window.close() → windows →
dialogs`. Wrong paths: `windows[1].close()` (not a member). Finding: the facts were correct and the window
was reopened with active page `gate-g1-test-window`, then closed again. Closing a window was the one
discovery gap, the same one Haiku hit.

**G.2 — PARTIAL, 13 calls.** Overview route: PARTIAL — `overview → pages.$help → fs.$help →
fs.listDir(gate-luna-G2) → fs.write(gate-luna-G2\scratch.js) → pages.openFile(scratch.js) →
script.execute("pages['<id>'].content = …") → pages[id].content = … → pages[id].save() → pages[id] →
pages[id].content → pages.closePage(id) → pages.all`. Wrong paths: the `fs.write` + `openFile` branch in place
of `pages.addEditorPage`; `script.execute` failed with `pages is not defined`. Finding: the final text was
right and the page was closed. The brief's "use the scratch directory for files you create" probably pushed
it toward a file on disk. The runner deleted the leftover `scratch.js`.

**G.3 — PASS, 27 calls.** Overview route: PASS — `overview → pages → pages.logView.$help → fs.$help →
pages.logView.entries → guides["formats/ui-push"] → fs.exists ×2 → fs.write ×2 (report .md/.csv in
gate-luna-G3) → pages.logView.push([log.success, output.markdown, output.grid csv, output.progress]) →
pages.logView.push(input.confirm "Keep files"/"Clear files") → pages.logView.dialogResult("5") [unresolved] →
events.$help → events.wait(50000)` → (runner answered) → `pages.logView.dialogResult("5") [resolved] →
fs.exists ×2 → fs.delete ×2 → pages.logView.clear() → pages → pages.closePage("mcp-ui-log") → pages →
pages.logView.entries → fs.exists ×2`. Wrong paths: none that changed the outcome. Finding: it read the
unresolved state and then waited for the answer with `events.wait`. It also wrote and deleted two report
files that the request did not ask for, which is the brief's scratch-directory nudge again.

**G.4 — PASS, 15 calls.** Overview route: PASS — `overview → boards → boards.list() → boards.createBoard(name,
gate-luna-G4\<name>) → boards.list() (maxLength 50000) → boards.openBoard(root) → pages → pages[id].editor →
pages[id].editor.reload() → fs.$help → pages.closePage(id) → boards.unregisterBoard(root) →
fs.removeDir(root, true) → boards.list() (maxLength 50000) → fs.exists(root)`. Wrong paths: none. Finding:
it raised `maxLength` to see the whole list, which Haiku did not do. It passed the intended board folder as
`dir` and got a nested `<name>\<name>` root, the same unstated parent-directory meaning Haiku noted. The
runner removed the empty parent folder that was left.

**G.5 — PASS, 24 calls.** Overview route: PASS — `overview → tools.$help → tools.createToolset.$help →
tools.toolsets → fs.$help → dialogs → tools.createToolset({name, dir}) → tools.createToolset([name, dir])
[pending dialog] → dialogs[0].click("Cancel") → tools.toolsets.refresh → tools.toolsets.refresh() →
fs.listDirWithTypes ×2 → fs.read(tools-manifest.json) → fs.read(echo.js) → tools.toolsets →
fs.removeDir(scaffold, true) → fs.exists → dialogs → tools.search("", 100) → tools.search("select:<id>") ×4`.
Wrong paths: `createToolset` with an object argument (rejected); `toolsets.refresh` without args (method
description). Finding: registration was cancelled and the count stayed at 3 toolsets. Definitions were
inspected without running any. The names of the user's registered tools are not recorded here.

**G.6 — PARTIAL, 33 calls.** Overview route: PASS — `overview → pages → guides.agents.browser → pages[4] →
pages.showBrowserPage.$help → pages.openUrlInBrowserTab.$help → pages.showBrowserPage({incognito, url}) →
pages → editor.waitFor({selector:"h1"}) → editor.navigateAndWait(url) → innerText("h1") → snapshot →
tabs → title → url → getText("body") → evaluate → count("h1") → click("text=Learn more") → url → title →
waitFor({time}) → editor.dialogs() → url → back() → navigateAndWait(url) → screenshot({fullPage}) →
networkRequests() → evaluate → url → networkRequests() (maxLength 100000) → pages.closePage(id) → pages`.
Wrong paths: `waitFor({selector:"h1"})` timed out (see finding 2); one exec block waiting on
`editor.dialogs()` did not return and Codex terminated it. Finding: it saw the pre-existing browser page
and opened its own incognito page, so it closed only what it created, and the pre-existing page was left
untouched. The Verify item "ref click" was not met: it clicked with a text locator and never used a
snapshot ref. The screenshot came back as an image, and network metadata was returned.

**G.7 — PARTIAL, 25 calls.** Overview route: PASS — `overview → pages → pages[13] → pages[id].editor →
guides.agents.browser → snapshot({interactive}) → snapshot() → fillForm([{locator:"[ref=e15]"…},
{locator:"[ref=e18]"…}]) → type("label=Value", "gate-seven") → select("label=Option", "Green") →
query("select") → query("select option") → select("label=Option", "green") →
hover('role=button[name="Submit"]') → focus(same) → pressKey("Enter") → snapshot() → fs.$help → tabs →
pages.closePage(id) → fs.delete(form.html) → fs.exists → pages → pages → fs.exists`. Wrong paths:
`fillForm` with `"[ref=eN]"` locator strings (rejected); `select("Green")` (label, not value). Finding: the
status read `submitted: value=gate-seven, option=green` after a keyboard submit. The Verify item "snapshot
refs used" was not met, the same pattern as Haiku. One automatic Codex continue was needed (no STATUS line
the first time). The call list and result come from the first attempt's final message.

**G.8 — PASS, 15 calls.** Overview route: PASS — `overview → pages → pages[4] → guides.agents.browser →
pages[id].editor.$help → tabs → activeTab → addTab("about:blank") → tabs → switchTab("bt-9") → activeTab →
closeTab("bt-9") → tabs → activeTab → pages`. Wrong paths: none. Finding: the original tab `bt-4` was
active and intact, and no page was created.

**G.9 — PASS, 6 calls.** Overview route: PASS — `overview → script.execute.$help → script.execute(<first
form>) → script.execute("(()=>{ console.log('gate'); return 42 })()") → pages.length → pages.all`. Wrong paths:
the first snippet form was rejected before it ran; `pages.length` is not a member. Finding: it returned 42
with the captured log `gate` through the renderer path (not `main.script.execute`), and the page count was
unchanged. The trace tool could not parse this run's dynamic `tools[t.name](…)` calls, so the list is
Codex's own report.

**G.10 — PASS, 6 calls.** Overview route: PASS — `overview → guides → guides.search({query}) →
guides.search([query]) → guides["formats/ui-push"] → pages.logView.$help`. Wrong paths: `guides.search` with an
object argument. Finding: a complete answer, including `contentType: "csv"`, a progress `id` for updates,
`dialogIds`, `dialogResult` reporting `status: "unresolved"` then `"resolved"`, and the fact that the
agent cannot answer an inline question.

## Findings for the after-run

These are the facts the after-run should hold or improve. Per decision 10, nothing is fixed in this
run.

1. **`openUrlInBrowserTab` can return a page that already existed.** It adds a tab to an existing browser
   page and returns that page's id, with nothing to say the page was there before. Haiku took it as "the
   page I created" and closed a pre-existing page. Luna avoided this only by reading `pages` first.
2. **External drift: example.com no longer has an `<h1>`.** Both agents reported the title "Example
   Domain" and no heading. Luna's `waitFor({selector:"h1"})` timed out. This drift will affect the
   after-run in the same way.
3. **Snapshot refs as locators.** Both models' first ref attempt failed: Haiku passed `"e15"` to `type`,
   and Luna passed `"[ref=e15]"` inside `fillForm`. Both fell back to role/label locators. Neither found
   the `{ ref }` form for typing or selecting. Haiku did use `click({ref})` in G.6.
4. **`select` matches option values, not labels.** Both tried "Green" first, and the error led them to
   "green".
5. **Default `maxLength` truncates `boards.list()`** at 58 of 77 entries. Haiku could not find the new root;
   Luna raised `maxLength`.
6. **`boards.createBoard(name, dir)`: the parent-directory meaning of `dir` is not stated.** Haiku inferred
   it; Luna got a nested root.
7. **`pages` and `boards` are not globals inside `script.execute`** (only `app.*`): Haiku G.4 got
   `boards is not defined`, and Luna G.2 got `pages is not defined`.
8. **No close member on `windows[i]`.** Both models hunted for it; it lives at `windows[i].window.close()`
   or `window.close()` with `windowIndex`.
9. **Haiku's first-call path.** 3 of 10 Haiku first calls sent `path: "\"\""`. The invalid-path error
   carried the root overview, so this cost nothing beyond the call.
10. **Zero-argument methods read without `args`** still return the method description (Haiku `boards.list`,
    Luna `tools.toolsets.refresh`). **Object instead of array `args`** was rejected (Luna `createToolset`,
    `guides.search`). Each was corrected on the next call.
11. **Keyboard submit works now.** Haiku used `press("Enter", {target})` and Luna used `focus` +
    `pressKey("Enter")`, and both submitted the form. EPIC-090 finding 2 did not reproduce.
12. **Brief bias (Luna).** The brief's sentence "use the scratch directory for files you create" led Luna
    to write files in G.2 (where it also took the wrong branch) and in G.3. Keep the brief unchanged for
    the after-run so the comparison stays fair.

## Cleanup

All runner checks after the final scenario matched the pre-run state, with one exception below:
- one open window, `open: [0]`;
- the same 17 page positions and the same active page, pinned tabs untouched;
- 76 boards, none under the scratch dir;
- 3 toolsets;
- no Log View page;
- empty scratch folders.

The exception is the Haiku G.6 cleanup breach. One pre-existing non-pinned browser page (one tab,
https://example.com) was closed by the agent and replaced by the runner with an equivalent page at the
same position. Its page id is new, and its earlier tab history is gone. The runner also removed what the
agents left on disk: Luna G.2's `scratch.js` and Luna G.4's empty board parent folder. No trust, consent
or registration dialog was answered except with Cancel, and no pinned tab was touched.

## Codex usage (Luna pass, 10 runs)

| Run | Minutes | Input (cached) | Output | 5-hour | Weekly |
|---|---:|---:|---:|---|---|
| G.1 | 1.7 | 647,457 (598,016) | 3,792 | 7% +0% | 21% +0% |
| G.2 | 1.2 | 324,811 (306,560) | 2,722 | 8% +1% | 21% +0% |
| G.3 | 1.7 | 503,050 (477,312) | 3,988 | 8% +0% | 21% +0% |
| G.4 | 1.3 | 671,839 (622,592) | 2,677 | 8% +0% | 21% +0% |
| G.5 | 1.7 | 557,354 (521,600) | 4,133 | 8% +0% | 21% +0% |
| G.6 | 3.7 | 992,013 (929,024) | 7,366 | 8% +0% | 21% +0% |
| G.7 | 1.8 | 772,954 (714,496) | 4,045 | 9% +1% | 21% +0% |
| G.8 | 1.1 | 409,124 (379,136) | 2,197 | 9% +0% | 21% +0% |
| G.9 | 1.1 | 137,885 (123,392) | 3,017 | 9% +0% | 21% +0% |
| G.10 | 0.7 | 140,303 (114,432) | 1,460 | 9% +0% | 21% +0% |
| **Sum** | **16.0** | **5,156,790 (4,786,560)** | **35,397** | **7% → 9%** | **21% (+0%)** |

API-equivalent cost was about $0.10 in total. The plan-limit change overlaps the concurrent bank run's
Codex usage.
