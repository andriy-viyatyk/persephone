# US-2695: Trees, settings and texts of Persephone

Epic: [EPIC-294](../../epics/EPIC-294.md)

## Goal

The smaller faults of the trees, the settings and the panels are gone. The findings are in the [review of 2026-12-31](../../reviews/ui-kit-review-2026-12-31.md). Part 1 needs no change of the kit; part 2 is done together with
the kit.

## Part 1 (implemented)

### Trees

- [x] **TREE-B8, the active file in a folder that is still loading.** `ProviderTreeLoading` keeps the promise of each folder, so whoever wants a folder that is being loaded waits for it. `revealItem` waits for the
  first build, and begins again when a new build has dropped what was loading. When two items are asked for, the later one wins. Also, nothing went to the open file at the start of a tree, slow or not: now it is brought
  into view once the open folders are there, but no closed folder is opened for it.
  Tried with folders that take 0.7 to 2.5 s to list (before and after): "Up" and at once a file; a file in a folder that is just opened; a reload of the window with a file deep in open folders.
- [x] In a tree that isn't local (an archive), an item that isn't loaded is no error for `revealItem` any more: only a script that opens or closes a folder is told.
- [x] **TREE-B9, "Collapse all" in a search.** While searching the tree has open folders of its own. "Collapse all" closes those, and after the search the folders are as they were before it. `expand` and `collapse` of
  a script do both. Tried.
- [x] **TREE-R4.** `refreshKey` is gone. While something is dragged inside one tree the mouse shows "move", which is what the drop does. Tried with made events in a collection of links, also with Ctrl and Shift.

### Choices that were refused (KCOR-B8, APPS-B7)

- [x] Language: the select goes back when the language can't be applied, or while another change is running. Tried with a setting that throws.
- [x] Script panel: the select goes back when the script can't be read. Tried with a library of two scripts, one of them unreadable.
- [x] Toolbar of a board: select and breadcrumb go back as the segmented control did. Tried with a small board and a catalog that refuses.

### Settings

- [x] **APPS-B6, notch of a microphone.** Each change built the controls anew, so the focus was lost, also after a changed number and Tab. Now the controls are only updated. They are built again only for another
  device. Tried: Space, Tab, a number, a wrong number.

### Found in earlier tasks

- [x] **Clipboard panel (US-2691).** The cause was larger: since US-2684 the sidebar didn't have its name `secondary-views-container`, by which `isFocusInSidebar` knows it. So the editor took the focus after *every*
  file that was opened from a side panel, also from the Explorer, and `panels.highlight("secondary-views-container")` found nothing. The container is there again, around the stack of panels.
  Tried: clipboard panel with invented items (click, arrows), Explorer (a file, a folder, then arrows), the splitter with its keys.
- [x] **Folder page (US-2691).** Each folder has an editor of its own, and nobody gave it the focus. `CategoryEditorView` follows the rule of the other editors now (`isPageAutoFocusBlocked`): it takes the focus unless
  a side panel, a dialog or a popover has it. Until the items are there, the page keeps the focus for them. Tried: Enter on a folder and on "..", a double click, the breadcrumb, an empty folder, tiles, a folder clicked
  in the Explorer.
- [x] **Links below Tags and Hostnames (US-2690).** The list goes to the selected link once for each link and each filter, not at every change of the file. A link that isn't in the list yet is gone to when it comes.
  Tried before and after.
- [x] **Settings of a grid when the window ends (US-2689).** The cause was larger here too: `PagesModel` listened to the editors of a page by their id, and an editor that is switched to takes over the id of the one
  before it. So after a switch (text to grid, for example) no change of the new editor saved the state of the window. When the window then ended without closing (a crash, a power cut), the edits were lost too: the
  draft was on the disk, but the state said "not modified". Now it listens to the editor itself.
  Tried: a CSV file opened as text, switched to the grid, a column moved and a cell edited, then a reload of the window without its normal end. Before: everything lost, even after 9 s. After: all there from 0.5 s on.
  Within the first half second a crash still loses the last change; a normal close saves everything, as before.

### Small traps and dead code

- [x] **BASE-R7.** The ring of a tab whose page works is on the button of the language now, because the host of its icon has no box (looked at with the attribute set by hand). `GAP` in `SplitLayout.ts` says that it is
  the kit's `--pk-gap-panels`.
- [x] **APPS-R4.** `TraitTypeId.BrowserTab`, `background: "light"`, `anchorEl: null` and `open` of the suggestions are gone. "Search history" and "Navigation history" are messages (`browser.searchHistory`,
  `browser.navigationHistory`, not translated yet).
- [x] **CROS-R9.** `.footer-portal-target` is gone. `view/cell-style.ts` calls the `applyCellStyle` of the engine; it still writes `display`, which the engine leaves to its user.
  `.no-user-select` stays: Monaco itself sets that class.
- [x] The layer `components` of `PagePipeStatusView.css` and `PipeStageListView.css` is `app`, as for the other components.

### Not tried

- A real drag with the mouse, an archive or a board tree that is slow, a microphone that is connected while the settings are open, a real failure of a language pack, Linux.

## Part 2 (with the kit)

- **TREE-R1, TREE-R2, TREE-B7:** a folder that is loaded is drawn once; `TreeItem` gets `loading` and `error` for a page that loads itself.
- **CROS-R6, BASE-R2, BASE-B8, CROS-B3:** the kit's texts as one typed object per package, with the three that are missing.

## Found, not changed

- A click in the Explorer on a file that a script has only revealed doesn't open it: `ExplorerEditorModel.openItem` takes it for open already.
- When the Explorer is opened for the first time beside a file that is open already, the file isn't selected in it.
- The script panel says nothing when a script of the library can't be read.

## Tests

No UI tests: they come at the end of EPIC-293. Worth one there: an edit after a switch of the editor is there after a restart without a normal close; the focus stays in the Explorer after a click on a file.

## Files

- `src/renderer/components/tree-provider/` (`provider-tree-loading.ts`, `TreeProviderViewModel.ts`, `TreeProviderView.ts`, `ProviderTree.ts`, `CategoryView.ts`, `CategoryViewModel.ts`), `components/pipe-status/` (two stylesheets),
  `components/page-manager/SplitLayout.ts`.
- `src/renderer/api/pages/PagesModel.ts`, `core/traits/TraitRegistry.ts`, `theme/global-styles.ts`, `view/cell-style.ts`, `ui/tabs/` (`PageTab.css`, `PageTabView.ts`), `src/shared/i18n/en/browser.ts`.
- `src/renderer/editors/`: `base/secondary-views/SecondaryViewsView.ts`, `base/script-panel/ScriptPanelView.ts`, `board/BoardToolbarControls.ts`, `browser/` (`BrowserEditorView.ts`, `views/UrlSuggestionsDropdown.ts`),
  `category/CategoryEditor.ts`, `link-editor/` (`LinkFilterNavigationPanelView.ts`, `LinksListView.ts`), `settings/sections/` (`DefaultBrowserSection.ts`, `LanguageSection.ts`, `MicrophoneAudioSection.ts`).
- Documents that named `BrowserTab`: `doc/architecture/trait-system.md`, `doc/architecture/browser/tabs-and-address-bar.md`.
