# EPIC-254: A test runner that cannot pass by mistake, and seven quick bug fixes

## Status

**Status:** Completed
**Created:** 2026-12-22
**Completed:** 2026-12-22

## Overview

The [2026-12-21 code review](../reviews/code-review-2026-12-21.md) found that the UI test runner can report green for a
wrong assertion, drop a broken test file, and forget tests after an aborted run (roadmap item 0.4). Every later epic relies
on these tests, so that comes first. The epic also fixes the quick wins of item 0.6 and one data-loss bug from the backlog:
deleting all rows of a CSV in the Grid.

## Goals

- A forgotten `await`, or a matcher used on a value of the wrong type, fails the test instead of passing it.
- No test disappears from a run: a file that cannot load always fails the run, an empty selection is an error, and an
  aborted run keeps every unreached test for the next `--rerun-failed`.
- Text that arrives in several chunks is decoded correctly everywhere.
- Script errors name the error and the script line again.
- Folder, board, toolset, Git and wiki links work for any path, and saved links still open.
- `localhost:3000` and `myserver:8080/path` open as addresses.
- A page dialog that the user answered does not block later automation on that tab.
- Deleting all rows of a CSV leaves a valid file.

## Linked Tasks

| Task | Title | Findings | Status |
|------|-------|----------|--------|
| US-2450 | Assertions cannot pass by mistake | AUT-B2 | Done |
| US-2451 | No test disappears from a run | AUT-B3, AUT-B4 | Done |
| US-2452 | Decode streamed text once, not per chunk | SCR-B3 | Done |
| US-2453 | Script errors keep their name and line | SCR-B7 | Done |
| US-2454 | One codec for path links | CORE-B13 | Done |
| US-2455 | Host and port in the URL bar is an address | BRW-B11 | Done |
| US-2456 | A closed page dialog is not pending | AUT-B1 | Done |
| US-2457 | An emptied CSV stays a valid file | backlog line from US-2448 | Done |

Order: US-2450 and US-2451 first. The others touch different files.

## Decisions

- EDC-3 (the grid codec refactoring) and AUT-1, AUT-5 stay in their later roadmap items. No decision
  D1 to D8 was needed here.
- **US-2450:** a host call that is still running, or was never awaited, when the test body returns fails the test.
- **US-2451:** a rerun with an empty saved list exits 0 and writes nothing. A selection of zero tests exits 1 before the
  app starts. Only a run that planned tests replaces `last-failed.json`. Ctrl+C gets no signal handling.
- **US-2453:** the review's one-line fix would show lines 4 too high, so the script wrapper owns its line offset now.
- **US-2454:** links keep their exact old bytes while the path has no character above U+00FF. The `v1.` UTF-8 form is
  written only where encoding failed before, so no saved link changes and string comparisons keep working.
- **US-2455:** a name without a dot needs a port of 1000 or more, or 80 or 443, or a `/`, `?`, `#` after the port.
  `python:3` and `tel:911` stay searches. Scheme names are never host names. Loopback and dotless names open over HTTP.
- **US-2456:** a test accepts a native dialog box with a small PowerShell helper that only touches the test instance.

## Notes

### 2026-12-22

- Epic created. All eight plans reviewed; implementation runs in parallel under one lock for heavy commands.
- All eight tasks implemented; code diffs reviewed, staged.
- Full UI run (`--with git,mneme`, needed because the runner change affects every area): 757 passed, 0 failed, 6 skipped.
- After `/review` (two small edits in the runner): `tools/test-runner` and `core/smoke` 14 passed, 0 failed.
- Not verified by a test: the Linux branch of the lost-app test; the suite wrapper's setup-failure mapping (read only);
  chunk decoding in the Git runner, sidecars and console-only handlers (a test cannot cut their output); a renderer crash
  while a page dialog is open.
- `build-prod` passes. `core/scripting` also ran against the production bundle (`--prod`): 10 passed, so host frames are
  hidden there too.
- Known limits, unchanged: a statement script whose last line is code followed by `// note` still gives a `SyntaxError`
  (SCR-B2); non-ASCII names in Git working-copy output (roadmap 2.6).
