# EPIC-224: Laconic ai-vision descriptors

## Status

**Status:** Completed (2026-12-06)
**Created:** 2026-12-06

## Overview

The text an agent reads while driving Persephone through `call` (member lines, `$help` bodies, the root overview, the
tool description and the server instructions) has grown by accretion: each task added sentences and none removed any.
This epic cuts that text to roughly half without removing a single member, by stating each fact once, moving detail
behind `<method>.$help`, deduplicating member lists shared by several hosts, and deleting sentences a current model
infers on its own.

**Origin.** A crawl of the live tree on 2026-12-06 (`$help` on every reachable node kind, 53 kinds):

| Part | Chars | When the agent pays for it |
|---|---:|---|
| Member lines | 89,000 | In the hint, on the first touch of each kind |
| `$help` bodies | 64,000 | Only on `$help` |
| Live children | 13,500 | On every read (not deduplicated) |
| Summary lines | 4,000 | Always |
| **Total** | **171,000** | about 43K tokens |

The crawl did not reach the browser editor, dialog adapters (none were open), `main.*` children or the guide pages, so
the real total is higher. US-2281 records a complete baseline.

**What the crawl found.**

| Finding | Evidence | Where |
|---|---|---|
| Shared automation members are sent whole per host | `BoardEditor` 24,500 chars, `WindowScreen` 20,600; about 14,000 are identical member lines, and the browser facade imports the same block | `src/renderer/scripting/ai-vision/browser-automation-members.ts`, `BoardEditorFacade.ts`, `BrowserEditorFacade.ts`, `namespaces/window-screen.ts` |
| The locator grammar repeats inside one member list | "Accepts chained selectors and object locators" on about a dozen members; the `click` line is 1,364 chars; each host body restates the grammar in its own words | same files |
| `elements` / `highlight` boilerplate | the same 98- and 195-char lines on 17 and 16 nodes | `EditorFacadeBase.ts`, `namespaces/ui.ts` and each owning node |
| One fact at many levels | "logView is the output channel" in 6 places; "a right-pinned popover does not change the active page" in about 11; root `$help` holds two overviews plus an Agent Tools paragraph that `tools.$help` repeats; `guides` and `menus` repeat their summary as their body | `root.ts`, `src/main/mcp/manifest.ts`, `src/main/mcp/tools/call-tools.ts` |
| Return shapes spelled out | the 17-field page summary written three times in `Pages` | `root.ts` |
| Obvious caution tags | 178 tags, 10,400 chars (206 `caution:` declarations in 49 files); `minimize() [CAUTION: changes the visible application window]` | all descriptor files |
| Bodies that restate member lines | `shell.version`, `recent`, `menuFolders`, `themes`, `languages`, `page` | `namespaces/*.ts`, `root.ts` |
| Implementation and test history in agent text | source file paths, "As verified live by US-1335", "ctx.usePage … test cleanup", "children(), provide(), and index() are cheap", "MonacoEditor.host is null", "Phase A", lists of what a facade does not do | facade definitions, `page-panels.ts` |
| Uncapped live children | `boards` prints all 76 boards with full paths, 9,600 chars on every read | `namespaces/boards.ts`, package `hint.ts` |
| An unused disclosure level | `<method>.$help` returns the same text as the member line | package `resolver.ts` |

## Goals

- Member lines and `$help` bodies together are at most half of the US-2281 baseline, with no member removed, renamed
  or hidden.
- The first touch of an automation host costs at most 6,000 chars of hint; the second and third host cost at most
  1,500 each.
- No node's hint exceeds 6,000 chars, and no live-children list exceeds about 20 lines.
- The surface QA gate ([qa/surfaces/gate.md](../../qa/surfaces/gate.md)) passes at least as well after the epic as in
  the baseline run, in both the Haiku pass and the Codex Luna pass.
- On the comprehension bank (decision 12), Haiku and Luna each answer every question at least as well as in the
  baseline, using at most one more `call` per question.
- The rules that keep the text short are written down, so later tasks do not grow it back.

Not in scope: the guide corpus in `assets/guides/`, the `.app` models of boards in `persephone-boards`, and any change
to what a member does.

## Decisions

1. **Rule owner: a new standard, `doc/standards/ai-vision-descriptors.md`.** Every later task and review cites it.
   The agent-facing authoring guide (`assets/guides/agents/ai-vision.md`) gets a short version of the same rules for
   board authors at epic completion.
