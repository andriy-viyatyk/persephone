# EPIC-269: Editor bugs the roadmap missed

## Status

**Status:** Completed
**Created:** 2026-12-23
**Completed:** 2026-12-23

## Overview

Nine confirmed bugs in Appendix A of the [2026-12-21 code review](../reviews/code-review-2026-12-21.md) that no epic of its roadmap picked up.
Three of them can lose data. The findings are in [08-editors-content.md](../reviews/code-review-2026-12-21/08-editors-content.md) (EDC) and
[09-editors-tools.md](../reviews/code-review-2026-12-21/09-editors-tools.md) (EDT).

## Goals

- An image that cannot be decoded opens in the viewer and never stops a session save; marks on an image always have the right coordinates.
- Compare mode marks a file as modified only when the user edited it. A board's page state survives a restart.
- Shortcuts and heading anchors work for people who do not write in Latin letters.
- Settings never lose typed characters and never hide a failure.

## Linked Tasks

| Task | Title | Findings | Status |
|------|-------|----------|--------|
| [US-2531](../tasks/US-2531-unreadable-images/README.md) | Images that cannot be read, or appear later | EDC-B7, EDC-B17 | Done |
| [US-2532](../tasks/US-2532-compare-sync-and-page-state/README.md) | Compare mode sync and board page state | EDC-B10, EDC-B6 | Done |
| [US-2533](../tasks/US-2533-non-latin-keyboards-and-headings/README.md) | Shortcuts and heading anchors for non-Latin scripts | EDC-B16, EDC-B15 | Done |
| [US-2534](../tasks/US-2534-settings-fields-and-variables/README.md) | Settings fields, silent failures and the variables page | EDT-B16, EDT-B21, EDT-B20 | Done |

The tasks touch different files, so they can be implemented at the same time.

## Design (binding for the tasks)

### US-2531: images

- `ImageAnnotationModel` owns the image size (`size` in its state, undefined until known). `ImageEditor.annotationWidth/Height`,
  `annotationDimensions` and the `width`/`height` props of `ImageAnnotationView` go away. This is the part of EDC-10 that the fix needs; the
  tool list and the store wiring stay.
- `ImageEditor.loadAnnotationDimensions()` is the one place that measures the image. An image that does not load, or has no raster size, gives
  "size unknown" and never an exception.
- Size unknown means: no drawing (`drawingMode` is false, so the left button pans), nothing is written, and **stored marks are neither deleted
  nor overwritten**, because an image that is offline now can load next time. `saveState()` never loads the image.
- The final save (`save-window-state.ts`) was already fixed by EPIC-263: it uses `Promise.allSettled` and writes the window state after a
  failure. No second change there.

### US-2532: Compare mode and page state

- `CompareEditor` writes text only through `MonacoDiffEditorHostView.setDiffValues`, which suppresses the change listener while it works. The
  models are the host's own (`initialOriginal` / `initialModified`); the class's own model creation, release and language code goes away
  (part of EDC-9; no rename).
- A real edit stays an edit: only the synchronous write of the sync is suppressed. Undo of a synced disk change by the user is an edit.
- The sync must not change line endings: the next edit of the user must not rewrite the endings of the whole file.
- A change of only the title or path does not write into the diff models.
- `BoardPageStateStore` reads the editor id on each use (`editorId: () => string`), as `ImageAnnotationStore` does.
- State that a running version saved under the old id is not read: no saved data names the old id, so the file cannot be matched to its page
  safely. Those files stay in the cache folder.

### US-2533: keyboards and headings

- `src/shared/keymap.ts` owns the rule "which letter was pressed". The typed letter decides when the layout types a Latin one; the
  physical key counts only when it does not:

  | Layout | What happens |
  |---|---|
  | Ukrainian, Greek, … | the key at the Latin position works (new) |
  | QWERTZ, AZERTY, Dvorak | only the labelled letter works; the key at the US position does not (before, `matchesShortcut` took it too) |

- Shortcuts are descriptors in `keymap`; call sites do not compare letters. A site keeps the modifiers it accepts today, except that Alt is
  always refused: AltGr types letters (`ł`, `ś`) and can arrive as Ctrl+Alt.
