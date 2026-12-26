# US-2626: The lists of the Menu Bar stay current

Epic: [EPIC-283](../../epics/EPIC-283.md). Findings: UI2-B16, UI2-B17 and the dead code of the "Small items" list of
[10-uikit-shell.md](../../reviews/code-review-2026-12-24/10-uikit-shell.md).

## Goal

Open Tabs marks the active page at once and hovering no longer rebuilds its rows. Ctrl+F works in the Script Library
right after a folder is linked or changed. The dead code that the review names (outside `Select`, `MultiSelect`,
`PathInput` and `Menu`) is deleted.

## Background (verified in the current code)

### Open Tabs (`src/renderer/ui/sidebar/OpenTabsListView.ts`)

State and where it lives:

| Fact | Where | What the list does today |
|------|-------|--------------------------|
| Tabs of this window, in strip order (pinned first, groups adjacent) | `pages.state.pages` (`PagesModel`) | bound; rebuilds rows |
| Active page | last entry of `pages.state.ordered` (`PagesQueryModel.activePage`) | **not bound**; read by `isListItemSelected` |
| Pinned side | `PageModel.pinSide` | not rendered; a change reorders `state.pages` |
| Groups | `state.leftRight` / `state.rightLeft` | not rendered |
| Tabs of other windows | `allWindowsPages`, from `api.getWindowPages()` (main: `open-windows.ts` `getWindowPages`) | loaded on mount and when `props.open` changes; never selected here |
| Title, icon of a row | `page.title`, editor and content-host state (`selectRowFields`) | `syncPageSubscriptions` subscribes; rebuilds rows |

`PagesNavigationModel.showPage` changes only `ordered`, so no binding of the view fires: the old row stays marked
(UI2-B16). This also happens after a click on a row of the list itself.

Hover today: `ListBoxModel.onItemMouseEnter` calls `onActiveChange`; `onListActiveChange` stores `activeIndex` and
calls `updateList()`. That builds all items again, with a new icon element per page (`createFileTypeIconElement`), so
`ListBoxModel` sees new `items` and repaints every row. (The early return
`this.listProps.items === items && ...` can never be true, because `items` is always a new array.) The repaint is also
what makes the selection catch up "when the mouse moves to another row".

The rows have **no close button and no preview**: `item()` sets only `label`, `iconElement`, `page`. What hover shows is
the row highlight (`[data-active]` / `:hover` in `ListItem.css`, variant `browse`) and the tooltip (`getTooltip`, the
file path, attached by `ListItemView`). Both keep working when only `activeIndex` changes.

`ListBoxModel` repaint keys (`ListBoxModel.ts`): a new `selectionSignal` repaints all rows; a new `activeIndex` with the
same `items` array repaints only the previous and the next row.

### The handle of the right view

`MenuBarView.rightViewHandle` (`MenuBarRightViewHandle` in `menu-bar-folder-ui.ts`) is set once in `updateRightView`
(`entry.capture(view)`), only when a view is created for another folder id, and reset to `{}` before the old view is
disposed.

Readers: `updateOpenState` (`buildTree?.()` when the bar opens), `clearRecentFiles` (`reloadRecent?.()`),
`onContentKeyDown` (Ctrl+F, `showSearch?.()`, not for Open Tabs). There are no others.

| Entry | `capture` today | Model of the view | Change needed |
|-------|-----------------|-------------------|---------------|
| Open Tabs | `{}` | none | none |
| Recent Files | arrows that call `recentView.showSearch()` / `.reload()` | none (the view itself) | none |
| Tools & Editors | `{}` | none | none |
| user folder (`genericEntry`) | holds `TreeProviderView.model` | one model for the life of the view (`driver.model`); a changed path updates its provider | none |
| Script Library | holds `ScriptLibraryPanelView.model` at creation, or `{}` when it is `null` | `treeView?.model`: `null` without a folder, a **new** model after `ScriptLibraryPanelView.refresh` replaces the tree | read it on each call |

