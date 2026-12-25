# US-2624: Checkbox, buttons and text fields with the keyboard

Epic: [EPIC-283](../../epics/EPIC-283.md). Findings: UI2-B3, UI2-B9, UI2-B19 and the emptied-`Textarea` placeholder item of
[10-uikit-shell.md](../../reviews/code-review-2026-12-24/10-uikit-shell.md).

## Goal

Every checkbox can be reached and toggled with the keyboard, every `Button` / `IconButton` shows where the keyboard is, and
a `Textarea` paste is undoable and keeps its placeholder behaviour. Mouse users see no change.

## Background (verified in the current code)

### Checkbox

`CheckboxView` (`src/renderer/uikit/Checkbox/CheckboxView.ts`) is a `<label>` with an icon span and a children span, only a
`click` listener, `data-type`, `data-name`, `data-checked` (`"true"`/`"false"`; `checked` is a boolean, never mixed) and
`data-disabled`. No `role`, `aria-*`, `tabindex` or key handling. `handleClick` does nothing when the caller passes
`onClick` (no caller does) or is disabled; otherwise `preventDefault()` + `onChange(!checked)`. `Checkbox.css` has no focus
rule. `SwitchView` is a real `<button>` with `role`/`aria-checked`.

**Creation sites: 13 `new CheckboxView` (the report says 12).** `Checkbox.story.ts` also renders the view in Storybook.

| # | Site (file, symbol) | Parent / surroundings | Re-render behaviour |
|---|---|---|---|
| 1 | `components/catalog-publish/CatalogPublishDialogView.ts`, file rows | inside a row `<label class="catalog-publish-file-row">`; no row handler; `DialogView` (Escape, Tab trap) | **whole body rebuilt on state change** |
| 2 | same file, `pullRequest` | dialog body | **rebuilt** |
| 3 | `editors/about/AboutGuideBrowserView.ts`, `showAgentGuidesToggle` | sibling above the guide `TreeView`, not in it; container padding `xxl` | updated in place |
| 4 | `editors/grid/components/CsvOptions.ts` | `PopoverView` content | updated in place (`syncState`) |
| 5 | `editors/log-view/items/CheckboxesDialogView.ts` | log entry, list panel `paddingX md / paddingY sm`, `overflowY auto` | updated in place; all disabled once resolved |
| 6 | `editors/mcp-inspector/ToolArgForm.ts`, `createControlView` | argument form | updated in place |
| 7 | `editors/settings/fields/BoardSettingFields.ts`, `BoardCheckboxField` | settings row | updated in place |
| 8 | `editors/settings/fields/CheckboxField.ts` | settings row | updated in place |
| 9 | `editors/settings/sections/MicrophoneAudioSection.ts`, `cleanCheckbox` | settings row | updated in place |
| 10 | same file, `renderProfile` `enabled` (notch) | settings row | **released and recreated by its own `onChange`** |
| 11 | `editors/storybook/PropertyEditor.ts` | property row | updated in place |
| 12 | `ui/dialogs/LibrarySetupDialogView.ts` | `DialogFrameView` body; Enter submits only from a text input | updated in place |
| 13 | `ui/dialogs/TreeTransferConflictDialogView.ts` | `DialogFrameView` body, `cancelOnBackdrop` | updated in place |

No site is inside a virtual list row that the keyboard drives, or in a `MultiListBox` row (`ListItemView` draws its own
`data-part="check"` icon; `MultiListBoxView` draws its own select-all `div`). So every new tab stop is wanted. In a log view
the checkboxes of a pending dialog become tab stops, like its buttons already are. None has a parent with a key handler that
uses Space. Enter does not toggle (native checkbox behaviour) and `isDialogSubmitKey` ignores a focused label.

Nested label (site 1): the outer `<label>` has no labelable descendant, so it forwards no click. One press is one change.

**Focus loss on rebuild** (becomes visible once a checkbox can hold focus):

- `CatalogPublishDialogView.render()` restores focus with `querySelector('[data-name="<active>"]')`. All file checkboxes
  share `names.file`, so focus would jump to the first row after Space.
- `MicrophoneAudioSection.renderProfile()` releases the notch checkbox; focus would fall to `<body>`.

### Agent-facing contracts

