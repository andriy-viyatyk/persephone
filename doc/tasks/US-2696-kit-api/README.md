# US-2696: The kit's API, before boards get it

Part of [EPIC-294](../../epics/EPIC-294.md). In persephone-ui-kit (commit `f363e48`, and a small repair after it) and in Persephone. All old and new names are in the table at the top of the kit's `CHANGELOG.md`.

## Goal

The names and conventions of the kit are equal everywhere before boards get stable copies, and Persephone no longer goes into the elements of the kit where the kit has a way for it.

## What was done

| Finding | Cause | Repair |
|---|---|---|
| **CROS-R3** | About 40 CSS variables of the kit had names such as `--width`, which any page may have too. | Kit: `--pk-…` for pages, `--_pk-…` for the kit alone, and a test. Here `--tone` and `--at` are `--pk-tone` and `--pk-at`: dots, colours of browser profiles, the scale of the page zoom. |
| **CROS-R4** | Only menu items and dialog buttons had a `name`. | Kit: `name` for the items of all components. `nameSegments` is gone; the side panels, the Explorer and other trees, link lists, repositories, settings, namespaces and boards give the name with the row. The names are the same as before. |
| **CROS-R5** | "Nothing selected", `onOpen` and the second argument of `onChange` were different from component to component. | Kit. Here `onOpenItem` in ten lists, `openItem` in four classes, `onCloseItem` for the browser's tabs, `items` for the side panels, `label` for the button of a Markdown block, the type `ShownNotification`. |
| **APPS-R3** | The address bar had a list of its own, with its own marked row and keys. | `UrlSuggestions` extends the kit's `Suggestions`; `UrlSuggestionsDropdown.ts` is gone, and `hoveredIndex` from the state. The model still says what is shown and when. A screen reader now hears that there are suggestions. |
| **CROS-R8**, icons | `kit.css` had a list of ten places where an icon of Persephone needs its size. | The kit sizes an `<svg>` that is directly in one of its places. Left here: icons in an element of their own, as in a page tab, and at the end of a row. |
| **CROS-R8**, frames | A frame below the mouse takes over what is dragged. | The kit has the rule for `<iframe>`, for everything that is dragged. Left here: `<webview>`, now also for everything. |
| **CROS-R8**, others | `maxRows: Number.MAX_SAFE_INTEGER`; a dialog button found by its place. | `maxRows: Infinity`; `DialogFrameView.button(id)` goes by the name. A button without a `name` has its `id` as `data-name`. |
| Left over from US-2693 | The filter of a column with an empty name said no name. | Kit: the key in brackets, "(a)", as in the list of columns, in the popover and in the filter bar. `columnName` in `getFilters()` is empty still. |

`FileListView` still looks for the input of its search: it needs the element for its name and for the focus after the side panel has come in. The class `pk-list-search` is documented now.

The selector that `page.panels` gives to agents for a side panel is `[data-name="secondary-views-stack"] > [data-name="<panel>"]`. `data-type="collapsible-panel"` is gone.

## Four more changes (user, 2027-01-01)

They were left open in the review, and the user agreed to them before boards get copies. Old and new names are in the kit's `CHANGELOG.md`.

| Change | Here |
|---|---|
| The grid has the method names of all other components: `dispose`, `isDisposed`, `update`, `root`. The same for `FilterBar`, `ColumnsButton` and the engine's two grids. | Nine views and `pooled-row-host.ts` |
| The package of the grid exports the grid, its two parts, the texts and some functions; no models and no engine any more. | Nothing used them |
| `recordsToCsv` and `csvToRecords` of the grid are gone; `toCsv` and `parseCsv` of `core` are the only ones. | `csv-codec.ts` writes rows of cells with `toCsv`. Reading stays with `csv-parse`, which reports errors |
| `invisible` of a menu item is `hidden`. | Scripts keep `invisible`: it is described in the guides. `MenuView.ts` translates it |

Tried with 37 UI tests, all passed: CSV written back and its source text, columns, the log, environment variables, the Git tree and menus. New: "An item that a script adds with invisible isn't in the menu,
also not in a submenu"; it fails without the translation.

## What a user will notice

- Address bar: Page up and Page down work in the suggestions, and with none marked, arrow up goes to the last one. Before, it did nothing.
- Fields with suggestions (tags, categories): arrow up on the first one goes back to what is typed, and Enter is for that again.

## How it was tried

In an application of its own (profile `dev`), with real clicks and keys:

- **Address bar:** history of the tab, search in invented entries with the words marked, arrows, Enter on an entry and a click on one, "Clear" for the entries that are shown, nothing found and found again, Escape twice, Tab, a click into the web page and beside it.
- **Browser:** a new tab, closing one with the middle button, the page zoom with its scale.
- **Names:** Tools hub with both rows of tabs, settings, side panels, link rows, Explorer, namespaces, an untrusted board: read from the page, they are what they were.
- **Opening:** a pinned link, a guide by its title, a file from the Explorer; search in the recent files.
- **Icons:** the size of every icon that was in view on twelve kinds of pages.
- **Others:** namespaces of `.env.json` with the field right below them; Delete of a namespace, where Cancel has the focus; the filter of a CSV column without a name; the rule for a web page under a splitter.

**Not tried:** the clipboard panel, Git references, folders of the menu bar and the trees of tools with a double click (only the name of the option changed there; the compiler checks it); repositories, as this profile showed none; dragging a splitter over a web page by hand; Linux.

## UI tests that look for something that was renamed

No UI test was run or changed, as decided in EPIC-293. To change at its end:

| Test | Looks for | Now |
|---|---|---|
| `browser/navigation/address-input.test.mjs`, line 44 | `[data-name="url-suggestions-list"] [data-type="list-item"]` | `[data-name="url-suggestions"] [role="option"]`, or `[data-name="url-suggestion"]` |
| `browser/navigation/navigation.test.mjs`, line 208 | the same | the same |

`shell/menus/open-surfaces.test.mjs` looks for `[data-name="url-suggestions"]`, which stays. The names of rows and tabs (`link-row`, `tools-hub-tab-…`, `boards-board…`) stay too.

## Files

- `src/renderer/editors/browser/`: `views/UrlSuggestions.ts` (new), `views/UrlSuggestionsDropdown.ts` (gone), `BrowserUrlBarModel.ts`, `BrowserEditorView.ts`, `browser-state.ts`, `views/BrowserToolbarView.ts`, `views/BrowserTabsPanel.ts`, `views/PageZoomPopover.ts`
- `src/renderer/controls/`: `kit.css`, `kit-advanced.ts`, `DialogFrameView.ts`, `AlertsBar.ts`, `DotView.ts`; `src/renderer/view/name-element.ts`
- `src/renderer/components/`: `RootsTree.ts`, `file-list/FileListView.ts`, `tree-provider/ProviderTree.ts`
- `src/renderer/editors/`: `about/`, `base/secondary-views/`, `board/BoardsTree.ts`, `clipboard/`, `env-vars/`, `git-tree/GitRefsView.ts`, `link-editor/`, `markdown/markdown-blocks.ts`, `settings/`, `tools-hub/`
- `src/renderer/scripting/ai-vision/panels/page-panel-node.ts`, `src/renderer/ui/sidebar/`: `MenuBarView.ts`, `OpenTabsListView.ts`
- `doc/architecture/key-files/browser-editor.md`, `qa/surfaces/panels.md`, `ui-kit`
