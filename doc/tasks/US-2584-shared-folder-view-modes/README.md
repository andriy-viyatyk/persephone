# US-2584: Folder view modes are shared between windows

Epic: [EPIC-277](../../epics/EPIC-277.md). Finding: EDT2-B11 and two small items in
[09-editors-tools.md](../../reviews/code-review-2026-12-24/09-editors-tools.md).

## Goal

View modes chosen in two windows are both kept. A failed save is reported. Small cleanups in the same area are done.

## Background

All claims of the finding hold.

- `editors/category/FolderViewModeService.ts` reads `folderViewMode.json` once per window (`load`) and later writes its
  whole copy (`save`). The second window that writes removes the first window's choice.
- `CategoryEditorModel.setViewMode` calls `void folderViewModeService.setViewMode(...)`. A locked file gives a silent
  unhandled rejection (`GlobalEventService` reports one only during a script run).
- `resolveViewMode` returns any stored string, so an unknown mode reaches the view.
- Found while reading: for a path that is its own parent (`getParentPath` returns it: a drive root, a Linux top-level
  folder, a category name without `/`), `setViewMode` compares with the folder's **own** entry. Choosing the current
  mode again deletes it.
- `getViewModeSync` has no caller.
- `CategoryEditorModel.ts` `pathContainsFolder` copies `fpIsInside` (`core/utils/file-path.ts`). `fpIsInside` also
  handles a root folder, because `resolvedPathCompareKey` strips the trailing slash.
- `editors/mneme-root/MnemeRootEditorModel.ts` `normPath` always lowercases. On Linux, two roots that differ only in
  letter case are treated as one.

`api/watched-data-file.ts` (`WatchedDataFile`) is used by `settings.ts`, `menu-folders.ts` and `BoardSettingsStore.ts`.
`commit(change)` reads the file, applies the change and writes atomically inside `onDataPath`. It rejects and forgets
the change when the file is locked or the write fails. `ensureRead` returns `false` while the content is unknown.
A watcher reloads the value. An unreadable file is renamed to `.bad` and reported.

**Two windows at the same moment:** `commit` alone does not protect them. `onDataPath` is a queue of one window, and
`save` does read, then write. Both windows can read before either writes. The window lock `underWindowLock`
(`core/utils/window-lock.ts`, used by `archive-service.ts` and `CatalogInstallRegistry`) must be held around
`commit`. With `createMissing: false` and no `change()` call, `commit` is the only write path of this file, so the lock
covers every write. `watched-data-file.ts` is not changed.

## Design

- `FolderViewModeService` stays the owner of the file and of the inheritance rule. It holds one `WatchedDataFile` and
  adds no file writer.
