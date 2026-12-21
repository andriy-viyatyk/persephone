> Part of the [2026-12-21 code review](../code-review-2026-12-21.md). Reviewed at commit `0bdca988`; line numbers drift, so search by symbol when they no longer match.

# 09 Tool editors and provider trees

Paths are relative to `src/renderer/` unless they start with `src/`, `mneme/` or `doc/`. Reviewed at HEAD `0bdca988` plus
the uncommitted US-2437 work.

## Summary

**Verdict: Mixed.** The structure is mostly good; the destructive edges are not.

What is good:

- The 2026-12 tree work landed as designed. `treeActionPolicy` really is the one place for "can this tree do X", drops
  have one resolver and one executor (`drop-dispatch.ts`), and copy/paste/download share `tree-live-source.ts`.
- `ProviderTreeStore` / `ProviderTreeLoading` / `ProviderTreeExpansion` have clear jobs, and their races are guarded.
- `LinkCollection` (immutable data, derived index), the Settings catalog with its field classes, `CommitDiffPanelModel`,
  `PagePipeStatusModel`, `MicrophoneAudioSection`, the clipboard panel and the About guide browser are clean and easy to
  follow.
- Floating promises: nearly all are `ui.notify(...)` toasts, whose promise only reports the user's click. The tree ones
  (`buildTree`, `initializeTree`, `loadChildrenIfNeeded`) catch inside. None of them loses an error.
- Null-check errors: almost all are "view field assigned in `onMount`" (mneme-config, mneme-root, `EditLinkDialogView`)
  and hide nothing. The exception is `link.id` in `LinkBody.ts:383,387,395`, which is EDT-B6.

The three biggest problems:

1. **Three ordinary file actions can destroy data without a real warning.** Ctrl+A then Delete in a folder page offers to
   delete the *parent* folder (B1). New File with a name that exists empties that file (B2). Rename onto an existing
   name replaces that file (B3). All three come from rules that live nowhere: "the `..` row is not an item" and "a new
   name must be free".
2. **The link collection is dressed as a file tree.** It gets Delete and New File on categories, which do nothing or
   create broken links (B7); items are found by href, not id; and category moves have two implementations, of which the
   careful one is dead code (B9).
3. **"Latest result wins" is written by hand at each async load, and is missing in some.** Folder pages, the Git Diff
   sides and the Mneme search have no guard (B10, B14).

## Coverage

- **Read in full:** all of `components/tree-provider/`, `components/pipe-status/PagePipeStatusModel.ts` and `page-pipe.ts`,
  `components/file-search/FileSearchModel.ts` and `FileSearchView.ts`, `components/git-tree/` models,
  `git-refs-tree.ts`, `swimlane-layout.ts` (from the row builder), `roots-tree-build.ts`, `favicon-cache.ts`,
  `board-icon-cache.ts`; `editors/explorer/`, `category/`, `file-diff/`, `env-vars/`, `clipboard/`, `link-editor/`
  models and most views; `git-tree/` models and views; `mneme-config/MnemeConfigEditorModel.ts`, `RootsPanel.ts`,
  `ModelPanel.ts`; `mneme-root/MnemeRootEditorModel.ts` and the main view.
- **Read outside the area to trace bugs:** `content/tree-providers/` (File, Mneme, part of Proxy, `TransferRun`),
  `api/copy-files.ts`, `api/fs.ts` rename, `api/git.ts`, `src/main/git-service.ts` (log, discard, commit),
  `src/main/search-service.ts`, `mneme/src/store/mod.rs`.
- **Skimmed:** the Settings sections and fields (all model logic read, layout code skimmed), `about/`, `storybook/`
  model and main view, `GitTreeView.ts`, `LinkToolbarViews.ts`, `language-icon-resolver.ts`, `file-list/`, `file-grid/`.
- **Not opened:** the storybook property editor, live preview, grid story and registry; `branch-tree-cell.ts`,
  `side-select-cell.ts`, `load-more-footer.ts`; `ProfileNetworkLineView.ts`; `ShortcutField.ts`; CSS files.
- Nothing was run in the app. One claim was checked with a Node one-liner in a temp folder: `renameSync` onto an existing
  file replaces it on Windows.

## Bugs

### EDT-B1: In a folder page, Ctrl+A then Delete deletes the parent folder
- **Severity:** High   - **Status:** CONFIRMED
- **Where:** `components/tree-provider/CategoryViewModel.ts:393-405` (Ctrl+A, Delete), `:296-301` (`selectionItems`),
  `plural-actions.ts:152-157`, `content/tree-providers/FileTreeProvider.ts:176-190`, `:333-340`
- **Trigger -> result:** Open a folder page below the Explorer root (for example `project/src`), press Ctrl+A, then
  Delete. The dialog asks `Are you sure you want to delete ".."?`. Delete removes `project` with everything in it,
  permanently (`rmSync` recursive). The hover Delete button and the right-click Delete on the `..` row do the same.
  Ctrl+A then Ctrl+C or Ctrl+X puts the *parent* folder on the clipboard, and dragging the selection drags the parent.
