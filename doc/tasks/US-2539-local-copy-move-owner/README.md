# US-2539: One owner for local copy and move

Epic: [EPIC-270](../../epics/EPIC-270.md). Findings: EDT2-B2, EDT2-1, copy half of EDT2-B4
([09-editors-tools.md](../../reviews/code-review-2026-12-24/09-editors-tools.md)).

## Goal

One module plans and runs a local copy or move, and one dialog flow drives it, so that no batch overwrites itself and a
link inside a folder neither stops a copy nor loses its source.

## Background

- `src/renderer/api/copy-files.ts`: `copyPathsInto(sources, targetDir, { move, onProgress })` returns
  `{ copied, errors }`; `isAlreadyInFolder`. Two sources with one base name go to one `dest`: the second overwrites
  the first, and a move then deletes both sources.
- `copyEntry` recurses on `IDirEntry.isDirectory`, which is false for a junction, so `copyFileOver` is called on a
  folder link, throws, and the rest of the folder is not copied.
- A related loss: when the target holds a junction that points back to the source (`target/data` -> `.../data`), a move
  merges the folder into itself and then removes it.
- Four places repeat the flow (overwrite question, progress, "could not be ..." report): `copyLocalItemsInto`,
  `moveFilesInto` and `dropOsFilesInto` in `components/tree-provider/tree-drop-actions.ts`, and
  `pasteOsClipboardInto` in `os-clipboard.ts`. `FileTreeProvider.importFiles` calls `copyPathsInto` without a dialog.
- **Which user action reaches which function.** `desktop.fileDragOut` is on for Windows and Linux, so a drag from a
  local Explorer or folder page is an OS drag, and its drop (with or without Ctrl) arrives in `dropOsFilesInto`.
  `moveFilesInto` and `copyLocalItemsInto` run only for in-window trait drags (macOS, where drag-out is off). All four
  go through the new flow anyway.

## Rules and owners

| Rule | Owner |
|---|---|
| Missing source, already there, folder into itself, existing target, equal names in one batch, same item through a link | `planCopy` in `api/copy-files.ts` |
| Never replace a path created in the same call; skip links inside a folder; keep a moved source after a skip | `runCopy` in `api/copy-files.ts` |
| Never write into the source through the target: an existing destination folder whose real path is inside the item's source is not descended, is reported as a link, and a moved source stays | `runCopy` (`copyEntry`) in `api/copy-files.ts` |
| An existing target is named in the overwrite question, also when the provider's list does not show it (`CopyPlanItem.targetExists`) | `local-file-actions.ts` |
| Question, overwrite check, progress, report | `components/tree-provider/local-file-actions.ts` (new) |

Reused: `isAlreadyInFolder`, `copyFileOver`, `beginPathMove` / `completePathMove`, `fs.removeDir`,
`fpNormalizeForCompare`, `isKeyInside`, `confirmOverwriteClashes`, `itemsToBring`.

## Implementation plan

### 1. `IDirEntry.isLink`

- [x] `src/renderer/api/types/fs.d.ts`: add `/** True for a symbolic link or a junction. */ isLink?: boolean;` to
  `IDirEntry`. The vite plugin copies it to `assets/editor-types/fs.d.ts`; check that the copy is updated.
- [x] `src/renderer/api/fs.ts`, `listDirWithTypes`: add `isLink: dirent.isSymbolicLink()` (true for a junction;
  `isDirectory` is false for it). Archive listings stay without it.
- [x] `fs.ts`: add `realPath(filePath: string): string` (`nodefs.realpathSync.native`), beside `fileExistsSync`, not
  in the script API type.

### 2. `api/copy-files.ts`

- [x] Replace `copyPathsInto` with:

  ```ts
  export type CopyPlanStatus = "ready" | "missing" | "already-there" | "into-itself" | "duplicate-name";
  export interface CopyPlanItem {
      source: string; target: string; status: CopyPlanStatus;
      isDirectory: boolean; targetExists: boolean;
  }
  export interface CopyPlan { items: CopyPlanItem[] }
  export interface CopyItemResult {
      source: string; target: string;
      status: "done" | "skipped" | "failed";
      /** Lines for the caller's report; empty when there is nothing to say. */
      messages: string[];
  }
  export function planCopy(paths: string[], targetDir: string): Promise<CopyPlan>;
  export function runCopy(plan: CopyPlan, opts: CopyPathsOptions): Promise<CopyItemResult[]>;
  ```