2. **What a sentence must earn.** Keep what would surprise a model that already knows Playwright, VS Code and
   Electron: Persephone-specific names, option names, and non-obvious behaviour (`openUrlInBrowserTab` returns before
   the document loads; a grid's `content` is a string; reading `grouped` creates a page; trust rules). Delete what
   such a model would guess.
3. **A member line is one short sentence** (target about 100 chars after the signature). Longer detail moves to the
   member's own help, shown by `<method>.$help`. This needs a package change (decision 7).
4. **One owner per fact.** A fact lives on the node that owns the behaviour; other nodes at most name the owner path.
   The tool description, server instructions and root overview together hold one overview, not three.
5. **A body holds only what member lines cannot:** workflows across members, gotchas, and surprising behaviour. It
   never restates a member, names a source file, a task id, a test helper or an internal class, and never lists what
   the node does not do. One exception: an absence stays when the feedback log
   ([reviews/archive/ai-vision-feedback.md](../reviews/archive/ai-vision-feedback.md)) or a QA run shows agents
   reaching for it.
6. **Caution only for the non-obvious:** deleting or overwriting user data, running processes or code, blocking on the
   user, persisting a setting, affecting other windows, and getters with side effects. "Changes the visible UI" is not
   a caution. Signatures keep parameter and option names and drop `Promise<void>`, `: void` and primitive types.
7. **Three package features, one release (ai-vision 1.6.0, task AV-003 in that repo):**
   - `IAiMember.help`: long-form text returned by `<member>.$help` and `$describe`, never printed in member lists.
   - Shared member groups: a group's lines are printed once per session; a later kind that carries the same group
     prints one line naming it. The existing per-session `SeenKinds` set carries the group keys, so no new protocol
     state crosses the renderer/main boundary.
   - A cap on listed live children in hints and `$help`, with a "+N more" line; `$describe` stays complete because it
     is a data contract.
8. **Automation text has one owner:** `browser-automation-members.ts` owns the shared group and the single statement
   of the locator grammar. Each host keeps only its differences (coordinate space, tabs, what is unsupported).
9. **Tasks are split by file area, not by rule,** so each descriptor file is edited once with every rule applied.
10. **Verification is before/after, not per change.** One fixed set of scenarios is run by Haiku and Luna once
    before any descriptor changes (the baseline, US-2281). All trimming tasks then run without model checks; each
    still passes `npm run typecheck` and `npm run lint` and a live smoke read of the nodes it changed. The same
    scenarios run again once all text is updated (US-2286). Only the questions and scenarios that got worse are
    worked on and rerun (decision 13).
11. **Descriptor text is not catalog text,** so there is no translation step. The one descriptor file that imports
    i18n (`namespaces/settings.ts`) uses it for setting labels, which this epic does not change.
12. **The scenarios: a comprehension bank and the gate, answered by two models.** Haiku (the `mcp-test-agent-call`
    skill) is the stricter reader. Codex Luna is a second model family and catches text that only works because
    Claude models infer the same missing facts. Both are test subjects only; Codex does no work on this epic.
    - **Comprehension bank,** a fixed file `qa/surfaces/descriptor-comprehension.md`: about 24 questions, about 6 per
      trimming task's area (automation hosts; entry text; root namespaces and main-process nodes; editor facades,
      dialogs and menus). Each asks which path and member to use, with which option names, and what to watch for,
      and each has an answer key: expected path, arguments, and the one non-obvious fact the answer depends on.
      Questions favour exactly the facts this epic moves or deletes, for example: "Open https://example.com in a
      browser tab and read its heading: which calls, in what order, and why not read it at once?"
      (`openUrlInBrowserTab` returns before load); "Click a button inside an iframe on a board page" (locator
      grammar, now stated once); "Show the user a result: where does it go?" (output-channel fact, now with one
      owner); "Read the grid's rows as data" (`content` is a string).
    - **The gate:** the ten scenarios in [qa/surfaces/gate.md](../../qa/surfaces/gate.md), in the Haiku pass and the
      Codex Luna pass that [qa/README.md](../../qa/README.md) defines.
    - **Isolation.** Each model starts from a bare `call` and uses only the text it returns. For the bank the brief
      allows reads, `$help`, `$describe` and `helpSearch` only: no method that changes state, no shell, no web. All
      runs use one dedicated instance. Haiku: the skill limits its tools to `call`. Luna: the run starts in an empty
      scratch folder (`codex-run.sh --luna -C <empty scratch dir>`), so it loads no `AGENTS.md` and cannot read the
      descriptor source; a one-question smoke run checks the setup first.
    - **Scoring is Claude's.** From each transcript, each answer is scored correct, partial or wrong against the key,
      and the `call` count and characters returned are recorded per question and per model. Gate scenarios keep their
      PASS / PARTIAL / FAIL and overview-route fields.
    - **Frozen at the baseline.** The bank and the gate are not edited after the baseline run. US-2281 also saves the
      full agent-visible text (hint and `$help` per kind) as a baseline dump in its task folder, so a question that
      gets worse can be diagnosed by diffing the old and new text of the node it used.
    - **One extra `call` per question is allowed:** moving detail behind `<method>.$help` costs one read by design.
      More than that, a worse score, or a worse gate result is a candidate regression.