- `automation/snapshot.ts` lists `checkbox` in `INTERACTIVE_ROLES`: our checkboxes will now appear as
  `checkbox "<label>"` with state and ref instead of plain text.
- `automation/locator-reads.ts` `checkedState` accepts `role="checkbox"` + `aria-checked`, so `isChecked` starts to work.
  `check`/`uncheck` (`locator.ts`) stay native-input only; agents keep using `click`.
- `data-type`, `data-name`, `data-checked`, `data-disabled` do not change. Existing tests read them.
  `doc/architecture/ui-element-contract.md` needs no change.

### Focus ring

Every CSS rule that concerns the focus of a `Button` / `IconButton` / `SplitButton`, or an outline on a button-like control:

| File | Selector | Action |
|---|---|---|
| `uikit/Button/Button.css` | `[data-type="button"] { outline: none }` | keep, **add** `:focus-visible` rules |
| `uikit/IconButton/IconButton.css` | `[data-type="icon-button"] { outline: none }` | keep, **add** `:focus-visible` rule |
| `uikit/SplitButton/SplitButton.css` | none; its halves are `Button`/`IconButton` | no change |
| `uikit/Dialog/Dialog.css` | `.dialog-shell [data-type="button"]:focus` | **keep** (see below) |
| `editors/settings/settings.css` | `[data-type="icon-button"][data-part="create"]:focus-visible` | **delete** (local copy) |
| `editors/settings/settings.css` | `…[data-part="actions"]:has(> [data-type="icon-button"]:focus-visible)` | keep (reveals actions, not a ring) |
| `editors/settings/settings.css` | `[data-type="settings-theme-option"] > [data-type="panel"]:focus-visible` | keep (not a button component) |
| `components/pipe-status/PagePipeStatusView.css` | `[data-type="page-pipe-status-trigger"]:focus-visible` | keep (own raw button) |
| `ui/app/HeaderQuickSettingsPopover.css` | snip-row and theme-tile `:focus-visible` | keep (own raw buttons) |
| `editors/browser/views/BrowserTabsPanel.css`, `editors/tools-hub/EditorCategoryColumnListView.css`, `SiteExtensionsTab.css` | own raw elements | keep |

`Tag`, `Slider`, `Switch` and `HelpIcon` use `--color-border-active` (`HelpIcon`: `currentColor`). The new rings use the same
token. Contrast of that token against the fills a ring can sit on (computed from `theme/themes/*.ts`), and of
`--color-text-selection` against `--color-bg-selection` for the primary button:

| Theme | bg-default | bg-dark | bg-light | primary (text-selection on bg-selection) |
|---|---|---|---|---|
| default-dark | 3.65 | 3.94 | **2.88** | 4.53 |
| light-modern | 6.31 | 5.94 | 5.68 | 6.31 |
| monokai | 9.01 | 10.04 | 6.64 | 8.64 |
| persephone | 7.06 | 7.93 | 6.33 | 4.72 |
| persephone-light | 4.59 | 4.11 | 3.85 | 4.72 |
| quiet-light | 3.59 | 3.05 | 3.28 | 13.91 |
| solarized-dark | 4.08 | 4.56 | 3.53 | 3.41 |
| solarized-light | **2.63** | **2.31** | **1.95** | 8.01 |

Below 3:1: `solarized-light` (all three) and `default-dark` on `bg-light`. In many themes `border-active` equals
`bg-selection` (1.00), which is why the primary button needs the other token when the ring is drawn inside it. Custom themes
derive `border-active` with `ensureContrast(accent, background, 3)` (`theme/custom-theme.ts`).

**When Chromium matches `:focus-visible` on a button** (browser heuristic; test 7 verifies the mouse case):

- mouse click: no;
- `element.focus()` after a mouse-made focus: no; after keyboard focus, or when a text field (always focus-visible) had the
  focus: yes; with no earlier interaction: yes;
- a key pressed while a mouse-focused button still has focus (Escape to close what it opened): yes. That is keyboard use,
  and the same as `Tag` and `Switch` today.

So a mouse user who opens and closes with the mouse sees no ring. The first focus of a dialog after a mouse click does not
match; that is why `Dialog.css` rings its buttons on `:focus`. That rule keeps today's look in dialogs and is not a local
copy of the new rule. It stays unchanged; its specificity (0,3,0) wins over the new rules (0,2,0), so dialog buttons keep
the outward ring (1px offset, visible on the footer, also for the primary button).