- **Why it happens:** `FileTreeProvider.list` adds a `..` row as an ordinary directory item whose `href` is the parent
  folder. The tree view drops it (`filterTreeItems`), the folder page does not. Ctrl+A selects it, and
  `pruneNestedItems` then removes every other item *because* they are inside the selected parent. One item is left, so
  the count warning ("delete N items") never appears. `FileTreeProvider.listTransferChildren` (`:221`) already filters
  the row, so the risk was known for transfers only.
- **Fix:** Never treat the parent row as an item: exclude it from `selectionItems`, Ctrl+A, drag, menus and the row
  buttons. As a second guard, `deleteItem` should refuse a path that is not strictly inside `rootPath`. See EDT-2 for the
  shape that removes the whole class.

### EDT-B2: New File with an existing name silently empties that file
- **Severity:** High   - **Status:** CONFIRMED
- **Where:** `components/tree-provider/item-crud-actions.ts:34-59`,
  `content/tree-providers/FileTreeProvider.ts:298-302`, `content/tree-providers/MnemeTreeProvider.ts:131-133`,
  `mneme/src/store/mod.rs:84-91`
- **Trigger -> result:** New File in Explorer, type the name of a file that is already there (`config.json`), Create. The
  file is now 0 bytes. No question, no message. The same happens in a Mneme root: the document is overwritten with "".
- **Why it happens:** `createNewFile` never checks for the name. The local provider calls `writeFileSync(href, "")`,
  which truncates; the Mneme `write` tool replaces the whole file. Only the board provider checks
  (`ProxyTreeProvider.ts:391`).
- **Fix:** Check once in `createNewFile` (see EDT-1) and use `flag: "wx"` in `FileTreeProvider.addItem`, so the file
  system also refuses.

### EDT-B3: Rename onto an existing file replaces it silently
- **Severity:** High   - **Status:** CONFIRMED
- **Where:** `components/tree-provider/item-crud-actions.ts:82-104`,
  `content/tree-providers/FileTreeProvider.ts:329-331`, `api/fs.ts:250-253`
- **Trigger -> result:** F2 on `notes-old.md`, type `notes.md`, where `notes.md` exists. The old `notes.md` is gone,
  replaced by `notes-old.md`, with no question.
- **Why it happens:** `renameItem` goes straight to `provider.rename`, which is `fs.renameSync`; that replaces an existing
  file on Windows and Linux. The page-title rename has the check (`editors/content-host/TextFileIOModel.ts:193-197`),
  moves ask first (`confirmOverwriteClashes`), and Mneme refuses in Rust. Only this path is open.
- **Fix:** Check for an existing target before the rename, allowing a case-only rename of the same item (EDT-1).

### EDT-B4: Removing a link's image never saves
- **Severity:** Medium   - **Status:** CONFIRMED
- **Where:** `editors/link-editor/link-collection.ts:153`, `EditLinkDialog.ts:88`, `EditLinkDialogView.ts:361-369`
- **Trigger -> result:** Edit a link, press the "clear image URL" button, Save. The dialog closes and the image is still
  there.
- **Why it happens:** The dialog sends `imgSrc: undefined` for an empty field. `LinkCollection.update` skips `undefined`.
  `target` one line below uses `"target" in patch`, so only `target` can be cleared.
- **Fix:** Use `"imgSrc" in patch`. `LinkTreeProvider.updateItem` (`:142-148`) always passes the `imgSrc` key, so it must
  build its patch from the keys that are present, or it will start to wipe images.

### EDT-B5: Selecting a category also shows links of categories that only start with the same letters
- **Severity:** Medium   - **Status:** CONFIRMED
- **Where:** `editors/link-editor/link-collection.ts:88-91`
- **Trigger -> result:** With categories `Work` and `Workshop`, select `Work`. The list also shows every `Workshop` link,
  and its length does not match the count shown beside `Work` in the tree.
- **Why it happens:** The filter is `link.category?.startsWith(criteria.category)`. The tree provider
  (`LinkTreeProvider.ts:42`) and `moveCategory` (`:187-192`) use `category + "/"`.
- **Fix:** One `isInCategory(link.category, category)` in `LinkCollection`, used by all three.

### EDT-B6: Deleting one link without an id deletes all links without an id
- **Severity:** Medium   - **Status:** CONFIRMED
- **Where:** `editors/link-editor/link-collection.ts:57-66` (`parse`), `:158-165` (`remove`), `LinkBody.ts:383-388`
- **Trigger -> result:** Open a `.link.json` written by hand or by an agent whose items have no `id`. Delete one link: the
  dialog names the *first* such link, and after Delete every link without an id is gone. Edit and pin act on the first
  one too.