13. **A confirmed regression is fixed by rewording first, and by reverting only if rewording fails.**
    1. **Confirm it.** A candidate regression is rerun twice with the same model. It counts only if it is worse in at
       least two of the three runs; a single bad run is noise and is noted in the run log only.
    2. **Reword.** Find the fact the model missed (diff the node's new text against the baseline dump) and state it
       better in the new text: a clearer member line, the fact moved to where the model looked, or one short sentence
       back. Rerun that question or scenario three times.
    3. **Second try.** If it is still worse in two of three runs, reword once more the same way.
    4. **Revert.** If both rewordings fail, restore the original text for that fact as it was in the baseline, even
       if it breaks a rule in the standard; mark it in the source with a one-line comment naming the feedback-log
       entry, so a later edit does not trim it again.
    A rewording that fixed one model must not make the other worse: after a reword, the question runs with both
    models. Every confirmed regression, with what was tried and what stayed, is appended to the feedback log.
14. **Who does the work.** Claude, autonomously, with Opus subagents for independent file areas so that descriptor
    files and long run transcripts stay out of the main context. No Codex implementation or planning: the tasks are
    planned in this epic and in short task notes. Each subagent gets the standard, the baseline dump for its area and
    its file list, and returns a short summary; Claude reviews the diff.

## Linked Tasks

| Task | Title | Status |
|------|-------|--------|
| [US-2281](../tasks/US-2281-descriptor-baseline/README.md) | Descriptor writing standard, size report and baseline | Done |
| AV-003 (ai-vision) | Member help, shared member groups and a live-children cap; release 1.6.0 | Done (1.6.0 released 2026-12-06) |
| US-2282 | Automation hosts: one shared member group and one locator grammar for browser, board and `window.screen` | Done |
| US-2283 | Entry text: tool description, server instructions, root, `pages`, `page` and its sub-nodes; shared `elements` / `highlight` lines | Done |
| US-2284 | Root namespaces: `boards`, `tools`, `script`, `settings`, `ui`, `fs`, `window`, `events`, the rest of `namespaces/`, and the main-process nodes (`main.*`, `windows`, `guides`) | Done |
| US-2285 | Editor facades, dialog adapters and menus | Done |
| US-2286 | Final measurement and gate run; update QA files, integration tests and guides that quote descriptor text | Done |
| US-2287 | Board `persephone.call()` reads `guides` from the main process; `main` and `windows` reject as MCP-only | Done |

Order: US-2281 → AV-003 → US-2282 → US-2283, US-2284, US-2285 (independent of each other) → US-2286.

Scope notes per task:

- **US-2281** writes the standard from decisions 2 to 6 and adds a size report: a script run through
  `script.execute` that walks the tree with `$describe` and prints, per kind, the size of summary, body, members and
  children, plus duplicate member lines and caution counts. It runs against a dedicated instance with a browser page,
  a board, a grid and a dialog open, so the baseline covers the nodes the first crawl missed. The same walk saves the
  full agent-visible text as the baseline dump (decision 12). It writes the comprehension bank with its answer keys
  (Claude writes or reviews every key against the live text), runs the Luna smoke check, then the baseline: the whole
  bank with Haiku and Luna, and the gate in both passes. Results go to `qa/runs/`.
- **US-2282, US-2283, US-2284, US-2285** run no model checks (decision 10). Each checks the feedback log for its area
  before deleting a sentence that reads like a correction, passes typecheck and lint, and reads its changed nodes live.
- **AV-003** is a task in `C:\projects\ai-vision` under that repo's workflow. Persephone then raises its dependency
  from `^1.5.0`. The board shim (`src/board-shim/ai-vision-api.ts`) and the remote member shape
  (`IAiMemberShape`) must carry the new member field, so the plan checks whether this changes the board bridge
  (guardrail 6: a `window.persephone` change bumps `BOARD_BRIDGE_VERSION`).
- **US-2282** is the largest single saving and the first use of the package features.
- **US-2283** also replaces the spelled-out page summary with a named shape and gives the popover fact and the
  output-channel fact one owner each.
- **US-2284** includes the `boards` children cap and removing the capability list that `capabilities.$help` prints
  twice.
- **US-2286** reruns the whole comprehension bank and the gate in both passes, applies decision 13 to every candidate
  regression, and writes the before/after comparison (per question and model: score, calls, characters returned) into
  the run log. It also covers the two integration tests that match descriptor text
  (`integration-test/tests/browser/site-extensions/saved-site-extensions.test.mjs`,
  `integration-test/tests/published-boards/aivision-explorer/aivision-explorer.test.mjs`),
  `qa/surfaces/malformed-input.md`, and the short rules for board authors in `assets/guides/agents/ai-vision.md`.

## Concerns

- **Some verbose sentences were added after a real agent failure.** The feedback log has about 1,770 lines of such
  cases. Each trimming task checks the log for its area before deleting a sentence that reads like a correction.
- **The argument for brevity is strongest for larger models, but Haiku is the strictest reader.** Haiku therefore
  decides whether a sentence returns: if Haiku needs text that a larger model does not, the text stays. Luna adds a
  check from outside the Claude family; it does not relax anything Haiku needs.
- **The comprehension bank only measures what it asks.** A fact no question covers can be lost without any score
  changing. The gate and the feedback-log check per task cover the rest; the bank is weighted toward the
  facts the epic moves or deletes, not spread evenly.
- **Shared-group rendering must still work with `hints: "always"` and after a no-path reset,** both of which resend
  member lists.
- **Published boards built against ai-vision 1.5** must keep working against a 1.6 host; the new member field is
  optional on the wire.

## Notes

### 2026-12-06
- Created from a live inspection of the tree. The crawl used `app.call("<path>.$help")` from `script.execute`, with
  seven temporary pages opened and closed to read the text, grid and preview facades.
- Rejected: hiding rarely used members to shorten lists (an agent cannot use what it cannot see, and unknown-member
  errors would rise); replacing prose with `$describe` JSON for agents (the package deliberately keeps prose for
  agents and the JSON shape as a contract for programs).
- Added decision 12 at the user's request: a before/after comprehension bank answered by Haiku (the strictest reader)
  and Codex Luna (another model family), plus a Luna pass of the gate at baseline and final.
- Added decision 13 at the user's request: a confirmed drop in understanding is first fixed by rewording (two
  attempts), and only then by restoring the original text; applied inside each task, not only at the end.