- [x] `planCopy` writes nothing and does not count files. Per path, in order, the first match wins:
  1. `missing`: `fs.stat` says no.
  2. `already-there`: `isAlreadyInFolder`, or the target exists and its real path equals the source's real path.
  3. `into-itself`: a folder whose path, or real path, contains `targetDir` (or its real path), by `isKeyInside` on
     `fpNormalizeForCompare` keys.
  4. `duplicate-name`: an earlier `ready` item has the same `fpNormalizeForCompare(target)`.
  5. `ready`.
- [x] `runCopy`:
  - Count the files of the `ready` items first (`countFiles` leaves out links), then process items in plan order.
  - Keep `const created = new Set<string>()` of normalized targets. A `ready` item whose target is in it is refused as a
    duplicate, whatever the plan says. Add the target before writing, so a partly copied item counts.
  - A move to a free target tries `fs.rename` first (links move with the folder), as today.
  - `copyEntry` gets a `skippedLinks: string[]`: for an entry with `isLink`, push its source path and continue. The
    selected item itself is followed as today, also when it is a link; only links **inside** a folder are skipped.
  - A move with a skipped link does not remove the source and does not call `beginPathMove`. Otherwise the delete is
    as today. Another error in an item stops that item and keeps its source (the delete is not reached).
  - Results: `missing`, `into-itself`, `duplicate-name` -> `failed` with a message; `already-there` -> `skipped`, no
    message; skipped links -> `failed` with one line per link, plus `moveSourceKept` for a move; an exception ->
    `failed` with `` `${basename}: ${errMessage(err)}` `` as today.

### 3. `components/tree-provider/local-file-actions.ts` (new)

- [x] Move `confirmOverwriteClashes` here from `tree-drop-actions.ts` unchanged (this avoids an import cycle;
  `importFilesInto` imports it from here). It stays the source of the overwrite question, because a folder that cannot
  be listed must still stop the operation.
- [x] Add the one flow:

  ```ts
  export interface LocalTransferRequest {
      provider: ITreeProvider;
      sources: string[];
      targetDir: string;
      wording: "items" | "files";
      report: "moved" | "copied" | "pasted" | "results-dialog";
      /** The caller's question; `count` leaves out items already there. Returns move (true), copy (false), or undefined for cancel. */
      ask(count: number): Promise<boolean | undefined>;
      intoItself?(name: string): string;
  }
  export async function transferLocalFiles(request): Promise<{ move: boolean; failed: boolean } | undefined>;
  ```

  Order: `planCopy` -> an `into-itself` item notifies (`request.intoItself` or `menus.cannotPasteFolderIntoItself`) and
  stops the whole batch, as today -> if every item is `already-there`, notify `menus.itemsAlreadyInFolder` and stop ->
  `ask` -> `confirmOverwriteClashes` with the base names of the `ready` items -> progress (`movingProgressTitle` /
  `copyingProgressTitle`, `movingProgress` / `copyingProgress`) around `runCopy` -> report the joined `messages`.
  A thrown error notifies the report's fallback. Returns undefined when nothing ran.
- [x] Report: `moved`, `copied`, `pasted` show the first 5 lines with `itemsCouldNotBe{Moved,Copied,Pasted}` or
  `...WithMore`, severity `warning`. `results-dialog` opens `showTextDialog` with `dialogs.treeTransferResultsTitle`
  and all lines. Fallbacks: `failedToMove`, `failedToCopy`, `failedToPaste`, `failedToCopy`.

### 4. Callers

Every message key and button stays:

