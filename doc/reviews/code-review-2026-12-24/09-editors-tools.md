# 09 Tool editors and provider trees (second round)

Paths are relative to `src/renderer/` unless they start with `src/`, `mneme/` or `doc/`. Reviewed at HEAD `a1e2d0b09`.

## Summary

**Verdict: Mixed, but clearly better than the first round.** All 22 bugs of the first round are fixed where they were
reported, and the new owner classes have clear jobs. Two ways to lose files are left in local file operations, and one
of them is worse than anything the first round found here.

What is good:

- `delete-actions.ts`, `resolveNewChild`, `parent-row.ts`, `LatestRequest`, `GitRepoModel` and the `links` capability
  are small, have one job and are used by every caller I checked. `GitRepoModel` is the best of them: overtaken
  answers, the watcher that waits for a running read, and "a failed read keeps the last lists" are all in one place of
  190 lines.
- US-2536 is correct. The removed folder that stays in the `expired` map is harmless, as already known.
- Reset, stage and unstage in main refuse what the user did not name. The discard guard also handles links.
- Floating promises: I read every one that is not a toast, and none hides a bug. The null errors of `link-editor`,
  `tree-provider` and `mneme-root` are view fields and event types; they hide none either.

The three biggest problems:

1. **Permanently deleting a folder in the Explorer also empties every folder that a junction inside it points to**
   (B1, reproduced). In the released v5.0.25 this is what *every* Explorer folder delete does.
2. **Moving two selected files with the same name into one folder destroys one of them** without a word (B2).
3. **Local copy and move still have no owner for "what will be replaced"** (B2, B4). The question, the check and the
   work are in three files and four call sites. This is EDT-7 of the first round, still open and now worth P1.

## Coverage

- **Read in full:** `components/tree-provider/` (all files), `components/git-tree/` models, view and the three files
  the first round did not open (`branch-tree-cell.ts`, `side-select-cell.ts`, `load-more-footer.ts`),
  `components/file-search/`, `file-grid/`, `file-list/FileListView.ts`, `icons/` caches, `pipe-status` model,
  `roots-tree-build.ts`; `editors/explorer/`, `category/`, `file-diff/`, `git-tree/`, `link-editor/` models, dialog,
  body, list, panels; `env-vars/`; `mneme-config/MnemeConfigEditorModel.ts` and `RootsPanel.ts`;
  `mneme-root/MnemeRootEditorModel.ts`; all `settings/fields/`, `SettingsView.ts`, `ScrollSpy.ts`,
  `BrowserProfilesSection*.ts`, `ProfileNetworkLineView.ts`, `ThemeSection.ts`, Git, default browser and board
  sections; storybook model, property editor and live preview.
- **Read outside the area to trace bugs:** `content/tree-providers/` (File, Mneme, `TransferRun`, capabilities, path
  semantics), `api/copy-files.ts`, `api/fs.ts` (rename, remove, list), `src/main/git/working-copy-*.ts`,
  `git-runner.ts`, `src/main/os/file-trash-windows.ts`, `mneme/src/store/address.rs`, `uikit/PathInput`.
- **Skimmed:** `MnemeRootEditorView.ts`, `LinksTilesView.ts`, `LinkToolbarViews.ts`, `AboutGuide*View.ts`,
  `ClipboardSecondaryView.ts`, `language-icon-resolver.ts`, `PinnedLinksPanelView.ts`, `renderGridStory.ts`.
- **Not opened:** `AboutView.ts`, `StorybookEditorView.ts`, `ComponentBrowser.ts`, `storyRegistry.ts`,
  `swimlane-layout.ts`, `git-refs-tree.ts`, `LinkTooltipView.ts`, `ModelPanel.ts` in detail, the microphone, MCP view,
  language, terminal, video player, catalog and site-extension settings sections, CSS files.
- **Run:** small Node scripts in the scratchpad, on throwaway folders, with the Node that is inside the project's
  Electron 44.9.3 (`ELECTRON_RUN_AS_NODE=1`, not the app). They prove B1, the `EPERM` of B4 and the freezing of B3.

## Fixes of the first round

