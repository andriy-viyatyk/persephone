# EPIC-270: Files are not lost (code review round two)

## Status

**Status:** Completed
**Created:** 2026-12-24
**Completed:** 2026-12-24

## Overview

Roadmap item 0.1 of the [2026-12-24 code review](../reviews/code-review-2026-12-24.md): the bugs in the renderer and the main process that
delete, overwrite or silently change files and data of the user. Each fix removes the cause in the module that owns it and gets a UI test that
fails without the fix.

## Goals

- Deleting, copying or moving in the Explorer never touches a file that the user did not name.
- A document has one source: its name, its pipe and its history entry always point to the same file.
- A file that cannot be read, or cannot be read exactly, is never treated as empty and never written over without a question.
- Replacing or removing a board, toolset or extension keeps the old folder until the new one is in place, and never deletes an author's folder.
- A window recording survives a failed last step.

## Linked Tasks

| Task | Title | Findings | Status |
|------|-------|----------|--------|
| [US-2538](../tasks/US-2538-delete-keeps-junction-targets/README.md) | Permanent delete keeps what junctions point to | EDT2-B1 | Done |
| [US-2539](../tasks/US-2539-local-copy-move-owner/README.md) | One owner for local copy and move | EDT2-B2, EDT2-1 (also the copy half of EDT2-B4) | Done |
| [US-2540](../tasks/US-2540-one-document-source/README.md) | One place that changes the source of a text document | CORE2-B1, CORE2-1 (also CORE2-B5) | Done |
| [US-2541](../tasks/US-2541-exact-text-decoding/README.md) | Text that was not decoded exactly asks before a save | CORE2-B3 | Done |
| [US-2542](../tasks/US-2542-number-column-conversion/README.md) | A column changed to "number" keeps every value | EDC2-B1 | Done |
| [US-2543](../tasks/US-2543-board-settings-and-vars-files/README.md) | Unread board settings and variables are not empty | NAV2-B1, NAV2-B2 | Done |
| [US-2544](../tasks/US-2544-board-and-item-folders-kept/README.md) | Board and catalog item folders are kept until they may go | CAT2-B6, CAT2-B10 | Done |
| [US-2545](../tasks/US-2545-script-panel-library-file/README.md) | The library script of the panel gets one owner | SCR2-B1, SCR2-2 | Done |
| [US-2546](../tasks/US-2546-recording-survives-failure/README.md) | A recording survives a failed last step | MAIN2-B6 | Done |

## Design (binding for the tasks)

### US-2538: permanent delete

- `FileTreeProvider.deleteItem` calls `fs.removeDir(target, true)` (`api/fs.ts`, `promises.rm`). A link that is itself the item is unlinked.
- `fs.removeDir` works on Electron's unpatched `original-fs`: the asar-patched `promises.rm` fails on a folder that holds an `.asar` file.
- An ESLint rule forbids `rmSync` with `recursive` in `src/`. `scripts/dev.mjs` runs in plain Node, whose `rmSync` does not follow junctions.
  The UI test modules run in Electron's Node too, but ESLint does not lint `.mjs`; the task document lists every such call and judges it.

### US-2539: local copy and move

- `api/copy-files.ts` owns the rules: `planCopy(paths, targetDir)` finds missing sources, items already there, a folder into itself, existing
  targets and equal target names inside the batch; `runCopy(plan, { move, onProgress })` does the work and returns one result per item.
- **Equal names inside one batch:** the first item goes, every later one with the same target name is refused. Its source stays, and the result
  message names it. Nothing is renamed on its own and nothing is merged.
- `runCopy` never replaces a path that it created in the same call, whatever the plan says.
- A link inside a copied folder is skipped, the copy goes on, and the result names the link. When a move had to skip or failed on something, the
  source folder stays. (The tree half of EDT2-B4, links shown as files, stays in roadmap item 1.4.)
- `components/tree-provider/local-file-actions.ts` holds the one dialog flow (question, overwrite check, progress, result). Drop, OS drop,
  Ctrl-drag and paste call it. Message keys and buttons stay.

### US-2540: one document source