So after linking a folder the handle is `{}`, and after changing the folder it calls a disposed model
(`buildTree` returns at once, `showSearch` writes state that nobody shows) (UI2-B17).

### A second cause of "Ctrl+F does nothing" after linking

`ScriptLibraryPanelView.selectFolder` opens `LibrarySetupDialog`. The focused element then is the "Select folder"
button. `LibrarySetupDialogModel.link` sets `script-library.path`; the `settings.watch` callback runs synchronously and
`refresh()` removes the setup pane, button included. When the dialog closes, `focus-restore.ts` `releaseSurface` finds
its saved element disconnected and no dialog below, so the focus stays on `<body>`. The Ctrl+F listener is on
`this.content` of `MenuBarView`, so the key never arrives, whatever the handle holds. The live handle alone does not fix
the finding's own scenario. (Traced in code, not run.) US-2621 does not change this: dialogs keep their present
restore rule.

"Change Library Folder" (context menu of the folder row, `libraryService.choose()`, native dialog) and Unlink leave the
focus on the folder list, so there the live handle is enough.

### Dead code (searched in `src`, `scripts`, `integration-test`, `assets`, `boards-assets`, `doc`)

| Name | Result |
|------|--------|
| `FolderItemView` class (`ui/sidebar/FolderItemView.ts`) | **Dead.** Nothing constructs or imports it. Named in a comment of `MenuBarView.openFolderOnDoubleClick`, `doc/architecture/trait-system.md` (two places), and the history files `doc/epics/EPIC-066.md`, `doc/tasks/completed.md`. `FolderItemProps.onDoubleClick` is read only by the class. |
| `createFolderItemRecord`, `FolderItemRecord`, `FolderItemProps` | **Used** by `MenuBarView`. Keep. |
| `FolderItem.css` | **Used**: rows carry `rowClass: "folder-item"`, styles include `.selected-icon-button`; named in `uikit/CLAUDE.md` and `key-files`. Keep. |
| `compositeColorString` (`theme/color-math.ts`) | **Dead**: only its definition. `compositeColor`, `parseColor`, `formatColor` stay. No document names it. |
| `BrowserIcon` (`theme/language-icons.ts`) | **Dead**: all importers of the module use named imports, none this one. No document names it. |
| `theme/universal-colors.ts` | **Dead**: no import. Named only in a comment of `assets/boards/rest-client/styles/board.css`, which holds its own copy of the values. |
| `pooled-row-host.ts` comments | Two doc blocks stacked above `CellRecord`; the `renderCell` doc says the same twice; a garbled sentence about `icon` and "framework element". |
| "`index.ts:44-46`" | The file is `src/renderer/index.ts` (not under `uikit/`): the comment before `new AlertsBarView` argues against a "framework root". |
| `rootRef` / `setRootRef` | Only in `Select`, `MultiSelect` (their tasks) and `Autocomplete` (deleted by US-2622). **Nothing for this task.** |
| `SelectItemsResult`, `PathInputModel.init()`, `SelectView` / `MultiSelectView` ref comments, `MenuView.removeRow` | `Select`, `MultiSelect`, `PathInput`, `Menu`: other tasks. |

## Implementation plan

Run after US-2621 (it also edits `MenuBarView.ts`: onMount, open state, content keydown). The changes below do not
depend on its design.

### 1. Open Tabs (`src/renderer/ui/sidebar/OpenTabsListView.ts`)

- [x] Add `private activePageId: string | undefined;`.
- [x] `isListItemSelected`: `item.page?.id !== undefined && item.page.id === this.activePageId`.
- [x] Add one method that pushes the two view facts, and use it for hover:

```ts
// Before
private readonly onListActiveChange = (index: number): void => {
    this.activeIndex = index;
    this.updateList();
};

// After
private readonly onListActiveChange = (index: number): void => {
    this.activeIndex = index;
    this.applyListProps();   // same items array: ListBox repaints only the two rows
};

/** A new props object each time: ListBox compares it with the previous one. */
private applyListProps(): void {
    this.listProps = { ...this.listProps, activeIndex: this.activeIndex, selectionSignal: this.activePageId };
    this.list.update(this.listProps);
}
```