- **Why it happens:** `parse` accepts items as they are. `remove(undefined)` keeps only links whose id is not
  `undefined`. The format guide calls `id` required, but nothing enforces it, and a missing `category` or `tags` is
  tolerated. `buildLinkEditorContent` (`link-open.ts:32-38`) does fill in ids, so only raw JSON reaches this.
- **Fix:** Normalize in `parse`: give an id to items with a missing or duplicate one, default `category` and `tags`.

### EDT-B7: The Collections tree offers file actions that do nothing or create broken links
- **Severity:** Medium   - **Status:** CONFIRMED
- **Where:** `components/tree-provider/item-menus.ts:55-78`, `item-crud-actions.ts:28-59`, `:106-126`;
  `editors/link-editor/LinkTreeProvider.ts:128-137`, `:153-167`
- **Trigger -> result:**
  - Delete on a category (menu or Delete key): "Are you sure you want to delete "Work"?", Delete, and nothing happens.
    No message.
  - New File on a category: asks for a file name, then adds a link whose `href` is `Work/name`, which opens nothing.
  - Two links with the same href: deleting or dragging the second one acts on the first.
- **Why it happens:** `LinkTreeProvider` declares `writable`, `addItem` and `deleteItem`, so `treeActionPolicy` allows
  every file action. Its `deleteItem` and `moveToCategory` look links up by `href`; a category path matches no link, and
  a repeated href always matches the first.
- **Fix:** Refuse Delete for directories the provider cannot delete (or implement "delete category" with the link count
  in the question), do not offer New File on a link tree, and look links up by `id` (EDT-3).

### EDT-B8: Links dropped on "All" land in the selected category, and imports lose data
- **Severity:** Medium   - **Status:** CONFIRMED
- **Where:** `editors/link-editor/LinkEditor.ts:515-529`, `:537-591`; `link-importer.ts:28-49`, `:71-77`
- **Trigger -> result:**
  - Select category `Work`, drag files or links onto the root row "All". New links get category `Work`, while links that
    were already in the collection move to the root.
  - Drag a category from one Link editor to another: the message says all links already exist; nothing is imported.
  - Drag a link with a chosen target editor to another collection: the target setting is lost.
  - Drop a folder with more than 100 files plus existing links, answer Cancel: the existing links have already moved.
- **Why it happens:** `createLinkItem` uses `link?.category || defaults.category`, so an explicit `""` becomes the
  selected category. The importer reads a directory item's `href` as a disk path, but a category's href is `Work`; the
  failed listing is skipped. The importer copies five named fields and not `target`. `onExistingMoved` runs during the
  first scan, before the question.
- **Fix:** Take UI defaults only when the field is `undefined`; expand a dragged category through its source provider or
  refuse it with a clear message; copy `target`; apply moves after the confirmation.

### EDT-B9: Moving a category by drag skips the confirmation and leaves the old category selected
- **Severity:** Medium   - **Status:** CONFIRMED
- **Where:** `editors/link-editor/LinkEditor.ts:624-655` (no callers), `LinkTreeProvider.ts:217-220`,
  `components/tree-provider/tree-drop-actions.ts:344-348`
- **Trigger -> result:** Drag category `Work` onto `Archive`. Every link in it is re-categorized at once with no question,
  merging into `Archive/Work` if that exists. If `Work` was the selected category, the center list goes empty, because
  the selection still says `Work`.
- **Why it happens:** `LinkEditor.moveCategory` has the confirmation with the link count and corrects
  `selectedCategory`, but nothing calls it. The drop path calls `collection.moveCategory` and `publish()` directly.
- **Fix:** Make `LinkTreeProvider.renameCategoryPath` call the editor's method, and delete the second path.

### EDT-B10: In Git Diff, a late revision can overwrite the "Unstaged" side, and typing then saves the old text
- **Severity:** Medium   - **Status:** CONFIRMED
- **Where:** `editors/file-diff/FileDiffBodyModel.ts:59-67`, `:100-109`
- **Trigger -> result:** On the right side pick a commit, then pick Unstaged again before the commit's content has loaded
  (easy in a large repository). The commit's old text arrives last and is shown under the label "Unstaged", in an
  editable editor. The next keystroke writes that old text plus the typed character into the open document. Save then
  loses the current version. On the left side the same race only shows the wrong revision.
- **Why it happens:** `resolveAndSet` awaits `git show` and then sets the text without checking that the selection is
  still the same. The programmatic change itself is not written back (`MonacoDiffEditorHostView.setDiffValues` suppresses
  the event), but the user's next edit is.
- **Fix:** Compare `revKey` after the await, per side, as `CommitDiffPanelModel` already does with a generation.

