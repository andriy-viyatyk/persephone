# US-2522: Standards without React, and a dialog how-to

Epic: [EPIC-267](../../epics/EPIC-267.md). Findings: NAV-2 ([11-navigability.md](../../reviews/code-review-2026-12-21/11-navigability.md)),
UI-3 ([10-uikit-shell.md](../../reviews/code-review-2026-12-21/10-uikit-shell.md)). Status: done.

## Goal

No live standards or architecture page teaches React, JSX, hooks, Emotion, a conversion from them, or a deleted module. A reader can add a
dialog from one how-to.

## Background

- The renderer has no `.tsx` file and no `react` or `@emotion` import. React is only inside the bundled Excalidraw board
  (`assets/boards/excalidraw`), in its own frame.
- Search: a pattern search over `doc/standards`, `doc/architecture`, `src/renderer/uikit/CLAUDE.md` and
  `src/renderer/components/CLAUDE.md` (the only `CLAUDE.md` files under `src/`), and a script that checks every backticked path, symbol and
  relative link of the same files (without `key-files.md` and `folder-structure.md`, which US-2521 owns).
- `components/CLAUDE.md` has no passage to change.
- No relative link in the repository points to `doc/standards/testing.md`. Only the page itself goes. The `testing.md` links in
  `assets/guides/agents/boards/` point to another page and stay.
- Other agents of this epic edit `overview.md`, `editors.md`, `pages-architecture.md` and others now. Search by heading or text, not by line.

## Passages

Action: D = delete, R = rewrite. A valid rule inside a passage stays.

### `doc/standards`

| # | File, place | What is wrong | Action, and source of the new example |
|---|---|---|---|
| 1 | `testing.md`, whole page | says there are no tests; plans Vitest and React Testing Library | D. `integration-tests.md` is the page |
| 2 | `coding-style.md`, "Hooks at Top Level", "Avoid Inline Functions in Render" | hooks, JSX, `useCallback` | D. One line: a callback on an update path is a field created once; link `model-view-pattern.md` "Stable callbacks are fields" |
| 3 | `coding-style.md`, "Styling with Emotion and co-located CSS" (intro, "Co-located CSS for converted components") | Emotion as allowed tool; "converted"; `Component.tsx` | R, heading "Styling with static CSS". Keep: who may pass `style` / `className`, editor-local CSS, root selector, `data-part`, `[hidden]` counter-rule. Source: `uikit/Button/Button.css`, `ButtonView.ts` |
| 4 | same, "Keyframes and cascade layers" | migration table, `Notification.tsx`, "Emotion and grandfathered styles", "Before completing a conversion" | R. Rule: `persephone-<component>-<animation>`; `notification-slide-in`, `browser-loading-pulse`, `recording-pulse` are older names, do not copy. Only `BrowserTabsPanel.css` and `MarkdownBlock.css` are outside a layer. Keep the layer order and the cascade checks. Source: `theme/style-layers.css`, `uikit/Spinner/Spinner.css` |
| 5 | same, "Legacy Emotion shape for unconverted components" | `styled.div`, JSX | D |
| 6 | same, "Use Theme Colors" | `styled.div` examples | R with a CSS rule using `var(--color-...)` and a `color.ts` use from JavaScript. Source: `Button.css`, a canvas or Monaco consumer of `color` |
| 7 | same, "One Component Per File", "Index Files for Exports", "Import Order" | `Button.tsx` function component; a barrel against the direct-import rule; `uikit/Button/Button` does not exist | R. Source: `uikit/Divider/`; rule: import the defining file, only `DataGrid` and `Menu` have `index.ts` |
| 8 | same, "Naming Conventions" | row "Hook / `useHighlightedText`"; `EditorProps` | D the hook row; replace the example |
| 9 | `component-guide.md`, "Authoring rules" | Rule 2 names `useState`; Rule 6 names a `ComponentSet` pattern that does not exist and contradicts UIKit Rule 6; Rule 7 and 9, "conversion footguns", "converted root" | R: same rules without the words. Rule 6 = native composition (`this.child`, `KeyedList`, `fillSlot`) |
| 10 | `component-guide.md`, "Dead faces and barrels" | adoption of native views, removed faces | R to the two live lines: import from the defining file; after removing a symbol, search its importers |
| 11 | `component-guide.md`, "Migration history", and the "old name → new name" pointer in "Naming conventions" | retired folders | D. Keep the pointer to the prop names |
| 12 | `model-view-pattern.md`, "Step 2" intro | De-React hazard with a React callback | R: keep the arrow-property rule, drop the React comparison |
| 13 | same, "Vanilla update and event hazards" (second paragraph), "Stable callbacks are fields" | "React closures", "a direct translation", "former callback-ref protocol" (also in "The props-pump convention") | R: keep the rules |
| 14 | same, "Selector authoring", "The `update()` contract and the rejected gate" | pilot, "former" code, De-React plan, call-site count | R: keep the selector rules, the invariant rule, "no equality gate, do not add one". Keep the anchor `#the-props-pump-convention` |
| 15 | same, "Virtualized DOM views" | "rather than a React render loop", "React root per cell" | R without React |
| 16 | same, "Direct-DOM conversion checklist" | conversion of JSX | R, heading "Direct-DOM checklist": scroller, focus bubbling, layout-only roots, `display: contents`, teardown order, behaviour test |
| 17 | same, "Before and after: the same model, two view runtimes" | repeats Step 3 | D |
| 18 | same, "Migration Guide" (all subsections) | `useState`, `useCallback`, `useRef`, `useEffect`, `useMemo` | D. The one live rule (seed state in `setProps` behind a guard) is already in "Explicit model lifecycle and updates" |
| 19 | same, "Benefits", "Anti-patterns" | "No useCallback everywhere"; "hooks in model" | R item 1 to "model methods are stable"; D anti-pattern 2 |

