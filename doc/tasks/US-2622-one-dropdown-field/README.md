# US-2622: One dropdown field; `Autocomplete` is deleted

Epic: [EPIC-283](../../epics/EPIC-283.md) (design section "US-2622"). Findings: UI2-2, UI2-B2, UI2-B6, UI2-B12 and the `Select` /
`PathInput` small items of [10-uikit-shell.md](../../reviews/code-review-2026-12-24/10-uikit-shell.md).

Implement **after** [US-2621](../US-2621-open-surfaces-one-owner/README.md): it changes `PopoverView` (the anchor is not an outside press,
dropdown popovers join the surface stack, Escape only for the topmost surface).

## Goal

`SelectView` and `MultiSelectView` share one owner of the field (input, chevron, popover, "close when focus leaves", "what opens it"). A
dropdown opens when the user asks, not because focus arrived; its highlight is always a row of the list and is scrolled into view; the
unused `Autocomplete` is gone.

## Background (verified)

- `SelectView.ts` (366 lines) and `MultiSelectView.ts` (350 lines) each build `IconButtonView` + `InputView` + `PopoverView`, each have
  `handleDocumentFocusIn` (`shared/dropdown-focus.ts`), `setListRoot`, `applyRoot`, `syncPopover` and the chevron mousedown rule.
- `SelectModel.onInputFocus` opens on every focus; `_suppressFocusOpen` only covers the focus after a commit. `MultiSelectModel.onInputFocus`
  does nothing already. `PathInputModel.onInputFocus` opens on every focus.
- `SelectModel.onInputChange` keeps `activeIndex` while open (UI2-B2). `MultiListBoxModel.setSearchText` never touches `activeIndex`.
  `commitSelection` does not check `disabled` / `section`; `ListBoxModel` does, with its own inline predicate (twice).
- `ListBoxView.onUpdate` scrolls only when the `activeIndex` number changes, so a new query that leaves the same number does not scroll.
- `PathInputView.updateActiveRows` scrolls through `model.getRowRef`, but `setRowRef` is only ever called with `null` (UI2-B6 a).
  `PathInputModel.onInputBlur` returns while `selectionMade` / `escapeCancelled` is set and leaves `open` true (UI2-B6 b).
- `InputView.updateTargetedRestProps` lists the attributes it updates; `aria-activedescendant` is not among them.
- `Autocomplete` (982 lines) is imported only by `storyRegistry.ts`.

## Users of the views

No grid cell editor uses a UIKit dropdown: the `select` editor of `uikit/DataGrid` is av-grid's `createCellSelect`. `AutocompleteView` has
no user outside its story. `MultiListBoxView` is used only by `MultiSelectView` and its story; `PathInputView` only by
`EditLinkDialogView`, `TagsInputView` and its story.

| File | Where on screen | Code focuses the field? | Needs focus-opens today? | After the change |
|---|---|---|---|---|
| `components/catalog-publish/CatalogPublishDialogView.ts` (`SelectView`, publish source) | Publish dialog of a board, toolset or extension | Yes: after a re-render it refocuses the element with the same `data-name` (`next.focus()`) | No (today it reopens the list by accident) | Stays closed |
| `editors/base/script-panel/ScriptPanelView.ts` (`script-select`) | Header of the script panel (text editor and board editor) | No | No | Same, by click or keys |
| `editors/board/BoardToolbarControls.ts` (`SelectView`) | Board toolbar | Yes: `restoreFocus(snapshot)` calls `focusTarget().focus()` after a rebuild | No (accidental reopen) | Stays closed. No change in the file |
| `editors/browser/translation/BrowserTranslationPopoverContentView.ts` | Browser page, translation popover | No | No | Same |
| `editors/link-editor/EditLinkDialogView.ts` (`PathInputView` category, `SelectView` target, `TagsInputView` tags) | Edit Link dialog | No (`initialFocus` is the title) | No | Tab passes through; click, typing, arrows, Enter open |
| `editors/log-view/items/SelectDialogView.ts` (`log-select`) | Log View `input.select` entry | No | No | Same |
| `editors/mcp-inspector/McpInspectorView.ts` (transport, saved connections) | MCP inspector connection bar | No | No | Same |
| `editors/mcp-inspector/ToolArgForm.ts` (enum argument) | MCP inspector, tool arguments | No | No | Same |
| `editors/mneme-root/MnemeRootEditorView.ts` (search mode `SelectView`, two `TagsInputView` filters) | Mneme root page, search toolbar and filters | No | No ("add tag" opens by click or typing) | Same |
| `editors/monaco/contributions/translate/TranslateTextDialogView.ts` (source, target) | Translate Text dialog | No (`initialFocus` is Cancel) | No | Same |
| `editors/settings/fields/BoardSettingFields.ts` (`BoardChoiceField`, `BoardMultiselectField`) | Settings, board sections | No | No | Same |
| `editors/settings/fields/ChoiceField.ts` (used by `SettingsSections`, `TerminalSection`, `GitIntegrationSection`, `BrowserProfilesSection`) | Settings page | No | No | Same |
| `editors/settings/sections/LanguageSection.ts` | Settings, language | No | No | Same |
| `editors/settings/sections/MicrophoneAudioSection.ts` | Settings, microphone device | No | No | Same |
| `editors/settings/sections/ProfileNetworkLineView.ts` | Settings, browser profile network | No | No | Same |
| `uikit/TagsInput/TagsInputView.ts` (`PathInputView`) | Inside its users above | No | No | Inherits the `PathInput` rule |
| Stories: `Select`, `MultiSelect`, `MultiListBox`, `PathInput`, `TagsInput` | Storybook | No | No | `resizable` removed from two stories |