### Textarea

`TextareaView` (`uikit/Textarea/TextareaView.ts`) is a `contenteditable="plaintext-only"` div.

- `handlePaste` calls the `onPaste` hook, then always `preventDefault()`s and inserts a text node through
  `Range.insertNode`. Undo does not see it. `singleLine` removes `\n` only. An image-only paste deletes the selection.
- `handleInput`: when `singleLine` and `innerText` contains `"\n"` it assigns `innerText`. An emptied field reads `"\n"`
  (the `<br>` Blink leaves), so deleting all text also rewrites the DOM and breaks undo.
- Placeholder: `[data-type="textarea"]:empty::before`. A leftover `<br>` defeats `:empty` (multi-line fields).
- No `maxLength` or other limit exists. No caller passes `onPaste`.
- Users: `CatalogPublishDialogView` (notes), `EditLinkDialogView` (title, single), `PromptsPanel`, `ResourcesPanel`,
  `ToolArgForm` (mcp-inspector), `MnemeRootEditorView` (query), `BoardSettingFields` (`BoardMultilineField`),
  `TextListField` (single; used by `FileSearchSection`), `VideoView` (URL, single), `CommitDialogView`,
  `OpenUrlDialogView`, `Textarea.story.ts`. None needs a change.

What the browser's own paste does in a `plaintext-only` host (Blink behaviour, not provable by a synthetic test): HTML
content inserts only its `text/plain`; an image alone inserts nothing; `\r\n` and `\r` are normalised to `\n`
(`CreateFragmentFromText`); long text is inserted as one undo step with no limit; an `input` event
(`insertFromPaste`) follows, so `onChange` fires once; Ctrl+Z / Ctrl+Y work.

## Implementation plan

### Step 1: Checkbox

- [x] `uikit/Checkbox/CheckboxView.ts`
  - constructor: `this.iconHost.setAttribute("aria-hidden", "true")`.
  - `applyProps`: add
    ```ts
    this.root.setAttribute("role", "checkbox");
    this.root.setAttribute("aria-checked", String(checked));
    if (disabled) this.root.setAttribute("aria-disabled", "true");
    else this.root.removeAttribute("aria-disabled");
    // A disabled box keeps a tabindex, so it does not drop the focus it holds while work runs.
    this.root.tabIndex = disabled ? -1 : 0;
    ```
  - `onMount`: `this.listen(this.root, "keydown", this.handleKeyDown);`
  - new handler; Space goes through the click path, so `disabled` and a caller `onClick` behave as for the mouse:
    ```ts
    private readonly handleKeyDown = (event: KeyboardEvent): void => {
        if (event.key !== " " || event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey) return;
        event.preventDefault(); // no page scroll, also while the key repeats
        if (!event.repeat) this.root.click();
    };
    ```
  - The value stays controlled: nothing writes `aria-checked` except `applyProps`.
  - Accessible name: from the children text (`role="checkbox"` takes its name from content).
- [x] `uikit/Checkbox/Checkbox.css`:
  ```css
  [data-type="checkbox"] { border-radius: var(--radius-sm, 3px); }   /* into the existing root rule */
  [data-type="checkbox"]:focus-visible { outline: 2px solid var(--color-border-active, currentColor); outline-offset: 0; }
  ```
  The ring is outward because the control has no padding; every site has at least 2px around it (check sites 5 and 11 live).

### Step 2: keep the focus across rebuilds

- [x] `components/catalog-publish/CatalogPublishDialogView.ts`, `render()`: remember the position among same-named elements.
  ```ts
  // before
  const active = … ? document.activeElement.dataset.name : undefined;
  const next = this.root.querySelector<HTMLElement>(`[data-name="${active}"]`);
  // after
  const activeIndex = active
      ? [...this.root.querySelectorAll(`[data-name="${active}"]`)].indexOf(document.activeElement as HTMLElement) : 0;
  // (computed before clearChildren())
  const next = this.root.querySelectorAll<HTMLElement>(`[data-name="${active}"]`)[activeIndex];
  ```
- [x] `editors/settings/sections/MicrophoneAudioSection.ts`, `renderProfile()`: before releasing views,
  `const refocus = host.contains(document.activeElement) && (document.activeElement as HTMLElement).dataset.type === "checkbox";`
  after `host.append(enabledRow)`: `if (refocus) enabled.root.focus();`.