| Caller | Before the question | Question and buttons | Overwrite question | Progress | Report / fallback |
|---|---|---|---|---|---|
| `moveFilesInto` | prune nested; drop already-there silently; `menus.cannotMoveFolderIntoItself` | `menus.moveOneConfirmation` / `moveManyConfirmation`, title `menus.move`; Move, Cancel | "items": `menus.overwriteItems`, title `menus.overwrite`; Overwrite, Cancel | moving keys | `itemsCouldNotBeMoved[WithMore]` / `failedToMove` |
| `copyLocalItemsInto` | `itemsToBring` (`menus.itemsAlreadyInFolder`) | `dialogs.treeTransferLocalCopyConfirm` (with `treeTransferItemCount`), title `dialogs.treeTransferTitle`; Copy, Cancel | "items" | copying keys | results dialog `dialogs.treeTransferResultsTitle` / `failedToCopy` |
| `dropOsFilesInto` | `itemsToBring`; byte-only batch goes to `importFilesInto` | `menus.moveOrCopyOneConfirmation` / `ManyConfirmation`, title `menus.moveOrCopy`; Move, Copy, Cancel | "files": `menus.overwriteFiles`, title `menus.overwriteFilesTitle` | moving or copying | `itemsCouldNotBeMoved*` or `...Copied*` / `failedToMove` or `failedToCopy` |
| `pasteOsClipboardInto` | `menus.clipboardNoFiles`; `itemsToBring` | none; `ask` returns `dropEffect === "cut"` | "items" | moving or copying | `itemsCouldNotBePasted*` / `failedToPaste` |
| `FileTreeProvider.importFiles` (after `importFilesInto`) | - | none | asked by `importFilesInto`, "files" | none | throws; `importFilesInto` notifies, fallback `menus.failedToImportFiles` |

Return values:

| Function | Who reads it | New rule |
|---|---|---|
| `moveItemsInto` (returns false when `moveFilesInto` does) | `executeTraitDropAction` ignores it; the controller always refreshes | false when the flow returns undefined |
| `copyLocalItemsInto` | ignored | keep: false when nothing to bring, else true |
| `dropOsFilesInto` | ignored | false when the Move/Copy question is cancelled, else true |
| `importFilesInto` | returned by `dropOsFilesInto` only | unchanged |
| `pasteOsClipboardInto` | `pasteTreeClipboardInto` -> `item-crud-actions.ts` refreshes on true | true when the flow ran |

- [x] `pasteOsClipboardInto` clears a cut clipboard only when the flow ran, `move` is true and `failed` is false; keep
  the Linux re-read comparison. `failed` is true when any result has messages.
- [x] `FileTreeProvider.importFiles`: `planCopy(paths, targetCategory)`; an `into-itself` item throws
  `menus.cannotPasteFolderIntoItself`; else `runCopy(plan, { move: false })` and collect the messages. For byte-only
  items, refuse a name whose normalized target is already taken by a `ready` item or an earlier byte item
  (`menus.copyDuplicateName`). Throw the joined lines after all items.
- [x] Remove `copyPathsInto`, `CopyPathsResult`, and update the comments that name it (`DropTarget`, `moveItemsInto`).

### 5. New English messages (`src/shared/i18n/en/menus.ts`, each with a `note` for its placeholder)

| Key | Text |
|---|---|
| `copySourceMissing` | `"{path}" no longer exists.` |
| `cannotPasteFolderIntoItself` | `Cannot paste folder "{name}" into itself.` |
| `copyDuplicateName` | `"{path}" was left where it is: another selected item is also named "{name}".` |
| `copySkippedLink` | `"{path}" is a link and was not copied.` |
| `moveSourceKept` | `"{name}" was not removed from its place, because not everything in it was moved.` |

The first two are the hardcoded strings of today, now translatable. All five go into every pack in `assets/languages/`
at completion.

## Tests

Run on the changed code on 2026-12-24: all four tests passed, 0 skipped. The fourth ("links back into it") was added after the change; with its guard switched off it failed as expected (the moved file was gone).

File: `integration-test/tests/sidebar/explorer/explorer.test.mjs`, `requires: ["windows"]` for the junction cases.

Route: an OS file drop, the way files are dropped from outside, without a native drag, dialog or clipboard. Add
`dropOsFiles(ctx, paths, rowName)` to `tests/helpers/sidebar-helpers.mjs`. In `window.screen.evaluate` it builds a
`DataTransfer` with one `new File([""], baseName, { lastModified: index + 1 })` per path, replaces
`window.electron.getPathForFile` (a plain object, `preload.ts`) with a lookup by `lastModified`, dispatches
`dragenter`, `dragover`, `drop` on the Explorer row, and restores the function in `finally`. The app's own capture
handler, tree drop, dialog and copy code run. Buttons are clicked with `dialogs[0].click`. All files are in the
test's folder; junctions point only to folders of the same test.

