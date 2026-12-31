> Area report of the [review of 2026-12-31](../ui-kit-review-2026-12-31.md), written by one reviewer. The scripts it names were temporary and aren't in the repository.

# Review across all areas (CROS)

## 1. Verdict

The two kinds of views fit together well. I followed every kit class that Persephone makes: each has one owner, popovers and menus are disposed with it, and I found no leak and no view disposed twice.
Escape with several layers open works, because all of it goes through one stack and Persephone's own handlers ask that stack. The names promised to agents are still there.
The worst new behaviour is in dialogs: Enter in any one-line field now presses the main button, also in "Publish", where it pushes to a remote repository.
The most frequent fault has one root: the kit takes "the page gave this option" for "this option has changed", while Persephone's views always give all of them.
The kit is good enough to become a library for boards, but a few conventions should be made equal before boards have copies of it (R3 to R5).

Paths: `P:` is `C:\projects\persephone\src\renderer`, `K:` is `C:\projects\persephone-ui-kit\packages`. My test scripts are in `t/` (happy-dom, no layout).

## 2. Bugs

### CROS-B1: Enter in a field of the publish dialog publishes at once
- **Severity:** Medium, the first one to repair: it writes to a remote repository and can't be taken back.
- **Certainty:** Reproduced for the kit's `Dialog` (`t/b.test.ts`; happy-dom doesn't know the selector `:enabled`, so I replaced it there by `:not([disabled])`). The way from Persephone's dialogs is Traced.
- **Where:** `K:core/src/components/dialog/Dialog.ts` (`onKeyDown`, last lines: it clicks `[data-variant="primary"]:enabled`), `P:controls/DialogFrameView.ts:113-121` (`onMount`: only a dialog *with* `onSubmit` handles Enter),
  `P:components/catalog-publish/CatalogPublishDialogView.ts:55` (no `onSubmit`, main button "submit").
- **Cause:** In the old `DialogFrameView`, Enter did something only when the dialog had `onSubmit`; the old publish dialog had nothing for Enter at all. The comment at `onSubmit` still says so. The kit's dialog does it always.
  No task document names the change.
- **What it changes:**
  - Publish, push and release of a board, tool or site extension: Enter in the version, the message, the git name or e-mail sends it. So does Enter on the closed select of the catalog source.
  - Commit dialog: Enter in branch, author or e-mail commits (or does the first action that is offered). Before it was Ctrl+Enter only (`P:api/dialogs/CommitDialog.ts:47`).
  - Edit Link: Enter in a one-line field saves and closes. Before: Ctrl+Enter.
  - Translate: Enter on a closed select of a language starts the translation.
