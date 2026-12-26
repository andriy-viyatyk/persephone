# Persephone code review, second round, 2026-12-24

> **Status:** all scheduled items of the roadmap ([§5](#5-proposed-roadmap)) are done (2026-12-25), with the decisions in [§6](#6-decisions): 0.1 in
> [EPIC-270](../epics/EPIC-270.md), 0.2 in [EPIC-271](../epics/EPIC-271.md), 0.3 in [EPIC-272](../epics/EPIC-272.md) and 0.4 in
> [EPIC-273](../epics/EPIC-273.md): Phase 0 is complete. From Phase 1: 1.1 in [EPIC-274](../epics/EPIC-274.md), 1.2 in
> [EPIC-275](../epics/EPIC-275.md), 1.3 in [EPIC-276](../epics/EPIC-276.md), 1.4 in [EPIC-277](../epics/EPIC-277.md), 1.5 in
> [EPIC-278](../epics/EPIC-278.md), 1.6 in [EPIC-279](../epics/EPIC-279.md), 1.7 in [EPIC-280](../epics/EPIC-280.md), 1.8 in
> [EPIC-281](../epics/EPIC-281.md), 1.9 in [EPIC-282](../epics/EPIC-282.md), 1.10 in
> [EPIC-283](../epics/EPIC-283.md), 1.11 in [EPIC-284](../epics/EPIC-284.md) and 1.12 in
> [EPIC-285](../epics/EPIC-285.md): Phase 1 is complete. From Phase 2: 2.1 in [EPIC-286](../epics/EPIC-286.md),
> 2.2 in [EPIC-287](../epics/EPIC-287.md) and 2.3 in [EPIC-288](../epics/EPIC-288.md): Phase 2 is complete.
>
> **Not scheduled on purpose** ([§5.4](#54-what-i-would-not-do-now)): CAT2-1, CAT2-3, BED-1, and the refactorings with priority P3 that no epic took along. All are in the
> [backlog](../tasks/backlog.md), as are PLAT2-3, UI2-3 and NAV2-2, which their epics left. Of the 180 bugs, 178 are fixed, BED-B7 could not be reproduced, and EDC2-B10 (Low, never
> confirmed) is still open and in the backlog. The full UI suite has not run on the final code: it is a step before the release.
>
> Reviewed at commit `a1e2d0b09`, after EPIC-252 to EPIC-269 fixed the [first round](code-review-2026-12-21.md). Line numbers in the area
> reports drift; search by symbol when they no longer match.

## 1. Verdict

**The fixes of the first round hold, and the code is better for them. What is left sits mostly in places that nobody had read before.**

- Fourteen agents checked the fixes first. A few of the 188 are only partly complete (each report names them), and 6 new bugs came in with
  them. None of those 6 is High.
- Every area that was reviewed before is rated the same or better. Ten of eleven are now Good, three of them
  with a weaker part; tool editors and trees stay Mixed.
- The new owner classes (`SourceSync`, `EditorDraftStore`, `PageTransfer`, `AppLifecycle`, `CatalogItemLifecycle`, `DialogFrameView`,
  `GitRepoModel`, `ChildSessions`) each have one clear job. No area asks to undo one.
- The Rust crates and the bundled boards were never reviewed. They hold 53 of the 180 bugs and 7 of the 14 High ones.

So this round is smaller in structure and wider in place: **fix 14 High bugs, give Mneme and the REST Client one owner for their documents, then
work through the Medium bugs by area.**

## 2. Bugs

180 entries: 14 High, 100 Medium, 66 Low. A few describe the same defect from two sides (BED-B5 and BRD-B21; NAV2-B1
was also found by area 14). All are in [appendix A](#appendix-a-all-bugs).

**Reproduced** means that it was made to happen. **Traced** means that I followed the code path myself, on top of the agent's trace. Medium and
Low bugs were not checked again: **reproduce them before fixing**.

### 2.1 Files and data are lost

| Bug | What happens | Checked |
|---|---|---|
| [EDT2-B1](code-review-2026-12-24/09-editors-tools.md) | **A permanent folder delete also deletes the files behind junctions in it** (pnpm and npm workspaces make them). One line: `rmSync` in Electron's Node follows them, `fs.promises.rm` does not. In v5.0.25 every folder delete in Explorer takes this path; since then only "Delete permanently" does. | Reproduced |
| [EDT2-B2](code-review-2026-12-24/09-editors-tools.md) | Moving two selected files with the same name into one folder destroys the first. | Traced |
| [CORE2-B1](code-review-2026-12-24/04-renderer-core.md) | Save As, go to another file in the same tab, press Back: the tab has the new name and the old file. Saving overwrites the old file. | Traced |
| [EDC2-B1](code-review-2026-12-24/08-editors-content.md) | Edit Columns, type "number": `"12.50"` becomes 12, a date becomes its year, other text is removed. No undo. | Traced |
| [NAV2-B1](code-review-2026-12-24/11-navigability.md) | A locked `board-settings.json` counts as empty; the next change deletes the settings of all other boards. Rare. | Traced |
| [BRD-B1](code-review-2026-12-24/13-bundled-boards.md) | REST Client, new or empty page: the first request typed is dropped. | Traced |
| [BRD-B2](code-review-2026-12-24/13-bundled-boards.md) | REST Client, a collection without an optional field (`headers`): it can be edited, but every save fails. | Traced |
| [BRD-B3](code-review-2026-12-24/13-bundled-boards.md) | Excalidraw writes the shared library file from memory: two open drawings or an unreadable file lose saved items. | Traced |
| [NAT-B1](code-review-2026-12-24/12-native-crates.md) | Mneme: two edits of one document at the same time, one is lost and both report success. | Traced |
| [NAT-B2](code-review-2026-12-24/12-native-crates.md) | Mneme: a document that is not UTF-8 is damaged by an edit. | Traced |
| [NAT-B3](code-review-2026-12-24/12-native-crates.md) | Mneme: `delete` with only a root name deletes the user's whole folder. An agent can do that by mistake. | Traced |

Rated Medium by the agents, but also data loss, so they belong to the same first step: [CAT2-B6](code-review-2026-12-24/03-catalogs-tools.md) (Board Info deletes the old folder before
the download), [CAT2-B10](code-review-2026-12-24/03-catalogs-tools.md) (Remove deletes the author's own working folder), [CORE2-B2](code-review-2026-12-24/04-renderer-core.md) (two edits in one archive), [CORE2-B3](code-review-2026-12-24/04-renderer-core.md)
(large files that are not UTF-8), [SCR2-B1](code-review-2026-12-24/07-scripting-agent-surface.md) (the script panel overwrites newer library text), [MAIN2-B6](code-review-2026-12-24/01-main-services.md) (a failed last step deletes
the recording), [BRD-B5](code-review-2026-12-24/13-bundled-boards.md) (the last half second of edits in content boards) and [EDC2-B2](code-review-2026-12-24/08-editors-content.md) (CSV delimiter guessed again).

### 2.2 Privacy and security

| Bug | What happens | Checked |
|---|---|---|
| [BRW2-B1](code-review-2026-12-24/05-browser.md) | A `dns-prefetch` tag makes Tor and proxied pages look names up over the user's own DNS. One Chromium switch ends it. | Measured by the agent; I only checked that no code turns it off |
| [BED-B1](code-review-2026-12-24/14-board-editor.md) | `content.open()` skips the "internet only" rule, so such a board reaches the local network. It also drops the private session of a claimed download. | Traced |

Medium: [BRW2-B2](code-review-2026-12-24/05-browser.md), [BRW2-B3](code-review-2026-12-24/05-browser.md), [BRW2-B4](code-review-2026-12-24/05-browser.md), [BRW2-B6](code-review-2026-12-24/05-browser.md), [BRW2-B10](code-review-2026-12-24/05-browser.md), [SCR2-B4](code-review-2026-12-24/07-scripting-agent-surface.md), [BED-B6](code-review-2026-12-24/14-board-editor.md), [NAT-B18](code-review-2026-12-24/12-native-crates.md), [AUT2-B4](code-review-2026-12-24/06-automation-testing.md),
[BRD-B9](code-review-2026-12-24/13-bundled-boards.md), and [UI2-B5](code-review-2026-12-24/10-uikit-shell.md) (one fixed salt for every encrypted file; traced).

### 2.3 A main function stops

| Bug | What happens | Checked |
|---|---|---|
| [NAT-B4](code-review-2026-12-24/12-native-crates.md) | One missing root folder or one damaged index stops the whole Mneme service, and the UI cannot repair it. | Traced |

Medium, but felt often: [MAIN2-B2](code-review-2026-12-24/01-main-services.md) (a damaged `config.json` stops the start), [CORE2-B4](code-review-2026-12-24/04-renderer-core.md) (an unreadable file opens as an empty page),
[EDT2-B3](code-review-2026-12-24/09-editors-tools.md) (search results cannot be collapsed), [EDT2-B6](code-review-2026-12-24/09-editors-tools.md) (old text in Git Diff), [MAIN2-B1](code-review-2026-12-24/01-main-services.md) (an open file is no longer
watched after a rebuild of its folder), [UI2-B1](code-review-2026-12-24/10-uikit-shell.md) (a tall dialog loses its buttons), [UI2-B2](code-review-2026-12-24/10-uikit-shell.md) (Enter picks the wrong row in a Select).

### 2.4 Found by the user during this review

Columns of the Grid could not be dragged: a regression of av-grid 2.16.0, so of US-2461. No agent and no test found it. It is US-2537, with a test
that fails without the fix.

## 3. The causes behind the bugs

| Cause | Seen in | What removes it |
|---|---|---|
| **The document has no single owner** outside the text editor | Mneme store, REST Client, Excalidraw library, script panel, board settings | [NAT-1](code-review-2026-12-24/12-native-crates.md), [BRD-2](code-review-2026-12-24/13-bundled-boards.md), [BRD-1](code-review-2026-12-24/13-bundled-boards.md), [SCR2-2](code-review-2026-12-24/07-scripting-agent-surface.md) |
| **The name of a document lives in two places** (`filePath` and `sourceLink`) | CORE2-B1, B5, BED-B4 | [CORE2-1](code-review-2026-12-24/04-renderer-core.md), [BED-2](code-review-2026-12-24/14-board-editor.md) |
| **Local copy and move have no owner**: each caller asks and checks a different part | EDT2-B2, B4 | [EDT2-1](code-review-2026-12-24/09-editors-tools.md) |
| **Unreadable is still empty** in places that do not use the durable stores | NAV2-B1, B2, CORE2-B4, MAIN2-B2, BRD-B3 | [CORE2-3](code-review-2026-12-24/04-renderer-core.md), [MAIN2-1](code-review-2026-12-24/01-main-services.md) |
| **Privacy follows the page, the route does not** | BRW2-B3, B4, BED-B1 | [BRW2-1](code-review-2026-12-24/05-browser.md) |
| **Links and mapped drives** are compared by text or not followed | EDT2-B1, B4, PLAT2-B5, CAT2-B7 | the owners above; no separate refactoring |
| **A value typed in a frame is saved with a delay that nobody can flush** | BRD-B5 | [BRD-1](code-review-2026-12-24/13-bundled-boards.md) |

## 4. Can a fresh agent find its way?

**Yes, and clearly better than three days ago.** Of eight new feature requests, two were easy, three easy to medium, and only one hard (an
`sftp://` provider: a URL scheme is registered in up to nine places). 3 of 96 random rows in the key-files pages were wrong or misleading.
All 94 new source files are listed.

What still costs time: five common jobs have no recipe ([NAV2-1](code-review-2026-12-24/11-navigability.md)), three architecture pages are too big for one read ([NAV2-3](code-review-2026-12-24/11-navigability.md)), and
one URL scheme has up to nine owners ([NAV2-2](code-review-2026-12-24/11-navigability.md)). One `window.persephone` method still costs 8 files ([BED-1](code-review-2026-12-24/14-board-editor.md)).

**Tests:** 49 of 238 test files were read, and they check what they say. The full run takes 88 minutes. Two workers would bring it to about 50
(the agent's estimate, [AUT2-1](code-review-2026-12-24/06-automation-testing.md)).

## 5. Proposed roadmap

Each line is about one epic. Effort is the agents' estimate: S under half a day, M a few days, L more.

### 5.1 Phase 0: before v5.0.26 is released

- **0.1 Files: done** in [EPIC-270](../epics/EPIC-270.md): EDT2-B1, EDT2-B2 with EDT2-1, CORE2-B1 with CORE2-1, CORE2-B3, EDC2-B1, NAV2-B1 and
  B2, CAT2-B6, CAT2-B10, SCR2-B1 with SCR2-2, MAIN2-B6. A lint rule forbids recursive `rmSync`. Also CORE2-B5, the copy half of EDT2-B4, and
  CORE2-4 except its last sentence (try strict UTF-8 before a remembered legacy codec).
- **0.2 Privacy: done** in [EPIC-271](../epics/EPIC-271.md): BRW2-B1, BED-B1, BED-B6, BRW2-B2, B3, B6 and B10, AUT2-B4.
- **0.3 Bundled boards: done** in [EPIC-272](../epics/EPIC-272.md): BRD-B1 to B5 and B9, with BRD-1 and the document half of BRD-2. Also BRD-B22, which
  ended with it.
- **0.4 Mneme, safe documents: done** in [EPIC-273](../epics/EPIC-273.md): NAT-B1 to B5, B18 and B19, with NAT-1 and NAT-2. Also NAT-B25 (decision D3),
  and NAT-B6 and B27, which ended with the new root registry.

### 5.2 Phase 1: by area, in any order

- **1.1 Mneme indexing: done** in [EPIC-274](../epics/EPIC-274.md): NAT-3, with NAT-B7, B9, B11 to B14, B16, B17 and B20, and
  the rest of B8, B10 and B15. NAT-7 is smaller now: the false texts about `model_update` and about embedding inside `write` are gone.
- **1.2 Documents and archives: done** in [EPIC-275](../epics/EPIC-275.md): CORE2-2, CORE2-3, with CORE2-B2, B4, B6, B7 and NAV2-B3. Also
  CORE2-B8, CORE2-B9 and the last sentence of CORE2-4.
- **1.3 Grid: done** in [EPIC-276](../epics/EPIC-276.md): EDC2-1, with EDC2-B2, B3, B5, B6 and B7. Also EDC2-2 with EDC2-B8, EDC2-B4 and EDC2-B9.
- **1.4 Trees, links and Git views: done** in [EPIC-277](../epics/EPIC-277.md): EDT2-2 to EDT2-4, with EDT2-B3 to B12 and MAIN2-B3 to B5. Also small
  items of the two reports about trees, links, file search and Git.
- **1.5 Private pages and guests: done** in [EPIC-278](../epics/EPIC-278.md): BRW2-1 to BRW2-3 with BRW2-B4, B5 and B7 to B9, SCR2-4 with SCR2-B4, decision D5, and
  the deleted profiles that EPIC-271 left. Also CORE2-5, the rules half of BRW2-4, and the privacy part of SCR2-B7 (a script whose page closes).
- **1.6 Board editor: done** in [EPIC-279](../epics/EPIC-279.md): BED-2, BED-3 and PLAT2-2, with BED-B2 to B5, B8 to B13 and PLAT2-B3. Also BRD-B21 (the
  other side of BED-B5), the path half of EDC-8, the three findings of EPIC-271 (a UNC path, the board's own content provider, the proxy that a board names), an
  installed board on a page with a route, and the small items of the area. BED-B7 could not be reproduced.
- **1.7 Terminal, capture, file watching: done** in [EPIC-280](../epics/EPIC-280.md): PLAT2-1, MAIN2-1, MAIN2-2, with PLAT2-B1, B2 and B4 to B9, MAIN2-B1, B2
  and B7 to B10, and BRD-B16 to B20. Also small items of the three reports. PLAT2-3 and MAIN2-3 are in the backlog.
- **1.8 REST Client and Excalidraw: done** in [EPIC-281](../epics/EPIC-281.md): the views of BRD-2, BRD-3, BRD-4 and BRD-6, with BRD-B6 to B8 and B10 to
  B15, what EPIC-272 left, and the small items about the two boards. The small items about samples and `boards-assets` are in the backlog.
- **1.9 Catalogs: done** in [EPIC-282](../epics/EPIC-282.md): CAT2-2 and CAT2-4, with CAT2-B1 to B5, B7 to B9 and B11 to B16, and the board side of
  CAT2-B10. Also two backlog rows about catalogs and the small items of the report that touch the same code; the others are in the backlog.
- **1.10 Keyboard, dropdowns, popovers: done** in [EPIC-283](../epics/EPIC-283.md): UI2-1 and UI2-2, with UI2-B1 to B4 and B6 to B19. Also the small items
  of the report about submenus, `Select`, `Textarea`, the tab strip and dead code. UI2-3 to UI2-5 and the other small items are in the backlog.
- **1.11 Scripts and automation: done** in [EPIC-284](../epics/EPIC-284.md): SCR2-1, SCR2-3 and AUT2-4, with SCR2-B2, B3, B5, B6 and the rest of B7, AUT2-B1 to B3 and B5 to B9. Also
  SCR-7, most of NAV2-5, one backlog row about the Log View and the small items that touch the same code. AUT2-5, the other small items and the open refactorings of the first round are in the backlog.
- **1.12 Snip tool and launcher: done** in [EPIC-285](../epics/EPIC-285.md): NAT-4 and NAT-5, with NAT-B21 to B24, B26 and B28 to B31. Also the small items of the report that touch the same
  code. NAT-6 and the other small items are in the backlog.

### 5.3 Phase 2: cheaper work later

- **2.1 Documents for agents: done** in [EPIC-286](../epics/EPIC-286.md): NAV2-1, NAV2-3, NAV2-4, NAT-7, BRD-5, with the key-files rows that report 11 names. NAV2-2, NAV2-6 to NAV2-8, the rest of NAV2-5
  and the other small items of that report are in the backlog.
- **2.2 A shorter UI test run: done** in [EPIC-287](../epics/EPIC-287.md): AUT2-1 to AUT2-3, with AUT-10, AUT-11, the tests that accept two behaviors and one cause of slow Git commands. AUT2-5 (old
  reports), AUT-3, AUT-4 and AUT-8 are in the backlog. The full run with two workers has not been timed yet.
- **2.3 File encryption with its own salt: done** in [EPIC-288](../epics/EPIC-288.md): UI2-B5, decision D4. New encryptions are `ENC-v002` (random salt, 600,000 rounds); `ENC-v001` stays readable and changes at the
  next save.

### 5.4 What I would not do now

- **CAT2-1 and CAT2-3** (both L): boards on the main-owned record, and one publish flow. Right in the long run, but the open bugs there have small
  fixes of their own.
- **BED-1:** a clear gain for new bridge methods, but it touches every one of them. Do it when the next group of methods is added.
- **The P3 refactorings:** put them in the backlog.

## 6. Decisions

**The owner agreed with every recommendation below on 2026-12-24.** No release is planned soon, so the roadmap is worked through without a rush,
in the order of section 5.

| # | Question | Recommendation |
|---|---|---|
| D1 | Do Phase 0 before the release of v5.0.26? | Yes. At least 0.1: the released version deletes files behind junctions. |
| D2 | Removing a toolset or extension that was published in place: delete the folder? | No. Remove only the registration and leave the author's folder. |
| D3 | Deleting in the Mneme tree and through its tools: Recycle Bin? | Yes for the tree. For tools: delete stays permanent, but a whole root is refused. |
| D4 | New encryption format with a random salt? | Yes. Old files stay readable and change format at the next save. Older app versions cannot read the new one. |
| D5 | Protected media (DRM) and Windows notifications in Tor and Incognito pages? | Off in Tor pages; ask in Incognito. |
| D6 | Text that is no number, when a column becomes "number"? | Say how many values do not fit, and leave them as they are. |

## 7. How this was produced

- **Scope:** all of `src/`, the Rust crates, the bundled boards and other assets, `scripts/`, `integration-test/` and the developer documents.
  **Not reviewed:** the separate Persephone Boards repository.
- **Method:** static scans, then fourteen Opus 5.6 agents at high effort, one area each: first the fixes, then what the first round had not
  read, then the rest. I checked the High claims in the source.
- **Limits:** almost everything comes from reading. Each report lists what it skipped.

| # | Area | Verdict | First round | Bugs (High) | Refactorings (P1) |
|---|---|---|---|---|---|
| 01 | [Main process services and windows](code-review-2026-12-24/01-main-services.md) | Good | Mixed | 10 (0) | 3 (0) |
| 02 | [Board platform across processes](code-review-2026-12-24/02-board-platform.md) | Good | Mixed, leaning Good | 9 (0) | 3 (2) |
| 03 | [Catalogs, installs, Tools & Editors](code-review-2026-12-24/03-catalogs-tools.md) | Good for toolsets and extensions; Mixed for boards, publish and release | Mixed | 16 (0) | 5 (2) |
| 04 | [Renderer core and documents](code-review-2026-12-24/04-renderer-core.md) | Good for documents, Mixed at the edges | Mixed | 9 (1) | 5 (1) |
| 05 | [Browser](code-review-2026-12-24/05-browser.md) | Good | Mixed, leaning Good | 10 (1) | 5 (1) |
| 06 | [Automation and testing](code-review-2026-12-24/06-automation-testing.md) | Good | Mixed | 9 (0) | 5 (1) |
| 07 | [Scripting, agent surface, MCP](code-review-2026-12-24/07-scripting-agent-surface.md) | Good | Mixed | 7 (0) | 4 (1) |
| 08 | [Editor framework and content editors](code-review-2026-12-24/08-editors-content.md) | Good; Grid write-back is the weak spot | Mixed | 10 (1) | 3 (0) |
| 09 | [Tool editors and trees](code-review-2026-12-24/09-editors-tools.md) | Mixed, clearly better | Mixed | 12 (2) | 4 (1) |
| 10 | [UIKit and shell](code-review-2026-12-24/10-uikit-shell.md) | Good | Mixed | 19 (0) | 5 (0) |
| 11 | [Fresh-agent navigability and documents](code-review-2026-12-24/11-navigability.md) | Good | Mixed | 3 (1) | 8 (1) |
| 12 | [Rust crates: Mneme, snip tool, launcher](code-review-2026-12-24/12-native-crates.md) | Mixed | not reviewed | 31 (4) | 7 (3) |
| 13 | [Bundled boards and shipped assets](code-review-2026-12-24/13-bundled-boards.md) | Mixed | not reviewed | 22 (3) | 6 (2) |
| 14 | [Board editor, shim and registry](code-review-2026-12-24/14-board-editor.md) | Mixed, leaning Good | part of 02, 03, 08 | 13 (1) | 4 (0) |

## Appendix A: all bugs

"New" means that it came in after 2026-12-21.

| ID | Severity | Status | Origin | Bug |
|---|---|---|---|---|
| [CORE2-B1](code-review-2026-12-24/04-renderer-core.md) | High | Fixed (EPIC-270) | older | After Save As, Back shows the old file under the new name, and Save overwrites the old file |
| [BRW2-B1](code-review-2026-12-24/05-browser.md) | High | Fixed (EPIC-271) | older | A page can make Tor and proxied sessions look up host names over the user's own DNS |
| [EDC2-B1](code-review-2026-12-24/08-editors-content.md) | High | Fixed (EPIC-270) | older | Changing a column's type to "number" cuts decimals and reads dates as years |
| [EDT2-B1](code-review-2026-12-24/09-editors-tools.md) | High | Fixed (EPIC-270) | older | Permanent delete of a folder also deletes what its junctions point to |
| [EDT2-B2](code-review-2026-12-24/09-editors-tools.md) | High | Fixed (EPIC-270) | older | Two selected files with the same name: moving them into one folder destroys the first |
| [NAV2-B1](code-review-2026-12-24/11-navigability.md) | High | Fixed (EPIC-270) | older | One locked read of `board-settings.json` makes the next change delete the settings of all other boards |
| [NAT-B1](code-review-2026-12-24/12-native-crates.md) | High | Fixed (EPIC-273) | older | Two parallel edits of one Mneme document lose one of them |
| [NAT-B2](code-review-2026-12-24/12-native-crates.md) | High | Fixed (EPIC-273) | older | Documents that are not UTF-8 are damaged by edit, by saving in Persephone and by copying between roots |
| [NAT-B3](code-review-2026-12-24/12-native-crates.md) | High | Fixed (EPIC-273) | older | `delete` with only the root name deletes the user's folder |
| [NAT-B4](code-review-2026-12-24/12-native-crates.md) | High | Fixed (EPIC-273) | older | One missing folder or one damaged index stops the whole Mneme service |
| [BRD-B1](code-review-2026-12-24/13-bundled-boards.md) | High | Fixed (EPIC-272) | older | A new or empty REST Client page drops the request the user types |
| [BRD-B2](code-review-2026-12-24/13-bundled-boards.md) | High | Fixed (EPIC-272) | older | A collection with a missing optional field cannot be saved |
| [BRD-B3](code-review-2026-12-24/13-bundled-boards.md) | High | Fixed (EPIC-272) | older | Excalidraw overwrites the shared library file from memory |
| [BED-B1](code-review-2026-12-24/14-board-editor.md) | High | Fixed (EPIC-271) | older | `persephone.content.open()` ignores the "internet only" permission and the private session of a link |
| [MAIN2-B1](code-review-2026-12-24/01-main-services.md) | Medium | Fixed (EPIC-280) | older | An open file is no longer watched after its folder was deleted and made again |
| [MAIN2-B2](code-review-2026-12-24/01-main-services.md) | Medium | Fixed (EPIC-280) | older | A damaged or locked `config.json` stops Persephone from starting |
| [MAIN2-B3](code-review-2026-12-24/01-main-services.md) | Medium | Fixed (EPIC-277) | older | Excluding a folder in file search also skips folders whose name ends the same way |
| [MAIN2-B4](code-review-2026-12-24/01-main-services.md) | Medium | Fixed (EPIC-277) | older | The Git history is broken when the user has `log.showSignature` on |
| [MAIN2-B5](code-review-2026-12-24/01-main-services.md) | Medium | Fixed (EPIC-277) | older | Git loses the user's SSH and credential program |
| [MAIN2-B6](code-review-2026-12-24/01-main-services.md) | Medium | Fixed (EPIC-270) | older | A window recording is deleted when its last step fails |
| [MAIN2-B7](code-review-2026-12-24/01-main-services.md) | Medium | Fixed (EPIC-280) | older | A network folder that goes away is not watched again, or slows the window |
| [PLAT2-B1](code-review-2026-12-24/02-board-platform.md) | Medium | Fixed (EPIC-280) | older | Heavy output while a terminal re-attaches ends the shell |
| [PLAT2-B2](code-review-2026-12-24/02-board-platform.md) | Medium | Fixed (EPIC-280) | older | A flooding detached terminal can crash the terminal host, and with it every terminal |
| [PLAT2-B3](code-review-2026-12-24/02-board-platform.md) | Medium | Fixed (EPIC-279) | older | Links of a board go to a tab that no longer shows the board |
| [CAT2-B1](code-review-2026-12-24/03-catalogs-tools.md) | Medium | Fixed (EPIC-282) | older | One failed refresh blocks Push and Release of every board of that repository, with a wrong message |
| [CAT2-B2](code-review-2026-12-24/03-catalogs-tools.md) | Medium | Fixed (EPIC-282) | older | The Release review of a toolset or extension offers tracked files, but unticking one has no effect |
| [CAT2-B3](code-review-2026-12-24/03-catalogs-tools.md) | Medium | Fixed (EPIC-282) | older | A killed install or update leaves a lock file, and the item can then never be installed again |
| [CAT2-B4](code-review-2026-12-24/03-catalogs-tools.md) | Medium | Fixed (EPIC-282) | older | The download of an install, update or discard has no time limit and holds the repository |
| [CAT2-B5](code-review-2026-12-24/03-catalogs-tools.md) | Medium | Fixed (EPIC-282) | older | A toolset whose folder the user deleted cannot be installed again |
| [CAT2-B6](code-review-2026-12-24/03-catalogs-tools.md) | Medium | Fixed (EPIC-270) | older | "Delete and continue" in Board Info deletes the old folder before the new board is downloaded |
| [CAT2-B7](code-review-2026-12-24/03-catalogs-tools.md) | Medium | Fixed (EPIC-282) | older | An item in a folder that is reached through a link or a mapped drive can be installed, but not updated or removed |
| [CAT2-B8](code-review-2026-12-24/03-catalogs-tools.md) | Medium | Fixed (EPIC-282) | older | A toolset that is unregistered in one window still runs in the others, and Refresh does not help |
| [CAT2-B9](code-review-2026-12-24/03-catalogs-tools.md) | Medium | Fixed (EPIC-282) | older | Publishing from Windows removes the "executable" mark of every file |
| [CAT2-B10](code-review-2026-12-24/03-catalogs-tools.md) | Medium | Fixed (EPIC-270) | older | Removing an item that was published in place deletes the author's working folder for good |
| [CORE2-B2](code-review-2026-12-24/04-renderer-core.md) | Medium | Fixed (EPIC-275) | older | Saving two entries of one archive close together loses one edit, also from the open tab |
| [CORE2-B3](code-review-2026-12-24/04-renderer-core.md) | Medium | Fixed (EPIC-270) | older | Editing a large file that is not UTF-8 destroys every non-ASCII character in it |
| [CORE2-B4](code-review-2026-12-24/04-renderer-core.md) | Medium | Fixed (EPIC-275) | older | A file that cannot be read opens as an empty page, with no message and no Retry |
| [CORE2-B5](code-review-2026-12-24/04-renderer-core.md) | Medium | Fixed (EPIC-270) | older | Renaming an archive entry from its tab leaves the tab pointing at a path that does not exist |
| [CORE2-B6](code-review-2026-12-24/04-renderer-core.md) | Medium | Fixed (EPIC-275) | older | `file://` links to a network share do not open: every relative link in Markdown on a share is dead |
| [BRW2-B2](code-review-2026-12-24/05-browser.md) | Medium | Fixed (EPIC-271) | older | Text copied in an Incognito or Tor page is saved in the clipboard history, where agents can read it |
| [BRW2-B3](code-review-2026-12-24/05-browser.md) | Medium | Fixed (EPIC-271) | older | A link the user opens in Incognito can open in an Incognito page that an agent owns |
| [BRW2-B4](code-review-2026-12-24/05-browser.md) | Medium | Fixed (EPIC-278) | older | Pages taken out of a Tor or proxied page load their content over the direct connection |
| [BRW2-B5](code-review-2026-12-24/05-browser.md) | Medium | Fixed (EPIC-278) | older | Clicking a download link removes the site's actions and denies an open permission request |
| [BRW2-B6](code-review-2026-12-24/05-browser.md) | Medium | Fixed (EPIC-271) | older | Deleting a browser profile, or clearing its data, leaves its search history |
| [BRW2-B10](code-review-2026-12-24/05-browser.md) | Medium | Fixed (EPIC-271) | older | A frame inside a page can cover the whole page through Cinema mode |
| [AUT2-B1](code-review-2026-12-24/06-automation-testing.md) | Medium | Fixed (EPIC-284) | older | A Ctrl, Alt or Meta chord for an element in a cross-site iframe is sent to the main frame |
| [AUT2-B2](code-review-2026-12-24/06-automation-testing.md) | Medium | Fixed (EPIC-284) | older | `type()` and `clear()` on a read-only field report success and change nothing |
| [AUT2-B3](code-review-2026-12-24/06-automation-testing.md) | Medium | Fixed (EPIC-284) | older | `waitForNavigation` times out on a page that is still loading but has a loaded iframe |
| [AUT2-B4](code-review-2026-12-24/06-automation-testing.md) | Medium | Fixed (EPIC-271) | older | Tests write the user's clipboard into log files and destroy an image on it |
| [AUT2-B5](code-review-2026-12-24/06-automation-testing.md) | Medium | Fixed (EPIC-284) | older | When the app crashes in a test run, the test waits 30 s and says "timed out" |
| [SCR2-B1](code-review-2026-12-24/07-scripting-agent-surface.md) | Medium | Fixed (EPIC-270) | older | The script panel edits an old copy of a library script and overwrites the file |
| [SCR2-B2](code-review-2026-12-24/07-scripting-agent-surface.md) | Medium | Fixed (EPIC-284) | older | `highlight`, `elements` and `page.panels.explorer` do not exist in scripts, although typed and documented |
| [SCR2-B3](code-review-2026-12-24/07-scripting-agent-surface.md) | Medium | Fixed (EPIC-284) | older | The Log View drops lines that another program appends, and a parse error never goes away |
| [SCR2-B4](code-review-2026-12-24/07-scripting-agent-surface.md) | Medium | Fixed (EPIC-278) | older | An agent sees the dialogs and notifications of a user's private page |
| [SCR2-B6](code-review-2026-12-24/07-scripting-agent-surface.md) | Medium | Fixed (EPIC-284) | older | Setting `columns` on a Log View grid changes nothing |
| [EDC2-B2](code-review-2026-12-24/08-editors-content.md) | Medium | Fixed (EPIC-276) | older | The CSV delimiter is guessed again on every attach, and editing under a wrong guess damages the file |
| [EDC2-B3](code-review-2026-12-24/08-editors-content.md) | Medium | Fixed (EPIC-276) | older | The Grid hides JSON and JSONL columns that only a few rows have |
| [EDC2-B4](code-review-2026-12-24/08-editors-content.md) | Medium | Fixed (EPIC-276) | older | A remote image page shows a broken picture after a restart, although its copy is in the cache |
| [EDC2-B5](code-review-2026-12-24/08-editors-content.md) | Medium | Fixed (EPIC-276) | new | A new row in a list of plain values is saved as an object |
| [EDC2-B6](code-review-2026-12-24/08-editors-content.md) | Medium | Fixed (EPIC-276) | older | One cell edit still changes text the user did not touch |
| [EDT2-B3](code-review-2026-12-24/09-editors-tools.md) | Medium | Fixed (EPIC-277) | older | File Search results cannot be collapsed after the search has finished |
| [EDT2-B4](code-review-2026-12-24/09-editors-tools.md) | Medium | Fixed (EPIC-270, EPIC-277) | older | Folders that are links are shown as files, and stop a copy in the middle |
| [EDT2-B5](code-review-2026-12-24/09-editors-tools.md) | Medium | Fixed (EPIC-277) | new | Dropping files on a folder in a Mneme tree fails with "could not list" |
| [EDT2-B6](code-review-2026-12-24/09-editors-tools.md) | Medium | Fixed (EPIC-277) | older | Git Diff keeps showing the old "Staged" and "HEAD" text after stage or commit |
| [EDT2-B7](code-review-2026-12-24/09-editors-tools.md) | Medium | Fixed (EPIC-277) | older | Picking a parent category in the link dialog creates a folder without a name |
| [UI2-B1](code-review-2026-12-24/10-uikit-shell.md) | Medium | Fixed (EPIC-283) | older | A dialog taller than the window loses its title and its buttons |
| [UI2-B2](code-review-2026-12-24/10-uikit-shell.md) | Medium | Fixed (EPIC-283) | older | Typing in a Select keeps the old highlight, so Enter picks another row or nothing |
| [UI2-B3](code-review-2026-12-24/10-uikit-shell.md) | Medium | Fixed (EPIC-283) | older | Checkbox cannot be used with the keyboard and has no role |
| [UI2-B4](code-review-2026-12-24/10-uikit-shell.md) | Medium | Fixed (EPIC-283) | older | With three errors on screen, the next error is not shown |
| [UI2-B5](code-review-2026-12-24/10-uikit-shell.md) | Medium | Fixed (EPIC-288) | older | Every encrypted file uses the same salt |
| [NAV2-B2](code-review-2026-12-24/11-navigability.md) | Medium | Fixed (EPIC-270) | older | A locked or unreadable board variables file counts as an empty one |
| [NAV2-B3](code-review-2026-12-24/11-navigability.md) | Medium | Fixed (EPIC-275) | older | A `!` in a folder or file name is taken for an archive entry in three places |
| [NAT-B5](code-review-2026-12-24/12-native-crates.md) | Medium | Fixed (EPIC-273) | older | Document and config writes are not atomic |
| [NAT-B6](code-review-2026-12-24/12-native-crates.md) | Medium | Fixed (EPIC-273) | older | A failed "Add root" stays registered in memory and is saved later |
| [NAT-B7](code-review-2026-12-24/12-native-crates.md) | Medium | Fixed (EPIC-274) | older | A downloaded embedding model is not used until Mneme restarts, while the UI says "Ready" |
| [NAT-B8](code-review-2026-12-24/12-native-crates.md) | Medium | Fixed (EPIC-274) | older | New include/ignore filters are lost when they are set while the root is being indexed |
| [NAT-B9](code-review-2026-12-24/12-native-crates.md) | Medium | Fixed (EPIC-274) | older | File changes during a manual reindex are not indexed |
| [NAT-B10](code-review-2026-12-24/12-native-crates.md) | Medium | Fixed (EPIC-274) | older | Change notices wait for the whole indexing pass, so a save can overwrite newer text without a question |
| [NAT-B11](code-review-2026-12-24/12-native-crates.md) | Medium | Fixed (EPIC-274) | older | Folder delete, folder rename and moves wait for the running indexing pass and then report failure |
| [NAT-B12](code-review-2026-12-24/12-native-crates.md) | Medium | Fixed (EPIC-274) | older | "Reindex" in the config page stops after 60 seconds |
| [NAT-B13](code-review-2026-12-24/12-native-crates.md) | Medium | Fixed (EPIC-274) | older | All chunks of a document are embedded in one batch, and one failure stops the rest of the root |
| [NAT-B14](code-review-2026-12-24/12-native-crates.md) | Medium | Fixed (EPIC-274) | older | Every status call reads and hashes the 357 MB model |
| [NAT-B15](code-review-2026-12-24/12-native-crates.md) | Medium | Fixed (EPIC-274) | older | Start waits for a walk over every file of every root; a large root can pass the 20 s limit |
| [NAT-B16](code-review-2026-12-24/12-native-crates.md) | Medium | Fixed (EPIC-274) | older | One unreadable folder or locked file breaks tree, search by name, grep and indexing for the whole root |
| [NAT-B17](code-review-2026-12-24/12-native-crates.md) | Medium | Fixed (EPIC-274) | older | Each expanded folder in the Mneme tree walks the whole root twice |
| [NAT-B18](code-review-2026-12-24/12-native-crates.md) | Medium | Fixed (EPIC-273) | older | A path can leave the root when the file does not exist yet |
| [NAT-B19](code-review-2026-12-24/12-native-crates.md) | Medium | Fixed (EPIC-273) | older | Edits with more than one line fail on files with Windows line endings |
| [NAT-B20](code-review-2026-12-24/12-native-crates.md) | Medium | Fixed (EPIC-274) | older | The model download can hang for ever or fail for ever |
| [NAT-B21](code-review-2026-12-24/12-native-crates.md) | Medium | Fixed (EPIC-285) | older | Alt+F4 on the snip overlay leaves the Persephone windows hidden |
| [NAT-B22](code-review-2026-12-24/12-native-crates.md) | Medium | Fixed (EPIC-285) | older | A snip that is dragged past the left or top edge of its monitor contains extra pixels |
| [NAT-B23](code-review-2026-12-24/12-native-crates.md) | Medium | Fixed (EPIC-285) | older | The launcher cannot open a relative path on a network drive |
| [NAT-B24](code-review-2026-12-24/12-native-crates.md) | Medium | Fixed (EPIC-285) | older | Mneme documents with a space, a bracket or `#` in the name cannot be opened from links |
| [NAT-B25](code-review-2026-12-24/12-native-crates.md) | Medium | Fixed (EPIC-273) | older | Deleting in the Mneme tree is permanent and the question does not say so |
| [NAT-B26](code-review-2026-12-24/12-native-crates.md) | Medium | Fixed (EPIC-285; not run on Linux) | older | On Linux, Mneme keeps running after a crash of Persephone and blocks the next start |
| [BRD-B4](code-review-2026-12-24/13-bundled-boards.md) | Medium | Fixed (EPIC-272) | older | Installing an Excalidraw library from the web always fails |
| [BRD-B5](code-review-2026-12-24/13-bundled-boards.md) | Medium | Fixed (EPIC-272) | older | Ctrl+S, close, reload and editor switch miss the last half second of edits |
| [BRD-B6](code-review-2026-12-24/13-bundled-boards.md) | Medium | Fixed (EPIC-281) | older | Edits in the JSON headers view are not recorded |
| [BRD-B7](code-review-2026-12-24/13-bundled-boards.md) | Medium | Fixed (EPIC-281) | older | An invalid JSON header text blocks other requests |
| [BRD-B8](code-review-2026-12-24/13-bundled-boards.md) | Medium | Fixed (EPIC-281) | older | Every model change rebuilds the whole REST Client view |
| [BRD-B9](code-review-2026-12-24/13-bundled-boards.md) | Medium | Fixed (EPIC-272) | older | "Copy as cURL (cmd)" produces a command that breaks, and can run part of the body |
| [BRD-B10](code-review-2026-12-24/13-bundled-boards.md) | Medium | Fixed (EPIC-281) | older | "Copy as" leaves out multipart and binary bodies |
| [BRD-B11](code-review-2026-12-24/13-bundled-boards.md) | Medium | Fixed (EPIC-281) | older | cURL import gives a wrong request for common commands |
| [BRD-B12](code-review-2026-12-24/13-bundled-boards.md) | Medium | Fixed (EPIC-281) | older | Office files, archives and fonts are treated as text responses |
| [BRD-B13](code-review-2026-12-24/13-bundled-boards.md) | Medium | Fixed (EPIC-281) | older | A change of canvas background or grid is not saved |
| [BRD-B14](code-review-2026-12-24/13-bundled-boards.md) | Medium | Fixed (EPIC-281) | older | A damaged `.excalidraw` file gives a blank page |
| [BRD-B15](code-review-2026-12-24/13-bundled-boards.md) | Medium | Fixed (EPIC-281) | older | Scenes from outside skip Excalidraw's repair step |
| [BRD-B16](code-review-2026-12-24/13-bundled-boards.md) | Medium | Fixed (EPIC-280) | older | Shell integration takes the exit code away from the user |
| [BRD-B17](code-review-2026-12-24/13-bundled-boards.md) | Medium | Fixed (EPIC-280) | older | Windows PowerShell with the default policy cannot load the integration script |
| [BED-B2](code-review-2026-12-24/14-board-editor.md) | Medium | Fixed (EPIC-279) | older | Updating one toolbar control resets what the user typed or chose in all others |
| [BED-B3](code-review-2026-12-24/14-board-editor.md) | Medium | Fixed (EPIC-279) | older | Status text, tab mute button and working state are lost when a board sets them while it loads |
| [BED-B4](code-review-2026-12-24/14-board-editor.md) | Medium | Fixed (EPIC-279) | older | A content board keeps the old file path after Save As or a rename |
| [BED-B5](code-review-2026-12-24/14-board-editor.md) | Medium | Fixed (EPIC-279) | older | "Open Image in New Tab" fails for JPEG, WebP, GIF and SVG images in a board |
| [BED-B6](code-review-2026-12-24/14-board-editor.md) | Medium | Fixed (EPIC-271) | older | A board without any permission can read the user's Mneme documents |
| [BED-B7](code-review-2026-12-24/14-board-editor.md) | Medium | Not reproduced (EPIC-279) | older | A catalog event at startup can make boards restore as the wrong editor |
| [MAIN2-B8](code-review-2026-12-24/01-main-services.md) | Low | Fixed (EPIC-280) | older | A window whose renderer crashed stays blank after "Show" or a plain start |
| [MAIN2-B9](code-review-2026-12-24/01-main-services.md) | Low | Fixed (EPIC-280) | older | Setting the default browser never tells Windows and leaves a file named `$null` |
| [MAIN2-B10](code-review-2026-12-24/01-main-services.md) | Low | Fixed (EPIC-280) | older | A write to a clipboard watcher that just died can raise an error box in main |
| [PLAT2-B4](code-review-2026-12-24/02-board-platform.md) | Low | Fixed (EPIC-280) | older | Two pages of one board that start together can lose each other's source grants |
| [PLAT2-B5](code-review-2026-12-24/02-board-platform.md) | Low | Fixed (EPIC-280) | older | Remembered files and folders do not work for a board behind a junction or a mapped drive |
| [PLAT2-B6](code-review-2026-12-24/02-board-platform.md) | Low | Fixed (EPIC-280) | older | After a board service restarts, an open document from it no longer notices changes |
| [PLAT2-B7](code-review-2026-12-24/02-board-platform.md) | Low | Fixed (EPIC-280) | older | A raw microphone capture never ends when the device is unplugged |
| [PLAT2-B8](code-review-2026-12-24/02-board-platform.md) | Low | Fixed (EPIC-280) | older | Dictation stops without a word when the microphone is lost |
| [PLAT2-B9](code-review-2026-12-24/02-board-platform.md) | Low | Fixed (EPIC-280) | new | One slow service stop holds up every other board |
| [CAT2-B11](code-review-2026-12-24/03-catalogs-tools.md) | Low | Fixed (EPIC-282) | older | A failure after main installed or switched a Git board leaves a state that the app does not repair |
| [CAT2-B12](code-review-2026-12-24/03-catalogs-tools.md) | Low | Fixed (EPIC-282) | older | One bad entry in the repository list resets the list and deletes the other clones |
| [CAT2-B13](code-review-2026-12-24/03-catalogs-tools.md) | Low | Fixed (EPIC-282) | older | A toolset or extension whose folder moved inside its repository never gets an update again |
| [CAT2-B14](code-review-2026-12-24/03-catalogs-tools.md) | Low | Fixed (EPIC-282) | older | Publishing waits for all other repositories before the dialog can be closed |
| [CAT2-B15](code-review-2026-12-24/03-catalogs-tools.md) | Low | Fixed (EPIC-282) | new | Retrying a release of a board on another branch can link the wrong commit or never link |
| [CAT2-B16](code-review-2026-12-24/03-catalogs-tools.md) | Low | Fixed (EPIC-282) | older | Push and Release from a disabled repository change the remote and then always fail to link |
| [CORE2-B7](code-review-2026-12-24/04-renderer-core.md) | Low | Fixed (EPIC-275) | older | Text that never pauses is never written to its draft |
| [CORE2-B8](code-review-2026-12-24/04-renderer-core.md) | Low | Fixed (EPIC-275) | older | One large file stops the loading of a whole TypeScript project |
| [CORE2-B9](code-review-2026-12-24/04-renderer-core.md) | Low | Fixed (EPIC-275) | older | A pasted cURL command with an option that takes a value opens the wrong address |
| [BRW2-B7](code-review-2026-12-24/05-browser.md) | Low | Fixed (EPIC-278) | older | A crashed web page shows an empty area with no message |
| [BRW2-B8](code-review-2026-12-24/05-browser.md) | Low | Fixed (EPIC-278) | older | The find bar shows the numbers of another tab |
| [BRW2-B9](code-review-2026-12-24/05-browser.md) | Low | Fixed (EPIC-278) | older | A download from a private page is added to Windows' list of recent files |
| [AUT2-B6](code-review-2026-12-24/06-automation-testing.md) | Low | Fixed (EPIC-284) | older | `waitForResponse` does not end at its own timeout while a frame is blocked |
| [AUT2-B7](code-review-2026-12-24/06-automation-testing.md) | Low | Fixed (EPIC-284) | older | Releasing a modifier reports it as still held |
| [AUT2-B8](code-review-2026-12-24/06-automation-testing.md) | Low | Fixed (EPIC-284) | older | A narrowed run throws the rest of the failure list away |
| [AUT2-B9](code-review-2026-12-24/06-automation-testing.md) | Low | Fixed (EPIC-284) | older | Catalog test repositories depend on the user's own Git configuration |
| [SCR2-B5](code-review-2026-12-24/07-scripting-agent-surface.md) | Low | Fixed (EPIC-284) | older | The MCP Inspector sends nullable number, boolean and object arguments as text |
| [SCR2-B7](code-review-2026-12-24/07-scripting-agent-surface.md) | Low | Fixed (EPIC-284) | older | Smaller confirmed bugs |
| [EDC2-B7](code-review-2026-12-24/08-editors-content.md) | Low | Fixed (EPIC-276) | new | Large JSON with ordinary 16-digit decimals opens about 6 times slower |
| [EDC2-B8](code-review-2026-12-24/08-editors-content.md) | Low | Fixed (EPIC-276) | older | Switching to an editor that loads the file itself does not check anything after the wait |
| [EDC2-B9](code-review-2026-12-24/08-editors-content.md) | Low | Fixed (EPIC-276) | older | Markdown search loses the current match when the number of matches stays the same |
| [EDC2-B10](code-review-2026-12-24/08-editors-content.md) | Low | Open, PLAUSIBLE (backlog) | older | The Image Viewer never shows a changed image file |
| [EDT2-B8](code-review-2026-12-24/09-editors-tools.md) | Low | Fixed (EPIC-277) | older | A saved link to a folder cannot be opened from the Collections tree |
| [EDT2-B9](code-review-2026-12-24/09-editors-tools.md) | Low | Fixed (EPIC-277) | older | Imported links appear in reverse order |
| [EDT2-B10](code-review-2026-12-24/09-editors-tools.md) | Low | Fixed (EPIC-277) | older | In a collection that was never saved, links cannot be dragged to a category |
| [EDT2-B11](code-review-2026-12-24/09-editors-tools.md) | Low | Fixed (EPIC-277) | older | Two windows overwrite each other's folder view modes |
| [EDT2-B12](code-review-2026-12-24/09-editors-tools.md) | Low | Fixed (EPIC-277) | older | Delete in a filtered tree also deletes selected rows that the filter hides |
| [UI2-B6](code-review-2026-12-24/10-uikit-shell.md) | Low | Fixed (EPIC-283) | older | The suggestion list of tag and category fields does not follow the highlight |
| [UI2-B7](code-review-2026-12-24/10-uikit-shell.md) | Low | Fixed (EPIC-283) | older | Shift+Tab leaves a dialog when the dialog itself has the focus |
| [UI2-B8](code-review-2026-12-24/10-uikit-shell.md) | Low | Fixed (EPIC-283) | older | Popovers and the Menu Bar do not give the keyboard back |
| [UI2-B9](code-review-2026-12-24/10-uikit-shell.md) | Low | Fixed (EPIC-283) | older | Most buttons show no keyboard focus |
| [UI2-B10](code-review-2026-12-24/10-uikit-shell.md) | Low | Fixed (EPIC-283) | older | A second click on a menu button opens the menu again |
| [UI2-B11](code-review-2026-12-24/10-uikit-shell.md) | Low | Fixed (EPIC-283) | older | The row tooltip opens over the context menu |
| [UI2-B12](code-review-2026-12-24/10-uikit-shell.md) | Low | Fixed (EPIC-283) | older | Dropdowns open again when the focus comes back by itself |
| [UI2-B13](code-review-2026-12-24/10-uikit-shell.md) | Low | Fixed (EPIC-283) | older | One dialog view that throws blocks all dialogs of the window |
| [UI2-B14](code-review-2026-12-24/10-uikit-shell.md) | Low | Fixed (EPIC-283) | older | An image does not fit again when its page changes size |
| [UI2-B15](code-review-2026-12-24/10-uikit-shell.md) | Low | Fixed (EPIC-283) | older | The Markdown minimap is a second copy of the document for the keyboard and screen readers |
| [UI2-B16](code-review-2026-12-24/10-uikit-shell.md) | Low | Fixed (EPIC-283) | older | Open Tabs in the Menu Bar keeps the old selection |
| [UI2-B17](code-review-2026-12-24/10-uikit-shell.md) | Low | Fixed (EPIC-283) | older | Ctrl+F does nothing in the Script Library right after a folder is linked |
| [UI2-B18](code-review-2026-12-24/10-uikit-shell.md) | Low | Fixed (EPIC-283) | new | Cancel does nothing while a rename or a new file is running |
| [UI2-B19](code-review-2026-12-24/10-uikit-shell.md) | Low | Fixed (EPIC-283) | older | Pasted text in a Textarea cannot be undone |
| [NAT-B27](code-review-2026-12-24/12-native-crates.md) | Low | Fixed (EPIC-273) | older | A root that disappears while Mneme runs is not watched again |
| [NAT-B28](code-review-2026-12-24/12-native-crates.md) | Low | Fixed (EPIC-285) | older | Search limits: many results or a filter over a very large root return an error |
| [NAT-B29](code-review-2026-12-24/12-native-crates.md) | Low | Fixed (EPIC-285) | older | A second save within the same second with the same size is not indexed |
| [NAT-B30](code-review-2026-12-24/12-native-crates.md) | Low | Fixed (EPIC-285) | older | The documented access token does nothing |
| [NAT-B31](code-review-2026-12-24/12-native-crates.md) | Low | Fixed (EPIC-285) | older | The launcher does not understand `file:` addresses, although main does |
| [BRD-B18](code-review-2026-12-24/13-bundled-boards.md) | Low | Fixed (EPIC-280) | older | OSC 8 links in the terminal ask, then do not open |
| [BRD-B19](code-review-2026-12-24/13-bundled-boards.md) | Low | Fixed (EPIC-280) | older | The exit message can appear before the last output |
| [BRD-B20](code-review-2026-12-24/13-bundled-boards.md) | Low | Fixed (EPIC-280) | older | An agent cannot `run` in a resumed terminal |
| [BRD-B21](code-review-2026-12-24/13-bundled-boards.md) | Low | Fixed (EPIC-279) | older | "Open in Image Viewer" works only for PNG |
| [BRD-B22](code-review-2026-12-24/13-bundled-boards.md) | Low | Fixed (EPIC-272) | older | The Requests panel can delete the saved responses |
| [BED-B8](code-review-2026-12-24/14-board-editor.md) | Low | Fixed (EPIC-279) | older | A board page that cannot show its board has no way out, and a disabled bundled board shows a dead "Trust board" button |
| [BED-B9](code-review-2026-12-24/14-board-editor.md) | Low | Fixed (EPIC-279) | older | Board properties call a bundled board "Not trusted" and offer an Unregister that does nothing |
| [BED-B10](code-review-2026-12-24/14-board-editor.md) | Low | Fixed (EPIC-279) | older | One argument that cannot be copied, passed at startup, breaks the whole bridge of a board |
| [BED-B11](code-review-2026-12-24/14-board-editor.md) | Low | Fixed (EPIC-279) | older | Two frames of a content board do not see each other's edits |
| [BED-B12](code-review-2026-12-24/14-board-editor.md) | Low | Fixed (EPIC-279) | older | The built-in right-click menu dies when a board redraws its body |
| [BED-B13](code-review-2026-12-24/14-board-editor.md) | Low | Fixed (EPIC-279) | older | Catalog screenshots show their placeholder at the wrong time |

## Appendix B: all refactorings

| ID | Priority | Effort | Refactoring |
|---|---|---|---|
| [PLAT2-1](code-review-2026-12-24/02-board-platform.md) | P1 | S | One place that decides whether the pty may run - **done (EPIC-280)** |
| [PLAT2-2](code-review-2026-12-24/02-board-platform.md) | P1 | S | The page of a link handler is looked up, not remembered - **done (EPIC-279)** |
| [CAT2-2](code-review-2026-12-24/03-catalogs-tools.md) | P1 | M | The list of registered toolsets moves to main - **done (EPIC-282)** |
| [CAT2-4](code-review-2026-12-24/03-catalogs-tools.md) | P1 | S | A catalog checkout step that prepares, then applies - **done (EPIC-282)** |
| [CORE2-1](code-review-2026-12-24/04-renderer-core.md) | P1 | S | One place that changes the source of a text document - **done (EPIC-270)** |
| [BRW2-1](code-review-2026-12-24/05-browser.md) | P1 | M | One record for what a page inherits: privacy and route - **done (EPIC-278)** |
| [AUT2-1](code-review-2026-12-24/06-automation-testing.md) | P1 | M | Make the suite shorter - **done (EPIC-287)** |
| [SCR2-1](code-review-2026-12-24/07-scripting-agent-surface.md) | P1 | M | Give scripts the same members as the `call` tree, and let the compiler check it - **done (EPIC-284)** |
| [EDT2-1](code-review-2026-12-24/09-editors-tools.md) | P1 | M | One owner for local copy and move - **done (EPIC-270)** |
| [NAV2-1](code-review-2026-12-24/11-navigability.md) | P1 | S | Five more recipes in `how-to-add.md` - **done (EPIC-286)** |
| [NAT-1](code-review-2026-12-24/12-native-crates.md) | P1 | M | `DocumentStore` becomes the one safe owner of file changes - **done (EPIC-273)** |
| [NAT-2](code-review-2026-12-24/12-native-crates.md) | P1 | M | One root registry with a state per root - **done (EPIC-273)** |
| [NAT-3](code-review-2026-12-24/12-native-crates.md) | P1 | M | One indexing worker per root; everything else only requests a pass - **done (EPIC-274)** |
| [BRD-1](code-review-2026-12-24/13-bundled-boards.md) | P1 | M | A flush request for content boards - **done (EPIC-272)** |
| [BRD-2](code-review-2026-12-24/13-bundled-boards.md) | P1 | M | REST Client: one owner of the document, views that update - **done (EPIC-272, EPIC-281)** |
| [MAIN2-1](code-review-2026-12-24/01-main-services.md) | P2 | S | Retire electron-store - **done (EPIC-280)** |
| [MAIN2-2](code-review-2026-12-24/01-main-services.md) | P2 | M | Let the path-watch service own recovery - **done (EPIC-280)** |
| [PLAT2-3](code-review-2026-12-24/02-board-platform.md) | P2 | S | Put the board host's composition into `board-host/` (replaces PLAT-5) - in the backlog |
| [CAT2-1](code-review-2026-12-24/03-catalogs-tools.md) | P2 | L | Main owns the board install record and its Git transaction - in the backlog |
| [CAT2-3](code-review-2026-12-24/03-catalogs-tools.md) | P2 | L | One publish and release flow without policies (CAT-3 and CAT-4 of the first round, still open) - in the backlog |
| [CORE2-2](code-review-2026-12-24/04-renderer-core.md) | P2 | M | An archive entry is a source, not a transform - **done (EPIC-275)** |
| [CORE2-3](code-review-2026-12-24/04-renderer-core.md) | P2 | S | A failed load is a state of the document, not an empty text - **done (EPIC-275)** |
| [CORE2-5](code-review-2026-12-24/04-renderer-core.md) | P2 | S | "Session only" is applied where a page's editor is created - **done (EPIC-278)** |
| [BRW2-2](code-review-2026-12-24/05-browser.md) | P2 | S | One "document left" signal per tab - **done (EPIC-278)** |
| [BRW2-3](code-review-2026-12-24/05-browser.md) | P2 | S | The end of a private session also ends its downloads and handles - **done (EPIC-278)** |
| [BRW2-4](code-review-2026-12-24/05-browser.md) | P2 | S | Split the permission policy (BRW-4, still open) - **rules of web pages done (EPIC-278)**; the split is in the backlog |
| [AUT2-2](code-review-2026-12-24/06-automation-testing.md) | P2 | S | One way to start a test app - **done (EPIC-287)** |
| [AUT2-3](code-review-2026-12-24/06-automation-testing.md) | P2 | M | Shared test helpers, and a matcher for a rejected call - **done (EPIC-287)** |
| [AUT2-4](code-review-2026-12-24/06-automation-testing.md) | P2 | S | `type` and `pressKey` go through the action pipeline - **done (EPIC-284)** |
| [SCR2-2](code-review-2026-12-24/07-scripting-agent-surface.md) | P2 | S | The library script of the panel gets one owner - **done (EPIC-270)** |
| [SCR2-3](code-review-2026-12-24/07-scripting-agent-surface.md) | P2 | S | `JsonlLogDocument` compares text, not line counts - **done (EPIC-284)** |
| [SCR2-4](code-review-2026-12-24/07-scripting-agent-surface.md) | P2 | M | Dialogs and notifications know the page that raised them - **done (EPIC-278)** |
| [EDC2-1](code-review-2026-12-24/08-editors-content.md) | P2 | M | Write the rows nobody touched from their source text - **done (EPIC-276)** |
| [EDC2-2](code-review-2026-12-24/08-editors-content.md) | P2 | S | One owner for "install the new editor after a wait" - **done (EPIC-276)** |
| [EDT2-2](code-review-2026-12-24/09-editors-tools.md) | P2 | S | One kind of target path for a drop - **done (EPIC-277)** |
| [EDT2-3](code-review-2026-12-24/09-editors-tools.md) | P2 | S | In a link tree, only a category is a directory - **done (EPIC-277)** |
| [EDT2-4](code-review-2026-12-24/09-editors-tools.md) | P2 | S | Finish EDT-5: one projection in `TreeProviderViewModel` - **done (EPIC-277)** |
| [UI2-1](code-review-2026-12-24/10-uikit-shell.md) | P2 | M | Popovers and the Menu Bar join the overlay focus owner, and a popover knows its own anchor - **done (EPIC-283)** |
| [UI2-2](code-review-2026-12-24/10-uikit-shell.md) | P2 | M | One dropdown field for `Select` and `MultiSelect`; delete `Autocomplete` - **done (EPIC-283)** |
| [UI2-3](code-review-2026-12-24/10-uikit-shell.md) | P2 | M | Split `PageTabView` (UI-8, still valid) - in the backlog |
| [NAV2-2](code-review-2026-12-24/11-navigability.md) | P2 | M | One record per URL scheme - in the backlog |
| [NAV2-3](code-review-2026-12-24/11-navigability.md) | P2 | M | Split the five big architecture pages the way `boards.md` was split - **done (EPIC-286)** |
| [NAV2-4](code-review-2026-12-24/11-navigability.md) | P2 | S | Remove the second "Key Files" tables - **done (EPIC-286)** |
| [NAV2-5](code-review-2026-12-24/11-navigability.md) | P2 | S | Let the compiler check the wrappers of `pages` and `page` - **mostly done (EPIC-284)**: `page` by the compiler, `pages` by lint |
| [NAT-4](code-review-2026-12-24/12-native-crates.md) | P2 | S | The launcher sends the arguments and the folder; main resolves them - **done (EPIC-285)** |
| [NAT-5](code-review-2026-12-24/12-native-crates.md) | P2 | S | One runner for the one-shot commands of the native helper - **done (EPIC-285)** |
| [NAT-7](code-review-2026-12-24/12-native-crates.md) | P2 | S | Give Mneme's documentation one current story - **done (EPIC-286)** |
| [BRD-3](code-review-2026-12-24/13-bundled-boards.md) | P2 | M | Move the Excalidraw board out of `index.html` - **done (EPIC-281)** |
| [BRD-4](code-review-2026-12-24/13-bundled-boards.md) | P2 | S-M | One cURL and fetch parser - **done (EPIC-281)** |
| [BRD-5](code-review-2026-12-24/13-bundled-boards.md) | P2 | S | Make the blank template follow its own guide - **done (EPIC-286)** |
| [BED-1](code-review-2026-12-24/14-board-editor.md) | P2 | M | Frame features register their own handlers - in the backlog |
| [BED-2](code-review-2026-12-24/14-board-editor.md) | P2 | S | One source of truth for a board page's document path - **done (EPIC-279)** |
| [BED-3](code-review-2026-12-24/14-board-editor.md) | P2 | S | The toolbar's current values live in `BoardFrameChrome` - **done (EPIC-279)** |
| [MAIN2-3](code-review-2026-12-24/01-main-services.md) | P3 | S | Say what the disposal phases mean now - in the backlog |
| [CAT2-5](code-review-2026-12-24/03-catalogs-tools.md) | P3 | S | Simplify the board search tab - in the backlog |
| [CORE2-4](code-review-2026-12-24/04-renderer-core.md) | P3 | S | Decoding says whether it was exact - **done (EPIC-270, EPIC-275)** |
| [BRW2-5](code-review-2026-12-24/05-browser.md) | P3 | M | Split the download service - in the backlog |
| [AUT2-5](code-review-2026-12-24/06-automation-testing.md) | P3 | S | Keep reports for a limited time - in the backlog |
| [EDC2-3](code-review-2026-12-24/08-editors-content.md) | P3 | M | Give the Image Viewer one owner for "where the picture comes from" - in the backlog |
| [UI2-4](code-review-2026-12-24/10-uikit-shell.md) | P3 | S | Shared icon and row slots (UI-6, smaller now) - in the backlog |
| [UI2-5](code-review-2026-12-24/10-uikit-shell.md) | P3 | M | Say which props of a UIKit view can change - in the backlog |
| [NAV2-6](code-review-2026-12-24/11-navigability.md) | P3 | S | Repair the comments that lost their task id (NAV-9 of the first round) - in the backlog |
| [NAV2-7](code-review-2026-12-24/11-navigability.md) | P3 | S | Give the board half of the catalog its own names - in the backlog |
| [NAV2-8](code-review-2026-12-24/11-navigability.md) | P3 | S | Tab titles as rows, not files - in the backlog |
| [NAT-6](code-review-2026-12-24/12-native-crates.md) | P3 | S | The snip tool's name hides most of what it does - in the backlog |
| [BRD-6](code-review-2026-12-24/13-bundled-boards.md) | P3 | S | Check the copied board styles - **done (EPIC-281)** |
| [BED-4](code-review-2026-12-24/14-board-editor.md) | P3 | M | Board Info as sections - in the backlog |