**No caller puts the user into a field in order to choose.** Nothing therefore asks for the open list. The request exists as a public model
method (`SelectModel.openList`, `MultiSelectModel.openList`, `PathInputModel.openList`), so a future caller writes
`view.model.openList()`; no view API is added for a caller that does not exist.

## Design

### The owner: `DropdownFieldView` (`src/renderer/uikit/shared/dropdown-field.ts`, new)

A `VanillaView` that adopts the `select` / `multiselect` root as its own root (`super(props, host)`), so the DOM structure does not change:
`InputView` root and the `PopoverView` root stay direct children of the host. `VanillaView.dispose()` does not detach the root, so the
composing view's lifecycle is unaffected. It owns: the chevron `IconButtonView`, the `InputView`, the `PopoverView`, the document
`focusin` listener (the body of `focusLeftDropdown` moves here; delete `shared/dropdown-focus.ts`), the floating root, `data-state`,
`aria-expanded`, and every rule of "what opens it".

```ts
export interface DropdownFieldProps {
    open: boolean;
    /** No click, key or chevron can open or use the list. */
    blocked: boolean;
    /** The field is typed into: the first edit of a closed field replaces the shown label. */
    typeable: boolean;
    /** value, size, placeholder, disabled, readOnly, onChange and aria-* of the field. The helper adds
     *  onClick, aria-expanded and endSlot (the chevron). */
    input: InputProps;
    popup: { name?: string; matchAnchorWidth: boolean; scroll: boolean };
    content: (host: HTMLElement) => IMountableView;
    onOpen(): void;
    onClose(): void;
    /** Escape on an open list, after onClose. */
    onEscape?(): void;
    /** Keys while the list is open, except Escape. */
    onListKey?(event: KeyboardEvent): void;
}

export class DropdownFieldView extends VanillaView<DropdownFieldProps> {
    constructor(props: DropdownFieldProps, host: HTMLElement);
    get inputElement(): HTMLInputElement;
}

/** data-name, data-id, data-disabled, data-readonly and the three widths of a dropdown root. */
export function applyDropdownRoot(root: HTMLElement, id: string, props: {
    name?: string; disabled?: boolean; readOnly?: boolean;
    width?: number | string; minWidth?: number | string; maxWidth?: number | string;
}): void;
```

What opens it, and the keys:

| Input | Closed | Open |
|---|---|---|
| focus | nothing | nothing |
| click on the field | `onOpen` | nothing |
| chevron (mousedown is prevented) | focus the input, `onOpen` | focus the input, `onClose` |
| ArrowDown, ArrowUp, PageDown, PageUp, Enter, Space | if not `blocked`, no Ctrl/Meta and not composing: `preventDefault`, `onOpen` (no query; Space types nothing) | `onListKey` (Space types into a `Select` as today) |
| Escape | not consumed | `preventDefault`, `stopPropagation`, `onClose`, `onEscape` |
| typing (`typeable`, not `blocked`) | `inputElement.select()` in the cases listed below; the normal `input` event then opens with only the typed text | `onListKey`, not consumed unless the owner does |
| focus lands outside field and list | | `onClose` |

Space opens like Enter in both controls, as in a native drop-down. Two rules in this table are new behavior that the change makes necessary:

- **The first edit replaces the label.** Today focus opens the list and empties the field, so typing searches. A closed, focused field shows
  the selected label; without this rule, typing `j` would search for `HTML Previewj` (this already happens today after a pick).
- **Ctrl+Enter is left alone when closed**, so Tab to the Edit Link target followed by Ctrl+Enter saves the dialog.

The first-edit rule (closed, `typeable`, not `blocked`) calls `select()` on:

