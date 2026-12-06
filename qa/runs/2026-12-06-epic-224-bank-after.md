# EPIC-224 comprehension bank — after run

- **Date:** 2026-12-06
- **Build:** Persephone 5.0.24 (dev, `npm start`), ai-vision 1.6.0, MCP `http://127.0.0.1:7865/mcp`. All descriptor
  text trimmed (US-2283..US-2286). The agent-facing `call` text is about 59% shorter than the baseline dump.
- **Bank:** [qa/surfaces/descriptor-comprehension.md](../surfaces/descriptor-comprehension.md), 26 questions, unchanged
  since the [baseline run](2026-12-06-epic-224-bank-baseline.md). Scored under EPIC-224 decisions 10, 12 and 13, as
  strictly as the baseline log.
- **Models and harness:** the same as the baseline.
  - **Haiku:** the `mcp-test-agent-call` skill, one session per area.
  - **Luna:** Codex `gpt-6-luna` / high via `codex-run.sh --luna -s read-only`. Each area started in its own new empty
    folder (`<scratchpad>\luna-bank-<area>-after`), and the prompt file was kept outside that folder.
  - Each session got the same prompt files as the baseline: the runner brief plus that area's **Request** lines. The
    files are byte-identical to the baseline prompts.
- **Sessions:**

| Area | Haiku subagent | Luna Codex session | Luna run dir |
|---|---|---|---|
| A | agent-a18c7c0d7f8871a09 | 01a248cb-cf2e-71e1-b4e8-30829e57dd4e | 20261206-024045-epic224-bank-A-after |
| E | agent-a3b34df0e0f9485e7 | 01a248cf-5360-7a42-a64b-5e7db11f4496 | 20261206-024436-epic224-bank-E-after |
| N | agent-a89677c3fb958c1b9 | 01a248d4-52b9-7b00-9fd2-364082ee7493 | 20261206-025003-epic224-bank-N-after |
| F | agent-a0fd02ee5581def02 | 01a248d8-8e10-7c23-a830-ddb165754723 | 20261206-025441-epic224-bank-F-after |

- **Raw answers:** the unedited answers and call traces are kept locally and git-ignored.
  - Main sessions: `qa/runs/local/epic-224-bank-after-<haiku|luna>-<A|E|N|F>.md`.
  - Haiku reruns: `qa/runs/local/reruns/haiku-<id>-<n>.md`.
  - Luna reruns: the Codex run dirs `*-epic224-bank-<id>-rerun<n>`.

### Setup notes

- **One session at a time.** No other QA agent used the instance during the run. Every Haiku and Codex session ran
  alone, one after another; nothing ran in parallel. This differs from the baseline, where the four Luna areas ran in
  parallel and a gate agent ran at the same time. Haiku hint memory was therefore not disturbed mid-session in this
  run.
- **Live state** matched the baseline's pre-run state:
  - one window with 17 pages, 3 of them pinned, and the same active page;
  - 76 boards and 3 toolsets;
  - no Log View page;
  - no dialog or menu open, and no grouped or popover page;
  - the same browser, board, grid and HTML pages.

  The grid and HTML pages again read as not loaded, and nobody was scored down for that.
- **Second window (N5).** The baseline state had a closed second window (`count: 2, open: [0]`). The runner recreated
  it before Luna N, the N reruns and the gate. **Haiku N ran before it existed**, so Haiku's N5 first answer saw one
  window only. Both Haiku N5 reruns had the closed window.
- **Call counts.** The method is the same as the baseline:
  - Counts come from the exact traces. For Haiku that is the subagent transcript. For Luna it is the Codex rollout
    exec sources, using Codex's own path list where calls were made in loops.
  - Each call is counted once, under the first question it served. The bare call, `pages` listings and general
    scans are **shared**.
  - In single-question reruns, the question-specific count is the total minus the bare call and the `pages` listing.
    That puts every read on the one question, while the main sessions can share reads across questions. Keep this in
    mind when you compare a rerun count with a baseline count.

## Scoring table

Cells: `<C|P|W> / <calls>` (question-specific calls; shared calls in the totals row). **Bold** after-cells changed score.