- [x] In `onMount`, before the `state.pages` binding (so the first item build sees the id):

```ts
this.bind(pages.state, (state) => state.ordered[state.ordered.length - 1]?.id, (id) => {
    this.activePageId = id;
    this.applyListProps();
});
```

- [x] At the end of `updateList`, delete the never-true early return and replace the last three lines with
      `this.listProps = { ...this.listProps, items };` `this.applyListProps();` (keep the comment on `applyListProps`).

### 2. Live handle (`src/renderer/ui/sidebar/menu-bar-folder-ui.ts`)

- [x] Script Library `capture`:

```ts
// Before
capture: (view) => {
    const model = (view as ScriptLibraryPanelView).model;
    return model ? {
        buildTree: () => { void model.buildTree(); },
        showSearch: () => model.showSearch(),
    } : {};
},

// After: the panel builds, replaces and removes its tree while it lives
capture: (view) => {
    const library = view as ScriptLibraryPanelView;
    return {
        buildTree: () => { void library.model?.buildTree(); },
        showSearch: () => library.model?.showSearch(),
    };
},
```

Results: no folder (`model === null`): both do nothing. New tree: both reach the new model. Disposed panel:
`removeTree` cleared `treeView`, so `null`; `MenuBarView` has also reset the handle to `{}`. `buildTree` of the new
model now runs when the bar is opened again, as for user folders.

### 3. Keep the keyboard after linking

The Menu Bar owns where its keyboard goes; the panel only reports that the link is done.

- [x] `ScriptLibraryPanelProps`: add `onFolderLinked?: () => void`.
- [x] `ScriptLibraryPanelView.selectFolder`:

```ts
const linked = await showLibrarySetupDialog();
if (linked && !this.isDisposed) this.props.onFolderLinked?.();
```

- [x] `MenuBarFolderUiContext`: add `takeKeyboard: () => void`; `libraryProps` passes
      `onFolderLinked: context.takeKeyboard`.
- [x] `MenuBarView.folderUiContext`: `takeKeyboard: () => this.takeKeyboard()`, with

```ts
/** The focused control of a right view can vanish (the setup pane after linking): the open bar keeps the keyboard. */
private takeKeyboard(): void {
    if (this.props.open && document.activeElement === document.body) this.content.focus();
}
```

  `showDialog` removes the dialog before it resolves (`settleOnClose`), so `<body>` is the focus at this point. Cancel
  returns `undefined` and the dialog restores the focus to the button itself. If US-2621 has added a method on
  `MenuBarView` that focuses the bar, call that one.

### 4. Folder item record

- [x] Rename `ui/sidebar/FolderItemView.ts` to `ui/sidebar/folder-item-record.ts` (`git mv`; no view remains in it).
- [x] Delete the class `FolderItemView`, the `onDoubleClick` prop, and the imports `ListItemView`, `VanillaView`.
- [x] `MenuBarView.ts`: update the import; replace the comment of `openFolderOnDoubleClick` with
      `/** Double-click on a saved-folder row. Only folders that can open in a tab react. */`.

### 5. Other dead code

- [x] `theme/color-math.ts`: delete `compositeColorString` and its comment.
- [x] `theme/language-icons.ts`: delete `BrowserIcon` (and the extra blank line).
- [x] Delete `theme/universal-colors.ts`. In `assets/boards/rest-client/styles/board.css` replace the comment with
      "Theme-independent HTTP colors: a method's or status's identity stays the same in every theme, so these are not
      part of the --p-* theme contract." (comment only).
- [x] `uikit/shared/pooled-row-host.ts` (comments only): merge the two blocks above `CellRecord` into the second one;
      keep one "`renderCell` is a bound field" paragraph, ending "...which is what the repaint gate exists to stop.";
      shorten the icon sentence to "**`icon` is also native**: a registry name or a DOM node." Remove the words
      "and `Autocomplete` inherits the ListBox setting" if US-2622 has not done it.