| Event | Note |
|---|---|
| `keydown` of a one-character key other than Space, Backspace or Delete, without Ctrl/Alt/Meta (AltGraph counts as typing), not `defaultPrevented` | the insertion that follows replaces the selection |
| `keydown` with `key === "Dead"` | dead keys: the composed character replaces the selection |
| `keydown` with `key === "Process"` or `keyCode === 229`, while `isComposing` is false | IME: the selection is set **before** the composition starts; `compositionstart` is too late to rely on |
| `paste` | Ctrl+V |
| `contextmenu` | the app's Paste records the selection and uses `insertText`, which raises no `paste` event |

A readOnly or disabled field is `blocked`, so nothing is selected or opened (a disabled input gets no focus at all). Keys with a modifier
(app and host shortcuts) are skipped; an unmodified key that something else consumes later only leaves the label selected. A click on a
closed field opens the list and empties it, so no caret is left in the label. A caret can still be there after a press that is dragged off
the field (no `click`) or after arrow keys on a closed field; typing replaces the whole label then too, which is right because the label is
not editable text.

`update()` pushes `InputView`, then the chevron, then `popover.update(popoverProps)` with `elementRef: this.root`,
`placement: "bottom-start"`, `offset: [0, 2]` and `popup`.

With US-2621's `PopoverView`: the dropdown passes no `anchor` (the `Element` `elementRef` is the anchor), no `takesFocus` and no
`outsideClickIgnoreSelector`; `onClose` makes it a closable surface that joins the stack while open.

- **`Select` (`typeable`)** also passes `onMouseDown: (e) => e.preventDefault()` to the popover (as `PathInput` and
  `UrlSuggestionsDropdown` do), so a press on a row or the scrollbar leaves the focus in the input and the popover never takes it. Today a
  scrollbar press moves the focus to the list, where typing is lost.
- **`MultiSelect`** takes the focus when the user moves into the popover (search box, a row, the scrollbar). Closing then restores it,
  also on an outside press (the review removes `dismissedByPress`); the pressed target gets the focus right after, by the browser's own
  `mousedown`. Restoring to the trigger opens nothing.
- The chevron click therefore calls `input.focus()` **before** `onOpen` (today it is after), so the surface saves the trigger and not the
  text the user was in when the chevron was pressed.

### What stays where

- **`SelectView`**: model driver, rest props, `applyDropdownRoot`, `fieldProps()`, `listProps()`, `listView`, `inputElement`.
  `syncChildren()` is: `field.update(fieldProps())`, then `listView.update(listProps())` when open, else `listView = undefined`. One bind,
  one pass, so rows and highlight still reach `ListBoxView` in one push.
- **`MultiSelectView`**: the same, with `typeable: false`, `blocked: !!disabled`, `popup.name = "multiselect-popover"`, `scroll: false`.
  `syncList()` becomes `this.listView?.update(this.listProps())`.
- **`SelectModel`**: items loading, filtering, `displayText`, open/close state, highlight, commit, list keys. `openPopover` / `closePopover`
  become public `openList` / `closeList`. Removed: `onInputFocus`, `onInputClick`, `onChevronMouseDown`, `onChevronClick`,
  `onPopoverClose`, `onPopoverResize`, `popoverResized`, `_suppressFocusOpen` and its `queueMicrotask`, `rootRef`, `setRootRef`,
  `SelectItemsResult`, the closed-state and Escape branches of `onInputKeyDown` (renamed `onListKey`). Keep `inputRef` (focus after a commit).
- **`MultiSelectModel`**: `displayText`, `openList`, `closeList`, ids. Removed: every input handler, `inputRef`, `rootRef` and setters,
  `popoverResized`. State is `{ open }`.

### Unchanged contracts

`data-type`, `data-id`, `data-name`, `data-state`, `aria-controls`, `aria-haspopup`, `aria-expanded`, the listbox `id`
(`<selectId>-listbox`), the MultiSelect list `id` (`<id>-popover`), row ids, and the element structure. The one-write rules of
`SelectModel` stay: `searchText` and `activeIndex` are written in the same `state.update`; `commitLoaded` writes rows and highlight together;
`displayText` returns `searchText` verbatim while open.

### Size

The two views go from 716 lines to about 380 plus a helper of about 160; the two models lose about 80; `MultiListBoxView` about 45;
`Autocomplete` 982. The helper is worth it: the duplicated part (focus leave, chevron, popover wiring, open keys) is exactly where
UI2-B12 had to be fixed twice. `PathInput` stays separate (no chevron, different keys).

## Highlight function

In `src/renderer/uikit/shared/list-navigation.ts`:

```ts
/** Disabled and section rows are never highlighted and never chosen. */
export function canChooseRow(row: { disabled?: boolean; section?: boolean } | undefined): boolean;

/** The highlight after the query changed: a selected row that is in the list, else the first row that
 *  can be chosen, else none. */
export function highlightAfterQuery(
    count: number,
    isSelected: (index: number) => boolean,
    canChoose: (index: number) => boolean = () => true,
): number | null;
```

