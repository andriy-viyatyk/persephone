# US-2581: File search: collapse results, exact exclusions

Epic: [EPIC-277](../../epics/EPIC-277.md). Findings: EDT2-B3 in
[09-editors-tools.md](../../reviews/code-review-2026-12-24/09-editors-tools.md), MAIN2-B3 in
[01-main-services.md](../../reviews/code-review-2026-12-24/01-main-services.md), and the small items about
`FileSearchModel.triggerSearch` and `ExplorerEditorModel.ensureTreeProvider`.

## Goal

A file row of a search result can always be collapsed. An exclude name skips exactly the folders with that name.
Enter runs one search. A new Explorer root is listed once.

## Background

All four bugs were confirmed in the code.

- **Collapse.** `components/file-search/FileSearchModel.ts` keeps the rows in the plain field `allResults`. At the end of a
  search `emitStateChange` gives the same array to `ExplorerEditor.setSearchState`, which writes it into immer state.
  Immer freezes it deeply (checked with the installed immer). `toggleFileExpanded` then assigns `row.expanded` and throws.
  The rows enter reactive state at more places: `openSearch` writes `searchState` to state, `explorer/index.ts` spreads the
  saved descriptor (rows included) into the initial state, and the `FileSearchModel` constructor spreads
  `savedState.results` into its own state.
- **Exclusions.** `main/processes/search-worker.ts`, `buildExcludeMatcher`: `matchFile` tests
  `relPath.includes(name + "/")`, so `out` also skips `layout/` and `dist` skips `mydist/`. The walk already prunes exact
  folder names through `matchDir`, so this test has no other use.
  - `dist/` contains `/`, so it is treated as a glob on file paths. It matches no file, so it excludes nothing.
  - A simple name that is a file name (`package.json`) excludes no file, only a folder of that name.
  - Folder globs (`**/out/**`, `out/**`) match the files below them. They do not prune the walk. They work as documented.
- **Callers.** Only `FileSearchModel` sends `SearchChannel.start`. Scripts and agents have no other entry: the AI-vision
  Search panel only reads `searchState` and calls `openSearch` / `closeSearch` / `openSearchResult`.
- **Enter.** `triggerSearch` calls `sendSearch` and leaves the 500 ms `sendSearchDebounced` waiting.
- **Two listings.** `ensureTreeProvider` calls `treeProviderHost.setProvider(provider)`. That notifies
  `ExplorerSecondaryView.replaceProvider` in the same turn, which mounts a new `TreeProviderView`; its model lists the root
  and is assigned to `model.treeProviderViewModel`. `ensureTreeProvider` then calls `buildTree()` on that new model.
  `ExplorerSecondaryView` is the only code that assigns `treeProviderViewModel`, and it always follows `providerState`.
- **Links.** The walk uses `Dirent` types. A junction or symlink is neither `isDirectory()` nor `isFile()` (checked with
  a junction on Windows), so links are not followed and the walk cannot loop. A search **root** that is a link is read with
  `readdirSync`, which follows it. No code change.

## Design

1. **Owner of the saved search state: `ExplorerEditor`.** `searchState` lives only in the plain field
   `this.searchState`, never in immer state. `ExplorerEditorState.searchState` stays as the shape of the input and of the
   saved descriptor. `getRestoreData` already writes the plain field, so the saved form is the same.
2. **A plain field does not trigger a save.** One private method `commitSearch` assigns the field and sends
   `descriptorChanged`. All writes use it.
3. **Collapsed files** are a `Set<string>` of file paths, owned by `ExplorerEditor` (`collapsedSearchFiles`) and passed to
   `FileSearchModel`, which is the only code that changes it. The set outlives the view (closing and opening the sidebar
   makes a new view over the same rows). It is not saved. `SearchResultFileRow.expanded` is removed.
4. **A new search run opens every file**, as today: `sendSearch`, an emptied query and `clearSearch` clear the set.
5. **Old saved rows** carry `expanded`. The field is ignored, so such a row opens. A saved `false` was only possible when
   the user collapsed a file while a search was still running.