- [x] `src/renderer/index.ts`: delete the three comment lines before `const alerts = new AlertsBarView({})`.

### 6. Documents

- [x] `doc/architecture/trait-system.md`: replace `FolderItemView` in the drag-counter list and in the `MenuFolder` row
      with "`folder-item-record.ts` (Menu Bar folder rows)".

### 7. Tests

New file `integration-test/tests/shell/menu-bar/menu-bar-lists.test.mjs`. Real clicks and keys
(`window.screen.click` / `hover` / `pressKey` / `type`), throwaway pages and `ctx.fixture()` folders, the previous
`script-library.path` restored and the bar closed in `finally`. No native dialog, no clipboard: the folder is linked
through `LibrarySetupDialog` as in `tests/shell/dialogs/forms.test.mjs` (uncheck "copy examples"), and a change of
folder sets the setting, which is what `libraryService.choose()` does after its native dialog. Never click
"Change Library Folder".

| Test name | Steps | On today's code |
|-----------|-------|-----------------|
| "Open Tabs marks the tab that the user switches to while the list is open" | Two Monaco pages; open `open-tabs`; second row has `data-selected`; click the first page's tab (`[data-name="page-tab"][data-page-id=…]`); the first row has `data-selected`, the second not; the bar is still open. Then click the second row of the list and assert the mark moved with no further mouse move. | **Fails**: the second row stays marked |
| "Hovering a row of Open Tabs does not rebuild the other rows" | Three pages; set a probe property on the icon element of row 2; `screen.hover` row 1, then row 3; row 3 has `data-active` (proves the hover); row 2 still has the probed icon element. | **Fails**: the icon element is new |
| "Open Tabs shows a language change of a page while the list is open" | Read the row's icon markup; `ctx.set` the page's `language`; wait until the icon markup differs. | Passes (guard for the bindings) |
| "Ctrl+F searches the Script Library right after its folder is linked" | Path `""`; open `open-tabs`, then `script-library`; click `script-library-setup`; type the fixture folder; Link; wait for the dialog to go and the fixture file to show; press Ctrl+F; `[data-name="menu-bar-content"] [data-name="tree-provider-search-input"]` exists. No click between Link and Ctrl+F. | **Fails**: no search box |
| "Ctrl+F searches the Script Library after its folder is changed" | Open `open-tabs`; set the path to folder A; open `script-library` (a new view with a tree); set the path to folder B; wait for B's file; click the "Script Library" row in `menubar-folders` (keyboard on the list); Ctrl+F; the search box exists; type B's file name and see it. | **Fails**: the handle holds the disposed model |

Run only these: `npm run test:ui -- --area shell/menu-bar --test "<name part>"`.

Existing tests: no expectation changes. `tests/sidebar/panels/other-panels.test.mjs` ("Open Tabs lists open pages…")
covers the unchanged click path.

- [x] `npm run typecheck`, `npm run lint`, live smoke test of Open Tabs and Ctrl+F.

## Test results (2026-12-25, model claude-sonnet-5-6)

`integration-test/tests/shell/menu-bar/menu-bar-lists.test.mjs`, dev target.

| Test | Before | After |
|------|--------|-------|
| Open Tabs marks the tab that the user switches to while the list is open | failed (mark stayed on the second row) | passed |
| Hovering a row of Open Tabs does not rebuild the other rows | failed (new icon element) | passed |
| Open Tabs shows a language change of a page while the list is open (guard) | passed | passed |
| Ctrl+F searches the Script Library right after its folder is linked | failed (no search box) | passed |
| Ctrl+F searches the Script Library after its folder is changed | failed (no search box) | passed |

Changes to the tests after the first run: the second Ctrl+F test types into the `input` inside the search box; the first
one also checks that Cancel of the setup dialog returns the focus to "Select folder" (added after the fix).