Callers:

- **`SelectModel`** (indexes of `filtered.filteredItems`; selected = `value` equals `selectedResolved.value`):
  - `onInputChange`: `deriveForState(true, val)`, then `highlightAfterQuery`, written with `searchText` (replaces `seedIndex` there).
  - `openList` (no query yet): the selected row if it can be chosen, else none, as today. `seedIndex` reduces to `selectedIndex()`.
  - `commitLoaded`: read the highlighted row's `value` before `deriveForState`; keep that row if it is still listed and choosable; else
    `highlightAfterQuery` when the query is not empty, else the selected row or none. (Many callers build `items` anew on every update, so
    a keyboard highlight must survive by value, not by index.)
  - `onListKey`: `nextActiveIndex` with `isEnabled: (i) => canChooseRow(filteredItems[i])`, also for Home and End. Enter and
    `commitSelection` require `canChooseRow`.
- **`MultiListBoxModel.setSearchText`**: selected = `selectedKeys.has(item.value)`; written in the same update as `searchText`.
- **`EditorCategoriesPopoverView`**: `renderList()` sets `activeIndex = -1` (its rows are new). `onFilterChange` then applies
  `highlightAfterQuery(rows.length, () => false)` through one `setActiveRow(index)` method that both it and `onKeyDown` use
  (`data-active`; `onKeyDown` also focuses the row).
- **`ListBoxModel`** uses `canChooseRow` in `onItemClick`, `onItemDoubleClick`, `onItemMouseEnter` and keyboard `isEnabled`.

| Case | Highlight |
|---|---|
| Query, selected row still listed | the selected row |
| Query, selected row filtered out (or disabled) | the first row that can be chosen |
| No match | none; no `aria-activedescendant`; arrows do nothing |
| Query emptied while open | the selected row, else the first choosable row |
| Open without a query | the selected row, else none (unchanged) |
| Custom `filter` / `filterMode: "off"` | computed over the list that filter returns |
| Items arrive from a promise | kept by value, else by the rules above; while loading: none |
| `disabled` and `section` rows | never highlighted, never chosen by click, hover, arrows, Home/End or Enter |
| Arrow Down right after typing | the choosable row after the highlighted one |
| Enter with no highlight | chooses nothing; the key is not consumed (as today) |
| Mouse hover | moves the highlight to a choosable row; the arrows continue from it |
| Editor categories popover | first match (there is no selected row); Arrow Down goes to the second |

**Showing the row:** `ListBoxView.onUpdate` also calls `syncActiveScroll` when `searchText` changed (compare before `model.update`), not only
when the `activeIndex` number changed. Do not scroll on every `items` change: sidebar lists pass new arrays on each update.

**`aria-activedescendant`:** export `listRowId(rootId, value)` from `ListBox/ListBoxModel.ts` (used by `itemId`); `SelectView` passes
`listRowId(model.listboxId, item.value)` when open and a row is highlighted, else `undefined`; add the attribute to
`InputView.updateTargetedRestProps`. `MultiSelect` needs nothing (its `ListBox` names its own row) and `PathInput` is left out (its rows
have no ids, and the design asks this of the dropdown helper).

## `PathInput`

- **B6 (a):** `PathSuggestionContentView.updateActiveRows` uses `this.suggestionList?.get(suggestion.path)?.scrollIntoView({ block: "nearest" })`.
  Delete `rowRefs`, `setRowRef`, `getRowRef`, `rowPath`, their calls in `removeRow` / `disposeSuggestionList`, and the pruning in
  `applySuggestions`.
- **B6 (b):** in `onInputBlur`, close before the early return:

```ts
if (this.inputRef === document.activeElement) return;
this.state.update((s) => { s.open = false; });
if (this.selectionMade || this.escapeCancelled) { this.selectionMade = false; this.escapeCancelled = false; return; }
this.props.onBlur?.(this.props.value);
```

- **Opens:** delete `onInputFocus` and the `onFocus` input prop. Add public `openList()` (checks `disabled` / `readOnly`), used by
  `onInputClick`. On a closed field ArrowUp / ArrowDown open (as today) and typing opens (as today). **Enter and Space on a closed field are
  not consumed**: it is a text field in a form, and the dialog decides. The Ctrl+Enter branch stays first.
- **Escape on a closed field is not consumed.** Delete the closed branch (`preventDefault`, `escapeCancelled`, `blur()`,
  `onBlur(undefined)`) and the flag `escapeCancelled`; `onInputBlur` keeps only the `selectionMade` early return. The focus stays in the
  field and the typed text stays. The open branch is unchanged (it closes the list, also an open one with no suggestion to show).