| Id | Verdict | Note |
|---|---|---|
| EDT-B7 | partly | "A saved link to a folder is a link" holds for delete and drag, not for click and drop: see EDT2-B8 |
| EDT-B8 | partly | Data is kept now. Imported links come in reverse order: EDT2-B9 |
| EDT-B10 | holds, new gap | The late answer is dropped. "Staged" and "HEAD" are still never read again: EDT2-B6 |
| EDT-B18 | new problem | `MnemeTreeProvider.list` throws now, and a drop on a Mneme folder calls it with a wrong path: EDT2-B5 |
| EDT-B21 | partly | The variables-file field in Settings still has no `reportErrors` (small items) |

All others hold: B1 to B6, B9, B11 to B17, B19, B20, B22. I checked each in the code of its callers.

## Bugs

### EDT2-B1: Permanent delete of a folder also deletes what its junctions point to
- **Severity:** High - **Status:** CONFIRMED (reproduced) - **Origin:** older (since Electron 44, 2026-11-03)
- **Where:** `content/tree-providers/FileTreeProvider.ts:310-319`; callers
  `components/tree-provider/delete-actions.ts:148`, `:217`
- **Trigger -> result:** A project folder holds a junction, for example `node_modules/@app/shared` ->
  `packages/shared` (npm workspaces, `npm link` and pnpm make these on Windows). Delete the folder in the Explorer
  when the Recycle Bin refuses it (network, `subst` or USB drive, bin switched off, folder larger than the bin, name
  ending in a dot) and answer "Delete permanently". The folder goes, and **every file in the junction's target is
  deleted too**, also when the target is outside the folder and outside the Explorer root. No message.
- **Why it happens:** `deleteItem` calls `nodefs.rmSync(target, { recursive: true })`. In the Node inside Electron
  44.9.3 (24.22.0) recursive `rmSync` follows junctions. Plain Node 24.18.0 does not. Result of the script, for a
  junction at any depth: `rmSync` keeps target content: **false**; `fs.promises.rm` and callback `fs.rm`: **true**.
  The check two lines above (`isSymbolicLink`) covers only the item itself, not links inside it.
- **Released version:** v5.0.25 has the same Electron and has no Recycle Bin yet, so there every Explorer delete of a
  folder goes through this line. This alone is a reason to release v5.0.26 soon.
- **Fix:** Call `fs.removeDir(target, true)` (`api/fs.ts:361`, it uses `promises.rm`) and drop the local copy. This is
  the only recursive `rmSync` in `src/` (I searched). Add an ESLint `no-restricted-syntax` rule for `rmSync` with
  `recursive`, and one UI test: delete a folder with a junction, the target stays.

### EDT2-B2: Two selected files with the same name: moving them into one folder destroys the first
- **Severity:** High - **Status:** CONFIRMED - **Origin:** older
- **Where:** `api/copy-files.ts:82-111`; `components/tree-provider/tree-drop-actions.ts:401-427` (check), `:465`,
  `:121`, `:544`; `os-clipboard.ts:60`
- **Trigger -> result:** In the Explorer select `a/index.ts` and `b/index.ts` (Ctrl+click), then drag them to folder
  `c`, or Ctrl+X and Ctrl+V there. The drop asks "move or copy 2 items"; the paste asks nothing. Afterwards
  `c/index.ts` has the text of `b/index.ts`; the text of `a/index.ts` is gone, and both sources are deleted. Copy
  loses no source, but brings one file instead of two and says nothing. Two folders with the same name (`a/test`,
  `b/test`) are merged in the same way.
- **Why it happens:** `confirmOverwriteClashes` compares the names with the *existing* content of the target only, not
  with each other. The first item moves by rename. For the second, `destStat.exists` is true, so `copyEntry` replaces
  the file that just arrived and then deletes the source. `TransferRun` (trees of different kinds) does this right: it
  looks at the target before each item and asks.
- **Fix:** The plan of a copy or move must find equal target names inside the batch (`hrefCompareKey` of the basename)
  and refuse or rename the second one with a message that names it. Do it in the owner of EDT2-1, so all four callers
  get it. As a second guard, `copyPathsInto` should never replace a path that it created itself in the same call.

### EDT2-B3: File Search results cannot be collapsed after the search has finished
- **Severity:** Medium - **Status:** CONFIRMED - **Origin:** older
- **Where:** `components/file-search/FileSearchModel.ts:285`, `:354`;
  `editors/explorer/ExplorerEditorModel.ts:243-251`
- **Trigger -> result:** Search in the Explorer, wait for the end, click the arrow of a file row. Nothing happens; the
  console has "Cannot assign to read only property 'expanded'". The same after the panel is closed and opened.