- `TextFileIOModel.setSource({ pipe, link? })` is the only writer of pipe, `filePath`, `title` and `sourceLink` after construction. `filePath` is
  `pipe.logicalPath`. Without a new link the old one is rebased on the new pipe: origin fields (`sourceId`, `title`, …) stay; `href`, `url`,
  `filePath` and `pipeDescriptor` follow the pipe. One rebase function in `content/source-watch.ts`, also used by `ImageEditor`.
- `PageHistory.replay` ignores a stored `pipeDescriptor` or `href` whose logical path is not `entry.filePath`: history entries stored by older
  versions stay wrong forever.
- A `pipeDescriptor` never stores a password or a transient private-session handle; what `cleanForStorage` removes stays removed.

### US-2541: exact decoding

- `DecodedText` gets `exact: boolean`: false when the text holds `U+FFFD` and encoding it again does not give the same bytes. A real `U+FFFD` in a
  file is exact. The re-encoding runs only when the text holds one.
- Large files honor the given encoding, then strict UTF-8, then detect on a sample of the lines that are not ASCII. The limit stays for the cost of detection only.
- `SourceSync` keeps "not exact" beside the baseline and asks before the first save that would change those bytes. The answer "save" makes the
  file exact.

### US-2542: number columns (D6)

- One function in `editors/grid/utils/exact-numbers.ts` answers "the number in this text, or none". The whole trimmed text must be a decimal
  number. A number that a double cannot hold is kept as exact text (`markExactNumber`).
- A value that is no number stays as it is. Before the rows change, Edit Columns says how many values do not fit and asks. Missing and blank
  values are not counted and stay.
- Typing into a number cell keeps the accepted av-grid rule (invalid or emptied input writes 0).

### US-2543: board settings and variables

- `board-settings.json` moves from the text document model to `WatchedDataFile` (guardrail 15).
- The variables file can be anywhere and can be encrypted, so it stays a text document. `SourceSync` gets a public getter "the source was not
  read", and `BoardEnvStore` answers `error` and keeps no model.

### US-2544: folders (D2)

- Board Info moves the old folder aside (`.<id>.replaced-<uuid>`, a name that no cleanup deletes), installs, then deletes it; a failure puts it
  back. The steps have one owner in `board-install.ts`, also used by a version switch.
- An install record says when its folder was published in place. Removing such an item only unregisters it: the folder stays, and the question
  says so. For an installed item the question names the full path and says "permanently".

### US-2545: script panel

- `ScriptPanelModel` gets `selectScript`, `save` and `openInTab`, and keeps the text last read from the file. A library change reads the selected
  script again when the panel has no edits. A save compares the disk text first and asks. The saved panel state keeps its field names.

### US-2546: recording

- The first failed chunk stops the recording with a message. Finishing keeps what was written: `renameWithRetry`, and when the rename fails the
  partial file stays and the message names it. Only Cancel deletes. The start-up cleanup does not delete a kept file at once.

## Notes

### 2026-12-24

- Decisions used: D1 (this step first), D2 and D6 of the review's section 6.
- The tasks touch different files except `SourceSync.ts` (US-2541 and US-2543) and `TextFileIOModel.ts` (US-2540, read by US-2541).
- All bugs were reproduced on the unfixed code by the new tests, which failed for the expected reason; all pass now.
- **Added to the plan:** moving a folder into a target whose junction leads back into it deleted the only copy (found while planning US-2539);
  `fs.removeDir` failed on folders with `.asar` files; a failed Git install left its checkout; a reloaded or crashed window deleted its
  recording. CORE2-B5, the copy half of EDT2-B4 and most of CORE2-4 are done as well.
- **Decisions made in the owner's place:** the second of two items with one name stays where it is and is named; `007` is a code, not a number;
  an invalid `board-settings.json` is kept as a copy and the defaults apply; an old site extension record of unknown origin keeps its folder; a
  recording with a warning does not open in the player, because closing the player deletes it.
- **Not checked:** a cut-off WebM recording (a cut-off MP4 plays); the message for an old board folder that cannot be put back.
- **Left open:** Uninstall of a *board* that was published in place still deletes the author's folder. It is another code path and is now part of
  roadmap item 1.9. Smaller follow-ups are in the [backlog](../tasks/backlog.md#follow-ups-from-epic-270-files-are-not-lost).
