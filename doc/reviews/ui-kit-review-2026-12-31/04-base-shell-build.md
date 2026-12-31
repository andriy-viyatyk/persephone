> Area report of the [review of 2026-12-31](../ui-kit-review-2026-12-31.md), written by one reviewer. The scripts it names were temporary and aren't in the repository.

# BASE: the ground, the shell and the build

## 1. Verdict

The area is in good shape. The shell, the dialogs, the menus and the page tabs were moved carefully, and most of the old behaviour is still there. I built the renderer with the
kit into a scratch folder (Vite, 5 seconds, no error; without the Monaco workers plugin and the editor-types plugin): nothing is missing, the CSS layers have the right order, and no
package is undeclared. I found no fault of high severity. The worst one: Enter in a one-line field now presses the main button of every dialog, so it commits, or publishes to a remote
repository, where it did nothing before. The second one comes from the new place of the progress cover: it lies inside the page area and takes the focus there, which closes the
popover of a page that is pinned at the right.

"Reproduced" below means: seen in headless Chrome with the real classes of `controls/` and the kit, on a small page of my own, not in Persephone. The scripts are in `h/`.

## 2. Bugs

### BASE-B1: Enter in a field of the commit dialog commits, and in the publish dialog publishes
- **Severity:** Medium. **Certainty:** Reproduced for `DialogFrameView` without `onSubmit`; the dialogs are Traced.
- **Where:** `ui-kit/packages/core/src/components/dialog/Dialog.ts` `onKeyDown` (end of the file); `src/renderer/controls/DialogFrameView.ts` `onMount`. Dialogs without `onSubmit`
  that have one-line fields: `src/renderer/ui/dialogs/CommitDialogView.ts:98`, `src/renderer/components/catalog-publish/CatalogPublishDialogView.ts:55`,
  `src/renderer/editors/link-editor/EditLinkDialogView.ts:290`.
- **Cause:** the kit's dialog clicks its enabled primary button on Enter in a one-line input. `DialogFrameView` listens for Enter only when there is an `onSubmit`. Before, a dialog without
  `onSubmit` did nothing on Enter (old `DialogFrameView.handleKeyDown`: `if (!submit || ...) return`), and these dialogs have Ctrl+Enter or the button for it. US-2682 doesn't name the
  change, and both dialogs are in its or US-2681's list "not tried".
- **How to see it:** Git changes, Commit, write a message, change the branch name and press Enter: it commits, on a new branch. Publish dialog, action Release: type the version and
  press Enter to go on to the notes: the release is sent.
- **Fix:** in `DialogFrameView.onMount` always listen: on `isSubmitKey(event)` call `preventDefault()`, then `onSubmit?.()`. So `onSubmit` alone decides, as its comment says. If Enter
  should save in the link dialog, give that one an `onSubmit`.

### BASE-B2: The popover of a pinned page closes by itself when work started in it takes longer than 300 ms
- **Severity:** Medium. **Certainty:** the focus event is Reproduced, the rest Traced.
- **Where:** `src/renderer/index.ts` (`setProgressPlace`, `over: .app-content`); kit `components/progress-overlay/showProgress.ts` `coverElement`; `src/renderer/ui/app/PagesView.ts`
  `onPopoverFocusIn` / `closeForHostTarget`.
- **Cause:** the cover is now put into `.app-content`, which is in `.app-root`. When the focus was in the covered area, the cover takes it. `PagesView` hears `focusin` on something in
  `.app-root` that is not in the popover's slot, and closes the popover. A press on the cover does the same. The old overlay lay outside of `.app-root`, where the rule ignores it.
- **How to see it:** pin a page with an Explorer to the right, open it as popover, delete or copy many files there, confirm. After 300 ms the popover is gone; the work goes on.
- **Fix:** in `closeForHostTarget` leave when `target.closest(".pk-progress-cover")`. Better: one named rule for "lies above the pages, isn't a page", used there for this and `[data-no-layer]`.

### BASE-B3: The menu of a split button stays open when one presses its main button
- **Severity:** Low. **Certainty:** Reproduced.
- **Where:** `src/renderer/controls/SplitButtonView.ts` `openMenu` (`this.menu.toggle(this.root)`); kit `floating/Floating.ts` `holds`.
- **Cause:** the menu is opened at the whole split button, so a press on the main button counts as a press on its opener and closes nothing. Before, the anchor was the arrow alone.
- **How to see it:** Git tree, arrow beside Pull, then press Pull: it pulls, and the menu stays. The same with "Create board" in the Boards panel.
- **Fix:** close the menu in the click of the main button (`primaryProps`: `this.menu.close()` before `onClick`). Or let the kit know the arrow as `button` and place the menu at the split
  button, which `Floating.buttonAnchor()` does already.