### EDT-B11: Any file change in the repository throws away loaded Git history
- **Severity:** Medium   - **Status:** CONFIRMED
- **Where:** `components/git-tree/GitTreeModel.ts:107-142`, `editors/git-tree/GitTreeEditorModel.ts:415-422`, `:467-478`
- **Trigger -> result:** In Git Tree press "Load all" (or "Load more"), then scroll to an old commit and select it. Save
  any file in the repository, or let a build write output. The list shrinks to the newest 200 commits, the selected
  commit disappears, and the bottom panel says to select a commit.
- **Why it happens:** The watcher covers the whole working tree and calls `refresh()`, which calls `reload()`, which
  always asks for `maxCount: pageSize` and replaces the list.
- **Fix:** Remember how much is loaded (`max(pageSize, commits.length)`, or "all") and reload that much. Better still,
  reload the log only when refs or HEAD changed; a working-tree edit cannot change history. That also saves a `git log
  --all` per file save.

### EDT-B12: After a failed commit on a new branch, the dialog cannot commit any more
- **Severity:** Medium   - **Status:** CONFIRMED
- **Where:** `editors/git-tree/GitChangesView.ts:285-308`, `components/git-tree/GitChangesModel.ts:145-159`
- **Trigger -> result:** In the commit dialog type a new branch name and commit; a pre-commit hook fails. The dialog stays
  open for a retry. Fix the problem and press Commit again: "a branch with that name already exists", every time. The
  user must cancel and lose the message.
- **Why it happens:** `commit()` creates and checks out the branch first, then commits. The dialog's `branch` constant is
  the branch from when it opened, so the retry asks to create the same branch again.
- **Fix:** Compare the requested name with the *current* branch (`changes.state.branch`, reloaded after the failure), and
  skip the creation when they are equal.

### EDT-B13: "Retry" on a folder that failed to refresh does nothing, and one local case never recovers
- **Severity:** Medium   - **Status:** CONFIRMED
- **Where:** `components/tree-provider/TreeProviderViewModel.ts:403-408`, `:428-430`, `:357-365`;
  `provider-tree-loading.ts:28-32`; `provider-tree-store.ts:222-234`
- **Trigger -> result:**
  - A board tree refresh fails for one expanded folder. The row shows Retry over the old listing. Retry does nothing.
  - Inside an expanded local subfolder, a file is replaced by a folder of the same name (or the reverse) in one watch
    batch, for example by a Git checkout. The folder shows an error titled "Directory type changed" (not translated) and
    keeps the old rows after every later refresh.
- **Why it happens:** A rebuild carries the old children of expanded folders over and reloads them with `force`. If that
  fails, the node still has `items`. `retryLoad` calls `load(href)` without `force`, and `load` returns at once when
  `items` is set. In the second case the "type changed" check throws against the carried items on every attempt.
- **Fix:** Retry with `force: true`. On a type change, take the new item without the old children instead of throwing.

### EDT-B14: A slow folder listing can replace the folder you moved to
- **Severity:** Medium   - **Status:** CONFIRMED
- **Where:** `components/tree-provider/CategoryViewModel.ts:246-274`
- **Trigger -> result:** On a board tree open folder A (slow), then folder B. If A answers last, the page shows A's files
  under B's breadcrumb. New File and Paste go to B; Delete acts on A's files.
- **Why it happens:** `loadItems` awaits `provider.list` and writes the result without checking that provider and
  category are still the same. Watch refreshes and actions call it too, so it often overlaps itself. Local folders are
  not affected: their listing is synchronous.
- **Fix:** Drop a result whose provider, category or request number is no longer current (EDT-6).

### EDT-B15: A failed file search says "No results"
- **Severity:** Medium   - **Status:** CONFIRMED
- **Where:** `components/file-search/FileSearchModel.ts:202-208`, `FileSearchView.ts:222-225`
- **Trigger -> result:** The search worker fails to start or crashes. The panel shows "No results" and "No results found".
- **Why it happens:** The error handler only clears `isSearching` and writes to the console. The status text is built from
  `totalFiles === 0`.
- **Fix:** Keep an `error` in the state, and show it in the status line.

### EDT-B16: Typing fast in a board's text setting can lose characters
- **Severity:** Medium   - **Status:** CONFIRMED
- **Where:** `editors/settings/fields/BoardSettingFields.ts:43-58`, `:194-208`
- **Trigger -> result:** Type quickly in a board setting of type string. The text can jump back to an earlier value for a
  moment; a character typed then is added to the old text, so one is lost.
- **Why it happens:** Each keystroke starts `controller.write(value)`. When a write finishes, `applyValue` sets the draft
  and the input to *that* value, and the store's change event does the same, although newer text was typed meanwhile.
  Writes are queued through a file save, so fast typing overtakes them. `BoardMultilineField` avoids this by writing on
  blur.
- **Fix:** Write on blur or Enter like the number and multiline fields, and ignore incoming values while a newer draft is
  not saved.

