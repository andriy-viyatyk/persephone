# US-2281: Descriptor writing standard, size report and baseline

Epic: [EPIC-224](../../epics/EPIC-224.md)

## Goal

Write the rules that keep `call` text short, add a tool that measures that text, and record the baseline that the
epic's goals and its before/after comprehension check are measured against.

## Background

- Rules come from EPIC-224 decisions 2 to 6.
- `ai-vision` 1.5 renders member lines as `  <signature or name> — <summary> [writable; CAUTION: …]`
  (`node_modules/ai-vision/dist/core/hint.js`, `formatMember`); `$describe` returns the same descriptor as data.
- The main process owns the per-session `SeenKinds` set and records only `hint.kind`
  (`src/main/mcp/tools/call-tools.ts`, around line 344). Shared member groups therefore need the hint to report the
  group keys it printed (AV-002) and `call-tools.ts` to record them (US-2282).
- Codex drives MCP tools from a JavaScript `exec` tool (`tools.mcp__persephone__call({...})`); `codex-run.sh`'s log
  does not show the paths, so scoring Luna needs the session rollout.

## Implementation plan

- [x] `doc/standards/ai-vision-descriptors.md` — the standard; linked from the documentation map in
  `doc/agents-common.md`.
- [x] `qa/tools/descriptor-report.mjs` — MCP client that walks the tree with `$describe` (one session, hints off),
  records each kind once, follows only children and `node` members, skips `.editor.app` and board capability
  providers, and writes `<outBase>.json` (sizes, duplicates, cautions, entry text) and `<outBase>.txt` (instructions,
  tool description, bare overview, `$help` per kind). Attention blocks from an open dialog are skipped.
- [x] `qa/tools/codex-call-trace.mjs` — lists the `call` invocations and characters returned for a Codex session.
- [x] Luna smoke check: `codex-run.sh --luna -s read-only -C <empty scratch dir>` reaches `call` (one call, correct
  answer). Codex's `call` tool runs without an approval prompt from an untrusted folder.
- [x] Baseline report (below). Raw files `baseline.json` / `baseline.txt` stay local (git-ignored): they hold live page
  titles and local board paths.
- [x] Comprehension bank `qa/surfaces/descriptor-comprehension.md`: 26 questions (A1–A6, E1–E7, N1–N6, F1–F7), keys checked against the baseline text.
- [x] Baseline runs: the bank with Haiku and Luna
  ([qa/runs/2026-12-06-epic-224-bank-baseline.md](../../../qa/runs/2026-12-06-epic-224-bank-baseline.md)) and the gate in
  both passes ([qa/runs/2026-12-06-epic-224-gate-baseline.md](../../../qa/runs/2026-12-06-epic-224-gate-baseline.md)).

## Baseline results

| Check | Haiku | Luna |
|---|---|---|
| Bank (26 questions) | 22 C / 3 P / 1 W, 55 calls | 20 C / 5 P / 1 W, 131 calls |
| Gate (10 scenarios) | 6 PASS / 4 PARTIAL | 7 PASS / 3 PARTIAL |

Lessons for the after-run: run sessions one at a time with no other agent on the instance (Haiku subagents share one
Persephone MCP session, so concurrent runs disturb hint memory); keep the briefs unchanged; example.com no longer has
an `<h1>`, which affects both runs equally.

## Baseline setup

Dev instance on 2026-12-06 (v5.0.24, ai-vision 1.5.0). Open pages besides the user's: one browser page
(`https://example.com`), a grid (`grid-json`), Monaco JavaScript, SVG, Mermaid, HTML and link pages, the About page,
the MCP Inspector, four board pages, two Markdown pages, and a confirmation dialog during the walk. The final run
uses the same setup. Not reached (need specific files or flows): archive, video, image, PDF, git tree, folder view,
mneme, env vars, tools hub, toolset, board info and file diff editors, and dialog adapters other than confirmation.

## Baseline numbers

| Measure | Chars |
|---|---:|
| Kinds reached | 78 |
| Member lines (829 members) | 126,888 |
| `$help` bodies | 86,988 |
| Overview (root) | 1,680 |
| **Members + bodies + overview** (goal: ≤ 107,778) | **215,556** |
| Summaries | 5,166 |
| Live children (one instance per kind) | 21,078 |
| Caution tags (200) | 12,525 |
| Duplicate member lines (repeats only) | 32,413 |
| Server instructions | 2,700 |
| `call` tool description | 2,235 |
| Bare overview (call with no path) | 6,037 |

First hints over 6,000 chars: BrowserEditor 25,492; BoardEditor 16,600; Boards 13,808 (live children); WindowScreen
14,089; Pages 8,459. Longest member line: `click` on all three automation hosts, 1,366 chars. The `highlight` line
(197 chars) is repeated on 20 kinds and the `elements` line (100 chars) on 21.

## Acceptance criteria

- The standard exists and is linked from the documentation map.
- The report runs against a live instance and its baseline numbers are recorded here.
- The comprehension bank exists and was answered by Haiku and Luna before any descriptor change; the gate ran in
  both passes; the results are in `qa/runs/`.

## Files changed

| File | Change |
|---|---|
| `doc/standards/ai-vision-descriptors.md` | New standard |
| `doc/agents-common.md` | Documentation map row |
| `qa/tools/descriptor-report.mjs` | New size report |
| `qa/tools/codex-call-trace.mjs` | New Luna call trace |
| `qa/surfaces/descriptor-comprehension.md` | New question bank |
| `qa/runs/2026-12-06-epic-224-bank-baseline.md`, `qa/runs/2026-12-06-epic-224-gate-baseline.md` | Baseline run logs |
| `.gitignore` | Raw dumps stay local |
| `doc/epics/EPIC-224.md`, `doc/active-work.md` | Status |