Existing tests passed: "Open Tabs lists open pages…" (`sidebar/panels`), "Menu Bar opens with each…" (`shell/menu-bar`).
`npm run typecheck` and `npm run lint` exit 0. Live check in the dev app: with Open Tabs shown, Ctrl+Tab moved the mark
to the new active page without a mouse move; the folder rows are shown.

Not verified: dragging the folder rows (their code is unchanged; only the unused class was deleted), and the tooltip of
an Open Tabs row (no change to its code).

`MenuBarView.takeKeyboard` needs nothing from the surface stack of US-2621: the dialog has left the stack when it
resolves, and the bar is focused only when the focus is on `<body>`.

## Concerns / risks

- **Addition to the binding design (step 3).** "The handle reads the live model" does not by itself make Ctrl+F work
  after linking through the setup dialog, because the focus is on `<body>` then. Step 3 is needed for UI2-B17 as
  written.
- **A title that only hover refreshed.** A tab without a main editor takes its title from its Explorer
  (`editorlessPageTitle`), which `syncPageSubscriptions` does not watch. Today a mouse move over the list would pick up
  a late title; afterwards the next page or activation change does. The bar covers the pages, and opening a folder from
  the bar closes it, so a user cannot reach this; no code is added for it.
- **Out of scope, unchanged:** Ctrl+F pressed with the keyboard on the folder list shows the search box without
  focusing it (the same for user folders and Recent Files); the focus stays where it was.
- **Merges:** US-2621 also edits `MenuBarView.ts`; US-2622 edits or deletes text that names `Autocomplete`
  (`pooled-row-host.ts`).

## Acceptance criteria

- [x] With Open Tabs shown, switching the page by a tab, a row or a shortcut moves the mark without a mouse move.
- [ ] Hovering a row repaints only the previous and the new row; tooltip and row click work as before.
- [x] Ctrl+F shows the Script Library search after linking a folder through the dialog and after a folder change.
- [x] After linking, the focus is in the Menu Bar; Cancel of the dialog leaves it on the "Select folder" button.
- [ ] `FolderItemView`, `compositeColorString`, `BrowserIcon`, `universal-colors.ts` are gone; the folder rows look and
      drag as before.
- [x] The new tests pass with 0 skipped; `npm run typecheck` and `npm run lint` pass.

## Files changed

| File | Change |
|------|--------|
| `src/renderer/ui/sidebar/OpenTabsListView.ts` | bind the active page, `selectionSignal`, hover without rebuild |
| `src/renderer/ui/sidebar/menu-bar-folder-ui.ts` | live Script Library handle; `takeKeyboard` / `onFolderLinked` |
| `src/renderer/ui/sidebar/ScriptLibraryPanelView.ts` | report a linked folder |
| `src/renderer/ui/sidebar/MenuBarView.ts` | `takeKeyboard`; import and comment |
| `src/renderer/ui/sidebar/FolderItemView.ts` → `folder-item-record.ts` | renamed, class deleted |
| `src/renderer/theme/color-math.ts` | delete `compositeColorString` |
| `src/renderer/theme/language-icons.ts` | delete `BrowserIcon` |
| `src/renderer/theme/universal-colors.ts` | deleted |
| `assets/boards/rest-client/styles/board.css` | comment |
| `src/renderer/uikit/shared/pooled-row-host.ts` | comments |
| `src/renderer/index.ts` | comment |
| `doc/architecture/trait-system.md` | file name |
| `integration-test/tests/shell/menu-bar/menu-bar-lists.test.mjs` | new tests |

## Files that need no change

`RecentFileListView.ts`, `ToolsEditorsPanelView.ts`, `FolderItem.css`, `MenuBar.css`,
`components/tree-provider/TreeProviderView.ts` and `TreeProviderViewModel.ts`, `uikit/ListBox/*`,
`api/pages/*`, `api/window/menu-bar.ts`, `api/library-service.ts`, `api/dialogs/LibrarySetupDialog.ts`,
`uikit/shared/focus-restore.ts`, `doc/architecture/key-files/*`, `menu-bar.test.mjs`.
