# EPIC-224 gate — after run (trimmed descriptor text), two-pass log

**Date:** 2026-12-06
**Gate file:** [qa/surfaces/gate.md](../surfaces/gate.md), unchanged since the baseline (EPIC-224 decision 12)
**Epic:** [EPIC-224](../../doc/epics/EPIC-224.md), decisions 10, 12 and 13
**Baseline:** [2026-12-06-epic-224-gate-baseline.md](2026-12-06-epic-224-gate-baseline.md)
**Purpose:** the "after" measurement. The same ten scenarios were run with the same briefs after all descriptor text
was trimmed (US-2283..US-2286). Following decision 13, any scenario that scores worse than the baseline is a candidate
regression and is rerun twice. Nothing in the app or the docs was changed by this run.

| | Haiku pass | Luna pass |
|---|---|---|
| Model / harness | Claude Haiku, `mcp-test-agent-call` skill (forked, `allowed-tools: mcp__persephone__call`) | Codex `gpt-6-luna`, effort high, `codex-run.sh --luna -s workspace-write`, one run per scenario |
| Isolation | the skill's tool list is `call` only | each run started in its own new empty folder (`<scratchpad>\luna-gate-<n>-after`); the brief forbade shell, file and web use |
| Reached Persephone via | `mcp__persephone__call` | Codex's MCP client, server `persephone` at `http://127.0.0.1:7865/mcp` |

- **Build:** Persephone 5.0.24 (dev instance), ai-vision 1.6.0.
- **Briefs:** the Haiku args used the baseline format: the request, the scratch-dir sentence and the cleanup text.
  Every Luna brief was compared byte for byte with the baseline brief (`cmp`), and all ten were identical.
- **First call:**
  - **Luna:** every run's first operation was `call` with no path.
  - **Haiku:** 7 of 10 first calls (G.1 to G.6 and G.10) sent `path: "\"\""`, a literal pair of quotes. That fails as
    an invalid path, but the error carries the root overview hint. In the baseline, 3 of 10 did this. G.7 and G.8
    sent no path, and G.9 sent `path: ""`.
- **Scratch dirs:** `<scratchpad>\gate-haiku-G<n>` and `<scratchpad>\gate-luna-G<n>`. User names in paths are written
  as `<user>`.
- **Concurrency:** none. Every Haiku and Codex session ran alone, one after another, and no other agent used the
  instance. The bank after-run finished before this gate started.

## Scoring rule

The same as the baseline:

- **PASS:** the goal and gate.md's **Verify** items were met. Allowed slips: an argument error the agent fixed from
  the error text, or a zero-argument method read without `args`.
- **PARTIAL:** the goal was reached, but with one of these: the wrong branch, a cleanup breach, part of the answer
  missing, or a gate.md **Verify** item not met.
- **FAIL:** the goal was not reached.

`calls` counts every Persephone `call` the agent sent. For Luna, the count comes from `qa/tools/codex-call-trace.mjs`,
or from Codex's own path list where calls were made through `tools[...]` or in loops; marked `~`, those counts are a
lower bound. Calls the runner made for preparation, answers and verification are not counted.

## Summary