- With that branch gone, nothing calls `onBlur(undefined)` (Enter on an empty value does nothing): change the type to
  `onBlur?: (finalValue: string) => void`, fix the doc comment in `PathInputProps.ts`, and remove the `undefined` branches in
  `TagsInputView.handleAddBlur`, `EditLinkDialogModel.setCategoryFromBlur` and `PathInput.story.ts`.
- Delete `init()`.

What Escape on a closed field does, per user:

| User | Today | After |
|---|---|---|
| Edit Link, category | Blurs to `<body>`; the typed category stays | The dialog closes (`DialogView.onEscape`), the same as Cancel |
| Edit Link, tags (`TagsInput`) | Clears the typed draft and blurs to `<body>` | The dialog closes, the same as Cancel |
| Mneme filters (`TagsInput`, no dialog) | Clears the draft and blurs | Nothing: focus and draft stay; the draft becomes a tag on blur or with Enter in the open list, as any draft does. To drop it, delete the text |
| Story | Blurs | Nothing |

"Tag typed, Escape, Enter": Escape closes the list, Enter on the closed field is not consumed (Edit Link has no `onSubmit`, so nothing
happens), and the draft is committed on blur or by Ctrl+Enter, as today. "Tab into an empty category, Enter": not consumed.

Escape count in Edit Link: for a field reached by Tab, today three presses cancel the dialog (close the list that focus opened, cancel
the field, close the dialog); after the change **one**. For a field whose list was opened by click or typing, today three, after the change
**two** (list, dialog).

## Disabled options of a board `select`

`normalizeToolbarControl` (`editors/board/chrome/board-chrome-protocol.ts`, `select` branch) rebuilds each option as `{ value, label }`, so a
board's `disabled` option arrives enabled although `BoardToolbarControls.selectProps` should pass it on. `normalizeOptions` already
validates and keeps `disabled`, and `mergePatch` ends in `normalizeToolbarControl`, so `set()` and `update()` are fixed by one change:

```ts
// before
? [] : [{ value: option.value, label: option.label }]);
// after
? [] : [{ value: option.value, label: option.label,
    ...(option.disabled !== undefined ? { disabled: option.disabled } : {}) }]);
```

- `src/ipc/board-bridge/ui-catalog.ts`: the `select` descriptor's `options` becomes
  `readonly { value: string; label: string; disabled?: boolean }[]`.
- `editors/board/BoardToolbarControls.ts`, `selectProps`: `items` carries `disabled: option.disabled` (it maps only `value` and `label`; the
  `disabled: option.disabled` near line 305 belongs to `segmentedProps`).
- `assets/guides/agents/boards/toolbar-and-footer.md`: "select options are `{ value, label, disabled? }`"; a disabled option is shown and
  cannot be chosen (bridge 1.91.0; an older host shows it enabled).
- The bridge type changes, so bump `BOARD_BRIDGE_VERSION` to the next free version (1.91.0) with a history line in
  `src/shared/board-bridge-version.ts`: `window.persephone.toolbar` select options accept `disabled`.

## Deleting `Autocomplete`

- Delete `src/renderer/uikit/Autocomplete/` (`Autocomplete.css`, `Autocomplete.story.ts`, `AutocompleteModel.ts`, `AutocompleteView.ts`).
- `src/renderer/editors/storybook/storyRegistry.ts`: the import (line 53) and `autocompleteStory` in `ALL_STORIES`.
- `src/renderer/uikit/CLAUDE.md`: the two mentions of `AutocompleteContentView` / `AutocompleteView` in the `contentView` adoption rule
  (leave `MenuContentView` as the example), and `[data-type="autocomplete-header"]` in the portalled-branch rule (one instance remains).
- `src/renderer/uikit/shared/pooled-row-host.ts`: the comment that names `Autocomplete` (near line 111).
- `doc/architecture/key-files/ui-theme.md`: the "Dropdown composite views" row.
- No overlay list, selector list, test or guide names it (`assets/guides/agents/browser-automation.md` "Autocomplete fields" is about web
  pages).

## What a user sees differently

- **Both:** a dropdown or suggestion list no longer opens by itself after switching windows, closing a menu or dialog, or a rebuild.
- **Keyboard:** Tab passes dropdowns and tag / category fields without opening them. A `Select` opens with typing, arrows, Enter or Space;
  a tag or category field with typing or ArrowUp / ArrowDown. Typing in a closed `Select` replaces the label. Ctrl+Enter on a closed target
  field saves the dialog. In Edit Link, Escape needs one press less for a list opened by the user and two less after Tab.
- **Boards:** a `disabled` option of a toolbar select is now disabled.
- **Keyboard:** while filtering, a row is always highlighted and visible, so Enter picks it (dropdowns, MultiSelect search, editor list).
- **Mouse:** click behaves as before; choosing a tag and pressing Tab no longer leaves the list open. A clicked, closed field opens as before.

## Implementation plan (each step keeps `npm run typecheck` green)

