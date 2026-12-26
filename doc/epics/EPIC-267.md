# EPIC-267: Documents for agents, import cycles and board trust

## Status

**Status:** Completed
**Created:** 2026-12-23
**Completed:** 2026-12-23

## Overview

Phase 3 of the [2026-12-21 code review](../reviews/code-review-2026-12-21.md) (section 5.4). A new agent reads documents that are too big
for one read, teach a React app that no longer exists, and have no recipe for the commonest changes. This epic fixes the documents, ends the
import cycles of the source (CORE-4) with a check in lint, and closes two gaps in board trust (US-2509).

## Goals

- A board never runs with a permission that the user did not accept for this board, also after a rename or when its folder was replaced.
- No runtime import cycle in `src/`, and lint keeps it so.
- Every entry document fits in one read (under 20 KB per key-files area, `overview.md` under 30 KB).
- No standards page shows React or Emotion code. Every "Add X" recipe is checked against real code.
- Paths in the key-files pages, links and heading anchors are checked by `npm run lint`.
- `agents-common.md` is shorter and still holds every rule.

## Linked Tasks

| Task | Title | Findings | Status |
|------|-------|----------|--------|
| [US-2509](../tasks/US-2509-board-trust-gaps/README.md) | Two gaps in board trust | found in EPIC-264 | Done |
| [US-2520](../tasks/US-2520-import-cycles/README.md) | No import cycles, checked in lint | CORE-4, `api/window` backlog line | Done |
| [US-2521](../tasks/US-2521-key-files-split/README.md) | Key files by area, with a document check in lint | NAV-1 | Done |
| [US-2522](../tasks/US-2522-remove-react-docs/README.md) | Standards without React, and a dialog how-to | NAV-2, UI-3 | Done |
| [US-2523](../tasks/US-2523-how-to-add/README.md) | "Add X" recipes and a correct editor guide | NAV-3, EDC-5 (guide half) | Done |
| [US-2524](../tasks/US-2524-overview-and-boards/README.md) | A short overview, a boards page, the capability call path | NAV-5, PLAT-11 | Done |
| [US-2525](../tasks/US-2525-agents-common-trim/README.md) | Trim agents-common, add guardrails 13-17 | NAV-6, review section 7 | Done |
| [US-2526](../tasks/US-2526-ui-test-docs/README.md) | One document per question about UI tests | AUT-9 | Done |

Order: US-2509 and US-2520 first (code), then the documents, so that they describe the final code. US-2525 is last.

## Design (binding for the task plans)

### US-2509: board trust

- Reproduce both gaps with a UI test on the unfixed code before anything is changed.
- **Rename** moves the stored record to the new path as it is (permissions, uses, remembered paths). One main-owned operation in
  `BoardTrustService` does it in one queue step. It reads no manifest and never adds a permission; a pending change stays pending. A record
  that is already stored for the target path is replaced, never merged.
- **The same board at a path** means: the same `author` and `name` in the manifest. That pair is already the stable identity of a board
  (`src/shared/board/board-stable-identity.ts`). The trust record stores it. When the manifest at the path names another board, main ends the
  trust as "Unregister" does (permissions, uses, remembered paths), writes a board-log line, and the next open asks like for a new board.
- A manifest that cannot be read, a folder that is missing, or a drive that is not connected is "unknown": the record stays, and the
  board is compared when it is there again. A board without a manifest must not run with the permissions of the earlier board.
- **Upgrade:** a record without an identity adopts the identity of the board that is there now, without a question. When its folder is
  gone although its drive is there, the record was already stale: the next board at that path is asked about.

### US-2520: cycles

- `scripts/import-cycles-check.mjs`, run by `npm run lint`: strongly connected groups over the runtime imports of `src/`. Imports that TypeScript
  removes (type-only, or used only as types) and lazy `import()` do not count. It prints the shortest cycle of a group.
- Today there are three groups (30, 6 and 2 files). All three go to zero; there is no allowlist unless a cycle has a reason that the task
  document explains.
- Cuts move code to its owner: no `await import()`, no wrapper module, no setter that only hides an edge.
- The proof that load order no longer matters is the built app (`--prod`) at the end.

### Documents

- `scripts/docs-check.mjs`, run by `npm run lint`: every path and backticked symbol in the key-files pages exists, no row is too long, no page is
  over its size limit, and every relative link and heading anchor in the live documents, the guides and the skills resolves.