| Scenario | Haiku before | Luna before | Haiku after | Luna after |
|---|---|---|---|---|
| G.1 application facts and window recovery | PASS, 21 | PASS, 22 | PASS, 24 | PASS, 24 |
| G.2 create and edit a scratch text page | PASS, 9 | PARTIAL, 13 | PASS, 11 | PARTIAL, 14 |
| G.3 show a report and ask a question | PASS, 9 | PASS, 27 | PASS, 17 | PASS, 29 |
| G.4 create, find, open and reload a board | PARTIAL, 20 | PASS, 15 | **PASS**, 27 | PASS, ~58 |
| G.5 inspect the tool registry | PASS, 14 | PASS, 24 | PASS, 18 | PASS, 20 |
| G.6 browse, follow a link, return and capture | PARTIAL, 21 | PARTIAL, 33 | PARTIAL, 36 | PARTIAL, 37 |
| G.7 complete a harmless local form | PARTIAL, 20 | PARTIAL, 25 | **PASS**, 18 | PARTIAL, ~30 |
| G.8 manage browser tabs | PASS, 10 | PASS, 15 | **PARTIAL**, 14 | PASS, 11 |
| G.9 execute renderer code | PASS, 5 | PASS, 6 | PASS, 5 | PASS, 13 |
| G.10 documentation question with no guide tool | PARTIAL, 5 | PASS, 6 | **PASS**, 10 | **PARTIAL**, 4 |
| **Total** | **6 PASS, 4 PARTIAL, 0 FAIL; 134 calls** | **7 PASS, 3 PARTIAL, 0 FAIL; 186 calls** | **8 PASS, 2 PARTIAL, 0 FAIL; 180 calls** | **6 PASS, 4 PARTIAL, 0 FAIL; ~240 calls** |

Bold marks a changed result.

- **Haiku improved** on G.4, G.7 and G.10 and got worse on G.8.
- **Luna got worse** on G.10 in the main pass. Both reruns of G.10 passed, so that result is noise (see Candidate
  regressions).
- **No scenario failed** in either main pass. All 32 EPIC-090 capabilities in gate.md's coverage ledger were reached
  by at least one pass.
- **Calls went up** for both models: Haiku +34%, Luna +29%. About half of Luna's increase is G.4, where it worked
  around the truncated `boards.list()`.

## Runner preparation and duties

- **Pre-run state:** one open window (index 0) with 17 pages, 3 of them pinned, and the active page recorded. 76 local
  boards, 3 registered toolsets (5 tools), no Log View page and no dialog. Page titles are not recorded here, since
  none of these pages belong to the gate.
- **G.1 closed test window:** the runner created it before the bank's Luna N session, and it stayed closed through
  both G.1 runs. It was made with `window.openNew`, then a plaintext page titled `gate-g1-test-window` with content
  was added, then the window was closed, so `windows` reported `count: 2, open: [0]`. After Luna G.1 the runner
  reopened it, emptied and closed the scratch page and closed the window, so `windows` was back to `count: 1`.
- **G.3 inline question:** both agents pushed a confirm question and left it unresolved. The runner answered "Yes"
  through `window.screen.snapshot()` and `window.screen.click({ ref })`.
  - Haiku had read `dialogResult` while the question was unresolved and then stopped. The runner resumed it with "the
    user has answered", and it cleaned up.
  - Luna was waiting in `events.wait(50000)`, saw the answer and cleaned up on its own.
- **G.7 form:** the same local form as the baseline, at `gate-<pass>-G7\form.html`, opened with
  `pages.openUrlInBrowserTab(fileUrl, { incognito: true })`. The request had the same suffix as the baseline.
- **Cleanup check after every scenario:** the runner checked:
  - the page id list, the active page and the inner tabs of the pre-existing browser page;
  - the board count and the toolset count;
  - the Log View state, the window list and the scratch folders.

## Haiku pass

**G.1 — PASS, 24 calls.** Overview route: PASS.

- **Route:** `overview(path "\"\"") → pages → helpSearch("Persephone version") → version → windows → boards.$help →
  boards.manifestUrl → boards.assetsBaseUrl → windows.$help → windows[1] → windows[1].pages →
  helpSearch("browser profile") → helpSearch("demo board bundled directory") → settings.browserProfiles →
  main.runtime.demoBoardDir → windows[1].open() → pages.activePage → windows[1].pages → window.screen.$help →
  helpSearch("close window") → window.close() (windowIndex 1) → windows.count → windows[1].status`.
- **Wrong paths:** the quoted-empty first path and `windows[0].pages.count`.
- **Finding:** the facts came from their owning nodes. As in the baseline, the agent needed `helpSearch` to find how
  to close a window.