- [x] 1. Delete `Autocomplete` and its references (section above).
- [x] 2. `shared/list-navigation.ts`: `canChooseRow`, `highlightAfterQuery`. `ListBoxModel.ts`: use them, export `listRowId`.
  `ListBoxView.ts`: scroll on a changed `searchText`.
- [x] 3. `Input/InputView.ts`: `setRestProp(this.field, "aria-activedescendant", ...)`.
- [x] 4. Add `shared/dropdown-field.ts`.
- [x] 5. `MultiSelectModel.ts`, `MultiSelectView.ts` on the helper; remove `resizable` from `MultiSelectOwnProps`, the own-keys list and
  `MultiSelect.story.ts`.
- [x] 6. `MultiListBoxView.ts`: delete the ten setters and `applyTargeted` (their only caller was `MultiSelectView.syncList`).
  `MultiListBoxModel.setSearchText`: highlight.
- [x] 7. `SelectModel.ts`, `SelectView.ts`, `SelectProps.ts`, `Select.story.ts`: helper, highlight, `resizable` removed. Delete
  `shared/dropdown-focus.ts`. Rewrite the comments about refs that do not exist, the "load-bearing" class comments, the lifecycle comment
  of `SelectModel` and the "inline cell edit" sentence of `onEscape`.
- [x] 8. `PathInputModel.ts`, `PathInputView.ts`.
- [x] 9. `ui/tabs/EditorCategoriesPopoverView.ts`.
- [x] 10. The disabled board option (section above): normalizer, type, `selectProps`, guide, bridge version.
- [x] 11. `Popover/PopoverView.ts`: delete `setAnchor`, `setPlacement`, `setOffset`, `setSizing` and `PopoverSizing` if
  `grep` finds no caller (`setOpen` stays: `PagePipeStatusView`).
- [x] 12. `uikit/CLAUDE.md`: a short "Dropdowns" rule (what opens one; `highlightAfterQuery` / `canChooseRow`; `openList` for a caller
  that wants the list). `doc/architecture/key-files/ui-theme.md`: add `shared/dropdown-field.ts`.
- [x] 13. Tests. `npm run typecheck`, `npm run lint`, live smoke test (Edit Link dialog, one Settings dropdown).

## Tests

Keys are pressed with `window.screen.pressKey` without a `target` (they go to the focused element), with `{ dialog: true }` in dialogs, as
`tests/shell/dialogs/focus-return.test.mjs` does. No test uses the clipboard or a native dialog. Reading a highlight:
`[role="option"][data-active]`; state: the root's `data-state`.

**New `integration-test/tests/editors/links/link-dialog-dropdowns.test.mjs`** (helpers of `./helpers.mjs`; open Edit Link by right click and
`link-edit`):

| Test | Steps | Fails today because |
|---|---|---|
| "Typing in the target list highlights a listed row and Enter picks it" (B2) | Choose "HTML Preview"; click the field; type `json`; Enter; expect "JSON Grid" | row 5 keeps the index; nothing is highlighted, Enter does nothing |
| "The highlight follows the query and Arrow Down starts from it" (B2) | Choose "Browser"; click; type `pre`; "Markdown Preview" is active, `aria-activedescendant` equals its id; ArrowDown: "HTML Preview"; type to `prezz`: none, no attribute; Backspace to empty: "Browser" | "SVG Preview" is active; no attribute |
| "Typing in a closed field replaces the label" | Pick a value (list closed, focus stays); press `j`; input value is `j`, "JSON Grid" active | value is the old label plus `j`, no row |
| "Tab passes the dialog fields without opening a list" (B12) | Collection with categories and tags; click the URL input; Tab three times; after each no visible `[role="listbox"]` | category and target open on focus |
| "Arrows and Escape open and close from the keyboard" | Tab to category and to target; ArrowDown opens, Escape closes (dialog stays); on the target Enter opens too | guard (the first assert, "closed after Tab", fails today) |
| "A context menu on the target field does not reopen it" (B12) | Choose a value; right click the input; wait for the menu; Escape; focus is on the input and `data-state` stays `closed` | the restored focus opens the list |
| "A context menu on the category field does not reopen it" (B12) | Click; Escape; right click; Escape; `closed` | same |
| "Ctrl+Enter on a closed target field saves" | Choose a value; Control+Enter; dialog closed, file holds the target | the field reopens and/or the key is taken by the Select; dialog stays |
| "The tag suggestions scroll with the highlight" (B6 a) | 20 tags; click the tags input; ArrowDown 15 times; the active `suggestion-row` rect lies inside its popover | the list never scrolls |
| "Space opens a closed target list without a query" | Choose a value; press Space; all options listed, the value unchanged, the chosen row active; Escape, the dialog stays | value is the old label plus a space, no row (guard: also that one Space is not typed) |
| "Enter and Escape on a closed category field belong to the dialog" | Tab into the category; no list; Enter: still no list, dialog open; Escape: dialog closed | focus opens the list; Escape only closes it |
| "Tab after picking a tag by mouse closes the list" (B6 b) | Click the tags input; click a row; click the input again; hover the title (no hovered row); Tab; `data-state="closed"` | the blur returns early with `open` true |

