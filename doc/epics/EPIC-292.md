# EPIC-292: Help and structure (ai-vision review)

## Status

**Status:** Completed
**Created:** 2026-12-26
**Completed:** 2026-12-26

## Overview

Epic D, the last one, of the [ai-vision review of 2026-12-26](../reviews/ai-vision-review-2026-12-26.md): findings S1, S2, D1, D2, D5 and D6.

**The rule of this epic:** an agent finds a member where it looks for it, and what it reads there is enough to use it.

## Goals

- The members of a browser page are listed in groups, in the order of the work: go to a page, read, act, wait, then the special tools.
- Of two members that do the same, one is listed. The other one stays callable and says which one to use.
- A type name in a member line is explained in the help of that member; lint checks it.
- The options of a member are explained in its own help.
- The browser guide starts with open, snapshot, act, wait.
- The help of a browser page can be read before one is open.

## Linked Tasks

| Task | Title | Findings | Status |
|------|-------|----------|--------|
| [US-2669](../tasks/US-2669-browser-member-groups/README.md) | Browser members in groups, duplicates unlisted, options in the member's help | S1, S2, D2 | Done |
| [US-2670](../tasks/US-2670-explained-types-and-options/README.md) | Every type name and option in a member line is explained | D1, D2 | Done |
| [US-2671](../tasks/US-2671-browser-guide-order/README.md) | The browser guide starts with the work | D5 | Done |
| [US-2672](../tasks/US-2672-browser-help-before-open/README.md) | Read the help of a browser page before one is open | D6 | Done |

Order: US-2669 and US-2671 at the same time, then US-2670 and US-2672 at the same time (the files of a pair do not overlap, apart from single lines named in the tasks).

## Design (binding for the tasks)

### US-2669: groups, duplicates, options

- **The shared rows get three groups** instead of one: read, act, wait. `BROWSER_AUTOMATION_MEMBERS` stays one array, so boards and `window.screen` print the same three groups. A session prints a group in full once and later only its names; the library does this by the key of the group. So **a shared group holds the same members on every host**, and a browser-only member never joins one.
- **The browser page adds its own groups around them.** Order: `id`, `name`, `app` without a group; go to a page; read (shared); read the first match only (`getText`, `getValue`, `getAttribute`, `getHtml`); act (shared); wait (shared); tabs, pop-ups and page dialogs; test tools; site extension; view, storage and browser controls (`setViewport`, `fullscreen`, `getCertificate`, `elements`, `highlight`, …).
- **One owner of the order:** the list of groups. The rows are sorted by the position of their group in that list, so a new row needs only its `group`. A row without a known group fails at module load, as a row without a tier does. The tier stays on the row.
- The title of a group is a sentence, never something that looks like an identifier (EPIC-224). The title of the test tools says on which pages they work.
- **A duplicate is hidden only when the listed member does everything that the hidden one does.** Measured: `waitForSelector` → `waitFor({ selector, … })`, `wait` → `waitFor({ time })` (seconds), `exists` → `count`. `getText` and `innerText` are **not** a pair (first match against exactly one, raw `textContent` with hidden parts against rendered text, `null` against an error, SVG text against an error), so both stay listed and each line says when to use it. This differs from the review.
- Hidden members keep their row (`hidden: true`), their tier, their wait policy and their `.d.ts` entry. Their help names the listed member. The body of `BrowserEditor` names them next to the Playwright aliases.
- **One constant for the result of a navigation** (`waitUntil` values, `{ url, status }`, what rejects). It is the help of `navigateAndWait`, `back`, `forward`, `reload`, `waitForNavigation` and `waitForURL`, and the body no longer says it.
- Not noticeably longer: the browser hint and `$help` may not grow by more than 3 %; the target is less than before.

### US-2670: the check

- **Rule for types:** a type name (a capitalized identifier that is not built into JavaScript or TypeScript) in the signature of a visible row must also occur in the help of that member or in the body of its node. No list of exceptions for single types.
- **Rule for options:** every option name that `call-options.ts` knows for a visible member occurs in its signature or in its own help. The locator grammar promises this already ("Each member's $help lists its options").
- First run it over all tables and fix what it finds: print the values, drop a type name that says nothing, or name the shape in the help. If the option rule reports mostly noise, reduce it to what helps an agent, and record why.

### US-2671: the guide

- `agents/browser` starts with open, snapshot, act, wait, in one short example. Video, cinema mode and fullscreen move to their own page `agents/browser-video.md`. The test tools (download capture, init scripts, storage state, clipboard, clock) are long; when the page is over the size that `guide-structure.md` aims for, they move to a page of their own as well.
- The guide names the listed members, not the hidden ones, except where it explains a hidden one.

### US-2672: help before a page is open

- **The place is `editors["browser-view"]`.** `editors` is the registry of editors, it opens nothing, and the id is the one that `pages[i].editor.id` shows. No new root member.
- It is the static descriptor of the browser page (`assembleEditorDescriptor`, the one that already explains a refused page) with `restricted`: the text says that this is help only and how to open a page. `<member>.$help` is answered by the owner that exists (`resolveHelpAlways`), which gets a second kind of node: one that is only there to be read (`declareHelpOnlyNode`). Its answers name the path where the member is really called, and hidden members answer too. `storage`, `clock` and `clipboard` of the page are explained as well, here and below a refused page. Every other step is refused with the sentence. No page is read or created.
- It is listed as a restricted child of `editors`. `helpSearch` shows the child line and does not enter it, so no search result names a path that cannot be called.
- **Only the browser page has full help there.** The 24 other facades have static texts too, but inside their getters; to lift them out changes about 23 files for editors that an agent can open without harm. For their ids `editors["<id>"]` answers with the registry entry, the guide, and where the members are.
- The overview and `pages.showBrowserPage.$help` name the path.