1. **"Moving two files with one name keeps both."** `a/notes.txt`, `b/notes.txt`, `target/.keep`. Drop both on
   `target`, click Move. Expect `target/notes.txt` = the content of `a`, `b/notes.txt` unchanged, `a/notes.txt` gone,
   and an alert that contains "also named". Today `target/notes.txt` holds `b` and both sources are gone.
2. **"A link in a copied folder is skipped and the rest arrives."** `src/a.txt`, `src/c.txt`, junction `src/b-link`
   -> `outside/`; `target/.keep`. Drop `src`, click Copy: `a.txt` and `c.txt` are in `target/src`, `b-link` is not,
   an alert names it. Then a second folder `src2` of the same shape with an existing `target/src2`: drop, click Move,
   click Overwrite: the files arrive, `src2` and `outside/` stay, an alert says `src2` was not removed. Today the copy
   stops at the link and `c.txt` is missing.
3. **"Moving a folder onto a junction of itself keeps it."** `loop/data/x.txt`; junction `target/data` -> `loop/data`.
   Drop `loop/data` on `target`: an alert "already in this folder", no dialog, `loop/data/x.txt` exists. Today the
   drop asks, and Move plus Overwrite removes the file.

4. **"Moving a folder into a target that links back into it keeps it."** `src/a.txt`, `src/sub/x.txt`; junction
   `target/src/sub` -> `src/sub`. Drop `src` on `target`, click Move, Overwrite: `src` stays complete, `a.txt` arrives,
   an alert says `src` was not removed. Added after the plan; not part of the run on the unfixed code.

`FileTreeProvider.importFiles` gets only mixed or byte-only drops, which this route cannot produce; it is covered by
using the same `planCopy` / `runCopy`. Paste is covered by the existing clipboard tests in the module; they are not
rewritten.

Run on the unfixed code on 2026-12-24: failed as expected.

- "Moving two files with one name keeps both": `target/notes.txt` held `b text` instead of `a text`.
- "A link in a copied folder is skipped and the rest arrives": after Copy, `target/src/c.txt` was missing (`ENOENT`).
- "Moving a folder onto a junction of itself keeps it": the drop asked Move or Copy instead of saying that the item is
  already there.

## Concerns

- Into-itself is now reported before the question instead of after it (drop and copy). Same text.
- A selected link (the Explorer shows a junction as a file until roadmap item 1.4) is followed as today; only links
  inside a copied folder are skipped.
- A move across drives of a folder with a link leaves the source and a partial copy at the target; the report says so.
- The real-path check is an addition to the epic's design.

## Acceptance criteria

- [x] No batch replaces a file it has written; the refused item stays at its source and is named.
- [x] A folder with a link is copied completely except the link; a move keeps the source and says so.
- [x] A folder is never moved onto itself through a link.
- [x] Questions, buttons and message keys are as in the table above.
- [x] `npm run typecheck` and `npm run lint` pass; the three new tests pass.

## Files changed

| File | Change |
|---|---|
| `src/renderer/api/copy-files.ts` | `planCopy`, `runCopy`; `copyPathsInto` removed |
| `src/renderer/api/fs.ts`, `src/renderer/api/types/fs.d.ts`, `assets/editor-types/fs.d.ts` | `isLink`; `realPath` (`fs.ts` only) |
| `src/renderer/components/tree-provider/local-file-actions.ts` | New: the dialog flow and `confirmOverwriteClashes` |
| `src/renderer/components/tree-provider/tree-drop-actions.ts`, `os-clipboard.ts` | Call the flow |
| `src/renderer/content/tree-providers/FileTreeProvider.ts` | `importFiles` uses plan and run |
| `src/shared/i18n/en/menus.ts`, `assets/languages/*` | Five messages |
| `integration-test/tests/helpers/sidebar-helpers.mjs`, `tests/sidebar/explorer/explorer.test.mjs` | Helper, three tests |

No change: `drop-dispatch.ts`, `tree-paste-actions.ts`, `provider-item-controller.ts`, `TreeTransfer.ts`,
`GlobalEventService.ts`.