### BASE-B4: A page that is opened during progress doesn't get the keyboard
- **Severity:** Low. **Certainty:** Reproduced with an input as the new page; the path in Persephone is Traced.
- **Where:** kit `showProgress.ts` `coverElement` (`child.inert = true`) and `Cover.remove`; `src/renderer/index.ts` `setProgressPlace`.
- **Cause:** everything in `.app-content` is `inert` while the cover is there, and an inert editor can't take the focus. At the end the focus goes back to the element of the old page, which is
  hidden now, so it ends on `<body>`. The old overlay didn't stop `focus()`.
- **How to see it:** a script: `await app.ui.showProgress(work())`, where `work` takes a second and opens a file. Then type: nothing arrives. None of Persephone's own callers opens a page
  inside of the promise; I checked all of them.
- **Fix:** when the progress ends and the saved element can't take the focus, let the page in front take it (Persephone: `pages.onFocus` as after a page switch). `Cover.remove` needs a hook
  or a result for that.

### BASE-B5: The focus is lost when something closes below an open dialog
- **Severity:** Low. **Certainty:** Reproduced (two dialogs, the lower one closes first; a popover that closes below a dialog).
- **Where:** kit `components/dialog/Dialog.ts` `close`, `floating/Floating.ts` `end`, `floating/layers.ts` `removeLayer`.
- **Cause:** each layer remembers one element. If that element was in a layer that is gone meanwhile, the focus ends on `<body>`. The old `focus-restore.ts` handed the saved element on
  (`releaseSurface`, "hand our own target on").
- **How to see it:** a board shows `confirm()`, a second dialog opens above it, the board's page is closed (its dialog goes), then answer the second one: no key arrives in the page.
- **Fix:** when a layer is removed, those above it whose saved element lies in its root get its own saved element. It belongs into `layers.ts`, so both classes use it.

### BASE-B6: `hidden` doesn't hide a list of the kit
- **Severity:** Low. **Certainty:** Reproduced (`display` stays `flex`).
- **Where:** kit `components/list/list.css` (no `.pk-list[hidden]`); used by `src/renderer/editors/clipboard/ClipboardSecondaryView.ts:157`.
- **Cause:** `.pk-list { display: flex }` wins over the browser's rule for `[hidden]`. Most components of the kit have a rule against this; `.pk-list`, `.pk-input`, `.pk-choice`, `.pk-choices`
  and `.pk-field` don't.
- **How to see it:** the clipboard panel on a platform without clipboard history: below the notice stands "No clipboard history" as well.
- **Fix:** add the rule to these classes, or one rule for all: `[class^="pk-"][hidden] { display: none }` with the lowest weight that works.

### BASE-B7: `ui.addScreenLock()` locks only after 300 ms
- **Severity:** Low. **Certainty:** Reproduced.
- **Where:** `src/renderer/controls/progressModel.ts` `addScreenLock`.
- **Cause:** it is made of `showProgress`, which waits 300 ms so that short work doesn't flicker. The old lock was there at once, and the promise of the function says that it is locked.
  US-2682 names only the spinner.
- **How to see it:** `const lock = await app.ui.addScreenLock()` in a script: for 300 ms clicks and keys still reach the page.
- **Fix:** an option for the delay in the kit's `showProgress` (0 for the lock), used by `COVER_DELAY` too.

### BASE-B8: Some texts of the kit stay English in every language
- **Severity:** Low. **Certainty:** Traced.
- **Where:** `src/renderer/i18n/startup.ts`; kit `core/src/texts.ts`.
- **Cause:** `texts.selectFound` ("Select all found") and `texts.countOfAll` ("{count} of {all}"), both in the list of values of a grid filter, and `texts.resize`, the name of every splitter
  for a screen reader, are never set. The list of assignments is kept by hand, so nothing notices a new text of the kit.
- **How to see it:** Ukrainian, Grid editor, filter of a column, type in its search.
- **Fix:** add the three messages. Build the core texts as one object with the type `typeof texts` and `Object.assign`, so that `tsc` reports a missing one (see BASE-R2).

## 3. Refactoring

### BASE-R1: `view/` and `controls/` into the strict list
- **Where:** `scripts/typecheck-strict.mjs`. **Problem:** guardrail 7 wants a folder in the list when it has no errors; the ground of all views isn't in it. I checked both with
  `strictNullChecks`: zero errors. **Proposal:** add both lines. **Worth:** P1, it costs nothing now. **Size:** S.

### BASE-R2: Texts of the kit are assigned one by one
- **Where:** `i18n/startup.ts`, `controls/control-text.ts`, `controls/kit-*.ts`. **Problem:** a text goes through three lists (`defaultControlText`, `setControlText`, `advancedTexts.x = ...`), and one
  that is forgotten in any of them stays English without a message. **Proposal:** per package one function that returns `Required<typeof advancedTexts>` (what isn't used is named in an
  `Omit`), set with `Object.assign`. **Worth:** P2. **Size:** S.