6. **Exclude names** (owner: `buildExcludeMatcher`):
   - Trailing `/` or `\` is removed. If what remains has no `/`, `*` or `?`, it is a folder name. So `dist/` means the
     folder `dist`. Otherwise the pattern is used unchanged.
   - A folder name is compared with the whole name of a folder, only through `matchDir`. A file is never excluded by it.
   - Case follows the platform: `pathsAreCaseInsensitive` from `shared/platform.ts`. On Windows `Dist` and `dist` name the
     same folder, as in every other path comparison of the app. Elsewhere the comparison stays exact.
   - Globs are unchanged (matched on the relative file path, case-sensitive, like the Include box).
7. **Enter** cancels the waiting search, then sends.
8. **Root listing:** remove the second `buildTree()` call. The recovery callback keeps its `buildTree()` (same provider).

## Implementation plan

- [x] Write the tests below and run them on the unfixed code.
- [x] `src/main/processes/search-worker.ts`: import `pathsAreCaseInsensitive`; change `buildExcludeMatcher` and its comment.

```ts
const fold = (name: string) => (pathsAreCaseInsensitive ? name.toLowerCase() : name);
const dirNames = new Set<string>();
const fileMatchers: Array<(relPath: string) => boolean> = [];
for (const pattern of patterns) {
    const name = pattern.replace(/[\\/]+$/, "");
    if (!name) continue;
    if (!/[/*?]/.test(name)) dirNames.add(fold(name));
    else fileMatchers.push(picomatch(pattern, { dot: true }));
}
return {
    matchDir: (dirName: string) => dirNames.has(fold(dirName)),
    matchFile: (relPath: string) => fileMatchers.some((matches) => matches(relPath)),
};
```

  `picomatch` returns a function with an optional second argument; keep the wrapping arrow if the types require it.
- [x] `src/renderer/components/file-search/FileSearchModel.ts`
  - Remove `expanded` from `SearchResultFileRow` and from the pushed row.
  - Constructor gets `collapsedFiles: Set<string>` (second argument, after `rootPath`).
  - Take `results` out of the saved state before it becomes reactive state:
    `const { results = [], ...saved } = savedState ?? {}` (keep the defaults branch), then `this.allResults = results`.
  - `toggleFileExpanded`: find the index in `getFilteredResults()`; return if not found;
    `if (!set.delete(filePath)) set.add(filePath)`; set `firstChangedRow` and bump `resultsVersion` as today.
  - `getFilteredResults`: `currentFileExpanded = !this.collapsedFiles.has(row.filePath)`.
  - Add `isExpanded(filePath)` for the view. Clear the set next to every `this.allResults = []` (three places).
  - `triggerSearch`: call `this.sendSearchDebounced.cancel()` before `this.sendSearch()`.
- [x] `components/file-search/FileSearch.ts`: `FileSearchProps.collapsedFiles: Set<string>`.
- [x] `components/file-search/FileSearchView.ts`: pass it to the model. Give the row view `expanded` in both `create` and
  `update` (`result.type === "file" && this.model.isExpanded(result.filePath)`).
- [x] `components/file-search/FileSearchRowView.ts`: add `expanded: boolean` to the props; the chevron reads
  `this.props.expanded` instead of `row.expanded`.
- [x] `editors/explorer/ExplorerEditorModel.ts`
  - Add `readonly collapsedSearchFiles = new Set<string>();`.
  - Constructor: after `this.searchState = state.get().searchState`, delete `searchState` and the legacy `_searchState`
    from the state with one `state.update`, before anything else updates it. `applyRestoreData` still reads the descriptor
    object, so restore is unchanged.
  - Add:

```ts
/** The rows stay out of reactive state (immer would freeze them), so the save is requested here. */
private commitSearch(next: FileSearchState | undefined): void {
    this.searchState = next;
    this.descriptorChanged.send(undefined);
}
```

  - Replace each pair "assign `this.searchState` + `state.update(... searchState ...)`" with `commitSearch`
    (`ensureTreeProvider`, `openSearch` twice, `closeSearch`, `setSearchState` twice).
  - `ensureTreeProvider`: delete the last line, `this.treeProviderViewModel?.buildTree();`.
- [x] `editors/explorer/SearchSecondaryView.ts`: pass `collapsedFiles: model.collapsedSearchFiles`.
- [x] Text: `renderer/api/settings/settings-schema.ts` (comment of `search-exclude`), the comment above
  `defaultExcludePatterns` in `ipc/search-ipc.ts`, and the "Always-skipped folders" item in
  `assets/guides/tabs-and-navigation/file-explorer-and-panels.md`. Say: a plain name (a trailing slash is allowed) skips
  folders with exactly that name, without regard to case on Windows; it does not skip files.

## Tests

Tests 1-6 go into `integration-test/tests/sidebar/search/search.test.mjs`, test 7 into
`sidebar/explorer/explorer.test.mjs`. Use `openExplorerFixture` and read `panels.search.results`. Synthetic data only.
"Files" below means the sorted `filePath` of the `file` rows.

1. **"a finished result can be collapsed, also after the sidebar is closed and opened".** Two files with a token. Search,
   wait for the status "2 matches in 2 files". Click `.fs-file-row .fs-file-icon` of the first file: one `.fs-line-row`
   is left. Click again: two. Collapse it, then `panels.toggleSidebar()` twice: the results are back and still one line row.
   Expand: two. *Unfixed: the click throws on the frozen row and both line rows stay.*
2. **"saved results come back after a restart and can be collapsed"** (`requires: ["launch"]`, `ctx.restartApp()`). Search,
   restart, open the Search panel of the restored page: same files; collapse works. *Guard: it protects the save and load
   of the plain field. It may pass on the unfixed code.*
3. **"an exclude name skips only folders with exactly that name".** `out/a.txt`, `src/layout/b.txt`, `dist/c.txt`,
   `mydist/d.txt`, `package.json`, all with the token. Open filters, search, type `out, dist, package.json` in Exclude.
   Files are `src/layout/b.txt`, `mydist/d.txt`, `package.json`. *Unfixed: `b.txt` and `d.txt` are missing.*
4. **"a trailing slash and the platform's case rule".** `dist/a.txt`, `keep.txt`. Exclude `dist/`: only `keep.txt`. Exclude
   `DIST`: only `keep.txt` when `pathsAreCaseInsensitive` (import from `src/shared/platform.ts`), else both.
   *Unfixed: `dist/` excludes nothing; on Windows `DIST` excludes nothing.*
5. **"a link to a parent folder ends the search, and a folder that is a link can be searched".** `real/a.txt`, then
   `symlinkSync(real, real/sub/loop, "junction")` and `symlinkSync(real, linked, "junction")`. Search from the fixture
   root: it ends and `a.txt` is found once, by its real path. Open an Explorer on `linked` and search: `a.txt` is found.
   Unlink both junctions in `finally` before the folder is removed (see `unlinkJunction` in the explorer module).
   *Guard: passes on the unfixed code.* "Search in Folder" on a link row cannot be tested here: links are file rows until
   US-2578. An Explorer rooted at the link uses the same root handling.
6. **"Enter runs the search once".** With `ctx.script`, wrap `require("electron").ipcRenderer.send` to count
   `search:start`. In the same script set the query input value, dispatch `input`, then dispatch `keydown` Enter, so no time
   passes between them. Wait for the result, then let more than the 500 ms delay pass (`ctx.waitFor` on elapsed time; an
   absence needs time). The count is 1. Restore `send` in `finally`. *Unfixed: 2.*
7. **"Make Root lists the new root once".** `sub/inner.txt`. With `ctx.script`, wrap `require("fs").readdirSync` to count
   calls for the path of `sub` (compare with normalized separators). Context menu `make-root` on `sub`; wait until the tree
   shows `inner.txt`. The count is 1. Restore in `finally`. *Unfixed: 2.* If another reader of the folder shows up in the
   count, count only calls with `withFileTypes` and record what was found.

Run each with `npm run test:ui -- --area sidebar/search --test "<name part>"` (test 7: `sidebar/explorer`). Also run the
existing test "content search Include and Exclude globs narrow matching files". No test loads a saved row with
`expanded: false`: the field is no longer read.

## Concerns

All resolved.

- **The rows are still saved with the page**, as the epic requires. A large search still makes a large session file.
- **A newer save opened by an older build** would show the rows collapsed (no `expanded` field). Accepted.
- **Behavior change:** `dist/` now excludes the folder, and on Windows names match without regard to case.
- **Not changed:** a glob without a slash (`*.min.js`, shown in the Exclude placeholder) matches only files directly in the
  search root, because globs are matched on the relative path. The setting and the guide describe path matching. This is
  not one of the findings; decide it separately.
- **Fixed here as well (added by the epic owner):** "Search in Folder" for a second folder while Search is open. The
  header followed the new folder, but `SearchSecondaryView.onUpdate` replaces the view only when the root changes, so the
  old model kept the old folder and no search ran. Confirmed by the test below. `ExplorerEditor.openSearch` now sends
  `searchFolderChanged`; the view gives the folder to its model, which searches at once.
- No new cross-process message, no `window.persephone` change, no new UI message, no script type change.

## Acceptance criteria

- [x] A file row collapses and expands during a search, after it, after the sidebar is reopened and after a restart.
- [x] No result row is stored in immer state; the saved page still holds the query, filters, folder, rows and counts.
- [x] `out` does not skip `layout`; `dist` does not skip `mydist`; `dist/` skips `dist`.
- [x] Enter starts one search. Make Root lists the new root once.
- [x] A link to a parent folder does not loop the search; an Explorer rooted at a link can be searched.
- [x] `npm run typecheck` and `npm run lint` pass; the new tests pass with 0 skipped.

## Files changed

| File | Change |
|------|--------|
| `src/main/processes/search-worker.ts` | exact folder names, trailing slash, platform case |
| `src/ipc/search-ipc.ts` | comment |
| `src/renderer/components/file-search/FileSearchModel.ts` | collapsed set, no rows in state, cancel the debounce |
| `src/renderer/components/file-search/FileSearch.ts` | `collapsedFiles` prop |
| `src/renderer/components/file-search/FileSearchView.ts` | pass the set and `expanded` |
| `src/renderer/components/file-search/FileSearchRowView.ts` | `expanded` prop |
| `src/renderer/editors/explorer/ExplorerEditorModel.ts` | plain field only, `commitSearch`, one listing |
| `src/renderer/editors/explorer/SearchSecondaryView.ts` | pass the set |
| `src/renderer/api/settings/settings-schema.ts` | comment |
| `assets/guides/tabs-and-navigation/file-explorer-and-panels.md` | exclude names |
| `integration-test/tests/sidebar/search/search.test.mjs` | tests 1-6 |
| `integration-test/tests/sidebar/explorer/explorer.test.mjs` | test 7 |

## Files that need no change

- `editors/explorer/page-explorer.ts`, `explorer/index.ts`: they pass `searchState` in; the constructor takes it out.
- `scripting/ai-vision/page-panels.ts`, `api/types/page-panels.d.ts`: read the plain field; rows are untyped records.
- `api/pages/descriptor-migrations.ts`: reads the saved descriptor only.
- `main/processes/search-service.ts`, `ipc/main/search-handlers.ts`: no change in the protocol.

## Deviations

- The follow-up above is implemented: `ExplorerEditor.searchFolderChanged` (a `Subscription`),
  `FileSearchView.setSearchFolder`, and `FileSearchModel.setSearchFolder` (it had no caller) now runs the search at once
  instead of after the debounce. Test: "Search in Folder for another folder while Search is open searches that folder"
  in `search.test.mjs`.
- Test 2 (restart) was expected to be a guard, but it fails on the unfixed code: the restored rows are frozen too, so
  the collapse after the restart throws.
- Left as it was: when a saved Search panel was never shown since a restart and its view module is not yet loaded,
  "Search in Folder" for another folder opens it with the query and no results until Enter. Seen in the code, not run.

## Test results

Run singly with `--with virtual-desktop,git --desktop 2`; 0 skipped.

| Test | Unfixed code | Fixed code |
|------|--------------|------------|
| a finished result can be collapsed, also after the sidebar is closed and opened | failed (2 line rows stay) | passed |
| saved results come back after a restart and can be collapsed | failed (same) | passed |
| an exclude name skips only folders with exactly that name | failed (only `package.json` listed) | passed |
| an exclude name takes a trailing slash and follows the platform's case rule | failed (`dist/a.txt` listed) | passed |
| a link to a parent folder ends the search, and a folder that is a link can be searched | passed (guard) | passed |
| Enter runs the search once | failed (2 starts) | passed |
| Search in Folder for another folder while Search is open searches that folder | failed (no results) | passed |
| Make Root lists the new root once (`sidebar/explorer`) | failed (2 listings) | passed |
| content search Include and Exclude globs narrow matching files (existing) | passed | passed |

`npm run typecheck`, `npm run lint` and `npm run guides:check` pass.