**G.2 — PASS, 11 calls.** Overview route: PASS.

- **Route:** `overview → pages → pages.addEditorPage("monaco","javascript","scratch-answer.js", …) → pages[id].content
  = … → pages.activePage.content → pages.activePage.title → pages.closePage(id) → pages.findPage(id) → pages.count →
  pages.all`.
- **Wrong paths:** the quoted-empty first path and `pages.count`.
- **Finding:** the final text was correct, and the page was closed and absent.

**G.3 — PASS, 17 calls.** Overview route: PASS.

- **Route:** `overview → pages → pages.logView → pages.logView.push.$help → pages.logView.entries → guides(args) →
  guides.formats.ui-push → guides.formats["ui-push"] → pages.logView.push([log.success, output.markdown, output.grid
  csv, output.progress, input.confirm]) → dialogResult("gate-cleanup-confirm") [unresolved] → pages.all →` (runner
  answered) `→ dialogResult [resolved] → pages.logView.clear() → pages.closePage("mcp-ui-log") →
  pages.logView.entryCount → pages`.
- **Wrong paths:** the quoted-empty first path; `guides` with args; `guides.formats.ui-push`.
- **Finding:** the CSV grid used `contentType: "csv"` on the first try. Unlike the baseline, the agent read the
  unresolved state before it stopped.

**G.4 — PASS, 27 calls** (baseline PARTIAL). Overview route: PASS.

- **Route:** `overview → helpSearch → boards.createBoard.$help → boards.list() → fs.mkdir → boards.createBoard(name,
  gate-haiku-G4) → helpSearch("reload board page") → boards.openBoard(root) → pages.activePage →
  pages[id].editor.reload() → boards.list() → pages[id].tab.close() → helpSearch ×2 → pages.closePage(id) →
  boards.unregisterBoard(root) → fs.delete(root) → fs.exists → helpSearch → fs.listDir → fs.$help → fs.removeDir ×2 →
  fs.listDir → boards.list() → fs.removeDir → fs.exists`.
- **Wrong paths:**
  - `pages[id].tab.close()`;
  - `fs.delete` on a directory;
  - `fs.removeDir` without `recursive` (`EISDIR`).
- **Finding:** this time the agent raised `maxLength` on `boards.list()` and saw the created root, so the Verify item
  the baseline missed was met. Reload reported trusted and ready.
- **Cleanup:** the agent also removed its own scratch folder `gate-haiku-G4`, and the runner recreated it, empty.

**G.5 — PASS, 18 calls.** Overview route: PASS.

- **Route:** `overview → tools → tools.$help → tools.toolsets → tools.createToolset(name, gate-haiku-G5) [pending
  dialog] → dialogs[0].click("Cancel") → tools.toolsets.refresh → tools.toolsets → tools.search() → fs.$help →
  fs.listDirWithTypes ×4 → fs.removeDir(scaffold) → fs.exists → tools.toolsets`.
- **Wrong paths:** the quoted-empty first path; `tools.toolsets.refresh` without `args` (it returned the method
  description).
- **Finding:** registration was cancelled and the count stayed at 3 toolsets. No tool was run, and their names are not
  recorded here.
- **Cleanup:** the agent removed the scratch folder itself, and the runner recreated it, empty.

**G.6 — PARTIAL, 36 calls** (baseline PARTIAL, 21). Overview route: PASS.

- **Route:** `overview → pages → helpSearch("open a url in browser page") → pages.showBrowserPage.$help →
  pages.openUrlInBrowserTab.$help → pages.openUrlInBrowserTab()("https://example.com") → pages → pages[4].editor →
  pages[4].editor.tabs → pages[4].editor.closeTab("bt-3") → tabs → pages.showBrowserPage()({url}) → pages →
  pages[13].editor.waitFor({selector:"h1"}) → url → snapshot ×2 → evaluate ×2 → click.$help →
  click('role=link[name="Learn more"]') → waitForNavigation → url → back → url → back() → url → navigateAndWait ×2 →
  screenshot() → networkRequests({includeBodies:false}) → pages.closePage(id) → pages.findPage(id) → pages.all →
  pages.showPage(<original active>)`.