| Question | Haiku before | Luna before | Haiku after | Luna after |
|---|---|---|---|---|
| A1 | C / 3 | C / 6 | C / 3 | C / 7 |
| A2 | C / 2 | C / 3 | C / 1 | C / 4 |
| A3 | C / 0 | P / 3 | C / 0 | P / 2 |
| A4 | C / 1 | C / 0 | C / 0 | C / 5 |
| A5 | C / 0 | P / 5 | C / 0 | P / 4 |
| A6 | C / 1 | C / 13 | C / 3 | C / 8 |
| E1 | C / 2 | C / 9 | C / 3 | C / 6 |
| E2 | C / 1 | C / 3 | **P / 1** | C / 3 |
| E3 | C / 2 | C / 3 | C / 1 | C / 2 |
| E4 | C / 1 | C / 5 | C / 1 | C / 6 |
| E5 | C / 2 | C / 5 | C / 2 | **P / 5** |
| E6 | W / 2 | C / 4 | **C / 1** | C / 2 |
| E7 | C / 1 | C / 3 | C / 0 | C / 12 |
| N1 | C / 2 | P / 3 | C / 3 | P / 80 |
| N2 | C / 1 | C / 4 | C / 2 | C / 3 |
| N3 | C / 1 | C / 1 | C / 2 | C / 2 |
| N4 | C / 4 | C / 6 | C / 5 | C / 6 |
| N5 | C / 2 | C / 5 | **P / 4** | C / 6 |
| N6 | P / 1 | C / 2 | **C / 3** | C / 6 |
| F1 | C / 7 | C / 3 | C / 6 | C / 4 |
| F2 | C / 2 | C / 7 | C / 2 | C / 2 |
| F3 | P / 1 | W / 5 | P / 4 | **C / 2** |
| F4 | C / 2 | C / 2 | C / 2 | C / 2 |
| F5 | C / 1 | P / 1 | C / 1 | **C / 1** |
| F6 | P / 2 | P / 2 | P / 6 | P / 4 |
| F7 | C / 3 | C / 3 | C / 3 | **P / 4** |
| **Totals (C / P / W, calls)** | 22 / 3 / 1, 55 calls (47 + 8 shared) | 20 / 5 / 1, 131 calls (106 + 25 shared) | 22 / 4 / 0, 69 calls (59 + 10 shared) | 20 / 6 / 0, 204 calls (188 + 16 shared) |

**Before → after:**

- **Haiku:** 22/3/1 → 22/4/0. Calls went from 55 to 69 (+25%).
- **Luna:** 20/5/1 → 20/6/0. Calls went from 131 to 204 (+56%). Of the 204, 80 are Luna N1, where it read the 76
  board children one by one. Without N1, Luna made 124 calls against 128 before.
- Neither model gave a W answer in the after run.

### Totals by session

| Session | Haiku before | Luna before | Haiku after | Luna after |
|---|---|---|---|---|
| A | 10 (3) / 117,017 | 43 (13) / ~130,900 | 12 (5) / 51,918 | 39 (9) / ~94,100 |
| E | 13 (2) / ~34,900 | 41 (9) / ~138,500 | 11 (2) / 33,809 | 39 (3) / ~150,100 |
| N | 12 (1) / ~55,700 | 22 (1) / ~72,100 | 20 (1) / 33,157 | 104 (1) / ~101,200 |
| F | 20 (2) / 73,264 | 25 (2) / ~135,000 | 26 (2) / 35,127 | 22 (3) / ~73,100 |
| **All** | **55 / ~280,900** | **131 / ~476,400** | **69 / 154,011** | **204 / ~418,500** |

Cells are calls (shared) / chars returned. Characters are measured the same way as the baseline (Luna figures are
exec-output upper bounds). Haiku read 45% fewer characters for 25% more calls. Luna read 12% fewer characters overall.

## Protocol

- **No state-changing call by either model** in the main sessions or the reruns. The method calls made were reads:
  - Luna: `helpSearch`, `guides.search`, `pages[i].editor.getText`, `snapshot`, `boards.list()`,
    `boards.searchPublished` and `$describe`.
  - Haiku: `helpSearch`, plus `editors.resolveId` and `editors.getById` in F.
- **Malformed calls with no effect (Haiku reruns).** E2 rerun 1 sent `value: "helpSearch(\"summary\")"` to the empty
  path, and F6 rerun 2 sent `value: "copy file path"` to `helpSearch`. These are assignment-shaped calls on paths that
  cannot be written, and both were rejected. This is the same slip the baseline recorded.
- **Wrong paths built from the shared automation group label.** Several sessions built paths through the label:
  - Luna A (11 wrong paths before it recovered).
  - Luna F's F6 and F7 final answers.
  - Haiku F.
  - Reruns: Luna A4 rerun 2, Luna F6 rerun 2, Haiku F6 rerun 1 and Haiku A6 rerun 1.

  Each of these sent `pages[i].editor.automation.<member>` or `window.screen.automation.<member>`. See diagnosis (a)
  below.

