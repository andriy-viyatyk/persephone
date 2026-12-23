# US-2528: Subfolders in `renderer/api/`

## Status

**Status:** Done
**Epic:** [EPIC-268](../../epics/EPIC-268.md)
**Finding:** CORE-10 ([04-renderer-core.md](../../reviews/code-review-2026-12-21/04-renderer-core.md))

## Goal

The root of `src/renderer/api/` shows which files belong together. Files only move.

## Background

84 files lay at the root. The review names five folders; the files of a board's module service on the renderer side form a sixth group, which
mirrors `src/main/module-service/`.

## Implementation

| Folder | Files |
|---|---|
| `window/` | `window`, `window-identity`, `window-recording`, `window-screen`, `global-mute`, `keep-screen-awake`, `menu-bar`, `menu-folders` |
| `theme/` | `themes`, `theme-service`, `theme-edit`, `theme-preview-colors`, `default-themes`, `custom-theme-storage` |
| `settings/` | `settings`, `settings-effects`, `settings-file`, `settings-schema`, `external-executable-settings` |
| `mneme/` | `mneme-client`, `mneme-connection`, `mneme-status`, `mneme-types` |
| `site-extensions/` | `site-extensions`, `site-extensions-agent`, `site-extension-catalog`, `-management`, `-request-rules`, `-trust` |
| `module-service/` | `module-service`, `module-service-status`, `module-service-tree-availability`, `service-channel-ports`, `board-service-settings`, `-validation`, `-vars` |

- [x] Move 36 files with `git mv`; update imports and path mentions with the script described in the epic.
- [x] Move the `platformChecks` entry of `external-executable-settings.ts` in `eslint.config.mjs`.
- [x] Update `doc/architecture/folder-structure.md`.

48 files stay at the root. `fs.ts`, `app.ts`, `pages.ts` and `ui.ts` stay as the review asks; `boards.ts` stays because the import zone of `api/`
names it as an exception.

## Concerns

- No file moved into `api/boards/`: the import zone of `editors/base` forbids that folder, so a move would have changed what the zone covers.

## Acceptance criteria

- [x] The production build is byte-identical to the build before the move (525 files).
- [x] Strict folders, ESLint rules, zones and platform budgets are the same for all 2170 source files.
- [x] `npm run typecheck` and `npm run lint` pass.
- [x] The development app starts; a setting and a theme can be read and applied.

## Files changed

36 moved files, the files that import them, `eslint.config.mjs`, and the living documents that name them.