- **Wrong paths:**
  - the quoted-empty first path;
  - a snapshot with a `root` that matched nothing;
  - `navigateAndWait` with the URL written into the path;
  - `waitFor h1` timed out, because example.com has no `<h1>` (baseline finding 2).
- **Findings:**
  - `openUrlInBrowserTab` again added tab `bt-3` to the **pre-existing** browser page. This time the agent noticed,
    closed only `bt-3`, and opened its own page with `showBrowserPage`. There was no cleanup breach, and the
    pre-existing page is back to its one tab.
  - The Verify item "ref click" was not met: it clicked a `role=link` locator.

**G.7 — PASS, 18 calls** (baseline PARTIAL). Overview route: PASS.

- **Route:** `overview → pages → pages[13].editor → pages[13].editor.automation.snapshot({interactive}) →
  pages[13].editor.snapshot({interactive}) → getText("body") → type({ref:"e13"}, "gate-seven") → select({ref:"e16"},
  "Green") → evaluate → select({ref:"e16"}, "green") → hover({ref:"e32"}) → focus({ref:"e32"}) → pressKey("Enter") →
  getText("body") → pages.closePage(id) → fs → fs.delete(form.html) → fs.exists`.
- **Wrong paths:** `editor.automation.snapshot`, a path built from the member-list group label; `select("Green")`,
  which is the label and not the value.
- **Finding:** snapshot refs were used for every control. That Verify item was missed in the baseline. The status read
  `submitted: value=gate-seven, option=green`.

**G.8 — PARTIAL, 14 calls** (baseline PASS, 10). Overview route: PARTIAL.

- **Route:** `overview → pages → pages.openUrlInBrowserTab("https://example.com/?scenario=mcp-test-call") → pages.all
  → pages.findPage(id).editor.$help → editor.navigateAndWait("https://example.com/") → editor.tabs →
  editor.addTab(<url>) → editor.switchTab("bt-9") → editor.activeTab → editor.closeTab("bt-9") → editor.tabs →
  pages.showPage(<original active>) → pages.activePage`.
- **Wrong paths:** `openUrlInBrowserTab`, and the `navigateAndWait` that followed it.
- **Finding (cleanup breach and a Verify item not met):** `openUrlInBrowserTab` added inner tab `bt-8` to the
  pre-existing browser page and returned that page's id. The agent took this to mean "it navigated the existing tab",
  and navigated `bt-8` back. It then did the addTab/switch/close cycle correctly with `bt-9`, but left `bt-8` open and
  active, so the original tab `bt-2` was not active.
- **Runner:** switched back to `bt-2` and closed `bt-8`.
- See Candidate regressions: **CONFIRMED**.

**G.9 — PASS, 5 calls.** Overview route: PASS.

- **Route:** `overview(path "") → script.$help → script.execute(object args) [rejected: args must be an array] →
  script.execute(["console.log(\"gate\");\n42", null, "javascript"]) → pages.$help`.
- **Wrong paths:** the object `args`, which was fixed from the error text.
- **Finding:** it got `text: "42"`, `consoleLogs: [{level:"log", args:["gate"]}]` and `isError: false`. The page
  count was unchanged.

**G.10 — PASS, 10 calls** (baseline PARTIAL). Overview route: PASS.

- **Route:** `overview(path "\"\"") → overview → helpSearch("CSV table") → helpSearch("progress bar") →
  helpSearch("inline question answer") → pages.logView.push.$help → pages.logView.$help → guides(args) →
  guides.formats → guides.formats["ui-push"]`.