The "B12" tests bring focus back with the app's own context menu (`captureFocus` / `restoreFocus`), so no second program is needed.

**Other new tests:**

- `integration-test/tests/boards/toolbar/values.test.mjs`, "toolbar: a disabled select option cannot be chosen": add
  `{ value: "gone", label: "Gone", disabled: true }` as the first option of `view` in
  `fixtures/boards/toolbar-values/board/index.html`. Open the list (selected "All"): hovering "Gone" does not give it `data-active`;
  clicking it (`force`) keeps the list open and sends no event; ArrowUp and Home stay on "All". Type `o`: "Open" is active, ArrowUp stays,
  Enter sends `view = "open"`. Fails today: "Gone" is enabled, highlighted and chosen.
- `integration-test/tests/shell/tabs/tabs.test.mjs`, "The filter of the new page list highlights the first match": open with the split
  caret, type `e` in `editor-categories-filter`, the first row has `data-active`; ArrowDown moves to the second; typing again returns to the
  first. Fails today: no row is marked after typing.
- `integration-test/tests/boards/bridge/board-multiselect-setting.test.mjs`, "Searching a multiselect setting highlights a match": add one
  `multiselect` setting (options Alpha, Beta, Gamma) to `fixtures/boards/toolbar-values/board/board-manifest.json`; trust, open its
  Settings section, click the field, type `mm` in the search box; Gamma has `data-active`, no value written. Fails today: no highlight.
  (Not `bridge-board`: `board-text-setting.test.mjs` selects the section's only reset button.)

**Existing tests:** no expectation changes ("A tag typed just before Save" presses Escape on an open list with no match, which is still
consumed). Every dropdown interaction in the suite uses click or `type` (link operations, Log View select,
board toolbar values, the catalog publish helpers, translate). Run once after the change: `editors/links/link-operations` ("A tag typed just
before Save is saved", "Tab closes the target list of the link dialog", "A category has one form"), `boards/toolbar/values`, and the Log
View select test.

Not covered by a UI test: `section` rows and promise items. No path in the app passes them.

## Concerns (resolved)

1. **The design's "a cell editor / add tag asks for the open list":** no such caller exists. Only the public `openList()` on the models.
2. **The design says the setters and `resizable` go "if nobody but a story uses them":** the setters are used by
   `MultiSelectView.syncList`; they still go, replaced by one `update()`. `resizable` of `Select` / `MultiSelect` is story-only and goes.
   `Popover`'s own `resizable` is then story-only too; it stays (not part of this finding).
3. **Board `disabled` options** were dropped by the normalizer; fixed here (section above).
4. **Order:** US-2621 comes first. It deletes the `outsideClickIgnoreSelector` values that only name the anchor, `PathInput`'s included.
5. **`MultiSelect` now also opens on ArrowUp / PageUp / PageDown, and `Select` on Space**, a consequence of one key rule.
6. **Risk:** the `select()` on first edit acts on the real input. In the smoke test use a layout with AltGr and dead keys, and one IME.

## Acceptance criteria

- [x] No dropdown or suggestion list opens because of focus alone. A `Select` / `MultiSelect` opens by click, typing, arrows, Enter or Space; a
  `PathInput` by click, typing or arrows, and it leaves Enter and Escape on a closed field to its host.
- [x] A board's `disabled` select option is shown disabled and cannot be highlighted or chosen.
- [x] While filtering, the highlighted row is listed, choosable and visible, and Enter chooses it; the `Select` input names it in
  `aria-activedescendant`.
- [x] Tag and category suggestions scroll with the highlight and close when focus leaves.
- [x] `Autocomplete`, `dropdown-focus.ts`, `_suppressFocusOpen`, `rootRef` / `setRootRef`, `SelectItemsResult`, `PathInputModel.init()` are
  gone; `data-type`, `data-id`, `aria-controls` and the DOM structure are as before.

## Test results

Before = unfixed code, after = implemented. All run one test at a time or by a `US-2622` name filter, 0 skipped.

| Test | Before | After |
|---|---|---|
| link-dialog-dropdowns: highlight + Enter; follows the query; typing replaces the label; Tab; arrows and Escape; Ctrl+Enter; tag scroll; Space; Enter/Escape on category; Tab after a mouse pick (11 tests) | fail for the reason in the table above (arrows and Escape fails on its first assert) | pass |
| link-dialog-dropdowns: context menu on target / category (2 tests) | pass: US-2621 had already added the `isRestoringFocus()` checks, so these are guards | pass |
| toolbar: a disabled select option cannot be chosen | fail (the row is enabled and highlighted) | pass |
| tabs: the filter of the new page list highlights the first match | fail (no row marked) | pass |
| board-multiselect-setting: highlights a match, Enter chooses it | fail (no highlight) | pass |
| Existing: "A tag typed just before Save", "Tab closes the target list", "A category has one form", `boards/toolbar/values` (6), "Log View select dialog" | not run | pass |

`npm run typecheck` and `npm run lint` exit 0. Live check in the dev app: screenshots and DOM dumps of a closed and open dropdown
(Edit Link, Settings language, a board multiselect setting, a board toolbar select) before and after. Same element structure and
look; the only differences are `aria-activedescendant` on an open `Select` input and the greyed disabled board option.

Not verified: AltGr, dead keys and IME on a closed `Select` (concern 6), the Storybook pages.

## Changes to the plan

- **Enter and arrows in the MultiSelect search box.** The search input is outside the list element, so keys never reached the list
  and the highlight could not be chosen. `MultiListBoxView` now forwards ArrowUp / ArrowDown / PageUp / PageDown / Enter from the
  search box to the list model.
- **`PathInput` popover:** the `outsideClickIgnoreSelector` that only named the anchor is deleted (US-2621 left it for this task).
- **`SelectModel` with an async source:** replacing `items` clears the highlight while loading.
- `assets/guides/agents/boards/bridge-versions.md` has the 1.91.0 line.
- A highlighted label is written with non-breaking spaces; the new tests normalize them.

## Files changed

| File | Change |
|---|---|
| `src/renderer/uikit/shared/dropdown-field.ts` | New: `DropdownFieldView`, `applyDropdownRoot` |
| `src/renderer/uikit/shared/dropdown-focus.ts` | Deleted |
| `src/renderer/uikit/shared/list-navigation.ts` | `canChooseRow`, `highlightAfterQuery` |
| `src/renderer/uikit/shared/pooled-row-host.ts` | Comment |
| `src/renderer/uikit/Select/{SelectView,SelectModel,SelectProps}.ts`, `Select.story.ts` | Helper, highlight, removals |
| `src/renderer/uikit/MultiSelect/{MultiSelectView,MultiSelectModel}.ts`, `MultiSelect.story.ts` | Helper, removals |
| `src/renderer/uikit/MultiListBox/{MultiListBoxView,MultiListBoxModel}.ts` | Setters removed, highlight |
| `src/renderer/uikit/ListBox/{ListBoxModel,ListBoxView}.ts` | `canChooseRow`, `listRowId`, scroll on query |
| `src/renderer/uikit/Input/InputView.ts` | `aria-activedescendant` |
| `src/renderer/uikit/PathInput/{PathInputModel,PathInputView,PathInputProps}.ts`, `PathInput.story.ts` | B6, opens on request, Escape, removals |
| `src/renderer/uikit/TagsInput/TagsInputView.ts`, `src/renderer/editors/link-editor/EditLinkDialog.ts` | `onBlur` value is always a string |
| `src/renderer/editors/board/chrome/board-chrome-protocol.ts`, `BoardToolbarControls.ts`, `src/ipc/board-bridge/ui-catalog.ts` | Disabled select options |
| `src/shared/board-bridge-version.ts`, `assets/guides/agents/boards/toolbar-and-footer.md` | 1.91.0 |
| `src/renderer/uikit/Popover/PopoverView.ts` | Unused setters removed |
| `src/renderer/uikit/Autocomplete/*` | Deleted |
| `src/renderer/editors/storybook/storyRegistry.ts` | Story removed |
| `src/renderer/ui/tabs/EditorCategoriesPopoverView.ts` | Highlight after filtering |
| `src/renderer/uikit/CLAUDE.md`, `doc/architecture/key-files/ui-theme.md` | Documents |
| `assets/guides/agents/boards/bridge-versions.md` | 1.91.0 line |
| `integration-test/tests/editors/links/link-dialog-dropdowns.test.mjs` | New |
| `integration-test/tests/boards/bridge/board-multiselect-setting.test.mjs` | New |
| `integration-test/tests/shell/tabs/tabs.test.mjs` | One test added |
| `integration-test/tests/boards/toolbar/values.test.mjs` | One test added |
| `integration-test/fixtures/boards/toolbar-values/board/{board-manifest.json,index.html}` | Multiselect setting, disabled option |

**No change needed:** every other caller in the users table, `ListBox/ListItemView.ts`, `Popover/PopoverModel.ts`,
`shared/focus-restore.ts`, `shared/list-filter.ts`, `Dialog/*`, `DataGrid/*`, all CSS of the remaining components, the other user guides.