### Step 3: focus ring

- [x] `uikit/Button/Button.css` (same `@layer uikit`, after the variant rules). The inset offset cannot be cut by a
  container and moves nothing:
  ```css
  [data-type="button"]:focus-visible { outline: 2px solid var(--color-border-active, currentColor); outline-offset: -2px; }
  /* The accent fill equals the ring colour in most themes. `:where` keeps the Dialog.css rule stronger. */
  [data-type="button"]:where([data-variant="primary"]):focus-visible { outline-color: var(--color-text-selection, currentColor); }
  ```
- [x] `uikit/IconButton/IconButton.css`:
  ```css
  [data-type="icon-button"]:focus-visible { outline: 2px solid var(--color-border-active, currentColor); outline-offset: -2px; }
  ```
- [x] `editors/settings/settings.css`: delete the `[data-type="icon-button"][data-part="create"]:focus-visible` block.

### Step 4: Textarea

- [x] `uikit/Textarea/TextareaView.ts`
  - replace `handlePaste`:
    ```ts
    /** The browser pastes into a multi-line field. A single line is inserted by command, so that Ctrl+Z takes it back. */
    private readonly handlePaste = (event: ClipboardEvent): void => {
        this.props.onPaste?.(event);
        if (event.defaultPrevented || !this.props.singleLine) return;
        event.preventDefault();
        const text = (event.clipboardData?.getData("text/plain") ?? "").replace(/[\r\n]+/g, "");
        if (text) document.execCommand("insertText", false, text); // fires `input`, which reports the value
    };
    ```
  - `handleInput`: strip the trailing placeholder newline **before** testing, so an emptied field is not rewritten:
    ```ts
    private readonly handleInput = (): void => {
        let text = innerTextToString(this.root.innerText);
        if (this.props.singleLine && text.includes("\n")) {
            text = text.replace(/\n/g, "");
            this.root.innerText = text;
        }
        this.syncEmpty();
        this.props.onChange?.(text);
    };
    /** `:empty` fails on the `<br>` that the browser leaves in an emptied field. */
    private syncEmpty(): void {
        toggleAttr(this.root, "data-empty",
            this.root.textContent === "" && this.root.getElementsByTagName("br").length <= 1);
    }
    ```
  - `applyProps`: call `this.syncEmpty()` after the value sync block. Do not add a DOM rewrite there (it resets undo).
- [x] `uikit/Textarea/Textarea.css`: `[data-type="textarea"]:empty::before` → `[data-type="textarea"][data-empty]::before`.
- [x] Before editing the placeholder code, run test 10 on the unchanged source. If it passes, the placeholder is not broken:
  leave `data-empty` and the CSS out (keep the `handleInput` change).

### Step 5: tests

New module `integration-test/tests/shell/keyboard-controls/keyboard-controls.test.mjs`. Keys are trusted CDP keys
(`window.screen.pressKey`, no `target`, `{ dialog: true }`), as in `shell/dialogs/keyboard.test.mjs`. Each test closes its
dialog and pages and restores the settings it changed.

A real paste needs the system clipboard (`clipboard-stand-in.mjs` replaces only Electron's clipboard in main, not the one
Blink pastes from), so it is not used. Paste tests dispatch
`new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true })` with a `DataTransfer` on the focused
field. Such an event runs our handler but not the browser's paste. It therefore proves the single-line path completely
(including undo), and for multi-line fields only that the view no longer intercepts.