### EDT-B17: A tree rebuilt while you type in its search box shows the previous filter
- **Severity:** Low   - **Status:** CONFIRMED
- **Where:** `components/tree-provider/TreeProviderViewModel.ts:350-387`
- **Trigger -> result:** Type in the search box of a Mneme or board tree while a refresh runs. The box has the new text,
  the rows are filtered by the old text until the next key or refresh.
- **Why it happens:** `buildTree` reads `searchText` before `await store.buildTree(...)` and uses it afterwards.
- **Fix:** Read `searchText` again after the await (EDT-5 makes this automatic).

### EDT-B18: A folder that cannot be read looks empty
- **Severity:** Low   - **Status:** CONFIRMED
- **Where:** `content/tree-providers/FileTreeProvider.ts:122-128`, `MnemeTreeProvider.ts:60-69`,
  `components/tree-provider/tree-drop-actions.ts:390`
- **Trigger -> result:** The Explorer root is on a disconnected drive, a folder denies access, or Mneme drops: the tree or
  page is empty, with no reason. The tree view has an error panel and a Retry button, but these two providers never reach
  it. The overwrite question also trusts this list, so a failed listing means "no clash".
- **Why it happens:** `list()` catches every error and returns `[]`.
- **Fix:** Let `list()` throw. The tree and folder views already show errors.

### EDT-B19: Pasting into the same folder asks to overwrite, then does nothing
- **Severity:** Low   - **Status:** CONFIRMED
- **Where:** `components/tree-provider/os-clipboard.ts:56-66`, `tree-drop-actions.ts:520`, `api/copy-files.ts:58-60`
- **Trigger -> result:** Ctrl+C on a file, Ctrl+V in the same folder. "1 item already exists here and will be
  overwritten", Overwrite, and nothing changes.
- **Why it happens:** The clash check compares names only and so finds the source itself; `copyPathsInto` then skips it.
- **Fix:** Leave sources already in the target folder out of the check. For copy, offer a "name - Copy" duplicate, as
  Windows Explorer does, or say that the items are already there.

### EDT-B20: `persephone.var.show()` fails when the variables file is open in another editor
- **Severity:** Low   - **Status:** CONFIRMED
- **Where:** `editors/env-vars/open-env-vars.ts:22-34`; `api/pages/PagesLifecycleModel.ts:314-341`
- **Trigger -> result:** The `.env.json` file is open as text. A board calls `persephone.var.show()`. The page is
  activated, then the call fails with "focusNamespace is not a function".
- **Why it happens:** `openFile` activates an existing page and ignores the requested target. The code then casts
  `mainEditor` to `EnvVarsEditor` and calls a method the text editor does not have.
- **Fix:** Check `editorId === EditorId.envVarsView`, and switch the page's editor first when it differs.

### EDT-B21: Failures in Browser Profiles settings are silent
- **Severity:** Low   - **Status:** CONFIRMED
- **Where:** `editors/settings/sections/BrowserProfilesSection.ts:105`, `:186`, `:199`, `:341`;
  `BrowserProfilesSectionModel.ts:47-54`, `:65-82`; `fields/PathField.ts:185-214`
- **Trigger -> result:** Clear Data or Remove Profile fails in the main process: no message; the user only does not see
  the "cleared" mark. This matters because the user believes private data is gone. Choosing a bookmarks file or the Tor
  program that fails is silent as well.
- **Why it happens:** The buttons call `void model.handleClearData(...)` without a catch, and the path fields pass
  `onError: (_op, error) => { throw error; }`, which rethrows inside an already detached promise. The global rejection
  handler shows a toast only while a script runs (`api/internal/GlobalEventService.ts:257`).
- **Fix:** Wrap the two actions in `guard(...)`, and drop the rethrowing `onError` in favour of `reportErrors: true`.

### EDT-B22: Folder View `refresh()` does not refresh the page
- **Severity:** Low   - **Status:** CONFIRMED
- **Where:** `editors/category/CategoryEditorModel.ts:242-247`; `scripting/api-wrapper/FolderViewEditorFacade.ts:31`
- **Trigger -> result:** A script or agent calls the facade's `refresh()` ("Reload the listing"). The list is fetched and
  thrown away; the visible page stays as it was. Archive folders, which have no watcher, can never be refreshed this way.
- **Fix:** Give the model a refresh signal that `CategoryView` turns into `loadItems()`.

## Refactorings

### EDT-1: One owner for "a new name in this folder"
- **Priority:** P1   - **Effort:** S   - **Where:** `components/tree-provider/item-crud-actions.ts`,
  `FileTreeProvider.ts:209-218`, `:298-306`, `ProxyTreeProvider.ts:385-391`, `TextFileIOModel.ts:193-197`
- **Problem:** New File, New Folder and Rename each build the child path themselves. New File validates the name (through
  `joinChild`), New Folder and Rename do not. Only the board provider and the page rename check whether the name is free.