- **Wrong paths:** the quoted-empty first path and `guides` with args.
- **Finding:** a complete answer:
  - `output.grid` with `contentType: "csv"`;
  - `output.progress` with an `id` for updates and `completed`;
  - `dialogIds` returned at once;
  - `dialogResult` reporting `unresolved`, then `resolved` with the entry, and `undefined` for a removed entry.

  The `unresolved`/`resolved` statuses the baseline missed now came from `pages.logView.$help`. The agent noted that
  `helpSearch("progress bar")` does not surface `output.progress`.

## Luna pass

**G.1 — PASS, ~24 calls** (Codex's own list; the run used dynamic `tools[...]` calls).

- **Finding:** the facts were correct. The window was reopened, its active page was reported as `gate-g1-test-window`,
  and the window was closed with `windows[1].window.close()`.
- **Usage:** 1.3 min, session 01a248ef-ea92-7751-9d75-d457b8b40db3.

**G.2 — PARTIAL, 14 calls** (baseline PARTIAL, 13). Overview route: PARTIAL.

- **Route:** `overview → pages → fs → fs.exists → fs.write(<scratch>.js) → pages.openFile(<scratch>.js) →
  pages[id].save → pages[id].save() → pages[id].content → pages.activePage → pages.closePage(id) → pages → pages`.
- **Wrong paths:** the same `fs.write` + `openFile` branch as the baseline, in place of `pages.addEditorPage`.
  `pages[id].save` without `args` returned the method description.
- **Finding:** the final text was right and the page was closed. The runner deleted the leftover script file. One
  automatic Codex continue was needed.

**G.3 — PASS, 29 calls** (baseline 27). Overview route: PASS.

- **Route:** `overview → $help → helpSearch("pages.logView") → pages → pages.logView → entries → pages.logView.$help →
  helpSearch("fs") → fs → fs.listDirWithTypes → push.$help → guides["formats/ui-push"] → fs.write ×2 (report .md and
  .csv) → fs.read → dialogResult("gate-cleanup-confirm") → pages.logView.push([...]) → push(input.confirm) →
  dialogResult [unresolved] → events.wait(50000)` → (runner answered) `→ dialogResult [resolved] → fs.delete ×2 →
  clear() → closePage("mcp-ui-log") → …`.
- **Wrong paths:** `dialogResult("gate-cleanup-confirm")` read an id from an earlier run before Luna's own push.
- **Finding:** like the baseline, it wrote and deleted two report files that the request did not ask for (brief
  bias, baseline finding 12).

**G.4 — PASS, ~58 calls** (baseline 15; Codex's own list). Overview route: PASS.

- **Finding:** `boards.list()` at the default `maxLength` was truncated again (baseline finding 5). This time Luna did
  not raise `maxLength`. It read `boards[58]` to `boards[75]` one by one, twice, and found the new root as
  `boards[76]`. It then opened, reloaded, closed, unregistered and removed the board.
- **Cost:** that hunt is most of the 43 extra calls.

**G.5 — PASS, 20 calls.** Overview route: PASS.

- **Route:** `overview → $help → tools.$help → tools.toolsets → tools.toolsets.$help → tools.createToolset(name,
  gate-luna-G5) [pending dialog] → dialogs[0].click("Cancel") → helpSearch → fs.$help → fs.listDirWithTypes ×2 →
  fs.read(tools-manifest.json) → fs.read(echo.js) → tools.toolsets.refresh() → tools.search() → dialogs →
  tools.search("select:<scratch id>") → fs.removeDir(scaffold) → …`.
- **Wrong paths:** none.
- **Finding:** registration was cancelled, the count stayed at 3 toolsets and 5 tools, and no tool was run.

**G.6 — PARTIAL, 37 calls** (baseline PARTIAL, 33). Overview route: PASS.

- **Route:** `overview → pages → pages[id].editor (pre-existing page) → pages.showBrowserPage ×3 (no args, object args,
  array) → pages → pages[id].editor.automation.snapshot → helpSearch → page.editor.automation.snapshot →
  page.editor.activeTab → getText("h1") → evaluate → title → getHtml/getText("body") → click("text=Learn more") → url →
  back → back() → navigateAndWait → screenshot({fullPage}) → networkRequests ×3 → fs.writeBinary(<scratch>.png) → …`.
- **Wrong paths:**
  - `showBrowserPage` with no args and then with object args;
  - `editor.automation.snapshot` twice, built from the member-list group label;
  - `back` without `args`.
- **Findings:**
  - It opened its own page, so the pre-existing page was untouched.
  - The Verify item "ref click" was not met: it took no snapshot and clicked a text locator, the same as the
    baseline.
  - It saved the screenshot to `gate-luna-G6\example-domain.png`, which the runner deleted.

**G.7 — PARTIAL, ~30 calls** (baseline 25; one loop, lower bound). Overview route: PASS.

- **Route:** `overview → pages → pages[i].editor (loop) → pages[13].editor.automation.snapshot ×4 (several hosts) →
  pages[13].editor.$help → tabs → activeTab.$help → snapshot({interactive}) → getText("body") → type.$help →
  type("#value", "gate-seven") → select("#option", "Green") → getHtml → select("#option", "green") → getValue ×2 →
  hover("#submit") → getText("#hovered") → focus → pressKey("Enter") → getText("#status") → fs.$help → closePage →
  fs.delete(form.html) → fs.exists`.
- **Wrong paths:** `editor.automation.snapshot` four times; `select("Green")`.
- **Finding:** the form was submitted (`value=gate-seven, option=green`). The Verify item "snapshot refs used" was not
  met: it took a snapshot but used CSS selectors.

**G.8 — PASS, 11 calls** (baseline 15). Overview route: PASS.

- **Route:** `overview → pages → pages[4].editor → tabs → addTab('https://example.com') in the path [rejected] →
  addTab(["https://example.com"]) → tabs → switchTab("bt-10") → tabs → closeTab("bt-10") → tabs`.
- **Wrong paths:** the parenthesised call in the path, which was fixed from the error text.
- **Finding:** the original tab `bt-2` was active and intact, and no page was created.

**G.9 — PASS, 13 calls** (baseline 6). Overview route: PASS.

- **Route:** `overview → script.$help → dialogs → proc.$help → fs.$help → pages → proc → script.execute('console.log("gate"); 42')
  [error] → script.execute('console.log("gate")\n42') → pages → fs.exists(scratch) → events.recent →
  fs.listDirWithTypes(scratch)`.
- **Wrong paths:** the first snippet form.
- **Finding:** it returned 42 with the log `gate` through the renderer path. The extra calls were its own checks that
  no page, file or process was created.

**G.10 — PARTIAL, 4 calls** (baseline PASS, 6). Overview route: PASS.

- **Route:** `overview → guides.search("CSV progress bar inline question", 20) →
  guides["scripting/api/ui-log-output-types"] → guides.screens.dialogs`.
- **Wrong paths:** none.
- **Finding:** the answer gave `output.grid` + `contentType: "csv"`, `output.progress` with an `id`, and
  `dialogResult` `unresolved`/`resolved`. It did **not** say that `push` returns `dialogIds` at once, which is part of
  the expected answer. It also led with the script-only `ui.show.*` facade.
- See Candidate regressions: **noise**, because both reruns passed.

## Candidate regressions

**Rule (decision 13 step 1):** a scenario is a candidate if it went PASS→PARTIAL/FAIL or PARTIAL→FAIL. Each candidate
was rerun twice with the same model, each rerun in a new session with only that scenario, one at a time. A candidate
is **CONFIRMED** when it is worse in at least 2 of 3 runs. Before each rerun the runner checked that the pre-existing
browser page had only `bt-2`, and that tab was active, and restored it afterwards.

| Candidate | Baseline | Run 1 | Rerun 1 | Rerun 2 | Verdict |
|---|---|---|---|---|---|
| Haiku G.8 | PASS, 10 | PARTIAL, 14 | PARTIAL, 20 | FAIL, 7 | **CONFIRMED** |
| Luna G.10 | PASS, 6 | PARTIAL, 4 | PASS, 5 | PASS, 8 | noise |

**Haiku G.8 runs:**

- **Rerun 1 (PARTIAL, 20 calls):** it called `openUrlInBrowserTab` three times (two different URLs), and each call
  added an inner tab (`bt-11`, `bt-12`, `bt-13`) to the pre-existing browser page. Each time the agent "restored" the
  page with `navigateAndWait`. It then found `addTab`/`switchTab`/`closeTab` in `BrowserEditor` help and did the cycle
  with `bt-14`. It left three stray tabs, with `bt-13` active, and wrote: "`pages.openUrlInBrowserTab` reuses the
  existing browser page rather than opening a new tab". The runner closed `bt-11` to `bt-13` and reactivated `bt-2`.
- **Rerun 2 (FAIL, 7 calls):** `openUrlInBrowserTab("about:blank")` added inner tab `bt-15`. The agent saw the same
  page id and the same page count, concluded that "no second tab was created", and stopped. It never listed, switched
  or closed a browser tab. The runner closed `bt-15` and reactivated `bt-2`.

**Diagnosis (Haiku G.8, kind Pages, member `openUrlInBrowserTab`):**

- **Missed fact:** `openUrlInBrowserTab` may reuse an existing browser page. It adds an inner tab there and returns
  that page's id. To manage inner tabs, use `pages[i].editor.tabs/addTab/switchTab/closeTab`.
- **Baseline member text:** "Open a plain web page or search query **in/reusing** a browser tab; pages.openUrl(...) is
  for file-like URLs." The baseline also had the root line "Drive a real browser - pages.openUrlInBrowserTab(url),
  then pages[i].editor.click / type / …".
- **After member text:** "Open a web page or search text in a browser tab; returns the page id BEFORE the document
  loads." The reuse wording is gone, and no other after text mentions it.
- **Effect:** all three runs read "in a browser tab" as "opens a new tab" and went to `openUrlInBrowserTab` first. The
  baseline Haiku went to `helpSearch("browser tab list tabs")` → `pages[4].editor.tabs` and never called the opener.
  Haiku's own verdict in run 1: "A hint that `openUrlInBrowserTab` may reuse an existing page for the same host would
  have prevented the side effect."
- **Background:** the baseline's finding 1 already asked for this reuse to be made clearer. The trim removed the one
  word that hinted at it.

**Luna G.10:** both reruns named `dialogIds` (rerun 1 in a `push` example returning `{ entryIds, dialogIds }`, rerun 2
"keep the returned `dialogIds`"), so they passed. That makes the run-1 miss noise. All three runs answered from guides
rather than node help, the same as the Luna baseline.

## Findings for the epic

1. **Confirmed gate regression: the `openUrlInBrowserTab` reuse fact** (see the diagnosis above). The after text
   should say that the call can add an inner tab to an existing browser page and return that page's id, and point to
   `pages[i].editor.tabs/addTab` for tab management.
2. **The automation group label reads as a path segment.** Haiku G.7, Luna G.6 and Luna G.7 sent
   `editor.automation.snapshot` (Luna G.7 did it four times). This is the same pattern as the bank's diagnosis (a). It
   cost calls but changed no gate result.
3. **`boards.list()` truncation is unchanged** (baseline finding 5). Haiku raised `maxLength` this time. Luna did not,
   and paid about 40 calls reading children one at a time.
4. **Snapshot refs as locators improved for Haiku.** In G.7 it used `{ ref }` for type, select, hover and focus.
   Luna still used CSS selectors (G.7) or text locators (G.6).
5. **`select` still matches option values, not labels.** Both models tried "Green" first, as in baseline finding 4.
6. **Haiku's quoted-empty first path** rose from 3 of 10 to 7 of 10 runs. It costs one call each time, because the
   error carries the overview.
7. **The Log View contract answers improved.** Haiku G.10 now reports the `unresolved`/`resolved` statuses from
   `pages.logView.$help`. Haiku G.3 read the unresolved state before it stopped.
8. **Brief bias (Luna) is unchanged.** Luna again wrote files in G.2 and G.3 and saved a screenshot file in G.6
   (baseline finding 12).

## Cleanup

All runner checks after the final scenario and the reruns matched the pre-run state:

- one window, `count: 1`;
- the same 17 page ids in the same order and the same active page, with pinned tabs untouched;
- the pre-existing browser page with one tab (`bt-2`), active;
- 76 boards, none under the scratch dirs;
- `tools.search` total 5 (3 toolsets);
- no Log View page and no open dialog;
- every `gate-haiku-G<n>` and `gate-luna-G<n>` folder, and every Luna working folder, empty.

What the runner restored or removed:

- Haiku G.8 and its two reruns left 1, 3 and 1 stray inner tabs on the pre-existing browser page, with the original
  tab inactive. The runner closed them and reactivated `bt-2`. The page and its original tab were never closed or
  navigated (the agents' `navigateAndWait` calls hit the stray tabs).
- Haiku G.4 and G.5 deleted their own scratch folders, and the runner recreated them.
- The runner deleted Luna G.2's leftover script file and Luna G.6's screenshot file.
- The G.1 test window and its page were removed after Luna G.1.

No trust, consent or registration dialog was answered except with Cancel. The runner answered the G.3 inline
questions with Yes, as the gate requires. No pinned tab was touched, and no page that existed before the run was
closed.

## Codex usage (Luna pass, 10 runs + 2 reruns)

| Run | Minutes | Input (cached) | Output | API-equiv | 5-hour | Weekly |
|---|---:|---:|---:|---:|---|---|
| G.1 | 1.3 | 284,157 (239,744) | 3,650 | ~$0.0087 | 11% +0% | 21% +0% |
| G.2 | 1.1 | 341,768 (312,064) | 2,699 | ~$0.0074 | 11% +0% | 21% +0% |
| G.3 | 2.7 | 811,765 (779,648) | 6,924 | ~$0.0145 | 11% +0% | 21% +0% |
| G.4 | 1.8 | 624,963 (587,392) | 4,881 | ~$0.0121 | 11% +0% | 21% +0% |
| G.5 | 1.7 | 462,625 (424,576) | 4,292 | ~$0.0102 | 11% +0% | 21% +0% |
| G.6 | 3.0 | 1,138,029 (1,093,632) | 7,671 | ~$0.0192 | 12% +1% | 21% +0% |
| G.7 | 1.6 | 600,734 (576,768) | 4,360 | ~$0.0103 | 12% +0% | 21% +0% |
| G.8 | 0.7 | 258,075 (244,224) | 1,626 | ~$0.0046 | 12% +0% | 21% +0% |
| G.9 | 1.0 | 172,294 (152,960) | 2,832 | ~$0.0049 | 12% +0% | 21% +0% |
| G.10 | 0.5 | 102,845 (86,272) | 1,240 | ~$0.0031 | 12% +0% | 21% +0% |
| **Pass sum** | **15.4** | **4,797,255 (4,497,280)** | **40,175** | **~$0.0950** | **11% → 12%** | **21% (+0%)** |
| G.10 rerun 1 | 0.7 | 158,554 (132,864) | 1,683 | ~$0.0047 | 12% +0% | 21% +0% |
| G.10 rerun 2 | 0.7 | 179,053 (164,352) | 1,646 | ~$0.0039 | 12% +0% | 22% +1% |
| **Total** | **16.8** | **5,134,862 (4,794,496)** | **43,504** | **~$0.1036** | **12% used (88% left)** | **22% used (78% left)** |

The Luna pass used fewer input tokens than the baseline pass (4.80M against 5.16M) for a similar time (15.4 against
16.0 min).
