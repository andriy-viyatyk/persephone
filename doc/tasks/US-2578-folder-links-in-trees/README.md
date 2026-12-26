# US-2578: Links to folders are shown as folders

Epic: [EPIC-277](../../epics/EPIC-277.md). Finding: EDT2-B4 (display half) in
[09-editors-tools.md](../../reviews/code-review-2026-12-24/09-editors-tools.md).

## Goal

A junction or a symbolic link to a folder is shown, and behaves, as a folder with a link mark. Deleting it removes the link only.
Deleting an item that is reached through it is checked against the place where the item really is.

## Background

The bug exists. `FileTreeProvider.listStrict` (`content/tree-providers/FileTreeProvider.ts`) uses `Dirent.isDirectory()`,
which is false for a link. So the link is a file row: file icon, sorted among the files, not expandable, and a drop on it lands
in its parent folder.

The second half of the finding (a copy stops with `EPERM` at a junction) no longer exists. `copyEntry` and `countFiles`
(`api/copy-files.ts`) skip `IDirEntry.isLink` entries and report them (`menus.copySkippedLink`).

Already safe, do not change:

- `FileTreeProvider.deleteItem` uses `lstat` and `unlinkSync` for a link. `fs.removeDir` uses `originalFs.promises.rm`, which
  does not follow links.
- `trashPath` (`main/os/file-trash.ts`) passes the link path to `shell.trashItem`. The Windows size check uses `lstat` and
  `isFile()`, which is false for a junction, so nothing walks into the target.
- `planCopy` compares real paths (`fs.realPath` = `realpathSync.native`): a file dropped onto a link to its own folder is
  "already there", and a folder dropped into a link that leads back into it is "into itself".

Proven with a throwaway Electron script on junctions: `shell.trashItem` on a junction, and on a folder that holds one, moves
the link only. `unlinkSync` and recursive `originalFs.promises.rm` (on the link and on its parent) keep the target. A rename of
a junction keeps it a link. Renaming a folder into itself through a junction fails with `EPERM`. A directory symbolic link
needs administrator rights and was not run; Node reports it in the same way (`isSymbolicLink()`), and the same code handles it.

### One gap that the display change opens (deleting inside a link)

`file-trash-windows.ts` `refusal(input)` judges the path as written. For `C:\project\link\file.txt` it reads the drive facts of
`C:`, although the file is wherever the link leads: another drive without a bin, or a network share (directory symbolic link).
`shell.trashItem` deletes such a file permanently and reports success, which is what these checks exist to prevent. Today the
rows inside a link cannot be opened from a tree, so the change makes this easy to reach. Fix it in the same task (step 3).
The shell's behaviour for another drive through a link is not measured; the extra check only adds refusals.

## Implementation plan

Order: write the tests and run them on the unfixed code, then steps 1, 2, 3 and so on.

### 1. `content/tree-providers/FileTreeProvider.ts` (owner of "what a link is in a file tree")

- [x] Add a commented constant: `/** A link whose target does not answer in this time is shown as a file. */`
  `const LINK_STAT_TIMEOUT_MS = 2000;`
- [x] Add `const originalFs = require("original-fs") as typeof import("fs");`. Electron's patched `stat` reports an `.asar`
  file as a folder, so a link to one must be asked with the unpatched `fs`.
- [x] `listStrict` becomes `private async listStrict(dirPath): Promise<ITreeProviderItem[]>`. `readdirSync` stays. After it,
  ask all links of the folder at once, with `withTimeout` from `core/utils/utils.ts` (it clears its timer and turns a
  rejection into the fallback):

```ts
const linkFolders = new Set<string>();
await Promise.all(entries.filter((entry) => entry.isSymbolicLink()).map(async (entry) => {
    const target = originalFs.promises.stat(path.join(dirPath, entry.name)).then((s) => s.isDirectory());
    if (await withTimeout(target, LINK_STAT_TIMEOUT_MS, false)) linkFolders.add(entry.name);
}));
// in the loop
const isLink = entry.isSymbolicLink();
const isDir = entry.isDirectory() || linkFolders.has(entry.name);
// both item literals get: ...(isLink ? { isLink: true } : {})
```

  `folderPresentation` (synchronous reads inside the folder) is reached only through `isDir`, so only after the `stat` answered.
  A broken or slow link stays a file row, with the mark.
- [x] Callers: `list` and `listIncremental` already return a promise. `listTransferChildren` needs
  `const links = await this.listStrict(folderPath);`. Its kinds stay right, because `statTransferPath` uses `lstat`.

### 2. The type and the mark