- **Why it happens:** The model keeps the rows outside the state on purpose. But at the end of a search it gives the
  same array to `ExplorerEditor.setSearchState`, which writes it into the state with immer. Immer freezes everything
  it stores, deeply, so the model's own rows are frozen (checked with the project's immer 11.2.10).
  `toggleFileExpanded` then writes to a frozen row.
- **Fix:** Do not put the rows into reactive state: `getRestoreData` already reads the plain field `this.searchState`.
  This also removes the open small item "a large search is written to the session file", if the rows are left out
  there too. Keep collapsed files as a `Set<path>` in the model instead of a flag on the row.

### EDT2-B4: Folders that are links are shown as files, and stop a copy in the middle
- **Severity:** Medium - **Status:** CONFIRMED - **Origin:** older
- **Where:** `content/tree-providers/FileTreeProvider.ts:132`; `api/fs.ts:354-358`; `api/copy-files.ts:140-154`
- **Trigger -> result:**
  - A junction or folder symlink has a file icon in the Explorer and the folder page, stands among the files and
    cannot be expanded. With pnpm this is every package in `node_modules`.
  - Copy, paste or move to another drive of a folder that holds a junction: the copy stops there with `EPERM`.
    Everything after it in listing order is missing in the target. The message names only the selected folder and
    `EPERM`, not the link, and does not say that a part was copied. On a move the source stays, so nothing is lost.
- **Why it happens:** Both listings use `Dirent.isDirectory()`, which is false for a link. `copyEntry` then calls
  `copyFileSync` on the junction, which throws, and nothing catches it below the selected item.
- **Fix:** In the tree, `stat` an entry whose `isSymbolicLink()` is true and show a folder as a folder (with a link
  mark). In `copyEntry` do what cross-tree transfer does: skip the link, go on, and name it in the result.

### EDT2-B5: Dropping files on a folder in a Mneme tree fails with "could not list"
- **Severity:** Medium - **Status:** CONFIRMED - **Origin:** new since 2026-12-21 (EPIC-258)
- **Where:** `components/tree-provider/TreeProviderViewModel.ts:741`; `tree-drop-actions.ts:501-502`;
  `content/tree-providers/MnemeTreeProvider.ts:60-68`; `mneme/src/store/address.rs:19-28`
- **Trigger -> result:** Drag a file from Windows Explorer, or a document of another root, onto a *folder* row of a
  Mneme tree. A warning "Mneme could not list "mneme://root/folder"" appears and nothing is imported. A drop on the
  root or on a file row works.
- **Why it happens:** The import target of a folder is its href (`mneme://root/folder`). `importFilesInto` passes it
  to `confirmOverwriteClashes`, which calls `provider.list`. `list` is the only method of this provider that does not
  run its path through `toMnemeAddress`; the server reads `mneme:` as the root name and answers with an error. Before
  EPIC-258 the error was swallowed and became an empty list: the import worked, but an existing document was
  overwritten without a question.
- **Fix:** `toMnemeAddress(path)` at the top of `list` (also for `childDepth`). The real fix is EDT2-2: one kind of
  target path.

### EDT2-B6: Git Diff keeps showing the old "Staged" and "HEAD" text after stage or commit
- **Severity:** Medium - **Status:** CONFIRMED - **Origin:** older
- **Where:** `editors/file-diff/FileDiffBodyModel.ts:81-105`; `FileDiffEditor.ts:142-156`;
  `editors/git-tree/GitTreeEditorModel.ts:524-528`
- **Trigger -> result:** Click a changed file in the Git panel. The diff "Staged -> Unstaged" opens beside the panel.
  Stage the file in the panel. The diff still shows all changes as unstaged. Edit, stage again, commit: the left side
  is still the text from the moment the diff opened, under the label "Staged". Clicking the file again does nothing,
  because its diff is already the main editor. The panel's Refresh updates the history and the "Staged" row, not the
  text.
- **Why it happens:** A side is read again only when the *selected revision* changes, or the repository root, or (for
  Unstaged) the host's content. "Staged" and "HEAD" are names that move, and nothing tells the diff that they moved.
  `hasStaged` has the same problem.
- **Fix:** One `refresh()` in `FileDiffEditor` that re-reads `hasStaged` and raises a counter on which both sides
  resolve again when their kind is `staged` or `head`. Call it from the panel's Refresh, from a `DirectoryWatcher`
  like the one of the Git Tree, and from `openChangeDiff` instead of its early return.

