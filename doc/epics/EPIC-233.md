# EPIC-233: Functional bug fixes from the 2026-12 refactoring review

## Status

**Status:** Completed
**Created:** 2026-12-10
**Completed:** 2026-12-10

## Overview

The [2026-12 refactoring review](../reviews/archive/refactoring-review-2026-12.md) found functional bugs in passing (§2.2).
This epic is roadmap item **0.2**: it fixes them as small, local changes, grouped by area. The structural refactors
that would prevent each class of bug belong to the later roadmap epics; each task names the epic that owns the
follow-up.

In scope: BUG-8 to BUG-16 and BUG-19 to BUG-21. Out of scope, owned by later epics: BUG-6 (epic 1.1, call policy on
descriptors), BUG-7 and BUG-17 (epic 2.4, locator page engine, decision D3), BUG-18 (epic 2.2, decision D4).

## Goals

- Each in-scope bug is confirmed from the code and fixed with the smallest local change, or recorded here as not a
  bug.
- No fix pre-empts a later epic's structure; where a fix needs a rule used twice, it gets a name (guardrail 8).
- `npm run typecheck`, `npm run lint` and `npm run build-prod` pass; behaviour that can be checked live is checked.

## Linked Tasks

| Task | Title | Bugs | Status |
|------|-------|------|--------|
| [US-2320](../tasks/US-2320-platform-shell-bugs/README.md) | Platform shell bugs: pipe launch race, tray IPC, terminal host error, platform reasons | BUG-8, BUG-10, BUG-15, BUG-19 | Done |
| [US-2321](../tasks/US-2321-board-catalog-bugs/README.md) | Board catalog bugs: older custom-catalog versions, manifest UTF-8 check, source removal order | BUG-9, BUG-13 (BUG-14 not a bug) | Done |
| [US-2322](../tasks/US-2322-tree-drop-bugs/README.md) | Tree drop bugs: case-insensitive clash check, dead `dropOsFilesInto` | BUG-12, BUG-21 | Done |
| [US-2323](../tasks/US-2323-scripting-browser-bugs/README.md) | Scripting and browser bugs: agent tips on `pending` results, forced hover after release, page remote leak | BUG-11, BUG-16, BUG-20 | Done |

## Notes

### 2026-12-10
- Epic created by the roadmap autorun (Opus owner; Sonnet agents investigate and implement, per D6).
- Bug task ids use the `US-` series, like US-2317 for roadmap item 0.1.
- **BUG-14 is not a bug; no change.** `BoardCatalogsSection` drops the boards' install entries before
  `removeBoardCatalogSource` on purpose: the confirm dialog (`settings.boardCatalogRemoveConfirm`) and the guide
  (`boards/published-boards.md`) say the boards "become local", and the failure message
  (`settings.boardCatalogRemoveEngineFailed`: "Installed boards are now local, but the catalog could not be removed …
  Retry removal from this list") is worded for this order. The source stays listed, so a retry works. The reverse order
  would fail worse: boards tracked against a deleted source with no row to retry from. An atomic "detach boards and
  remove source" in main belongs to CAT-9 (epic 2.1).
- **Live checks (Windows, dev build):** BUG-8: an `OPEN` sent through the launcher pipe 3.9 s after a cold start, while
  the window was still loading, opened the file; `OPEN` and `DIFF` on a loaded window still work. BUG-10: the
  `getTrayAvailability` IPC now answers `{ trayAvailable: true, closeToTrayAvailable: true }`. BUG-11: a genuine
  pending `script.execute` still renders the same `Pending:` text and marker. BUG-16: after `hover()` and
  `releaseFromTestRun()`, moving the pointer away leaves the element un-hovered (the release cleared the forced state;
  a pointer move no longer had a key to clear). BUG-20: closing an inner tab leaves the remaining tab working.
  BUG-13: a scratch script confirmed `binaryCatFile(["--batch"])` honours the stdin hook, byte sizes match, and the
  strict decoder rejects a Latin-1 blob and keeps multi-byte UTF-8. **Not checked live:** BUG-9 and BUG-13 in the app
  (custom sources need an `https://` or `ssh://` repository), BUG-12/BUG-21 (an in-app byte-only drag), BUG-15 (shows
  only on Linux), BUG-19 (main always transfers the port).
- **Verification:** `npm run typecheck`, `npm run lint`, `npm run i18n:check` (all 17 packs 1979/1979) and
  `npm run build-prod` pass. UI tests for `browser/automation/input`, `browser/tabs`, `browser/popups`,
  `boards/catalog`, `capabilities/terminal` and `sidebar`: 74 passed, 2 failed, 1 skipped. Both failures also fail with
  this epic's changes stashed, so they predate it (recorded as US-2324).
- **Completion:** `/review` (no findings), `/document` (key-files, overview), `/userdoc` (`downloadPublished`
  `sourceKey` option in two guides) by Sonnet agents. Two new messages translated into all 17 packs by Claude.
- **Note for live checks of `hover`:** a synthetic `mouseMove` alone does not make Chromium re-hit-test after a layout
  change, so "moved the element away, is it still `:hover`?" does not tell forced hover from real hover.