- [x] `api/types/io.tree.d.ts`, `ILink`: add
  `/** The entry is a symbolic link or a junction on disk. With \`isDirectory\`, a link to a folder; without it, a link to a file, or a link whose target is missing or did not answer. Set by file trees only; not saved in link collections. */`
  `isLink?: boolean;`. The `editor-types` Vite plugin copies it to `assets/editor-types/io.tree.d.ts`; commit both.
- [x] `components/icons/icon-elements.ts` (owner of the mark):
  - Rename the body of `createTreeProviderItemIconElement` to a local `createItemIcon`. The exported function returns it, and
    for `item.isLink` wraps it in `<span data-link-mark>` with `createIconElement("open-link", { width: 9, height: 9 })` on top.
    Style it in a new `components/icons/icon-elements.css` (relative wrapper, mark at the bottom left,
    `background: var(--color-bg-default)`, `color: var(--color-icon-default)`). This covers the tree rows and the list rows.
  - Add `export function itemLocationText(item): string`: `item.isLink ? t("menus.linkTooltip", { path: item.href }) : item.href`.
- [x] `components/tree-provider/TreeProviderView.ts`, `getTooltip`: `?? itemLocationText(node.data)`.
- [x] `editors/link-editor/LinkTooltipView.ts`: the href span shows `itemLocationText(link)`.
- [x] `editors/link-editor/LinksTilesView.ts`: `record.tileRoot.title = itemLocationText(link) || link.title;`
- [x] `editors/category/CategoryEditor.ts`, `tilesProps` only (tiles do not draw the item icon): add
  `getAdditionalIcon: (link) => link.isLink ? "open-link" : undefined`, the badge the tiles already have.
- [x] `shared/i18n/en/menus.ts`: `linkTooltip: { message: "{path} (link)", note: "Tooltip of a file or folder that is a symbolic link or junction; \`{path}\` is its path." }`.

### 3. `main/os/file-trash-windows.ts` (owner of "why Windows must not get this item")

- [x] Rename `refusal` to `refusalAt`. The new `refusal(input)` returns `refusalAt(input)` if it refuses. Otherwise it takes
  `fs.promises.realpath` of the parent folder, joins the name of `input`, and, when this differs from
  `path.win32.resolve(input)` (compare without case), returns `refusalAt(realItemPath)`.
  Only the parent is resolved: an item that is itself a link is judged where the link is.
  `ENOENT` / `ENOTDIR` from `realpath` returns `undefined` (missing item); any other error throws (`check-failed`).
  The check of `input` stays first: a `subst` drive must still be refused although its real path is on a normal drive.
- [x] The board bridge `trashFile` gets the same check, because it uses `trashPath`. No bridge change, no version bump.

### 4. Documentation

- [x] `assets/guides/editors/folder.md`: links to folders open as folders and have a mark; deleting a link removes the link;
  an item inside a linked folder is the real item; changes made behind a link show after a refresh.
- [x] `doc/architecture/key-files/trees-links.md`: the `FileTreeProvider` / icon rows mention the link rule and the mark.

## What the user sees after the change

| Action | Result |
|---|---|
| Open a link row | Expands or opens like a folder; paths stay the paths through the link |
| Delete or bin the link | Only the link goes |
| Select the link and rows inside it, delete | `pruneNestedItems` drops the inner rows: only the link goes, the files stay |
| Delete a row inside an opened link | The real item goes (the user named it), after the checks of step 3 |
| Rename the link | The link is renamed; the target is not |
| Move the link (drag, cut and paste) | Same drive: the link moves. Across drives: the content is copied and the link removed (as today) |
| Copy the link itself | The content of the target is copied (as today) |
| Drop onto the link row | Goes into the target folder (today: into the parent folder) |
| Drop a folder onto a link that leads back into it | "Cannot paste folder into itself" (`planCopy`) |
| Copy a folder that holds a link | The link is skipped and named (unchanged) |

## Who walks folders

| Walker | Follows links | Can loop or act through a link | Verdict |
|---|---|---|---|
| `provider-tree-store` / `-loading` (expand, rebuild, restore) | Only folders the user opened | No: finite list of opened paths | None |
| `TreeProviderViewModel.revealItem`, tree search | Loaded nodes only | No | None |
| `FileTreeProvider.listTransferChildren` + `TransferRun.walk` | No: `directory-symlink` is skipped | No | None |
| `TreeTransfer` target check | Refuses a `directory-symlink` as the target | Safe | None |
| `copy-files.ts` `countFiles`, `copyEntry` | No (`isLink`); only a selected top-level link | No | None |
| `fs.removeDir`, `deleteItem`, main `fs.rm` | No | Unlinks | None |
| `link-importer.scanFolders` (folder dropped into a link collection) | A dropped link row is now scanned as a folder; inner links are not followed | No | Intended |
| `editors/shared/source-context.ts` (previous / next file) | Does not walk; skips `isDirectory` | A link folder is no longer a "file" | Intended |
| `confirmOverwriteClashes`, `resolveOsTreeDropItem`, `verifyLiveSelection`, folder page, `listItems()` | One level | No | None |
| `processes/search-worker.ts` | No (`Dirent.isDirectory`) | No | US-2581 adds the test |
| Board `listFolder` (`board-host/rpc/files.ts`), `library-service`, other `listDirWithTypes` users | No | No | None |
| Menu bar folders, script library panel (`FileTreeProvider` views) | One level per opening | No | None |