### BASE-R3: Progress is steered from two sides
- **Where:** `controls/progressModel.ts` (`block`, `COVER_DELAY`), kit `showProgress.ts` (`DELAY`). **Problem:** Persephone copies the kit's delay and its own timer to make the header inert at the
  same moment. If the kit changes the delay, or waits because a dialog is open, the header is blocked without a cover. B2, B4 and B7 come from the same place. **Proposal:** the kit's
  cover gets `beside` (elements that can't be used meanwhile) and `delay`; `block` goes. **Worth:** P2, together with these bugs. **Size:** S.

### BASE-R4: `layerHost` forgets the open dialog when nothing has the focus
- **Where:** kit `floating/layers.ts` `layerHost`. **Problem:** a menu opened at a point is put beside the element with the focus. When that is `<body>` while a dialog is open, the menu goes to
  `<body>` and can't be clicked (Reproduced). I found no way for a user to get there, because a right click gives the dialog the focus first; a menu opened by a script can.
  **Proposal:** fall back to `topModal()` and then to `document.body`, as `keepOnTop` does. **Worth:** P2. **Size:** S.

### BASE-R5: Grid and Markdown viewer are in the first load
- **Where:** static import chains, found by following the imports: `AutoloadRunner -> ScriptContext -> PageWrapper -> page-panels -> panel-records -> GitTreeEditorModel -> GitTreeView -> kit-grid`, and
  `HeaderStatusIndicatorsView -> mcp/request-log -> log-view -> MarkdownOutputView -> kit-markdown`.
- **Problem:** `av-grid`, `dates`, `markdown-viewer`, `highlight.js`, `marked` and `dompurify` load at every start, about 0.9 MB before minifying. It was so before with the old grid and the old
  Markdown packages, so it is no step back, and Monaco with 8 MB is there too. New is that only these few chains are left, as lists no longer need the data grid. **Proposal:** import the
  Git tree and the log view with `import()` at these places. **Worth:** P3. **Size:** M.

### BASE-R6: Packages that are only bundled are shipped a second time
- **Where:** `package.json`. **Problem:** electron-builder packs everything in `dependencies` into the app. `highlight.js` (9 MB on the disk), `marked` and `dompurify` are already in the renderer's bundle
  and are never required at run time. The same holds for older ones such as `monaco-editor` and `mermaid`. **Proposal:** move them to `devDependencies`, as it is done for CodeMirror and xterm; look at
  the size of the installer and start the packaged app once. **Worth:** P3. **Size:** S.

### BASE-R7: Two small traps
- **Where:** `ui/tabs/PageTab.css` (`[data-part="icon"][data-working]`) with `ui/tabs/PageTabView.ts`; `components/page-manager/SplitLayout.ts`. **Problem:** the host of the language icon is now `display: contents`
  and has no box, so the "working" ring of a tab with a language would be drawn around the middle of the whole tab. Today only boards set it, which have the other host. And `GAP = 6` repeats
  `--pk-gap-panels`. **Proposal:** `position: relative` on the button and the ring on it; a comment or a read of the variable for the gap. **Worth:** P3. **Size:** S.

## 4. Checked and fine

- **Build:** CSS layers in the built files (`base, controls, app, editor`; the kit's default theme below the values of Persephone); styles without a layer are only Monaco's, the browser view's and
  two small ones that were there before; texts of the kit survive tree shaking; workers and assets of the kit (none but inline SVG). `package.json` and the lock agree; nothing dropped is still
  imported, everything imported is declared; one version of `marked`, `highlight.js` and `dompurify` for the kit. Submodule: checked out in all four CI jobs, its commit is on the kit's remote `main`,
  a clear message when the folder is empty, not packed by electron-builder. No script names an old path. Zones in ESLint.
- **Dialogs:** focus and its return, two at once closed in order, Escape (also four times when the dialog must stay), held Enter, a disabled button that had the focus, a dialog above an open context
  menu, notifications in and out of a dialog, no page shortcuts while one is open (`isModalOpen`; no dialog of the kit is used without `dialogsState`). The window buttons can't be used behind a dialog;
  that was so before. Board dialogs. The code for closing a window didn't change.
- **Menus and popovers:** press in a web page or a board (`frame-press`), offstage pages, page popover with Escape and the x of an input, editor categories, sessions, quick settings, disposal.
- **Shell:** page tabs, grouped pages and their splitter, menu bar, open tabs, recent files, alerts and `ui.alerts`, voice typing, highlight of `ai-vision` (it uses the top layer itself).
- **Theme and texts:** all `--p-*` that the kit reads are set; custom themes with colours that are gone still load.

**Not done:** `npm run dist`, the packaged app, Linux. Not proven: agent input into a web page while a Persephone dialog is open. The page is inert then, so `webview.focus()` in `BrowserTargetModel.focusWebview` and
`insertText` does nothing; whether keys still arrive has to be tried in the running app.