- Reworked at the user's request: the scenarios run once before and once after all trimming, not per change; only the
  parts that got worse are reworded and rerun (decisions 10 and 13). The epic runs autonomously with Claude and Opus
  subagents; Codex is used only as the Luna test subject (decision 14).
- US-2282..US-2286 implemented in one autonomous run (Claude and Opus subagents). Members + bodies + overview went
  from 215,556 to 89,688 chars (−58%; goal ≤ 107,778 met) with no member removed. Missed: BrowserEditor's first hint
  is 8,857 chars (goal 6,000), from about 55 members of its own; GuideFolder prints 25 children (4,296 chars).
- The after-run confirmed eight regressions. Rewording fixed every score regression, in one round or two, and no text
  was reverted. Three call-count exceptions are accepted, with reasons, in
  [qa/runs/2026-12-06-epic-224-final.md](../../qa/runs/2026-12-06-epic-224-final.md); the cases are in the feedback log.
- Lesson recorded in the standard: a shared group title must not look like an identifier (models built
  `<host>.automation.<member>` paths), and a `childrenMore` pointer says what the listed entries lack.
- ai-vision 1.6.1 (shorter `elements`/`highlight` lines) published 2026-12-06 with the user's approval; Persephone depends on
  `^1.6.1`.
- Completed: /review (no must-fix findings), /document (board `guides` routing and the package features in the
  architecture docs) and /userdoc (What's New entries) run by Claude; no catalog messages changed, so no translations.