`editor-guide.md` also has this wording ("Editor icons": "framework element", "removed `getIcon` contract", "migrated glyph"; "converted"
in the page-chrome section; "no framework element or error-boundary adapter"). US-2523 owns the page, so US-2522 does not edit it.

### `src/renderer/uikit/CLAUDE.md`

| # | Place | What is wrong | Action, and source |
|---|---|---|---|
| 20 | Folder structure; Rules 6 and 7 ("React faces", "React descriptor registry", "the packages are not installed") | wording about React and Emotion | R: "framework-free; do not add a UI framework or runtime-generated CSS" |
| 21 | Rule 1, three `tsx` blocks | JSX function component | R in TypeScript: `uikit/Button/ButtonView.ts` (`dataset.type`, `dataset.disabled`), `Button.css`; keep `createPanelElement` |
| 22 | Rule 2 | `useState`, two function components | R: "the view owns no primary value"; `uikit/Switch/SwitchView.ts` (`checked` in, `onChange` out) |
| 23 | Rule 3 | JSX `Select`; `TraitRegistry.register<TraitType<IOption>>` does not exist; "removed at point of conversion" | R: `LIST_ITEM_KEY` in `uikit/ListBox/types.ts`, `SEGMENT_KEY` and `resolveSegments` in `uikit/SegmentedControl/SegmentedControlView.ts` |
| 24 | Rule 8 | "Stay with plain hooks when", "What the migration looks like" | R: "Keep it in the view when", "How the split looks" |
| 25 | Rule 9, "Converting an existing React component" | conversion | D the section; move "renders blank is a content bug, not a CSS bug" to "Structural helpers and native slots" |
| 26 | "Focus-aware list selection" | about half is the deleted `shared/selection-style.ts`, its three fragments, Emotion | R: a table of the real copies (`ListBox/ListItem.css`, `Tree/TreeItem.css` + `Tree.css`, `SelectableRow/SelectableRow.css`, `CategoryList/CategoryList.css`, `ui/sidebar/FolderItem.css`). Keep every rule: `data-focus-selection` + `tabIndex`, the `[data-type="tree"]` anchor, rule order, no `data-drop-active` carve-out in `TreeItem`, restating descendant colours, the tokens, multi-selection, the transient drop state |
| 27 | "Naming conventions / Component names" | old names of deleted components | D the table |
| 28 | other "converted" wording ("`Tree` is the first converted component", Styling rules) | conversion | R: drop the word |

### `doc/architecture`