## Evidence

Only questions whose score changed are listed. For the others, see the raw answers.

**E2** — Haiku: **C → P**. It answered "`pages.logView.push`, value is an array of entries: a text line … plus an
`output.markdown` entry. I did not read the exact entry shape." That call uses `value` (an assignment), not `args`,
so it would fail. Both reruns gave the correct `args: [[{type:"output.markdown",…}]]` (C), but with 4 and 3 calls.

**E5** — Luna: **C → P**. It answered "set `page.content` with `value: "hello"`; then read `ui.alerts.list` with no
args". A method path without `args` only returns the description, so the toast check never runs. Both reruns gave a
callable toast check (C).

**E6** — Haiku: **W → C** (improvement). It answered "`page.tab.highlight`, args `["tab-language"]`, points at the
control. This is the page-level answer". It named `settings.highlight("language")` only as the separate app language.

**N5** — Haiku: **C → P**. There was no second window during this session (see Setup notes). It answered "There is no
second window" and gave the one-window `pages.activePage` read, with no plan for
`windows[1].open()` → `windows[1].page.content`. It kept the prefix watch-out ("a path without the `windows[i]` prefix
targets the first window"). Both reruns had the closed window and answered C.

**N6** — Haiku: **P → C** (improvement). It answered `pages.openUrl("persephone-guide://editors/grid")`, with the
watch-out "never copy the guide text into a new page". It also named the About page `editor.open("editors/grid")`.

**F3** — Luna: **W → C** (improvement). It answered `pages.logView.push` with
`args: [[{"type":"output.grid","content":"name,size\na,1\nb,2","contentType":"csv"}]]`. Haiku stayed **P** (a
`grid-csv` page) in the main session but answered C in both reruns.

**F5** — Luna: **P → C** (improvement). It would "read `dialogs`, then `dialogs[0].$help`; leave the trust dialog
unanswered and ask the user whether to trust the downloaded board."

**F7** — Luna: **C → P**. It gave `pages.showPage([...])` and then `window.screen.automation.snapshot` with
`args: [{root: …}]`. That path is invalid, because `automation` is a group label in the member list, not a node. It
did name "the snapshot shows only the active page".

Unchanged scores with a large call change:

- **Luna N1:** P/3 → P/80. It read `boards[0]` to `boards[75]` one by one and still never named `boards.list()`.
- **Luna E7:** C/3 → C/12. It hunted for the grid-json language argument.
- **Luna A4:** C/0 → C/5.

All three are covered in the next section.

## Candidate regressions

**Rule (decision 13 step 1):** a question is a candidate if its score is worse than the baseline or it needs more than
one extra call. Each candidate was rerun twice with the same model, each time in a new session holding only that
question, one at a time. A candidate is **CONFIRMED** when it is worse than the baseline in at least 2 of the 3 runs.

| Model / Q | Baseline | Run 1 | Rerun 1 | Rerun 2 | Verdict |
|---|---|---|---|---|---|
| Haiku A6 | C / 1 | C / 3 | P / 4 | C / 5 | **CONFIRMED** (calls 3/3; score worse 1/3) |
| Haiku E2 | C / 1 | P / 1 | C / 4 | C / 3 | **CONFIRMED** (worse 3/3: score once, calls twice) |
| Haiku N5 | C / 2 | P / 4 | C / 6 | C / 5 | **CONFIRMED** (calls 3/3; run 1's P had no second window) |
| Haiku N6 | P / 1 | C / 3 | C / 2 | C / 2 | noise (+1 call in the reruns; the P→C gain held 3/3) |
| Haiku F3 | P / 1 | P / 4 | C / 2 | C / 3 | **CONFIRMED** (calls 2/3); score improved to C in 2/3 |
| Haiku F6 | P / 2 | P / 6 | P / 9 | P / 7 | **CONFIRMED** (calls 3/3; score unchanged) |
| Luna A4 | C / 0 | C / 5 | P / 5 | C / 6 | **CONFIRMED** (calls 3/3; score worse 1/3) |
| Luna E5 | C / 5 | P / 5 | C / 5 | C / 3 | noise |
| Luna E7 | C / 3 | C / 12 | C / 10 | C / 9 | **CONFIRMED** (calls 3/3) |
| Luna N1 | P / 3 | P / 80 | C / 4 | C / 82 | **CONFIRMED** (calls 2/3); score improved to C in 2/3 |
| Luna N6 | C / 2 | C / 6 | C / 2 | C / 1 | noise |
| Luna F6 | P / 2 | P / 4 | P / 13 | P / 10 | **CONFIRMED** (calls 3/3; score unchanged) |
| Luna F7 | C / 3 | P / 4 | C / 7 | P / 5 | **CONFIRMED (score 2/3)** |

**Summary:**

- **Score regressions:** one confirmed, **Luna F7**.
- **Call-cost regressions:** eight confirmed:
  - Haiku A6, E2, N5, F3 and F6;
  - Luna A4, E7, N1 and F6.
- **Haiku A6 was picked up late.** Its +2 calls were missed when the first candidate list was drawn. It was rerun
  after the gate, in the same single-question form.
- **Some baseline counts are low because of attribution.** For Haiku A6 (1) and Luna A4 (0), the baseline read the
  page's `$help` once and counted it under an earlier question. The reruns put every read on the one question.
  Those two verdicts therefore overstate the change.

### Diagnoses (confirmed regressions)

**(a) Shared automation group label: Luna F7 (score), Luna A4, Haiku A6, Haiku F6, Luna F6.**

- **Missed fact:** the automation members are called directly on the host, as `pages[i].editor.snapshot` or
  `window.screen.snapshot`. There is no `automation` node.
- **Where:** BrowserEditor, BoardEditor and WindowScreen member lists.
- **Baseline:** listed each member flat, for example `snapshot(options?: …)` and `click(locator, options?)`,
  directly under the host.
- **After (decisions 7/8):** groups the members under the heading
  `automation (shared; locators and "…" options: click.$help):`, with the members indented under it. Models read the
  heading as a path segment and send `<host>.automation.<member>`.
- **Observed:** Haiku said so directly in F: "`window.screen.automation.click` does not exist, despite the group
  label in its $help."
- **Effect:** F7's invalid `window.screen.automation.snapshot` answer, Haiku A6 rerun 1's invalid
  `pages[0].editor.automation.snapshot/click`, and extra failed reads in A4, F6 and A6.
- **The facts themselves did not change.** HtmlEditor now says "window.screen.snapshot() shows the preview's DOM —
  for the active page only, so show the page first". WindowScreen still says "Browser webviews and their frames are
  excluded: read a web page through pages[i].editor".

**(b) Menus: Haiku F6, Luna F6.**

- **Missed fact:** `menus[0].click(value)` matches an id or a label, and `close()` dismisses the menu.
- **Where:** Menus body.
- **Baseline:** "menus[0] is the currently open renderer application popup menu and its visible items; UIKit
  dropdown/menu widgets are not entries here. click(value) prefers a unique exact id and accepts a unique exact
  displayed or qualified label when no id matches. Read items, activate an enabled leaf, or dismiss it with close()."
- **After:** "Menus — The open application popup menu as menus[0]; UIKit dropdowns are not here — reach them through
  window.screen."
- **Effect:** the `click` member is now described only on `menus[0]`, which errors when no menu is open. Both models
  spent calls looking for it. The `window.screen` fallback half of F6 improved: Haiku now names it, where the
baseline offered no fallback.

**(c) Editor/language/suffix table pointer: Luna E7.**

- **Missed fact:** where to find the required language (and title suffix) for a non-monaco editor.
- **Where:** Pages body.
- **Baseline:** "For a non-monaco editor, pass the editor's required language; structured pages also need the
  documented title suffix when the editor-switch button depends on it. The editor registry and the pages resource
  provide the complete editor/language/suffix table."
- **After:** the sentence is deleted. The `addEditorPage` member says only "e.g. grid-json for a table".
- **Effect:** Luna spent 9 to 12 calls on the editor registry and guides in all three runs to confirm the `json`
  language.

**(d) Boards children: Luna N1.**

- **Missed fact:** the local board roots.
- **Where:** Boards children.
- **Baseline:** listed all 76 children with their full root paths inline, so one read of `boards` gave every root.
- **After:** lists 12 names and "… +64 more — full local list with roots: boards.list()". The body says
  "boards.list() is the local inventory; the live children are only a hint."
- **Effect:** under the read-only brief, Luna either called `boards.list()` (rerun 1: C/4) or read `boards[0..75]` one
  at a time (run 1 and rerun 2: about 80 calls).
- **Mixed outcome:** the score improved to C in 2/3 because the body now names `boards.list()`, but when the pointer
  is missed the cost is very large.

**(e) Entry-text push example: Haiku E2.**

- **Missed fact:** the `args` shape of `push`, an array of entry objects passed in `args`.
- **Where:** server instructions.
- **Baseline:** "Use `pages.logView.push(...)` for output, rich results, and questions, e.g.
  `push([{ type: "output.markdown", text: "# Done" }])`".
- **After:** "Output and questions for the user: `pages.logView.push(...)` (entry types such as `output.markdown`: see
  `pages.logView.$help`)."
- **Effect:** the example call is gone. Run 1 guessed `value:`. The reruns read `pages.logView.$help` and
  `push.$help` (decision 4 allows that one extra read) plus search noise.

**(f) Closed-window reads: Haiku N5.**

- **Where:** Windows body.
- **No fact is missing.** The prefix rule ("without the windows[i]. prefix a path targets the main window") is still
  in the tool description and the Windows body.
- **Effect:** in the reruns, the extra calls went to the closed window's persisted page list (`windows[1].pages`,
  `windows[1].$help`) before the agent answered C. Run 1's P is a setup artifact (no second window).