Git and Mneme do not use these listings.

## Tests

Junctions are made with `fs.symlinkSync(target, link, "junction")` on folders the test creates, and unlinked before the folder
is removed (`unlinkJunction`). Module `integration-test/tests/sidebar/explorer/explorer.test.mjs`, `requires: ["windows"]`.

1. **"A junction is a folder with a link mark"**. Fixture: `outside/inner.txt`, `root/plain.txt`, junctions `root/linked` →
   `outside`, `root/gone` → a missing folder, `root/linked-up` → `root`. Open `root`. Assert with `listItems()`: `linked` has
   `isDirectory` and `isLink`; `gone` has `isLink` and no `isDirectory`; `plain.txt` has no `isLink`. The `linked` row has
   `[data-link-mark]`. Expand `linked`: `inner.txt` shows. Expand `linked-up` twice: the rows show and the tree answers.
   Fails unfixed: `linked` is not a directory.
2. **"Deleting a linked folder to the bin keeps its target"**. Junction `root/persephone-ui-test-bin-link` (real bin). Expand
   it, select the link row and Control+click `inner.txt`, Delete from the menu, confirm. Assert: the link is gone (`lstat`),
   `outside/inner.txt` is intact. Fails unfixed: the link cannot be expanded.
3. **"Delete permanently of a linked folder keeps its target"**. A junction whose name ends in a dot (made through `\\?\`),
   which the bin refuses. Assert the row is a directory, delete, "Delete permanently". The link is gone, the target intact.
   Fails unfixed at the first assertion. The delete part is a guard: that code is already right.
4. **"A file dropped on a linked folder goes into its target"**. `dropOsFiles(ctx, [from/new.txt], "linked")`, answer "Copy".
   Assert `outside/new.txt` exists and `root/new.txt` does not. Fails unfixed: the file lands in `root`.
5. **"An item inside a link is checked where it really is"**. Target folder `outside/tgt.` (made through `\\?\`) with
   `persephone-ui-test-bin-inner.txt`, junction `root/linked` → it. Expand, delete the row, "Move to Recycle Bin". Assert the
   second question ("Delete permanently", reason about a dot or space); Cancel; the file is still there. Fails after step 1
   without step 3: the file goes to the bin and no second question comes. On fully unfixed code it fails at the expand.
   Run it once between steps 1 and 3 to see it fail for this reason. Remove the dot folder through `\\?\`.
6. Module `editors/folder/folder-view.test.mjs`, **"Folder View opens a junction as a folder"**: the folder page of `root`
   lists `linked` before the files with `[data-link-mark]`; in a tile mode the badge is present; double-click shows
   `inner.txt`. Fails unfixed: no mark, and the double-click does not list the folder.

Rerun the existing junction tests of `explorer.test.mjs` (US-2538, US-2539): their links become folder rows.

Not reachable by a test: a link to an unreachable share and a link to another drive (both need administrator rights or a
second drive); a directory symbolic link (administrator rights).

## Found by the production run

The plain `require("original-fs")` of step 1 worked in dev and failed in the production build. `core/utils/original-fs.ts` now owns the load at run
time for `api/fs.ts` and `FileTreeProvider.ts`, and an ESLint rule refuses the plain `require`. After it the junction test, a Git fetch test and the
six link collection tests passed against a production build.

## Test results

Run with `--with virtual-desktop,git --desktop 2`, 0 skipped.

| Test | Unfixed code | After the change |
|---|---|---|
| A junction is a folder with a link mark | failed: `linked` is not a directory and has no `isLink` | passed |
| A linked folder that cannot be listed shows the load error (added) | failed: the link is not a directory | passed |
| Deleting a linked folder to the bin keeps its target | failed: the link cannot be expanded | passed |
| Delete permanently of a linked folder keeps its target | failed: the link is not a directory | passed |
| A file dropped on a linked folder goes into its target | failed: nothing in `outside` | passed |
| An item inside a link is checked where it really is | failed: the link cannot be expanded. With step 1 and without step 3: failed, no second question | passed |
| Folder View opens a junction as a folder | failed: no link mark | passed |
| Existing: Delete permanently of a folder keeps what its junction points to; Moving a folder onto a junction of itself keeps it; Moving a folder into a target that links back into it keeps it; A link in a copied folder is skipped and the rest arrives | not run | passed |

`npm run typecheck`, `npm run lint` and `npm run guides:check` pass.

## Deviations

- `CategoryEditor.createItemsView` built the first tile view from the shared props, not from `tilesProps`, so the badge was
  missing until an update. It now uses `tilesProps`.
- The two key-files rows are shorter than planned (limit of 180 characters); the row of `file-trash-windows.ts`
  (`key-files/main-process.md`) also states the new check.
- A link that cannot be listed (deny on the link itself, as the compatibility junctions of a user profile) got its own test.
  The row is a folder, expanding it shows the normal load error with Retry; `folderPresentation` only reads names and
  `existsSync`, so it does not throw.
- The bin test waits up to 65 s: `shell.trashItem` answered after 7 to 30 s on the development machine, for plain
  files and folders as well as for a junction.

## Concerns (all resolved)

- **Changes behind a link are not watched.** `FileTreeProvider.watch` watches the root; Windows does not report changes
  behind a junction. An opened link folder shows its old list until the tree is rebuilt: an action of Persephone in the tree,
  the Explorer Refresh, or a restart. A folder page lists again when it is opened again. This is not worse than today, where
  such a folder cannot be opened in the tree at all. No second watch in this task.
- **Slow targets.** A `stat` that hangs keeps one of the few Node I/O threads busy after the time limit, so other
  asynchronous file reads can wait, and later links of that folder can show as files. It needs a directory symbolic link to a
  dead share (junctions cannot point to a share). Known limit; the next listing asks again.
- **`TransferRun` compares paths as text** (`isTransferOntoItself`, containment). Between two local trees this could replace a
  file with itself and then delete it. It is not reachable: local trees drag as a native OS drag (`handleOsDragStart`), which
  lands in `planCopy`; paste uses OS paths; `TreeTransfer` gets a local source only where drag-out is unavailable, which is
  no supported platform. No change. A later way to transfer between two local trees must compare real paths.
- **A loop link** can be expanded by hand without end. Every level is one click; nothing walks by itself.
- **Name search in the tree** no longer finds a link to a folder by its name, the same as every other folder.
- **US-2579** changes the drop target code; this task does not touch it. Implement after it, as the epic orders.

## Acceptance criteria

- A junction to a folder is a folder row with a mark in the tree and on the folder page (list and tiles), and it opens.
- A broken link is a file row with the mark. The tooltip of a link says that it is a link.
- Delete (bin and permanent) of a link leaves the target unchanged, also when rows inside it are selected.
- A drop on a link row goes into the target folder.
- A bin delete of an item reached through a link is refused when the real location has no working bin.
- The new and the rewritten tests pass; `npm run typecheck` and `npm run lint` pass.

## Files changed

| File | Change |
|---|---|
| `src/renderer/content/tree-providers/FileTreeProvider.ts` | follow links with a time limit, `isLink` |
| `src/renderer/api/types/io.tree.d.ts`, `assets/editor-types/io.tree.d.ts` | `ILink.isLink` |
| `src/renderer/components/icons/icon-elements.ts`, `icon-elements.css` (new) | mark, `itemLocationText` |
| `src/renderer/components/tree-provider/TreeProviderView.ts` | tooltip |
| `src/renderer/editors/link-editor/LinkTooltipView.ts`, `LinksTilesView.ts` | tooltip |
| `src/renderer/editors/category/CategoryEditor.ts` | tile badge |
| `src/main/os/file-trash-windows.ts` | check the real location too |
| `src/shared/i18n/en/menus.ts` | `menus.linkTooltip` |
| `assets/guides/editors/folder.md`, `doc/architecture/key-files/trees-links.md` | documentation |
| `integration-test/tests/sidebar/explorer/explorer.test.mjs`, `editors/folder/folder-view.test.mjs` | tests |

## Files that need no change

`api/copy-files.ts`, `api/fs.ts`, `main/os/file-trash.ts`, `tree-drop-actions.ts`, `drop-dispatch.ts`, `delete-actions.ts`,
`plural-actions.ts`, `local-file-actions.ts`, `TransferRun.ts`, `TreeTransfer.ts`, `link-importer.ts`,
`processes/search-worker.ts`, `LinksListView.ts` (it draws the item icon).