- **Refactor:** `resolveNewChild(provider, directory, name, { renaming? })` in `tree-provider-path.ts`: validates the name
  through the transfer capability, joins, and lists or stats the target; it throws `editors.fileOrFolderAlreadyExists`
  when the name is taken by another item. All three actions call it.
- **Payoff:** Fixes B2 and B3, and a new provider gets the rule for free.
- **Risk / contracts:** Mneme's `stat` is a stub that always says "exists" (`MnemeTreeProvider.ts:91-95`), so check through
  `list` there. Case-only renames must keep working on Windows.

### EDT-2: Take the `..` row out of the provider's items
- **Priority:** P1   - **Effort:** M   - **Where:** `FileTreeProvider.ts:34-45`, `:176-192`, `:221`, `:257`;
  `tree-provider-node.ts:10-13`; `CategoryViewModel.ts`; `FolderViewEditorFacade.ts:19-21`
- **Problem:** A navigation row is returned as data. Every consumer must remember to remove it, by a private symbol, by a
  path comparison, or by the title `".."`. The folder page forgot (B1).
- **Refactor:** `list()` returns only real children. `CategoryViewModel` adds a view-only parent row when the category is
  below the root: it can be opened and dropped on, and is never selected, deleted, copied or dragged. The facade adds
  the row itself, so its documented output does not change. `filterTreeItems` and `isParentRow` go away.
- **Payoff:** Removes the B1 class, and gives board folder pages the same parent row.
- **Risk / contracts:** `items` starting with `..` is documented for agents and asserted in
  `integration-test/tests/editors/folder/folder-view.test.mjs:215,241`. Scripts that call `list()` on a file provider
  would no longer see the row.

### EDT-3: Give link collections their own item operations
- **Priority:** P1   - **Effort:** M   - **Where:** `LinkTreeProvider.ts`, `LinkEditor.ts:497-740`,
  `link-collection.ts`, `link-importer.ts`, `tree-provider-capabilities.ts:115-143`
- **Problem:** `LinkTreeProvider` pretends to be a writable file tree, so file actions appear on it (B7). Lookups go by
  href although every item carries its id. Rules are split between the provider, the editor and the collection, and have
  drifted (B5, B8, B9).
- **Refactor:** `LinkCollection` owns the rules: `parse` normalizes ids, categories and tags; `isInCategory`;
  `moveCategory` returns the new path; an optional `deleteCategory`. `LinkEditor` owns the questions and the selection
  after a change. The provider only forwards, by item id. The policy gets one explicit input for "items are links, not
  files", so New File is not offered. Delete the dead copy of `moveCategory`.
- **Payoff:** Fixes B4 to B9 at their owner. A new link action has one place to go.
- **Risk / contracts:** `ITreeProvider` is script-facing: keep `moveToCategory(hrefs, ...)` and prefer ids when the
  caller has them. Menu contents are visible to agents.

### EDT-4: One base for the three Git models
- **Priority:** P2   - **Effort:** M   - **Where:** `components/git-tree/GitTreeModel.ts:92-142`,
  `GitBranchesModel.ts:60-118`, `GitChangesModel.ts:48-94`; `GitTreeEditorModel.ts:397-478`
- **Problem:** The same code three times: `repoRoot`, `configure`, the stale flag, "git disabled", probe, "not
  installed", load, guarded `write`. None of them drops an older answer when two reloads overlap, and overlaps are
  normal: each action reloads and the watcher reloads 500 ms later. Mutating actions repeat "run, toast, reload"
  nine times.
- **Refactor:** An abstract `GitRepoModel<S>` with `configure(root)`, `stale`, and `reload()` that owns the settings gate,
  the probe and a request number, and calls `load(root)` in the subclass. Add `mutate(run, failureKey)` for the
  run-toast-reload sequence. Split `refresh()` into "working tree changed" and "refs changed" using the path that
  `DirectoryWatcher` already passes.
- **Payoff:** Fixes B11 and the overlap in one place, removes about 120 lines, and stops a `git log --all` per file save.
- **Risk / contracts:** The Git Tree facade and the status strings stay. Check worktrees, where `.git` is a file and refs
  live outside the watched folder.

### EDT-5: One projection function in `TreeProviderViewModel`
- **Priority:** P2   - **Effort:** S   - **Where:** `TreeProviderViewModel.ts:366-386`, `:410-426`, `:487-545`;
  `provider-tree-watch-controller.ts:49-61`; `provider-tree-store.ts:116-163`, `:236-241`
- **Problem:** "Filter the tree, compute expansion, store the snapshot, publish, reconcile watches" is written six times
  in two files with small differences. One of them uses a stale search text (B17), and one watch copy prunes the
  selection with a different rule from the others.
