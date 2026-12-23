# EPIC-268: Folder moves

## Status

**Status:** Completed
**Created:** 2026-12-23
**Completed:** 2026-12-23

## Overview

Phase 4 and the last epic of the [2026-12-21 code review](../reviews/code-review-2026-12-21.md) (section 5.5). Three folders grew so flat that
a listing does not show the subsystems, and the neutral catalog code sits in the board catalog. Each part is one commit that moves files and
changes nothing else; only the last part also splits one class.

## Goals

- A folder listing of `editors/browser/`, `renderer/api/` and `src/main/` shows the subsystems.
- `main/catalog` is the lower layer, `main/board-catalog` builds on it, and lint keeps it so.
- No behavior change. Names on disk, IPC channels that something stored depends on, and settings stay as they are.

## Linked Tasks

| Task | Title | Finding | Status |
|------|-------|---------|--------|
| [US-2527](../tasks/US-2527-browser-editor-folders/README.md) | Subfolders in `editors/browser/` | BRW-8 | Done |
| [US-2528](../tasks/US-2528-renderer-api-folders/README.md) | Subfolders in `renderer/api/` | CORE-10 | Done |
| [US-2529](../tasks/US-2529-main-process-folders/README.md) | Group the root of `src/main/` | MAIN-3 | Done |
| [US-2530](../tasks/US-2530-neutral-catalog-code/README.md) | Neutral catalog code in neutral places | CAT-5 | Done |

One commit per task, in this order.

## Design (binding for all four tasks)

- Moves are planned with the folders of today, by subsystem; the review's lists are from before 16 epics.
- One script does a move: it reads every import, `import()`, import type and `require` with the TypeScript parser, writes the new relative
  specifier in place, and rewrites the path mentions in configuration, scripts, tests, comments and living documents. Finished epics, finished
  tasks, archived reviews and `completed.md` are history and keep the old paths.
- File names do not change, so chunk names and searches by name stay valid. The order of imports does not change.
- Proof of "no other change": the production build before and after a move is compared file by file. The strict-null folders, the ESLint rules
  and zones, and the `platformChecks` budget of every source file are compared before and after.

## Decisions

- Decision D7 of the review: do the moves, and do them last.

## Notes

### 2026-12-23

- Epic created at commit `497446d5b`.
- US-2528: a sixth folder `module-service/` was added to the review's five; it mirrors `src/main/module-service/`.
- US-2529: `core/`, `terminal/`, `downloads/`, `permissions/` and `site-extensions/` were added to the review's table; the task document says why.
- US-2530: the source service cannot know the board catalog, but a new source is accepted only after its first board refresh. So the service states
  what it needs as an interface (`CatalogSourceContent`), and the board half implements it and connects itself.

## Results

- 253 plain moves in the first three tasks. The production build after each is the same as before (525 files); after US-2529 two files differ in
  comments that name source paths.
- US-2530: seven files moved or got a new name, and `CatalogService` was split. Only `main.js` differs because of the split.
- Two existing UI tests, unchanged, passed on the production build: "Search in Folder limits content results to the selected folder" (it uses the
  moved search worker) and "board tags are fetched and pruned when the upstream release tag is removed".
- Live in the development app: a web page in the browser editor, theme, settings, Menu Bar, and the whole life of a catalog source from a local
  fixture repository.

## Known limits

- The full UI suite has not run on this code. Areas closest to the changes: `boards/catalog`, `tools/catalog`, `tools/tools-hub`.
- Publishing and releasing a toolset or site extension after US-2530 was checked by reading and by the policy values, not by running.
- Finished tasks, finished epics and archived reviews name the old paths.