- **How to see it:** Open "Publish" on a board, type a version, press Enter. (Don't try it with a real catalog.)
- **Fix:** In `DialogFrameView.onMount`, listen on the body also without `onSubmit`, and call `preventDefault()` for `isSubmitKey`. The kit's rule is good for a library and stays. If Enter is wanted in Edit Link, give it `onSubmit`.
  A dialog that sends something out should never get one.

### CROS-B2: Lists, trees and open selects jump when anything on the page changes (one root, many places)
- **Severity:** Medium. **Certainty:** Reproduced in the kit's classes (`t/a.test.ts`), callers Traced. Parts of it are also in APPS-B3 and KCOR-B1; here is the whole of it.
- **Where:** `"value" in changes` in `K:core/src/components/list/ListBase.ts` (`onUpdate`), `K:core/src/components/tree/Tree.ts` (`onUpdate`), `K:advanced/src/components/tab-list/TabList.ts` (`onUpdate`); `K:core/src/components/select/SelectBase.ts`
  gives its open list all props, with `value`, at *every* `update`, also at `update({ disabled: false })`.
- **What the scripts show:** after an update with the same `value` a list puts the keyboard back on the selected row (row 6 to 1) and scrolls there; a branch that the user closed around the selected item opens again;
  an open select loses the row that the arrows had reached (5 to 1); a tab list scrolls to the selected tab.
- **Callers that give the same value at unrelated changes:** `P:editors/browser/views/BrowserTabsPanel.ts:45` (each change of any tab), `P:editors/mcp-inspector/ToolsPanel.ts:51` (each letter of an argument),
  `P:editors/link-editor/PinnedLinksPanelView.ts:85`, `P:components/file-list/FileListView.ts:56`, `P:editors/clipboard/ClipboardSecondaryView.ts:314` (each new clipboard entry),
  `P:editors/tools-hub/RepositoryList.ts:25`, `P:ui/sidebar/MenuBarView.ts:217`, `P:editors/link-editor/panels/LinkTagsPanel.ts` and `LinkHostnamesNavigationPanel.ts`, `P:editors/settings/SettingsView.ts:400`;
  with an open select: `P:editors/browser/translation/BrowserTranslationPopoverContentView.ts:50` and `P:editors/board/BoardToolbarControls.ts` (a board that declares its toolbar again).
- **Fix:** once, in the kit: see R1. Not in the callers, or it comes back with the next one.

### CROS-B3: Three texts of the kit are English in every language
- **Severity:** Low. **Certainty:** Traced (all keys of the kit's `texts` compared with the places that set them).
- **Where:** `P:i18n/startup.ts` (the block `texts.… =`) doesn't set `resize`, `selectFound` and `countOfAll` of `K:core/src/texts.ts`.
- **What the user sees:** In the filter of a grid column "Select all found" while searching, and "3 of 20" beside it (`K:av-grid/src/view/ValuesPart.ts:64` uses `selectAll`). A screen reader and a snapshot call every splitter "Resize",
  because no splitter of Persephone has a `label`.
- **Fix:** Add the three. So that the next one isn't missed: R6.

### CROS-B4: The menu of a split button stays open when its main part is pressed
- **Severity:** Low. **Certainty:** Traced.
- **Where:** `P:controls/SplitButtonView.ts:82` (`this.menu.toggle(this.root)`), `K:core/src/floating/Floating.ts` (`holds`, `opener`).
- **Cause:** The menu is opened at the whole split button, so a press anywhere on it counts as a press on its opener and doesn't close it.
- **How to see it:** Git Tree, open the arrow beside Pull, click Pull: it pulls, and the menu stays above the page.
- **Fix:** Give the menu `button: this.caret.root` when there is no `onOpenMenu`. The kit then stands it at the split button by itself (`buttonAnchor`), and sets `aria-haspopup` and `aria-expanded`, so three lines of the view go too.

### Seen by others too, with more places
- **A splitter that is updated while it is dragged (APPS-B4):** the same comparison `if (x !== this.splitter.size) this.splitter.update(...)` is also in `P:editors/link-editor/LinkBody.ts:273`,
  `P:editors/git-tree/CommitDiffPanel.ts:160` and `P:editors/tools-hub/SearchRepositoriesLayoutView.ts:115`. One more reason to repair it in `Splitter` and not in the pages.
- **A choice that failed stays in the select (APPS-B7, KCOR-B8):** confirmed for `P:editors/base/script-panel/ScriptPanelView.ts:306`. I went through the other selects, segmented controls and lists; they are right. The page toolbar and
  the segmented control of the board toolbar already set the old value back.
- **A disposed popover, menu or dialog can be opened, and then stays (KCOR-B12):** Reproduced here too. I found no caller in Persephone that opens one after an `await`, so today it is only a trap.

## 3. Refactoring

### CROS-R1: `View.update` should pass on only what is different
- **Where:** `K:core/src/view.ts` (`update`); all `"x" in changes` in the kit.
- **Problem:** `VanillaView.update` takes all props, the kit's takes a part. Persephone's views have one function `…Props()` and hand its result over each time. That is natural, and boards will do it too.
- **Proposal:** In `View.update`, leave out what is `===` the value in `this.props` before `onUpdate` is called, and don't call it when nothing is left. What a component has changed itself (`props.value` after a choice) still differs, so setting a refused value
  back goes on working. Then two additions: `SelectBase` passes to its open list only what has changed, and `Splitter` keeps a `size` that comes while dragging until the end. New arrays and functions still count as changed, so
  `SegmentedControl` should compare its items (APPS-B5). This is simpler for authors of components than a helper that each has to remember (KCOR-R1); a value whose item comes later (KCOR-B5) needs its own rule in either case.
- **Worth:** P1. **Size:** S to M.

### CROS-R2: `DialogFrameView` says what Enter does
- **Where:** `P:controls/DialogFrameView.ts`. **Problem:** Persephone's rule (only with `onSubmit`) and the kit's rule (always the main button) are both there, and the second one wins silently. `TEXT_INPUT_TYPES` is a copy of `TEXT_INPUTS` in the kit's `Dialog.ts`.
- **Proposal:** The repair of B1, and a sentence at `onSubmit`. Nothing for the kit.
- **Worth:** P1, with B1. **Size:** S.

### CROS-R3: The kit's own CSS variables need a prefix
- **Where:** All stylesheets of the kit. About 40 names without a prefix, among them `--width` (`choice.css`), `--gap` (`splitter.css`), `--tone` (`dot.css`, `progress.css`, `notification.css`, `color-dots.css`), `--level`, `--height`, `--bar`, `--track`, `--top`, `--at`.
- **Problem:** Variables are inherited. A board that has `--width` on any element around a checkbox changes the size of the checkbox, `--tone` around a dot its colour, and it is hard to find out why. Such names are common in pages. Persephone itself
  sets `--gap` around all pages (`P:components/page-manager/AppPageManagerView.css:4`); it does no harm only because a splitter sets its own.
- **Proposal:** `--pk-…` for those that a page may set (`--tone`, `--bar`), and one form for private ones, such as `--_pk-width`. A check in the docs tests that no other name is used.
- **Worth:** P1 as it is breaking later. **Size:** M, mechanical.

### CROS-R4: Every item gets `name`
- **Where:** `MenuItem` and `DialogButton` have `name` (written as `data-name`). `Segment`, `ListItem`, `TabItem`, `StackPanel`, `TagsInput` rows, the parts of `FindBar`, and all components themselves don't.
- **Problem:** So Persephone goes into the kit's DOM: `nameSegments` in `P:view/name-element.ts`, the names in `showItem` of five lists, `stack.root.children[index]` in `P:editors/base/secondary-views/SecondaryViewsView.ts:154-163`,
  `FIND_BAR_PARTS` in `P:editors/markdown/MarkdownBodyView.ts:19`. Boards are tested and driven by agents as well; it is a common wish and not one of Persephone.
- **Proposal:** `name` on every item type with the same comment. For parts, the documented classes are enough.
- **Worth:** P2, before boards have a copy. **Size:** S.

### CROS-R5: Conventions that differ between components
Cheap now, breaking later. In the order of worth:
1. **Nothing selected** is `null` in `List`, `Select`, `SegmentedControl`, the date fields, and `undefined` in `TabList` and `PanelStack`. Take `null`.
2. **`onOpen`** is "the user opened this item" in lists and "it has opened" in popover, menu and dialog. For lists `onOpenItem` would be clear.
3. **Second argument of `onChange`:** the item in `List`, `Select`, `TabList`; an `Event` in `SegmentedControl`; nothing in others. The item everywhere.
4. **`tooltip`** may be a function in `ListItem`, only a text in `Segment`, `TabItem`, `StackPanel`.
5. **`focus()`** is missing in `TabList`, `Breadcrumb`, `FindBar` (its `open` does it), `PanelStack`.
6. **Expanded or open:** `Flyout` has `isExpanded`, `expand`, `collapse`, `onToggle`; all others `isOpen`, `open`, `close`. That may stay, as a flyout is something else, but its page should say so.
7. **What mounts by itself:** popover, menu, dialog and notification do it in the constructor, the others wait for `mount()`. Say it in `docs/extending.md`.
8. **Not exported, though a class outside needs it:** `ListBase`, `Floating` with its `beforeOpen`, `afterOpen`, `onClosed` (used by `PopoverView` and described nowhere), `Suggestions` (see APPS-R3). `Notification` is exported only as a type, and has the name of
   a class of the browser.
- **Worth:** 1 to 4 P2, the rest P3. **Size:** S each.

### CROS-R6: One place for the texts of the kit
- **Where:** `P:controls/control-text.ts`, `kit-advanced.ts`, `kit-dates.ts`, `kit-markdown.ts`, `P:i18n/startup.ts`, `P:shared/i18n/en/uikit`.
- **Problem:** A text of the kit is written in four places by hand, and a missing one is seen by nobody (B3). For the grid it is one object, `appGridTexts()`, with a type.
- **Proposal:** The same for all: `startup.ts` gives an object per package, typed as `Partial<typeof advancedTexts>`, and the `kit-*.ts` files only `Object.assign` it. A small check compares the keys with the kit's and has a list of those that aren't used, with
  the reason (times, limits of dates).
- **Worth:** P2. **Size:** S.

### CROS-R7: The base class `View` lacks three things
- **Where:** `K:core/src/view.ts`.
- **Problem:**
  1. When one cleanup throws, the rest doesn't run (Reproduced): listeners and observers stay. `VanillaView` runs all and throws the first error afterwards.
  2. `own()` after `dispose()` keeps the cleanup for ever; for something attached after an `await` that is a leak without a sign.
  3. A subclass can't ask whether it is mounted or disposed. `Tree.refresh` therefore looks for its own CSS class (`classList.contains("pk-tree")`), and `open()` of a disposed popover works.
- **Proposal:** Run all cleanups; run a late one at once; `protected get isMounted / isDisposed`, used in `Floating.openWith` and `Dialog.open`. Child components can wait: nine places dispose them by hand with `own`, and all are right.
- **Worth:** P2. **Size:** S.

### CROS-R8: Where Persephone works around the kit
| Where | What | Judgement |
|---|---|---|
| `P:controls/PopoverView.ts` | View made when it opens, disposed when it closes, by overriding undocumented methods | **The kit should offer it.** `content` as a function, as `StackPanel.content` has it; `SelectBase`, `Suggestions`, `MaskedField` and `MonthHeader` do the same by hand. When `view(host)` throws in `setOpen`, `isSetting` stays `true`: use `finally` |
| `P:components/file-list/FileListView.ts:71` | `.pk-list-search > input`, to focus and name the search | **The kit:** `list.focus()` goes there already; for the name a documented class is enough. Remove the query for the focus |
| `P:controls/DialogFrameView.ts:103` | Finds a button by its index | **Persephone:** by the `data-name` that it gave |
| `P:editors/env-vars/EnvVarsBodyView.ts:116` | `maxRows: Number.MAX_SAFE_INTEGER` for "as high as its rows" | **The kit:** say that `Infinity` works, and see that the engine takes it |
| `P:controls/kit.css`, first rule | A list of ten places where an `<svg>` of another icon set needs its size | **The kit:** size any `svg` directly in an icon place; every page with its own icons needs it |
| `P:controls/kit.css`, `:has(.pk-splitter[data-dragging]) :is(webview, iframe)` | Frames take the drag away | **The kit,** for `iframe`: boards have frames. `webview` stays here |
| `P:components/page-manager/GroupSplitter.ts` | Has the class of the splitter and its own dragging | **Fine,** the reason is written there. It lacks the keyboard and Escape while dragging |
| `P:editors/shared/FindBarView.ts` | Looks like `FindBar` for a page that searches by itself | **Fine for now.** With a second one, `FindBar` gets a hook for the search |
| `P:ui/sidebar/MenuBarView.ts` | A layer of its own with `addLayer`, `removeLayer`, `restoreFocus` | **Fine,** this is what these exports are for |
| `.pk-list-label`, `.pk-list-trailing` in `showItem` and in CSS | Colour of a branch, links, notes | **Fine,** documented in `extending.md` |
| `.pk-grid …` in `GitTree.css`, `.pk-image-viewport` in `ImageAnnotation.css` | Styles for own content | **Fine** |
- **Worth:** P2 for the popover, P3 for the others. **Size:** S each.

### CROS-R9: Dead or double code
- `P:theme/global-styles.ts:143-148`: nobody makes `.footer-portal-target` any more, `:102` `.no-user-select` neither.
- `P:view/cell-style.ts` is a second `applyCellStyle` without the comparison before writing that the engine's has; it can call that one and add its two attributes.
- `K:av-grid/src/gridUtils.ts` `searchWords` and `K:core/src/search.ts` `searchWords` are the same rule, but one uses `toLowerCase` and the other `toLocaleLowerCase`: in Turkish they find different things. Both are public under one name.
- CSV has three writers and readers: `K:core/src/csv.ts`, `K:av-grid/src/core/csv.ts` (made on top of the first, fine) and `P:core/utils/csv-utils.ts` with two npm packages. The last one can probably go; compare how mixed line ends and faulty files are read first.
- **Worth:** P3. **Size:** S; the CSV M.

## 4. Checked and fine

- **Lifecycle.** All `new <kit class>`, `child`, `releaseChild`, `own(...destroy)`: owned once and disposed. Popovers made for each opening (`PageTabSessionsButton`, `PageTabsView`) are released, also from their own `onClose`. `onClose` during the disposal of the owner
  does no harm in the places I read. A component that is disposed in its own `onChange` works (tested with `List` and `Select`).
- **Props that must be cleared.** The functions that build props for kit components always give every key, so nothing stays because it was left out.
- **Escape.** The listener of the layers against `KeyboardService`, `BrowserShortcutTable`, `PagesView`, menu bar, bookmarks, find bars, address bar, file search and tree search: one Escape closes one thing.
- **App shortcuts** stand down behind a dialog (`isModalOpen` knows all dialogs, because the kit opens none by itself). Alt+Left and Alt+Right aren't taken by lists; Ctrl+Tab closes an open menu.
- **Names.** 368 names from the descriptors in `scripting/` and from the guides, compared with the code that writes them: none is lost beyond what "Left for the end" lists. Selectors in Persephone's CSS: only the dead ones in R9.
  `isFocusInSidebar`, `isFocusInKeyboardPopover` and the selectors of side panels still find their elements.
- **Accessibility.** Icon buttons have names, notifications are `alert` or `status`, lists, trees and groups have their roles. Compared by files with the state before: nothing is gone.
- `src/renderer/api/types` and `assets/editor-types` are the same.

**Not done:** nothing was looked at in the running application, so focus and drag are judged from the code. Themes and look, the inside of the grid, dates and Markdown packages, and `boards-assets` weren't read. The names in the integration tests weren't compared.