- **Refactor:** `project(tree)` reads the current search text, `showLinks` and expansion and returns the display tree and
  expanded values; `publish(tree, { pruneSelection })` writes the state and reconciles. The watch controller gets
  `publish` instead of five getters. Drop the unused `_expandedHrefs` parameter, the long comment that describes a
  removed inline refresh, and the `if (relist) throw error; throw error;` pair.
- **Payoff:** Search, watch and load cannot drift. The view model loses about 60 lines.
- **Risk / contracts:** Selection pruning differs on purpose between "row deleted" and "row hidden by collapse"; keep both
  as named options.

### EDT-6: A small shared "latest request wins" helper
- **Priority:** P2   - **Effort:** S   - **Where:** hand-written counters in `CommitDiffPanelModel.ts:27-30`,
  `CommitInfoPanel.ts:110-116`, `FileDiffEditor.ts:61-62`, `AboutGuidePageView.ts:145`, `AboutGuideBrowserView.ts:121`,
  `CategoryEditorModel.ts:123`, `PathField.ts:71`, `NumberField.ts:30`, `BoardSettingFields.ts:32`, `SettingsView.ts:120`;
  missing in `CategoryViewModel.ts:246`, `FileDiffBodyModel.ts:59`, `MnemeRootEditorModel.ts:337-379`, the Git models
- **Problem:** Ten spellings of one rule. Three of the bugs above are places where it was forgotten.
- **Refactor:** `LatestRequest` in `core/utils/`: `run(load, apply, { onError? })` calls `apply` only if no newer `run`
  or `cancel()` happened. Add it to the missing places first; replace the others only when a file is touched anyway.
- **Payoff:** Fixes B10 and B14 and gives reviewers one thing to look for in every async load.
- **Risk / contracts:** None outside the renderer. Keep it to about 20 lines; do not grow it into a cache or a queue.

### EDT-7: Split `tree-drop-actions.ts` by user model and drop its unused results
- **Priority:** P2   - **Effort:** M   - **Where:** `tree-drop-actions.ts` (563 lines), `os-clipboard.ts:43-94`,
  `drop-dispatch.ts:67-103`
- **Problem:** The file mixes two user models: local batch copy or move (one question, one progress, a short error toast)
  and cross-tree transfer (per-item conflicts, a results dialog). Every function returns "the caller should re-list" and
  documents it, but the only caller ignores it and always re-lists; only the paste path reads its own results. The local
  sequence "confirm, check clashes, progress, `copyPathsInto`, first five errors" exists four times (`:104-124`,
  `:409-465`, `:494-551`, and `os-clipboard.ts:43-94`), and the "first five errors" text also in `plural-actions.ts:187`.
- **Refactor:** `local-file-actions.ts` with one `copyOrMoveLocal(paths, target, { move, ... })` used by move, copy, OS
  drop and paste, plus `notifyItemErrors(errors, keys)`. `tree-transfer-actions.ts` keeps the transfer half. Drop actions
  return `void`; only the paste functions keep a result.
- **Payoff:** A fresh agent reads the half that matters. B19 is fixed once instead of three times.
- **Risk / contracts:** Dialog texts and buttons are UI-test and agent-visible; keep the message keys. The backlog entry
  "`moveItemsInto` skips the refresh after a directory-only category move" (`doc/tasks/backlog.md:810`) is already fixed
  by the always-re-list rule and can be removed.

### EDT-8: Make the Mneme config views readable
- **Priority:** P2   - **Effort:** S   - **Where:** `editors/mneme-config/RootsPanel.ts:263-350`, `ModelPanel.ts:25-116`
- **Problem:** Whole methods sit on single lines of up to 530 characters, with three or four fields declared per
  line. This is the hardest code to read or to diff in the area. The folder reports 49 strict-null errors. English
  text also slips past the catalog here (small items).
- **Refactor:** Reformat. Create child views in the constructor instead of `onMount`, so the fields are not optional; this
  is how `BoardSettingFields` does it. Move `FiltersEditorView` to its own file. Then add `mneme-config` to the strict
  folder list. Do the same for `mneme-root`.
- **Payoff:** Readable diffs, and the folder can join the null-check gate.
- **Risk / contracts:** None; no behavior change.

### EDT-9: Move the shared link rows out of `editors/link-editor`
- **Priority:** P3   - **Effort:** M   - **Where:** `link-editor/LinksListView.ts`, `LinksTilesView.ts`,
  `LinksItemsView.ts`, `LinkTooltipView.ts`, `FaviconRowTracker.ts`, `pipe-image-src.ts`, `routed-src.ts`; used by
  `category/CategoryEditor.ts:22-26` and `browser/BrowserProfileNetworkModel.ts:10-11`
- **Problem:** Every folder page is drawn by link-editor classes, and the browser takes its Tor image routing from there.
  A new agent looking for the folder list will not look in the link editor. `CategoryEditor` spends 75 lines (`:263-335`)
  adapting props between two almost equal contracts.