- The format stays: a JSON object `{ "<normalized folder path>": "<mode>" }`, 2-space indent.
- An entry whose value is not one of the five modes is skipped when the mode is resolved (the parent's mode applies).
  It stays in the file until the user chooses a mode for that folder. A top level that is not an object makes the file
  unreadable, as today.
- The "equal to the inherited mode removes the entry" rule runs inside the change, on the current content. A path that
  is its own parent inherits `"list"`.
- **Open pages keep their mode.** Today a second page of the same folder in one window does not change either:
  `viewModeState` is read only when that page's `categoryPath` changes. A page opened or navigated later reads the new
  value. Another window learns it through the file watcher (well under a second). No subscription is added.
- A read in the same window waits for that window's running write, so a quick "choose, then go to a subfolder" still
  inherits the new mode (today the cache changes before the save).
- A failed write shows the existing `api.dataFileSaveFailed` message (`reportSaveFailed`). The page keeps the chosen
  mode. No new messages.

## Implementation plan

- [x] `src/renderer/editors/category/FolderViewModeService.ts`
  - Remove `modes: … | null`, `load`, `save`, `getViewModeSync` and the imports of `fs` and `readJsonData`.
  - Import `WatchedDataFile`, `DataParse` (`../../api/watched-data-file`), `reportSaveFailed`
    (`../../api/data-file-report`), `underWindowLock` (`../../core/utils/window-lock`).
  - `type ViewModes = Record<string, CategoryViewMode>`. Add `parseViewModes(text): DataParse<ViewModes>`: `JSON.parse`
    in a try; not a plain object gives `{ ok: false, problem: { error: "Not a list of folders." } }`.
  - Add `isViewMode(value: unknown): value is CategoryViewMode` with the five literals, typed so that a new mode of
    `CategoryViewMode` is a type error (`satisfies Record<CategoryViewMode, true>`). Use `Object.hasOwn`.
  - `resolveViewMode` returns only `isViewMode(modes[current])`; else it goes to the parent.
  - The class:

```ts
private modes: ViewModes = {};
private writing: Promise<void> = Promise.resolve();
private readonly file = new WatchedDataFile<ViewModes>({
    fileName: FILE_NAME, watchName: "folder view modes", debounceMs: 200, createMissing: false,
    defaultValue: () => ({}),
    parse: parseViewModes,
    serialize: (value) => JSON.stringify(value, null, 2),
    onValue: (value) => { this.modes = value; },
});

async getViewMode(folderPath: string): Promise<CategoryViewMode> {
    if (!folderPath) return "list";
    await this.writing;
    if (!(await this.file.ensureRead())) return "list";
    return this.resolveViewMode(this.modes, folderPath);
}

/** Never rejects: a failed save is reported. */
setViewMode(folderPath: string, mode: CategoryViewMode): Promise<void> {
    if (!folderPath) return Promise.resolve();
    const key = normalizePath(folderPath);
    this.writing = this.writing.then(async () => {
        try {
            await underWindowLock(`persephone:${FILE_NAME}`, () => this.file.commit((modes) => {
                const parent = getParentPath(key);
                const inherited = parent === key ? "list" : this.resolveViewMode(modes, parent);
                const next = { ...modes };
                if (mode === inherited) delete next[key];
                else next[key] = mode;
                return next;
            }));
        } catch (error: unknown) {
            reportSaveFailed(FILE_NAME, error);
        }
    });
    return this.writing;
}
```

  - The `errMessage` import and the `console.warn` go: `WatchedDataFile` reports a locked file itself.
- [x] `src/renderer/editors/category/CategoryEditorModel.ts`
  - `setViewMode`: add `this.viewModeGeneration++` before `viewModeState.set(mode)`, so a load that is still running
    cannot replace the user's choice.
  - Delete `pathContainsFolder`; `buildFolderCategoryLink` uses `fpIsInside(provider.rootPath, anchorFolder)`. Import
    `fpBasename, fpIsInside`; drop `fpNormalizeForCompare`.
- [x] `src/renderer/editors/mneme-root/MnemeRootEditorModel.ts`: delete `normPath`; `matchesNavigationTarget` and the
  root lookup (`const target = …`, `roots.find`) use `fpNormalizeForCompare` from `../../core/utils/file-path`.
- [x] `doc/architecture/data-files.md`: add "folder view modes" to the users of `watched-data-file.ts`. Add: a user of
  `commit` that needs two windows not to lose a change holds `underWindowLock` around it.
- [x] `doc/architecture/key-files/trees-links.md`: add a row for `FolderViewModeService.ts` (folder view modes,
  inheritance, shared between windows).

## Tests

New module `integration-test/tests/editors/folder/folder-view-modes.test.mjs`. Write it and run it on the unfixed code
first. Reuse `dataFolder`, `readJson`, `readText`, `settle`, `alertMessages`, `closeAlerts`, `keptContents`,
`removeKeptCopies` from `tests/core/data-files/helpers.mjs` and `lockFile` from `tests/helpers/lock-file.mjs`.

Helpers in the module, each with a window prefix (`""` or `windows[n].`, used through `ctx.call`):

- `openFolderPage(prefix, workspace, folder)`: `pages.openFile(workspace)`, wait for the Explorer panel, then
  `pages.navigatePageTo(id, "tree-category://v1." + base64({ type: "file", url: workspace, category: folder }))` (as in
  "Folder View refuses to delete outside the tree root"). Wait for `editor.id === "category-view"` and
  `providerType === "file"`.
- `chooseViewMode(prefix, pageId, mode)`: click `window.screen` `[data-name="folder-view-mode"]`, then
  `menus[0].click(mode)`, then wait for `editor.viewMode`. Only one folder page is active in a window.
- Keys in the file: forward slashes, lowercased when `pathsAreCaseInsensitive` (`src/shared/platform.ts`).

Every test keeps the original `folderViewMode.json` text, restores it (or writes `{}`), removes its pages and `.bad`
copies, and disposes its window (`windows.createTestWindow` / `windows.disposeTestWindow`). Folders are synthetic,
under `ctx.fixture("us-2584/…")`.

1. **"view modes set in two windows are both kept"**
   - Folders `ws/docs`, `ws/photos`, `ws/work/sub`, each with one text file.
   - Window A opens `docs`; a second page in A opens `work/sub`. Window B opens `photos`. All show `list`.
   - B chooses `tiles-landscape` for `photos`; wait until the file has the key.
   - B navigates to `work` and chooses `tiles-portrait`; wait for the key.
   - A chooses `tiles-portrait-big` for `docs`; wait for the key.
   - A chooses `tiles-portrait` on its still open `work/sub` page (it shows `list`: open pages keep their mode).
   - Assert with `settle`: the file has `docs`, `photos` and `work` with their modes and no `work/sub` key.
   - Open new pages: `photos` in A shows `tiles-landscape`; `docs` in B shows `tiles-portrait-big` (use `waitFor`).
   - Unfixed: fails because A writes its old copy, so `photos` and `work` are missing, and `work/sub` is stored.
2. **"a view mode that cannot be saved is reported and the page keeps it"** (`requires: ["windows"]`)
   - Open a folder page. `lockFile(file, "Read")` (create the file with `{}` first). Choose `tiles-landscape`.
   - Assert: an alert names `folderViewMode.json`; `editor.viewMode` is `tiles-landscape`; the file text is unchanged.
   - Release the lock in `finally`.
   - Unfixed: fails because no alert appears (the rejection is silent).
3. **"an unknown view mode in the file is ignored"**
   - Write `{ "<ws/parent>": "tiles-portrait", "<ws/parent/child>": "mosaic" }`, then create window B (on the unfixed
     code a new window has an empty cache). Open `child` in B.
   - Assert: `editor.viewMode` becomes `tiles-portrait`.
   - Unfixed: fails because the mode is `mosaic`.
4. **"a damaged view mode file is kept before the next choice"** (guard of existing behaviour; passes before and after)
   - Write `{"cut`, create window B, open a folder, choose `tiles-landscape`.
   - Assert: a `.bad` copy holds the cut text; the file holds the new key.

Also run the existing test
`--area editors/folder --test "Folder View switches list and tile layouts and remembers each folder mode"`.

Not reached by tests:

- Two commits at exactly the same moment. The timing cannot be forced; the window lock is checked by reading.
- The root-path case of `setViewMode`. It needs a folder page of a drive root or of a Linux top-level folder, which
  would list real folders.
- The Mneme letter case. It needs Linux, a running Mneme and two roots that differ only in case.
- `fpIsInside` and the removed `getViewModeSync` change no behaviour.

## Deviations

- `FolderViewModeService.ts` keeps the `errMessage` import: `parseViewModes` needs it for the parse problem. Only the
  `console.warn` is gone.
- Test 1 chooses the mode in the second window inside one `window.screen.evaluate` (the button, then the menu row). The
  runner stops when a popup menu stays open in another window between two calls.

- A read does not wait for the running save (Design and code block say it does). Waiting showed `list` for a moment
  after `history.back()` and failed the existing mode test. The service keeps the changes that are not written yet and
  applies them to the last file content when it resolves a mode; there is no `writing` promise.

## Test results

| Test | Before | After |
|------|--------|-------|
| view modes set in two windows are both kept | failed: `photos` and `work` lost, `work/sub` stored | passed |
| a view mode that cannot be saved is reported and the page keeps it | failed: no alert | passed |
| an unknown view mode in the file is ignored | failed: `mosaic` | passed |
| a damaged view mode file is kept before the next choice | passed (guard) | passed |
| Folder View switches list and tile layouts and remembers each folder mode | not run | passed |

## Concerns

- **Window lock and file queue:** the lock is taken outside `commit`, and no code inside the file queue asks for it, so
  there is no deadlock. A reload takes no lock; it only reads.
- **Window closed during a save:** the choice may be lost, as today. The write is atomic, so the file stays whole.
- **File deleted by another program while the app runs:** the value in memory stays and the next commit writes it
  again. This is the behaviour of all `WatchedDataFile` users.
- **New messages while running:** an outside edit that breaks the file is now reported (`api.dataFileInvalidRunning`).
  The last good values stay in use.
- **Second window in tests:** `windows[n].window.screen` and `windows[n].menus` are forwarded to that window. If a
  click does not reach a window in the background, call `windows[n].focus` first.

## Acceptance criteria

- [x] Modes chosen in two windows are all in the file, and pages opened afterwards use them.
- [x] An open folder page does not change its mode by itself.
- [x] A failed save shows a message; the page keeps the chosen mode.
- [x] An unknown mode string is ignored; an unreadable file is kept; a locked file is not overwritten.
- [x] `npm run typecheck` and `npm run lint` pass; tests 1 to 4 and the existing mode test pass.

## Files changed

| File | Change |
|------|--------|
| `src/renderer/editors/category/FolderViewModeService.ts` | `WatchedDataFile`, window lock, report, unknown modes, own-parent path |
| `src/renderer/editors/category/CategoryEditorModel.ts` | generation bump, `fpIsInside` |
| `src/renderer/editors/mneme-root/MnemeRootEditorModel.ts` | `fpNormalizeForCompare` |
| `doc/architecture/data-files.md`, `doc/architecture/key-files/trees-links.md` | documentation |
| `integration-test/tests/editors/folder/folder-view-modes.test.mjs` | new tests |

## Files that need no change

- `api/watched-data-file.ts`, `api/data-file-report.ts`, `api/data-files.ts`, `core/utils/window-lock.ts`.
- `CategoryEditor.ts`, `CategoryView.ts`, `CategoryViewModel.ts`: they only read and set the mode.
- `scripting/api-wrapper/FolderViewEditorFacade.ts`, `api/types/folder-view-editor.d.ts`: no script-facing change.
- `src/shared/i18n/en/`: no new message. `window.persephone`: no change, no `BOARD_BRIDGE_VERSION` bump.
