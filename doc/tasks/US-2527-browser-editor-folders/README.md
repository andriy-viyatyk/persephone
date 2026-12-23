# US-2527: Subfolders in `editors/browser/`

## Status

**Status:** Done
**Epic:** [EPIC-268](../../epics/EPIC-268.md)
**Finding:** BRW-8 ([05-browser.md](../../reviews/code-review-2026-12-21/05-browser.md))

## Goal

A listing of `src/renderer/editors/browser/` shows the subsystems instead of 86 names. Files only move.

## Background

86 files lay in one folder; `session/` (pages for board-owned browser sessions) already existed.

## Implementation

| Folder | Files |
|---|---|
| `site-extensions/` | `BrowserSiteExtensionController`, `SiteActionDocument`, `SiteActionResults`, `TemporarySiteExtension*`, `temporary-extension-sources`, `site-extension-*`, `site-runtime-calls`, `site-model-call` |
| `page-model/` | `BrowserPageRemote`, `BrowserPageRemoteTabState`, `page-model-refs`, `page-model-reply` |
| `test-run/` | `BrowserTest*`, `BrowserInitScripts`, `BrowserRequestRoutes`, `BrowserStorageState`, `BrowserPageClock`, `browser-clock-script`, `BrowserClipboardRecorder`, `page-clipboard-recorder`, `PageInitFeature` |
| `translation/` | `BrowserTranslationController`, `BrowserPageTranslationController`, `BrowserTranslationPopoverContentView` |
| `views/` | toolbar, prompt bars, tabs panel, webview item, popovers, drawers and overlays, with their CSS |

- [x] Move 47 files with `git mv`; update imports and path mentions with the script described in the epic.
- [x] Add the folders to `doc/architecture/folder-structure.md`.

The editor (`BrowserEditor`), its view (`BrowserEditorView` with `BrowserView.css`), the state and the small models stay at the top (39 files).

## Concerns

- The import zone of `content/` names `browser/BrowserEditor.ts`, which did not move. No change in `eslint.config.mjs`.

## Acceptance criteria

- [x] The production build is byte-identical to the build before the move (525 files).
- [x] Strict folders, ESLint rules and zones are the same for all 2170 source files.
- [x] `npm run typecheck` and `npm run lint` pass.
- [x] The development app starts, and a browser page opens and loads.

## Files changed

47 moved files, 7 more source files (imports or a path in a comment), `src/renderer/uikit/CLAUDE.md`, and four architecture documents.