- **Refactor:** `components/item-list/` for the list, tiles, tooltip and favicon tracking, with one props type that both
  editors use; `content/image-src/` for the two source resolvers. Fold the 8- and 6-line files `LinksList.ts` and
  `LinksTiles.ts` into the props file. The two views also share their drag and listener code (clone at
  `LinksListView.ts:368-404` and `LinksTilesView.ts:541-580`).
- **Payoff:** The folder page has one home, and the browser no longer depends on another editor.
- **Risk / contracts:** `data-name` values (`link-row`, `link-tile`) are used by UI tests; keep them.

### EDT-10: Fold small near-copies
- **Priority:** P3   - **Effort:** S   - **Where / Refactor:**
  - `link-editor/panels/LinkTagsSecondaryView.ts` and `LinkHostnamesSecondaryView.ts` differ in name, title and strategy:
    one class, two instances.
  - `link-item-actions.ts:16-141`: the pinned and unpinned menus are one list written twice; only ids and "pin" differ.
  - `BoardSettingFields.ts:30-86` and `NumberField.ts:94-120` hold the same load/write/reset/generation code;
    `NumberField` can use the controller.
  - `CategoryEditorModel.ts:78-84` `pathContainsFolder` is `fpIsInside`.
- **Payoff:** One place per change. No bug depends on it.
- **Risk / contracts:** Menu item ids are agent-visible; keep both id sets.

## Small items

- Dead code: `LinkCategoryPanel` and `LinkTagsPanel` alias exports (`LinkCategoryPanel.ts:145`, `LinkTagsPanel.ts:76`),
  `isPipeImageSrc` (`pipe-image-src.ts:50`), `copyPathToOsClipboard` (`os-clipboard.ts:33-37`, its comment names call
  sites that no longer exist), `OsTreeDropSource` (`tree-drop-os-source.ts:7`), `FolderViewModeService.getViewModeSync`,
  `SettingsLayoutModel.firstSectionOf` and `lastSection`.
- `plural-actions.ts:152` prunes with `pruneNestedItems`, which is wrong for opaque board hrefs; the menu path uses
  `pruneProviderItems`. With a folder and a file in it selected, the Delete key can report a false "could not be
  deleted". Use `pruneProviderItems` in both.
- `MnemeRootEditorModel.ts:77-79` `normPath` lowercases paths on Linux too, so two roots that differ only in case are
  mixed up. Use `fpNormalizeForCompare`. `FolderViewModeService.normalizePath` is a third copy of that rule.
- `MnemeRootEditorModel.runSearch` has no guard for overlapping searches. The inputs are disabled while searching, so
  only scripts can reach it.
- `MnemeConfigEditorModel.removeRoot` (`:315-331`) and `deleteIndex` do not call `mnemeStatusModel.refresh()`; the other
  actions do.
- Text not in the catalog: "Restarting Mneme…" (`MnemeConfigEditorModel.ts:166`), "unknown error" in the Git and Mneme
  toasts, "Mneme is not connected." and similar (`MnemeRootEditorModel.ts:252,262,273,350,373`), "This guide is not
  available." (`AboutGuidePageView.ts:165`), "Unstaged changes" and "Staged changes" (`RevisionPickerView.ts:160-161`,
  while the Revisions panel translates the same rows), "Directory type changed" (`provider-tree-store.ts:228`).
- `ExplorerEditorModel.ensureTreeProvider` (`:118`, `:136`): `setProvider` makes the view build the new tree, then
  `buildTree()` runs again. Two listings per root change, which costs on board trees.
- `FileSearchModel.triggerSearch` (`:326-330`) does not cancel the pending debounced search, so typing and pressing Enter
  starts the search, then restarts it half a second later. `debounce` has `cancel()`.
- `ExplorerEditorModel` saves all search result rows in the page state (`:361`), so a large search is written to the
  session file.
- `LinkBody.handleCenterDrop` (`:361-372`) does not check the drag source: dropping a tile back on its own list shows
  "All links already exist".
- `ExplorerSecondaryView.trailingButtons` and `TreeProviderView.folderRetryButtons` keep a button per path until the
  panel closes.
- `runTreeTransfer` (`tree-drop-actions.ts:294-298`) reports only the first item when a whole transfer throws, so a
  multi-item OS drop shows too few rows in its results dialog.
- `LinkEditor.ts:132-140` has a comment block for a removed field, partly duplicated. `TreeProviderViewModel.ts:440` has
  an empty "Lazy loading" heading. `api/copy-files.ts:36` still names `os-clipboard.ts` as the owner of the collision
  question.
- `key-files.md:602` names `usePipeImageSrc`, which no longer exists.
- Good as it is, no action: `drop-dispatch.ts`, `tree-clipboard.ts` (careful lease and generation handling),
  `provider-tree-expansion.ts`, `swimlane-layout.ts`, `git-refs-tree.ts`, `ScrollSpy.ts`, `ClipboardSecondaryView.ts`.