### EDT2-B7: Picking a parent category in the link dialog creates a folder without a name
- **Severity:** Medium - **Status:** CONFIRMED - **Origin:** older
- **Where:** `uikit/PathInput/PathInputModel.ts:87-91`; `editors/link-editor/EditLinkDialog.ts:85`;
  `LinkEditor.ts:702-715`; `link-collection.ts:177-188`; `LinkTreeProvider.ts:67-75`
- **Trigger -> result:** A collection has `Work/ProjectA`. Add or edit a link, type `W` in Category, take the
  suggestion `Work`, Save. In the Collections tree `Work` now holds a folder with an empty name, and the link is in
  it. A link filter on `Work` finds it; the tree does not show it beside the others. After the file is opened again it
  is right.
- **Why it happens:** A suggestion that has children gives `Work/`, and the dialog saves exactly that.
  `LinkCollection.parse` strips slashes at the ends, but `add`, `addMany`, `update` and `moveToCategory` do not.
  `list("Work")` finds `Work/` inside `Work` with the rest `""`.
- **Fix:** One `normalizeCategory` in `link-collection.ts` (trim, no slash at the ends, no empty part), used by
  `parse` and by every mutation.

### EDT2-B8: A saved link to a folder cannot be opened from the Collections tree
- **Severity:** Low - **Status:** CONFIRMED - **Origin:** older; EPIC-258 fixed half of it
- **Where:** `editors/link-editor/panels/LinkCategoryPanel.ts:120-127`; `LinkTreeProvider.ts:119-124`, `:312-320`;
  `LinkFilterNavigationPanelView.ts:140`; `components/tree-provider/tree-drop-actions.ts:43-46`
- **Trigger -> result:** `pages.openLinks` with a folder item, or a hand-written file, gives a link with `isDirectory:
  true`. Click it in the tree: the category filter is set to the disk path and the list is empty. Drop a link on it:
  the link goes into a new category with the folder's name. In the Tags and Hostnames panels it is missing from "All".
  Double-click in the list opens it.
- **Why it happens:** EPIC-258 added `isLinkCategory` ("a link has an id") and uses it for delete and move. These
  other places still read `isDirectory` alone.
- **Fix:** Let `linkToItem` always return `isDirectory: false`. In a link tree only a category is a directory;
  `isLinkCategory` then becomes the plain test and can go (EDT2-3).

### EDT2-B9: Imported links appear in reverse order
- **Severity:** Low - **Status:** CONFIRMED - **Origin:** older
- **Where:** `editors/link-editor/link-collection.ts:171-175`; `LinkEditor.ts:568`
- **Trigger -> result:** Drop a folder with `01.mp3` ... `20.mp3`, or several links, into a collection. They are
  listed `20` ... `01`. The list is not sorted and the player's Next follows it, so an album plays backwards.
- **Why it happens:** `addMany` puts each item at the front, one after the other.
- **Fix:** `draft.links.unshift(...items)`.

### EDT2-B10: In a collection that was never saved, links cannot be dragged to a category
- **Severity:** Low - **Status:** CONFIRMED - **Origin:** older
- **Where:** `editors/link-editor/LinkEditor.ts:115-119`; `editors/base/tree-provider-host.ts:43-49`;
  `LinkBody.ts:319`; `LinksListView.ts:243`, `:272`
- **Trigger -> result:** New link collection, add links, drag one from the list or the tiles to a category: the row
  does not drag. Saving the file does not help; only reopening it does. Dragging from the Collections tree works, but
  between two unsaved collections nothing happens and nothing is said.
- **Why it happens:** The drag identity is the provider's `sourceUrl`, which is the file path at the moment the
  provider was made. It is `""` for an untitled file (so `draggable: !!""`), and equal for any two untitled files. The
  provider is made once.
- **Fix:** Use an identity that always exists, for example the editor id, as `dragSourceId` and in the "same source"
  test of `resolveTraitDrop`.

### EDT2-B11: Two windows overwrite each other's folder view modes
- **Severity:** Low - **Status:** CONFIRMED - **Origin:** older
- **Where:** `editors/category/FolderViewModeService.ts:31-41`, `:57-69`
- **Trigger -> result:** Window A has shown a folder page. In window B set tiles for `photos`. In window A set tiles
  for `docs`. After a restart `photos` is a list again.
- **Why it happens:** Each window reads `folderViewMode.json` once and later writes its whole copy.
- **Fix:** Use `watched-data-file.ts` as the other shared renderer files do, or read again before each write.
  `setViewMode` is also called without a catch (`CategoryEditorModel.ts:188`), so a locked file is a silent rejection.