| # | File, place | What is wrong | Action, and source |
|---|---|---|---|
| 29 | `trait-system.md`, "Problems it solves" | React-DnD, "used to" | R: two problems in present tense |
| 30 | same, "What it does NOT do yet" | wrong: `Traited` is used by UIKit | R, "Trait-based data binding": `ListBox`, `Select`, `MultiSelect`, `MultiListBox` (`LIST_ITEM_KEY`), `SegmentedControl` (`SEGMENT_KEY`), `RadioGroup`; link UIKit Rule 3 |
| 31 | same, `TraitTypeId` block, "Registered TraitSets" | `OsFile`, `MnemeLink` missing; names a `Note` value that does not exist | R from `core/traits/TraitRegistry.ts` |
| 32 | same, "Adding a New Draggable Type", steps 3 and 4 | `useCallback`, `React.DragEvent` | R from `ui/tabs/PageTabView.ts` `handleDragStart` / `handleDrop`; trait resolution from `components/tree-provider/drop-dispatch.ts` |
| 33 | same, "Component-Level Reorder", `PinnedEditor` paragraph | describes a pin rail that the code does not have now | R from `editors/tools-hub/EditorCategoryColumnListView.ts` and `EditorsTreeView.ts`; keep the `BrowserTabsPanel` example |
| 34 | same, "Nested Element dragEnterCount" | `useRef`, `useCallback`; names `HeaderCell` | R from `uikit/shared/drag-enter-counter.ts`, `drop-target-tracker.ts`, used by `TreeDndModel` and `CategoryViewModel` |
| 35 | same, "Live Reorder via onDragOver" | hooks, "React state"; no component reorders on `dragover` now | R, "Reorder with a drop indicator": `editors/link-editor/PinnedLinksPanelView.ts` (module-level index, move on `drop`) |
| 36 | same, "Tree Trait Integration", "Current Registration Map" | `TraitTypeId.Note`, `vm.categoryTraitDrop`, "`dragEnterCount`", `HeaderCell`, `GridColumn`, `PageTab`, `FolderItem`, `ToolsEditorsPanel` names | R from `uikit/Tree/TreeModel.ts` / `TreeDndModel.ts` and the files that call `setTraitDragData` today |
| 37 | `ui-element-contract.md`, `tsx` block and "`data-name` vs …" | JSX; Emotion class names and selectors; `TabsModel.scrollToActive`, `PageTabRoot` | R from `ui/app/AppHeaderView.ts`, `ui/sidebar/MenuBarView.ts` (`menubar-settings`), `ui/tabs/PageTabsView.ts`, `PageTab.css` |
| 38 | `styling-inventory.md`, whole page | counts Emotion and `.tsx` files that do not exist; "conversion" | D the page. Move "Ownership and boundaries" (when inline styles are right; what static CSS must keep) into item 3. The `agents-common.md` map row goes (owner). `theming.md` (US-2524) links the page: that sentence loses its second half |
| 39 | `context-menu.md`, "ContextMenuEvent on the Native Event" | "only React-owned element is the Excalidraw vendor island" | D the sentence |
| 40 | `editors.md`, "does not add a React root", "no longer a content-view branching point", "no React arm" | text about an old stack | R in present tense; keep "`View` is required" |
| 41 | `pages-architecture.md`, "there is no page-manager React arm" | same | D the clause |
| 42 | `state-management.md`, table row "`TModel<T>`" | "(non-React)" | R: "Stateful business logic" |
| 43 | `state-management.md`, "TDialogModel" | stub | add the link to the how-to |
| 44 | `secondary-views.md` "Changes segment"; `browser-editor.md` Tor "Architecture" | dialog modules given at `ui/dialogs/CommitDialog.ts`, `ui/dialogs/TorInfoDialog.ts` | R: `api/dialogs/…Dialog.ts` and `ui/dialogs/…DialogView.ts` |
| 45 | `editors.md`, "Board editor" paragraph: theme shortcuts sent as `board:cycleTheme` to `api/cycle-app-theme.ts` | the message and the module have other names now | R: the shim emits `theme.cycle` (`board-shim/frame-behaviours.ts`), handled in `editors/board/frame/board-host-events.ts` |

`overview.md` and `boards.md` belong to US-2524. It should handle: "replaces React-DnD" and "Only `ILink` has a registered TraitSet" (wrong)
in "Trait System"; `uikit/Toolbar.tsx`, `Button.tsx`, `Input.tsx` in "Chrome parity"; `GridViewModel.ts` in "File Naming Conventions".

## How-to: "Adding a dialog"

**File and heading:** `doc/standards/component-guide.md`, `## Adding a dialog`, after "Where to put your component". The documentation map
already sends a UI task there, and the decision table names dialogs. `secondary-views.md` is about sidebars.
Link for `how-to-add.md` (US-2523, which now expects `secondary-views.md#adding-a-dialog`): `component-guide.md#adding-a-dialog`.

**Named example:** the Open URL dialog: `api/dialogs/OpenUrlDialog.ts`, `ui/dialogs/OpenUrlDialogView.ts`,
`scripting/ai-vision/dialogs/open-url.ts`.