- One fact has one home. A moved heading keeps its text when something links to it.
- Every step of a recipe is followed in the code on a real recent example, and the page names that example.
- **UI test rule, new decision of the user (2026-12-23):** during a task or an epic an agent may run individual UI tests: the ones it created, and
  existing ones that had to be rewritten because the implementation changed. A full area or the full suite stays a pre-release step that
  runs only when the user asks. US-2525 writes it into `doc/agents-common.md` ("Smoke test, not UI tests", the title stays); US-2526 makes the
  test documents agree. The two skills in `.claude/` are changed by the orchestrator.
- `CLAUDE.md`, `AGENTS.md` and `.claude/` are not edited; a change they need is written below under "For the user".

## Decisions

- Decision D7 of the review: folder moves come last, in the next epic. NAV-4, NAV-7, NAV-8, NAV-9 and the code half of EDC-5 are not in scope.

## Notes

### 2026-12-23

- Epic created at commit `e370f4f90`.

## Changes to the design during planning and review

- **US-2509:** a rename was one gap, the replaced folder the second. A third was found while reproducing: one start with the folder away erased the
  record's `uses`, and a broken manifest led to a "permissions changed" dialog that offered unrestricted access. A folder without a readable
  manifest now gets no permissions, and its record stays as it is.
- The snapshot is compared at rebuild, and a rebuild does not run before every use. `recheckBoardAt` closes that: before a board file is served, a
  service, program or terminal starts, and a site script is read. The review found that it could miss a rebuild that is running; it now waits for it.
- **US-2520:** `WindowScreen` is still made by `window.ts`. The launch arguments of a window moved to a leaf (`window-identity.ts`), so nothing
  under `api/pages` needs `api/window` any more. A text document reaches the pages through its page (`document-pages.ts`).
- **US-2524:** PLAT-3 and PLAT-5 were never done (EPIC-264 left them out), so the hop table shows 17 steps, the forwarding ones included.
- **US-2525:** 25.3 KB became 22.6 KB, not 16 KB: guardrails 13-17, the new test rule and the new map rows take about 3 KB, and no rule was cut.
- **Newcomer test:** an agent that knew only `agents-common.md` got two feature requests. It had the right files after 7 reads and found no wrong
  statement. Two gaps it named are closed (a recipe for a permission flag, small settings sections).

## Removed from `doc/agents-common.md`

The table of every removed passage and where it lives now is in [US-2525](../tasks/US-2525-agents-common-trim/README.md).

## Behavior changes for the user

- Trust belongs to the folder **and** the board's `name` and `author`. When either changes, or another board is put there, Persephone asks again and
  forgets the remembered files and folders. Records from before are taken over without a question.
- A rename in Persephone keeps the trust, the remembered paths and a pending permission change.
- A board whose manifest cannot be read has no permissions until it can be read, and cannot be trusted meanwhile.

## Results

- `board identity` (8 new tests): the first 7 failed on the unfixed code, each for the expected reason; the 8th came with the fix and was not seen failing. At the end all 8, and the tests of
  "permission change" (rewritten helpers), passed on the production build, which also proves that the built app starts after the cycle cuts.
- `npm run lint` checks import cycles (2 s) and documents (2.6 s). Each check was shown to fail on broken input.
- Live in the development app: US-2520's list (restore, save conflict with Compare, close question, archive draft, Menu Bar, recording, scripts),
  and a rename of a trusted board.

## Known limits

- A folder that is replaced while its first-trust dialog is open is trusted under its new name when it asks for the same permissions.
- A page or service that is already loaded keeps the old board's code until something is loaded or started.
- Not checked by running: a board window, a board link handler and an encrypted file after the cycle cuts; the recipes were checked by reading.
- Backlog: "Follow-ups from EPIC-267".

## For the user: changes in files that this epic may not edit

- `.agents/skills/review/SKILL.md`, rule 12, and `.claude/skills/persephone-codex-dev/SKILL.md` ("Refactoring guardrails (1–12)"): `1–12` becomes `1–17`.
- `.claude/skills/ui-tests/SKILL.md`: a shorter text is proposed in [US-2526](../tasks/US-2526-ui-test-docs/README.md). The last sentence of today's
  text ("Run the affected area and full suite") contradicts the new test rule.