### EDT2-B12: Delete in a filtered tree also deletes selected rows that the filter hides
- **Severity:** Low - **Status:** CONFIRMED - **Origin:** older
- **Where:** `components/tree-provider/TreeProviderViewModel.ts:242-248`, `:530-553`; compare
  `CategoryViewModel.ts:317-328`
- **Trigger -> result:** Select three files in the Explorer, Ctrl+F, type a name so that one of them is left,
  right-click it: the menu says "Delete (3)" and the question gives a count without names. All three go to the Recycle
  Bin. Copy, cut and drag act on all three too.
- **Why it happens:** Selected hrefs are looked up in the full tree, not in the shown one. The folder page has the
  opposite rule, written down as "only visible items can be acted on". A collapse and a rebuild prune the tree's
  selection; a filter does not.
- **Fix:** `selectedNodes` resolves against `displayTree`. The selection itself can stay, as on the folder page.

## Refactorings

### EDT2-1: One owner for local copy and move
- **Priority:** P1 - **Effort:** M - **Where:** `api/copy-files.ts`; `tree-drop-actions.ts:113-136`, `:401-488`,
  `:517-575`; `os-clipboard.ts:43-96`
- **Problem:** This is EDT-7 of the first round, now with proof that it costs files. "Ask, check for clashes, show
  progress, call `copyPathsInto`, list the first five errors" is written four times. The check is separate from the
  work and looks at less than the work does (B2). Results are strings, so nobody can say which child failed (B4).
- **Refactor:** `api/copy-files.ts` gets `planCopy(paths, target)`: sources, existing targets, equal names inside the
  batch, "folder into itself", skipped links. `runCopy(plan, { move, onProgress })` returns one result per item.
  `components/tree-provider/local-file-actions.ts` holds `copyOrMoveLocal(paths, target, { move, question })` with the
  dialogs; drop, OS drop, Ctrl-drag and paste call it. `tree-drop-actions.ts` keeps the transfer between trees and
  drops the boolean results that `executeTraitDropAction` ignores. `delete-actions.ts` shows the shape to copy.
- **Payoff:** B2 and B4 are fixed once. About 150 lines go. The first-five-errors text exists once.
- **Risk / contracts:** Message keys and buttons are visible to tests and agents; keep them.

### EDT2-2: One kind of target path for a drop
- **Priority:** P2 - **Effort:** S - **Where:** `drop-dispatch.ts:50-58`; `TreeProviderViewModel.ts:726-743`;
  `CategoryViewModel.ts:172-175`; `MnemeTreeProvider.ts:60`, `:183`; `LinkTreeProvider.ts:192-224`
- **Problem:** `TreeDropTarget` carries the same folder twice, as a list path and as a "category href", "deliberately
  not unified". Only the Mneme tree has different values for the two, and that broke (B5). `CategoryViewModel` already
  passes the same value for both.
- **Refactor:** Remove `importCategory`; `importFilesInto` and `importLinksInto` get `target.path`. For a link tree
  both values are equal (`Work/Sub`, root `""`), and the Mneme import accepts an address.
- **Payoff:** The class of B5 is gone, and one of the two comments that explain the difference four times.
- **Risk / contracts:** `ITreeProvider.importFiles(items, targetCategory)` is script-facing: a script that passes an
  href to Mneme must still work.

### EDT2-3: In a link tree, only a category is a directory
- **Priority:** P2 - **Effort:** S - **Where:** `LinkTreeProvider.ts:312-320`; `tree-provider-capabilities.ts:73-76`;
  `tree-drop-actions.ts:354`; `TreeProviderViewModel.ts:261-267`
- **Problem:** `isDirectory` means "category" or "saved link to a folder", and each caller must know that an id
  decides. Four places do not (B8).
- **Refactor:** `linkToItem` returns `isDirectory: false`. Keep the saved flag in the file. Delete `isLinkCategory`;
  the policy tests `links && item.isDirectory`.
- **Payoff:** Fixes B8 and removes a rule instead of adding calls to it.
- **Risk / contracts:** The Link facade shows `isDirectory` of a link; read it from the collection, not from the tree
  item.

### EDT2-4: Finish EDT-5: one projection in `TreeProviderViewModel`
- **Priority:** P2 - **Effort:** S - **Where:** `TreeProviderViewModel.ts:384-402`, `:433-449`, `:510-528`,
  `:530-553`, `:556-570`; `provider-tree-watch-controller.ts:49-61`