- `KeyboardService` keeps its `switch` on `event.code`: the window shortcuts do not change.
- The places outside `src/renderer` with the same mistake are the other half of the same shortcut and are fixed with the same rule: Ctrl+R in
  `main/browser/BrowserGuest.ts`, Ctrl+F in `preload-webview/page-reporters.ts`, Ctrl+S in `board-shim/frame-behaviours.ts`. A bundle without
  `process` cannot load `shared/platform.ts`; then the rule moves to a module without imports that `keymap.ts` uses.
- Heading ids keep every letter, mark, number and connector (`\p{L}\p{M}\p{N}\p{Pc}`), the character set of GitHub and `docs-check`. The one
  difference that stays is named in the code: the app collapses hyphen runs and trims them, `docs-check` does not.
- Old links keep working: when nothing matches, `findAnchorTarget` compares the fragment with the old ASCII slugs, with their `-1`, `-2` suffixes.

### US-2534: settings and variables

- The fix for EDT-B16 is in `BoardSettingController`, so every board field gets it: while a newer write waits, an older value is not applied,
  neither from the finished write nor from the store's event. The text field still saves while the user types. The review proposed saving on
  blur; that would lose the last text when the app closes with the cursor in the field, and boards would see changes later than today.
- EDT-B21: failures of the profile actions use the messages that exist already (`settings.failedClearProfileData`,
  `settings.failedDeleteProfile`); path fields use `reportErrors: true`. The site permission actions of the same section report too. The VLC
  path field has the same hole and the same owner (`createExecutablePathField`).
- EDT-B20: `openEnvVarsPage` waits until the page is ready, switches its editor with `PageModel.switchMainEditor` when it is not the variables
  editor, and reports a clear error when the switch did not happen. `boardVarsAdmin.show()` without a namespace uses the same function.

## Decisions

- None of D1-D8 of the review applies here.
- Tests: each bug gets a UI test that fails on the unfixed code. Only new and rewritten tests are run.

## Notes

### 2026-12-23

- Epic created at commit `077894a7a`. The code paths of all nine bugs were read: eight are present as described, and EDC-B7 is half fixed (above).
- Planning added to the design: `modified` of an image that cannot be read is true exactly when a marks file exists, and the size is set only
  after the stored marks were read; the diff host takes the line ending of the synced text, a locked right side is read-only, and undo does not
  cross a lock; the letter rule lives in `src/shared/shortcut-keys.ts` without imports, because the board frame has no `process`; typed text stays
  in a board setting when its save fails, and a late reload of the settings file is checked against the disk.
- Found on the way and fixed: 8 lines of double-encoded characters in the scripting guides (one was a heading, so its anchor would have
  changed), and three copies of the code that removes Electron's "Error invoking remote method" text (`ipcErrorMessage` now).
- Shipped guides: of 1,560 heading ids, none changes.
- Review: one finding had to be fixed (a settings file locked for a moment would have blocked all board settings); two small ones were taken.

## Results

- 29 new tests: 28 written before the fix, of which 25 failed for the recorded reason and 3 guard behavior that must stay; the lock test was
  written after the fix and fails without it. All pass, 0 skipped.
- The production build starts and passes "Keyboard layout:" (main process, guest preload, board frame and renderer) and "Compare sync:".
- Live in the development app: Compare mode and Git Diff follow a disk change, a damaged image opens, a Cyrillic table of contents scrolls,
  Ctrl+F with a Ukrainian layout.

## Known limits

- The window shortcuts in `KeyboardService` still match the physical key on every layout.
- Copy, cut, paste and "copy image" on a non-Latin layout are not tested, because they write the system clipboard. No test used a real layout.
- An image repaired while its page is open is read again only when the page is opened or restored again.
- The normal text editor keeps the old line ending after a disk change that switches it ([backlog](../tasks/backlog.md)).
- The full UI suite has not run on this code. Closest areas: `editors/image`, `editors/compare`, `editors/markdown`, `editors/env-vars`,
  `boards/bridge`, `browser/navigation`, `sidebar/explorer`, `tools/settings-page`, `tools/git`.