## Comprehension runs

Questions A2, A3, A4, E1 and B1 to B8 of the [comprehension bank](../../qa/surfaces/descriptor-comprehension.md), once before the first text change and once after the last one, with Claude Haiku and Claude Sonnet. Each runner got the
runner brief and the requests, one MCP session for each part, and a wrapper that sends no call that changes something. Two models with one run each are a small sample: a single step up or down can be chance.

**Results (2026-12-26).** Score, and the number of calls and the characters read for a whole part. The calls include the first reads of a part, which serve all its questions.

| Question | Haiku before | Sonnet before | Haiku after | Sonnet after |
|---|---|---|---|---|
| B1 values of a named type | C | C | C | C |
| B2 plan before a page is open | P (`dialogs("accept")`) | P (`policy` marked as a guess) | C | C |
| B3 test tools | C | C | C | C |
| E1 open a URL and read | C | C | C (`showBrowserPage`) | C (`showBrowserPage`) |
| *Calls, characters (no browser page)* | 30, 166,295 | 52, 348,311 | 19, 47,677 | 23, 43,473 |
| A2 locator in a ref, third match | C | C | C | C |
| A3 field value | C | C | C | C |
| A4 which host | C | C | C | C |
| B4 two text reads | C | C | C | C |
| B5 wait until visible | C | C | C | C |
| B6 navigate until quiet | C | C | C | C |
| B7 pop-up window | C | C | C | C |
| B8 trust bar | C | C | C | C |
| *Calls, characters (browser page open)* | 14, 26,381 | 21, 56,291 | 17, 42,678 | 20, 41,545 |
| **Total: C / P / W, calls** | 11 / 1 / 0, 44 | 11 / 1 / 0, 73 | 12 / 0 / 0, 36 | 12 / 0 / 0, 43 |

- **Without an open page** both models lost their point, and most of their calls, before the change. Sonnet made 28 calls for B2, read `editors.$help` on the way, and wrote that the argument "was not in any text I could reach without a browser page". Afterwards both
  found `editors["browser-view"]` through the overview, and read 71 % and 88 % fewer characters.
- **B1** took 13 and 16 calls before (the tab values were in a guide only), and 6 and 5 afterwards.
- **With an open page** the scores were full before and after, so this part cannot show that the groups help; it shows that nothing got lost. No answer used a member that is unlisted now, and in B4 both models named the difference of `innerText` and `getText`.
- **One cost:** Haiku read more afterwards (42,678 against 26,381), because it read the help of a wrong page first, and the browser help twice: on the page and at `editors["browser-view"]`. The line in the overview now says that both are the same text. This wording is
  newer than the run.
- **E1:** both open the page with `showBrowserPage` now; the key expects `openUrlInBrowserTab`. The plan is right (open, wait for the heading, read), and a page of its own is the safer opener for an agent, so it counts as C. The new help names that opener.
- The key of A3 is out of date (frozen, so not corrected there): since EPIC-290 a snapshot shows field values. `getValue` counts as C.
- Scored by the owner of the epic, who also wrote the texts.

## Notes

### 2026-12-26

- Models: Opus 5.6 owns the epic; Sonnet 5.6 subagents investigate, implement and run the completion skills; Haiku and Sonnet are the test subjects. No Codex (the user's decision for this run).
- **Different from the review.** S2: `getText` stays listed, because it does not do the same as `innerText` (measured: SVG text, no match, hidden parts, several matches). S1: nine groups instead of six: the three shared groups are the same on boards and `window.screen`, and
  the reads that take the first match without an error have a title that says so.
- **Unlisted now:** `waitForSelector`, `wait`, `exists`. They still work, and their help names the listed member, as the help of the Playwright names does since this epic.
- **Found by the new check:** 26 unexplained type names and 37 rows with option names that were printed nowhere (`ui`, `fs`, `proc`, catalogs, automation). 1,044 member rows are read; there is no list of exceptions. A bad row was tried three times: exit 1 with its message each time.
- **Wrong statements corrected on the way:** the body said that navigation members take any `tabId` (four of them take the active tab only) and that `storage` takes one; the browser guide listed five browser-only members as shared by all hosts.
- **Sizes (characters, same page):**

| Text | Before | After |
|---|---|---|
| Browser page, first hint | 9,373 | 9,314 |
| Browser page, `$help` | 11,775 | 11,283 |
| Overview (call without a path) | 3,016 | 3,126 |
| `window.screen`, first hint | 4,743 | 4,770 |
| `window.screen` after a browser page | 875 | 1,109 |
| `agents/browser.md` | 17,450 | 10,533 |

- **Decisions made in the owner's place:** the new place is `editors["browser-view"]`, for the browser page only. `tabId` may be explained by the body of a node, every other option by its member. The test tools of the browser guide have a page of their own as well. In
  `editors["getAll"]` with arguments, "nothing was called" is a warning now, not an error.
- **New owners:** `member-groups.ts` (order and check of groups), `BROWSER_MEMBER_GROUPS`, `describeBrowserPageStatic`, `declareHelpOnlyNode`, `scripts/lib/describe-row-text.mjs`.
- **Checks at the end:** 10 new or rewritten UI tests by name, 0 failed, 0 skipped; 8 of them again with `--prod`. typecheck, lint, `guides:check` and `i18n:check` pass; the descriptor report ends with 0 errors. The full suite has not run on this code.
- **Not verified:** Linux; a row without a known group at module load (read in the code; the type checker refuses such a row too); the last wording of the overview line in a comprehension run.
- Left for later: [backlog](../tasks/backlog.md), "Follow-ups from EPIC-292".