- **Problem:** The same five steps (filter, expansion, snapshot, publish, reconcile watches) are still written six
  times, and three rules for "which selection stays" live in them. US-2536 and EPIC-258 both had to touch several
  copies.
- **Refactor:** As the first report says: `project(tree)` and `publish(tree, { selection })`. The watch controller
  gets `publish(tree)` and loses four getters. Drop the unused `operationItems` (`:270`), the empty "Lazy loading"
  heading (`:463`) and the comment about a removed inline refresh (`provider-tree-store.ts:147-158`).
- **Payoff:** About 60 lines, and B12 becomes one line.
- **Risk / contracts:** Keep the three selection rules as named options.

## Open refactorings of the first round

| Id | State | Note |
|---|---|---|
| EDT-1 | done | `resolveNewChild` is used by create, rename and same-tree move |
| EDT-2 | done | `parent-row.ts`; no provider lists `..` any more |
| EDT-3 | done, with a rest | EDT2-3 finishes it; `normalizeCategory` is missing (B7) |
| EDT-4 | done | |
| EDT-5 | open | EDT2-4 |
| EDT-6 | done | Helper used in `CategoryViewModel`, `FileDiffBodyModel`, `GitRepoModel`. The hand-written counters that are left are correct; not worth a task |
| EDT-7 | open, now P1 | EDT2-1 |
| EDT-8 | open, P2 | `RootsPanel.ts:263-350` and `ModelPanel.ts` are as they were: methods on one line of up to 500 characters |
| EDT-9 | open, P3 | Folder pages are still drawn from `editors/link-editor/`; `CategoryEditor.ts:264-337` still adapts props |
| EDT-10 | open, P3 | All four near-copies are still there |

## Small items

- `GitTreeEditorModel` and `CommitDiffPanel.openInNewTab` (`CommitDiffPanel.ts:305-324`): for a renamed file both
  sides use the new path, so the left side is empty and the whole file looks new. The panel itself uses `oldPath`
  correctly.
- `SettingsSections.ts:76-87`: the variables-file `PathField` has neither `reportErrors` nor `onError`, so a failed
  Browse is silent (rest of EDT-B21).
- `provider-item-controller.ts:217` and `delete-actions.ts:255` prune with `pruneNestedItems`, the menu and copy with
  `pruneProviderItems`. With opaque board hrefs the Delete key can still report a false "could not be deleted" (open
  from the first round).
- "will be overwritten" is asked also when a folder meets a folder of the same name; the two are merged, nothing in
  the target is removed. Say "merged".
- `os-clipboard.ts:85-90`: after a cut-paste on Windows the clipboard is emptied without checking that it still holds
  the cut files. A long move can wipe text copied meanwhile. Linux checks; do the same on both.
- `MnemeRootEditorModel.ts:77-79` `normPath` still lowercases on Linux; use `fpNormalizeForCompare`.
  `CategoryEditorModel.ts:82-88` is still a copy of `fpIsInside`.
- `FileSearchModel.triggerSearch` (`:341`) still does not cancel the waiting debounce, so Enter starts the search
  twice.
- `ExplorerEditorModel.ensureTreeProvider` (`:118`, `:136`) still lists a new root twice.
- `LinkCollection` drops unknown top-level keys of a `.link.json` on the first change (`parse` keeps `links` and
  `state` only).
- Dead code still there: `copyPathToOsClipboard`, `OsTreeDropSource`, `LinkCategoryPanel` and `LinkTagsPanel` aliases,
  `isPipeImageSrc`, `getViewModeSync`, `EmptyProps` (`settings-native.ts:7`).
- English text outside the catalog: `RevisionPickerView.ts:163-164`, `side-select-cell.ts:40-41`,
  `MnemeRootEditorModel.ts:252,262,273,350,373`, `AboutGuidePageView.ts:165`, "Restarting Mneme…"
  (`MnemeConfigEditorModel.ts:166`), the errors in `copy-files.ts:60,66`.
- `LinkEditor.ts:23-27` has constants between imports, `:134-141` a doc comment for a removed field with a repeated
  line, `:346-347` empty headings.
- Known and in the backlog, not reported again: stage or reset of very many files (`ENAMETOOLONG`), push to `origin`,
  renamed Explorer root, damaged archive, delete of a category.