| # | Test name | Steps and assertion | On today's code |
|---|---|---|---|
| 1 | Tab reaches a dialog checkbox and Space toggles it once | Script Library setup dialog (flow of `shell/dialogs/forms.test.mjs`); Tab, Tab from the folder input; focused element is `library-setup-copy-examples` with `role=checkbox`; Space flips `aria-checked` and `data-checked` once; Space again flips back | focus never reaches the checkbox |
| 2 | Space on a checkbox does not scroll the page and a held Space changes it once | Settings, `microphone.clean`: Tab to it (focus the element before it and press Tab); note panel `scrollTop`; Space; dispatch `keydown` with `repeat: true`; one setting change, same `scrollTop`; restore setting | no focus, no change |
| 3 | A snapshot lists a checkbox with its name and state | same dialog; `window.screen.snapshot` contains `checkbox "` + the label; `isChecked` on it returns a boolean | no role; `isChecked` throws |
| 4 | Space on the notch checkbox keeps the keyboard on it (`requires: ["launch"]`) | Settings, microphone notch checkbox; Space; active element is the (new) checkbox; restore `microphone.notches` | no focus |
| 5 | Tab to a button draws a ring that changes no size | Settings page: press Tab until a `button`/`icon-button` outside a dialog has focus; `outlineStyle` `solid`, `outlineOffset` `-2px`, rect equal to the unfocused rect | `outlineStyle` `none` |
| 6 | The close button of a dialog shows the keyboard focus | Open URL dialog, Shift+Tab from the field; focused header `icon-button` has `outlineStyle` `solid` | `none` |
| 7 | A dialog opened and closed with the mouse leaves no ring on its button | click the Settings `Browse` button, click `Cancel`; focus is back on `Browse`, `outlineStyle` `none`; then press Escape: `solid` | the last step fails (`none`) |
| 8 | A paste into a single-line field drops line breaks and Ctrl+Z takes it back | Settings `file-search`, extensions field (`aria-label="Search extensions"`); restore `search-extensions`; caret at end; paste `one\r\ntwo`; text ends with `onetwo`; Ctrl+Z restores; then select all, Backspace, Ctrl+Z restores | `\r` stays; Ctrl+Z does not remove the paste |
| 9 | A multi-line field leaves a paste to the browser | Open URL field with typed text; dispatch paste; `defaultPrevented` is `false`, text unchanged | `defaultPrevented` `true`, text inserted |
| 10 | The placeholder comes back when a field is emptied by hand | Open URL field: type `x`, Backspace; `getComputedStyle(el, "::before").content` is the quoted placeholder; Enter on the empty field: `none`; Ctrl+Z / Backspace back to empty: placeholder again | `none` after the Backspace (measure) |

Added to `integration-test/tests/tools/catalog/publish-release.test.mjs` (git requirement, fixtures of that module):

11. **Space on a publish review checkbox changes that file only and keeps the keyboard on it**: focus the checkbox of a row
    that is not the first, press Space; only that row changes (`readPublishReview`), and `document.activeElement` is still
    inside that row; Space again. Today: the checkbox cannot take focus.

If CDP `Control+z` does not undo in a content-editable field, use `document.execCommand("undo")` (same undo stack).
No existing test expectation changes: `data-checked` readers, checkbox clicks and `screen.type` into textareas behave as
before, the dialog `outline === "solid"` assertions rely on the unchanged `Dialog.css` rule, and no Tab-counting test runs
in a dialog with a checkbox.

Run one at a time: `npm run test:ui -- --area shell/keyboard-controls --test "<name part>"` (test 11:
`--area tools/catalog --test "publish review checkbox" --with git`). Then `npm run typecheck` and `npm run lint`.

### Step 6: live smoke

- [x] Tab through Settings in a dark theme and in `solarized-light`; toolbar, sidebar and split-button rings are visible and
  not cut; the 14px split caret ring is acceptable.
- [ ] Checkbox ring is not clipped in a log-view checkbox dialog (verified) and in Storybook's property editor (not checked).
- [x] Empty textarea with focus after Backspace: the caret stays at the start of the field. If it sits after the placeholder,
  give `[data-empty]::before` `position: absolute` (with `position: relative` on the root) and re-run test 10.
- [ ] Real paste (by the user): HTML text into the commit message and Ctrl+Z.

## Concerns / Open questions (resolved)

1. **Low contrast in two places** (`solarized-light`; `default-dark` on `bg-light`). Decision: use `--color-border-active`
   like the other rings, 2px wide. A new token or a changed `border-active` would alter eight themes and every input border
   that mouse users see. Improving those two palettes is a separate theme change, for the user to decide.
2. **A key press after a mouse click shows the ring** (Chromium). Accepted: it is keyboard use; `Tag`, `Switch` do the same.
3. **Multi-line paste cannot be proven without the system clipboard.** Test 9 plus the manual check.
4. **Single-line paste uses `document.execCommand`** (deprecated API, but the only one that keeps native undo).
5. **US-2621** changes popover focus. A clicked checkbox in the CSV options popover now takes focus, so that popover counts as
   focused; this is the intended rule there. No shared file.