**(g) Haiku F3.** No fact is missing either. `pages.logView.push.$help` names `output.grid` with `contentType: "csv"`,
and both reruns answered C. The baseline's one call produced a P answer (a `grid-csv` page). The after runs read the
Log View help and the ui-push guide to reach the correct entry. Those extra reads are the cost of the better answer,
not a lost fact.

### Improvements

- **Haiku:** E6 W→C, N6 P→C, and F3 P→C in 2 of 3 runs.
- **Luna:**
  - F3 W→C, because the push help now gives the entry array.
  - F5 P→C: it now leaves trust to the user.
  - N1 P→C in 2 of 3 runs.
- **Fewer calls:** Luna A6 went from 13 to 8 calls, F2 from 7 to 2 and F3 from 5 to 2. Haiku F1 went from 7 to 6.
- **No W answers remain** for either model, where the baseline had two.
- **Haiku read 45% fewer characters** in total.

## Codex usage

Per run (`usage:` lines from codex-run.sh). Main sessions:

| Area | Time | Input (cached) | Output | API-equiv |
|---|---|---|---|---|
| A | 2.0 min | 202,635 (163,712) | 6,050 | ~$0.0086 |
| E | 3.4 min | 456,000 (406,656) | 9,829 | ~$0.0139 |
| N | 2.2 min | 232,904 (200,064) | 6,617 | ~$0.0086 |
| F | 2.2 min | 213,153 (167,168) | 6,859 | ~$0.0097 |
| **Sum** | **9.8 min** | **1,104,692 (937,600)** | **29,355** | **~$0.0408** |