Steps, each with a few lines from the example:

1. **Model** `api/dialogs/XDialog.ts`: `xDialogId = Symbol(...)`, the state interface, the result type (a union; `undefined` = dismissed), a
   `TDialogModel<State, Result>` class with `submit`, and `showXDialog()` that calls `showDialog`. The result type comes from the model, no
   cast. `runBusy` for work that keeps the dialog open; `isLive` after an `await`; `own()` for listeners.
2. **View** `ui/dialogs/XDialogView.ts`: build a `DialogFrameView` (`uikit/Dialog/DialogFrameView.ts`) with `name` (the `data-name`), `title`,
   `icon`, `body`, `views`, `buttons`, `onCancel`; pass `frame.root` to `super()`, own the frame with `this.child`, mount it in `onMount`,
   `bind` state and call `frame.setButtons` when buttons change. Do not write the footer, Escape, Enter or focus by hand.
3. **Focus and keys:** mark the safe button `cancel`; name another first focus with `initialFocus`. `onSubmit` handles Enter from a single-line
   input only; other keys (the example's Ctrl+Enter) go through `onKeyDown`. Link UIKit Rule 5.
4. **Register** the view: a dialog in `ui/dialogs/` adds one line to `register-dialog-views.ts`; a dialog that belongs to a lazy editor calls
   `registerDialogView` in its own model module, so it stays in the editor's chunk (`editors/link-editor/EditLinkDialog.ts`).
5. **Agent view:** an adapter in `scripting/ai-vision/dialogs/x.ts` (descriptor, `title`, `buttons`, `click`, `cancel`) and its row in
   `adapterFactories` in `index.ts`. Without it agents see an `UnknownDialog`, which they can only cancel. Never expose a secret. Link
   `ai-vision-descriptors.md`.
6. **Text:** keys in `src/shared/i18n/en/dialogs.ts` (`dialogs.openUrlTitle`, `openUrlPlaceholder`, `openUrlFile`, `buttonCancel`,
   `buttonOpen`), `t()` in the view, then the language packs (`localization.md`).

## Two sidebars

Added to `secondary-views.md` as `## Which sidebar`, before "Overview":

| | Page sidebar | Menu Bar |
|---|---|---|
| Belongs to | one page | the window |
| Content | panels of the page's editors (`secondaryView`) | built-in and user folders |
| Registry | `secondaryViewRegistry` (rows in `editors/register-editors.ts`) | `BuiltinFolderId` in `api/menu-bar.ts`, rows in `BUILTIN_FOLDER_UI` |
| Views | `editors/base/secondary-views/` and each editor's folder | `ui/sidebar/` |
| How to add | section 11 | add the id in `api/menu-bar.ts`, then a row in `ui/sidebar/menu-bar-folder-ui.ts` |

## Implementation plan

- [x] 1. Delete `doc/standards/testing.md` (item 1).
- [x] 2. `coding-style.md` (2-8), with the rules moved from `styling-inventory.md`; delete that page (38).
- [x] 3. `component-guide.md` (9-11) and the new "Adding a dialog" section.
- [x] 4. `model-view-pattern.md` (12-19).
- [x] 5. `uikit/CLAUDE.md` (20-28).
- [x] 6. `trait-system.md` (29-36). Check each new snippet against its source file.
- [x] 7. Small edits (37, 39-45), "Which sidebar", after the agents that move text in these pages are done.
- [x] 8. Run the reference script again over the changed files; run `scripts/docs-check.mjs` if US-2521 has added it.

## Rule sentences that are gone

Compared with HEAD: every sentence with must / never / do not / don't / always in the changed and deleted pages.

| Page | Rule | Where it is now, or why it is gone |
|---|---|---|
| `coding-style.md` | no `styled.`, `import { css }` | "Do not add runtime-generated styles"; the `style=` / `className=` ban is kept |
| `coding-style.md` | no generated Emotion classes | gone with Emotion; the rest of the selector rule is kept |
| `coding-style.md` | legacy unlayered CSS migrates with its descendants | restated as "related owner and descendant rules must be in layers together" |
| `coding-style.md` | colors from the `color` object, "styled components" | "from the theme": `var(--color-...)` in CSS, `color` in TypeScript |
| `coding-style.md` | Hooks at top level, no inline functions in render | hooks do not exist; callbacks on an update path are bound fields, with a link |
| `component-guide.md` | never `useState` for the primary value | "the view never owns the component's primary value" |
| `component-guide.md`, `model-view-pattern.md` | re-run searches; new primitives not in `components/` | kept, reworded |
| `model-view-pattern.md` | no React root per cell; no hooks in the model | gone with React; "do not dispose a child view because its cell was evicted" is kept |
| `model-view-pattern.md` | DOM access in model, `setProps()`, plain fields | kept, renumbered |
| `uikit/CLAUDE.md` | no React faces, no Emotion, no React descriptor registry | "do not add a UI framework or runtime-generated CSS"; "descriptor registry" |
| `uikit/CLAUDE.md` | call `resolveTraited` once; never add `getLabel` accessors | kept, reworded |
| `uikit/CLAUDE.md` | account for every field (React conversion) | restated for views under "Structural helpers and native slots" |
| `uikit/CLAUDE.md` | never use old component names | gone with the old-name table: those components do not exist |
| `uikit/CLAUDE.md` | `Tree` override keeps the `[data-type="tree"]` anchor; `[hidden]` counter-rule | kept, reworded |
| `editors.md` | theme shortcuts through `api/cycle-app-theme.ts` | that file does not exist; the text names the real path |
| `styling-inventory.md` | static presentation keeps specificity, state, sizing, keyframes, tokens | moved to `coding-style.md` "Styling with static CSS" |
| `styling-inventory.md` | shell, coupled components and stories do not import Emotion | gone: Emotion is not installed |
| `testing.md` | none | |

## Adding a dialog: walk

Walked against the Open URL dialog and the Commit dialog. All six steps apply to both. The Commit dialog
adds `canClose` (kept open on failure) and an explicit stylesheet import, both named in the steps.
Forgotten steps that typecheck and lint do not catch: view registration (throws at run time), adapter
(silent: `UnknownDialog`), adapter button labels (silent drift), language packs (silent: English),
`cancel: true` or `initialFocus` (silent: no focus), `setButtons` (silent: stale buttons).

## Concerns

- **Item 38 deletes a page.** The other choice is to keep "Ownership and boundaries" as the whole page. Recommended: delete; `coding-style.md`
  already owns the styling rules.
- **Stale symbol names that are not React.** The script also finds names with no match in code: `AutoloadReloadButton` (`scripting.md`),
  `LinkItemList`, `LinkItemTiles`, `MarkdownBody` (`context-menu.md`), `CollapsiblePanel`, `_openArchive`, `pendingSecondaryDescriptors`,
  `confirmSecondaryRelease` (`secondary-views.md`), `createExplorer`, `restoreSidebar`, `IPageInfo`, `ensurePipeOwner` and others
  (`pages-architecture.md`), `attachEditorToPage`, `setCaptureElement`, `getBoardEditorAssociation` (`editors.md`), some in
  `browser-editor.md`, `capabilities.md`, `content-pipeline.md`. Some may be method names that changed. Recommended: not in US-2522; a
  follow-up, because NAV-2 is about the removed stack and these pages are being edited now.

## Files changed

| File | Change |
|---|---|
| `doc/standards/testing.md`, `doc/architecture/styling-inventory.md` | deleted |
| `doc/standards/coding-style.md`, `component-guide.md`, `model-view-pattern.md` | rewrite, dialog how-to |
| `src/renderer/uikit/CLAUDE.md` | rewrite of the listed places |
| `doc/architecture/trait-system.md` | examples and tables |
| `doc/architecture/ui-element-contract.md`, `context-menu.md`, `editors.md`, `pages-architecture.md`, `state-management.md`, `secondary-views.md`, `browser-editor.md` | small edits |
| `doc/agents-common.md` (epic owner) | remove the map row "Styling / inline-style inventory" |
| `doc/architecture/theming.md` | link to `styling-inventory.md` already gone when this task reached it |
| `doc/standards/uikit-vs-components-split.md` | one wording (Rule 7 label) |
| `doc/epics/EPIC-051.md`, `EPIC-052.md`, `EPIC-059.md` | links to the deleted page became plain text |

No change: `components/CLAUDE.md`, source code, guides. `browser-editor.md` needed no edit: its Tor dialog paths were already right.

## Acceptance criteria

- A search for `useState|useCallback|useRef|useEffect|useMemo|React\.|styled\.|Emotion|\.tsx|JSX|Vitest` in the files of this task finds nothing
  (the Excalidraw vendor boundary may still be named where it is true).
- "Adding a dialog" matches the Open URL dialog file by file.
- Every relative link and anchor of the changed files resolves.