6. Out of scope: the `MultiListBox` select-all row (`role="checkbox"`, no tab stop; the list is driven from its search box);
   `forced-colors`; boards' own CSS. Noticed: a publish file row prints its path twice (checkbox children and the `span`);
   the checkbox name comes from its children, so this task leaves it.

## Acceptance criteria

- [x] All 13 checkboxes are reachable with Tab, toggle once per Space, show a ring, and expose `role`, `aria-checked`,
  `aria-disabled` and a name; mouse behaviour and `data-*` are unchanged.
- [x] Focus stays on the toggled checkbox in the publish dialog and in the microphone notch row.
- [x] Every `Button`, `IconButton` and `SplitButton` half shows a ring under keyboard focus; no size change; no ring after
  mouse-only use.
- [x] A paste in a `Textarea` can be undone; a single-line field gets no `\r` or `\n`.
- [x] The placeholder shows again after a field is emptied.
- [x] Tests 1-11 pass; `npm run typecheck` and `npm run lint` pass.

## Test results

2026-12-25, dev target. "Before" is the unfixed code.

| # | Test | Before | After |
|---|---|---|---|
| 1 | Tab reaches a dialog checkbox | fail: focus lands on Cancel | pass |
| 2 | Settings checkbox, no scroll, held Space | fail: not reached with Tab | pass |
| 3 | Snapshot lists a checkbox | fail: no checkbox role | pass |
| 4 | Notch checkbox keeps the keyboard | fail: not reached with Tab | pass |
| 5 | Button ring changes no size | fail: no outline | pass |
| 6 | Dialog close button ring | fail: no outline | pass |
| 7 | No ring after mouse use | fail at the last step (Escape): no outline | pass |
| 8 | Single-line paste and undo | fail: the `\r` stays | pass |
| 9 | Multi-line paste left to the browser | fail: `defaultPrevented` | pass |
| 10 | Placeholder comes back | fail: `none` after Backspace | pass |
| 11 | Publish review checkbox | fail: cannot take focus | pass |

`npm run typecheck` and `npm run lint` exit 0. The 13 checkbox sites were not driven one by one: the behaviour is in
`CheckboxView`; tests cover the library setup, Settings, notch and publish sites.

## Changes against the plan

- The computed `outline-offset` is snapped to device pixels (-1.6px at 125 %), so test 5 asserts an inward offset.
- Primary button: the ring has `outline-offset: -3px`. At -2px the white ring of `light-modern` sat on the button edge
  and merged with the white page.
- Placeholder: the `<br>` of an emptied field sat behind the placeholder, and so did the caret. The placeholder is
  `position: absolute` only while that `<br>` exists (`[data-empty]:has(> br)`), so an untouched field keeps its height.
  Test 10 also asserts the caret line starts at the left.
- Test 11 also asserts that the publish dialog's scroll body cannot cut a checkbox ring.
- Not checked: Storybook's property editor, and a real clipboard paste (user).

## Files changed

| File | Change |
|---|---|
| `src/renderer/uikit/Checkbox/CheckboxView.ts` | role, ARIA, tab stop, Space |
| `src/renderer/uikit/Checkbox/Checkbox.css` | ring |
| `src/renderer/components/catalog-publish/CatalogPublishDialogView.ts` | restore focus to the same row |
| `src/renderer/editors/settings/sections/MicrophoneAudioSection.ts` | keep focus on the rebuilt notch checkbox |
| `src/renderer/uikit/Button/Button.css` | ring |
| `src/renderer/uikit/IconButton/IconButton.css` | ring |
| `src/renderer/editors/settings/settings.css` | delete the local ring copy |
| `src/renderer/uikit/Textarea/TextareaView.ts` | paste, input, `data-empty` |
| `src/renderer/uikit/Textarea/Textarea.css` | placeholder selector |
| `integration-test/tests/shell/keyboard-controls/keyboard-controls.test.mjs` | new, tests 1-10 |
| `integration-test/tests/tools/catalog/publish-release.test.mjs` | test 11 |

**No change needed:** `Dialog.css`, `DialogView.ts`, `DialogFrameView.ts`, `dialog-keys.ts`, `SwitchView`, `SplitButton*`,
the other 11 checkbox sites, all `TextareaView` users, `MultiListBox*`, `ListItem*`, `automation/*`, theme files.