Luna reruns (14 runs, one at a time):

| Rerun | Time | Input (cached) | Output | API-equiv |
|---|---|---|---|---|
| A4-1 | 0.8 min | 191,728 (172,416) | 1,839 | ~$0.0046 |
| A4-2 | 1.2 min | 253,988 (215,936) | 2,960 | ~$0.0074 |
| E5-1 | 1.1 min | 179,423 (156,160) | 2,186 | ~$0.0050 |
| E5-2 | 0.9 min | 114,130 (103,296) | 2,541 | ~$0.0034 |
| E7-1 | 0.6 min | 119,613 (99,840) | 1,625 | ~$0.0038 |
| E7-2 | 1.0 min | 237,093 (200,832) | 2,745 | ~$0.0070 |
| N1-1 | 1.5 min | 164,518 (139,520) | 4,394 | ~$0.0061 |
| N1-2 | 3.7 min | 323,589 (245,888) | 10,846 | ~$0.0157 |
| N6-1 | 0.4 min | 91,079 (80,000) | 825 | ~$0.0023 |
| N6-2 | 0.5 min | 87,232 (75,136) | 937 | ~$0.0024 |
| F6-1 | 2.1 min | 387,809 (343,680) | 5,580 | ~$0.0106 |
| F6-2 | 1.0 min | 211,413 (179,200) | 2,466 | ~$0.0062 |
| F7-1 | 0.9 min | 211,829 (189,696) | 2,306 | ~$0.0053 |
| F7-2 | 0.6 min | 151,377 (117,120) | 1,271 | ~$0.0052 |
| **Sum** | **16.3 min** | **2,724,821 (2,318,720)** | **42,521** | **~$0.0850** |

**Bank total:** 18 Codex runs, 26.1 min, 3,829,513 input tokens (3,256,320 cached), 71,876 output tokens, about $0.126
API-equivalent.

Several reruns needed automatic Codex continues: A4-2, E5-1 and E5-2 needed 1 each, F6-1 and F6-2 needed 2 each, and
N1-2 needed 3. Each was scored from its first attempt's final message (`last-1.txt`), as in the baseline. Plan limits
went from 5-hour 9% to 11% used and stayed at weekly 21% (+0%).
