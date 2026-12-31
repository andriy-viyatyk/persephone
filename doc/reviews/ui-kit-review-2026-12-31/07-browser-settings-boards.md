> Area report of the [review of 2026-12-31](../ui-kit-review-2026-12-31.md), written by one reviewer. The scripts it names were temporary and aren't in the repository.

# APPS: browser, settings, board, page toolbar

Paths without a repository are in `C:\projects\persephone`; paths that begin with `ui-kit/` are in the kit (submodule, same file in `C:\projects\persephone-ui-kit`).
"Reproduced" means: the real classes (Persephone's `UrlSuggestionsDropdownView`, `PopoverView`, `SubtreeSwap`, and the kit's classes) ran in headless Chrome with real key
and mouse input. The scripts are in `tmp/` beside this file (`r1.mjs`, `r1c.mjs`, `r2.mjs`, `r4.mjs`; run them in that folder with `node`). Persephone itself was not started.

## 1. Verdict

The area was moved carefully: the settings fields still save at the same moments as before, the board toolbar keeps its contract with boards, and closing a page or tab disposes
what is open. No fault loses saved data, crashes, or is a security problem. The worst problem is the list of suggestions below the address bar: closing it in the wrong way takes the
focus back to the address bar, and it does not come back after a typing error. The other real faults have one common cause: Persephone hands its whole state to a component of the kit
at every change, and the kit takes values that are the same as a new wish (the tab list scrolls, a splitter jumps back, the editor switch is drawn again).

Bugs: 0 High, 4 Medium, 3 Low.

## 2. Bugs

### APPS-B1: Tab does not leave the address bar while the suggestions are open
- **Severity:** Medium. **Certainty:** Reproduced (Tab key, and a click into a cross-origin frame); Suspected for the real `<webview>`.
- **Where:** `ui-kit/packages/core/src/floating/Floating.ts:135-155` (`end`), reached from `src/renderer/editors/browser/BrowserUrlBarModel.ts:245` (`handleUrlBlur`) and
  `src/renderer/editors/browser/BrowserEditorView.ts:227-233` (`syncSuggestions`).
- **Cause:** `handleUrlBlur` sets `suggestionsOpen = false`. `syncSuggestions` runs at once, clears the swap, and so disposes the popover. `dispose()` calls `close()`, which gives the focus back.
  During a `blur` event `document.activeElement` is `<body>`, so `hadFocus` is true, although the popover (`takesFocus: false`) never had the focus. `restoreFocus(focusBefore)` focuses the address bar
  again inside its own blur, and Chromium then cancels the move of the focus.
- **How to see it:** Click the address bar so that suggestions open, press Tab. The suggestions close and the focus is still in the address bar; only the second Tab leaves it. With a click into a
  frame of another origin, typing goes to the frame, but `document.activeElement` of the window stays the address bar (`r1c.mjs`). For the webview this would mean that code which asks
  "is the webview active?" gets the wrong answer, for example `CrashedPageView` (`BrowserWebviewItemView.ts:168`).
- **Fix:** In the kit: a popover with `takesFocus: false` gives the focus back only when the focus is really inside it (`root.contains(activeElement)`), not when it is on `<body>`.
  `Suggestions.close()` in `advanced` and `Select` already avoid the same trap by calling `closeByPress()`; with the fix in `Floating`/`Popover` nobody has to know it.

### APPS-B2: After one typing error the address bar shows no suggestions any more
- **Severity:** Medium. **Certainty:** Reproduced.
- **Where:** `src/renderer/editors/browser/BrowserEditorView.ts:227-233`, `src/renderer/editors/browser/views/UrlSuggestionsDropdown.ts:64-70`, `src/renderer/controls/PopoverView.ts:24-31`.
- **Cause:** When nothing in the history matches, `syncSuggestions` clears the swap. The view and its popover are disposed; `Floating.dispose()` closes, and that calls `onClose`, which
  `PopoverView` takes for the user's wish (`isSetting` is false). `onClose` writes `suggestionsOpen = false`. `handleUrlChange` never sets it to true again. The old popover did not call `onClose` on dispose.
- **How to see it:** With a search history, focus the address bar, type something that matches nothing, delete it with Backspace. The list stays away until the field loses the focus and gets it again.
  "Clear" in the list has the same effect on the state.
- **Fix:** `PopoverView`: `onClose` must not be called when it is closed by `dispose()` (override `dispose`, set `isSetting` around it). This repairs all pages that keep "open" in their state.

### APPS-B3: The list of browser tabs scrolls back to the selected tab by itself
- **Severity:** Medium (needs more tabs than fit). **Certainty:** Reproduced.
- **Where:** `ui-kit/packages/advanced/src/components/tab-list/TabList.ts:125` (`if ("value" in changes || next) this.hasToScroll = true`), called from
  `src/renderer/editors/browser/views/BrowserTabsPanel.ts:44-46` (`show`), which gives `items` and `value` at every change of the browser's state.
- **Cause:** The same `value` counts as a new selection. Every state change (title, icon, loading, sound, zoom of any tab) scrolls to the selected tab.
- **How to see it:** 60 tabs, the first one selected, scroll down in the list, let any tab change its title: the list jumps to the top (900 to 0 in `r2.mjs`).
- **Fix:** In the kit's `TabList.onUpdate`: set `hasToScroll` only when the value differs from the one before.

### APPS-B4: A panel that is being resized jumps back when the page changes its state, and the new width can be lost
- **Severity:** Medium. **Certainty:** Reproduced (kit classes with Persephone's rule); the callers are Traced.
- **Where:** `src/renderer/editors/browser/BrowserEditorView.ts:146` (`if (state.tabsPanelWidth !== this.splitter.size) this.splitter.update({ size: ... })`) and
  `src/renderer/editors/browser/views/BookmarksDrawer.ts:46` (`sync`); `ui-kit/packages/core/src/components/splitter/Splitter.ts:76-80` (`onUpdate`).
- **Cause:** The splitter tells its size only at the end of dragging, but `size` changes at once. A state change in between compares the old width of the state with the new one of the
  splitter, takes them for different, and sets the old one. If the mouse does not move again before it is released, `wanted === before` and `onChange` never comes.
- **How to see it:** Drag the edge of the tab panel while the page loads. In `r2.mjs`: 300 px while dragging, 200 px after one state change, 200 px saved.
- **Fix:** In the kit's `Splitter`: while `stopDragging` is set, `size` from `update` is kept for later and not applied. Any other page that writes the same comparison is then right too.

### APPS-B5: A click on the editor switch does nothing when the text changes at that moment
- **Severity:** Low. **Certainty:** Reproduced for the kit's class (a redraw between press and release loses the click); Traced for the page toolbar.
- **Where:** `ui-kit/packages/core/src/components/segmented-control/SegmentedControl.ts:58-102` (`onUpdate`, `draw`), `src/renderer/editors/base/PageToolbarView.ts:255-279` (`syncSegments`).
- **Cause:** `syncSegments` runs at every change of `content`, so with each letter, and always gives new `items`. The kit makes all radio buttons and labels again; the old control used `KeyedList` and kept them.
  Between press and release the label is another element, so there is no click. An open tooltip of a segment closes too.
- **How to see it:** A text that grows all the time (a log that is followed) with an editor switch: some clicks on the switch are lost. The cost of drawing is small (0.14 ms).
- **Fix:** In the kit: redraw only when the items differ (value, label, icon, tooltip), else only `showState()`.

### APPS-B6: Microphone settings: Space on "Notch" loses the keyboard focus
- **Severity:** Low. **Certainty:** Traced.
- **Where:** `src/renderer/editors/settings/sections/MicrophoneAudioSection.ts:144` and `:162`.
- **Cause:** The rebuilt section looks for a focused element with `data-type="checkbox"` and then calls `enabled.root.focus()`. The focus is now on the `<input>` inside, which has no `data-type`, and the
  root is a `<label>` without `tabindex`, which cannot have the focus. The old root had `role="checkbox"` and `tabIndex = 0`. Both halves of the rule are dead.
- **How to see it:** Settings, Microphone, go with Tab to the notch checkbox, press Space, press Tab: one begins again at the top of the window.
- **Fix:** `focus()` on `CheckboxView`, which focuses its input, and a check with `enabled.root.contains(focused)` before the rebuild. `CheckboxView` has no `focus()` today, so others will repeat this.

### APPS-B7: A choice that was refused stays in the select
- **Severity:** Low. **Certainty:** Reproduced for the kit's class; Traced for the callers.
- **Where:** `src/renderer/editors/settings/sections/LanguageSection.ts:89-101` (`handleLanguageChange`), `src/renderer/editors/board/BoardToolbarControls.ts:374-377` (`selectChanged`; the same for `breadcrumbChanged`).
- **Cause:** The old select showed only the value that its owner gave. The kit's keeps the choice of the user itself. When a language cannot be applied, or while another change is running, nobody gives the old value
  back. In the board toolbar the segmented control has this ("refused"), the select and the breadcrumb do not; there `write` fails only for a frame that is gone.
- **How to see it:** Choose a language whose pack fails to load: the message comes, and the field shows the language that is not in effect.
- **Fix:** `this.sync()` in the `finally` of `handleLanguageChange` when nothing was reloaded; in the board toolbar the same line for all three controls.

## 3. Refactoring

### APPS-R1: The kit should not take the same value for a new wish
- **Where:** `TabList.onUpdate`, `Splitter.onUpdate`, `SegmentedControl.onUpdate`, also `ListBase.onUpdate` (`"value" in changes` calls `goToStart`, so the select of the translation popover loses the place of the
  keyboard when the browser's state changes).
- **Problem:** The kit asks `"value" in changes`, Persephone's views hand over everything at every state change. B3, B4 and B5 are three results of the same difference.
- **Proposal:** In the kit's `View.update`: leave out of `changes` what is `===` the old option, before `onUpdate` is called; `Splitter` gets the rule for dragging in addition, and `SegmentedControl` compares its items.
  Check the few places that use `update({ value })` to put a refused value back: there the component has changed `props.value` itself, so the values differ and it works.
- **Worth:** P1. **Size:** M.

### APPS-R2: One rule for "closed by the user" and "closed by the page"
- **Where:** `src/renderer/controls/PopoverView.ts` (`isSetting`, `setOpen`), kit `Floating` (`close`, `closeByPress`, `dispose`).
- **Problem:** `onClose` of the kit means "however it was closed", in `PopoverView` "by the user"; `isSetting` covers only `setOpen`, and stays `true` when `view(host)` throws. Four kinds of closing give the focus back
  differently, and a page has to know which one to call (B1, B2).
- **Proposal:** `onClose(reason)` in the kit with `"user" | "page" | "dispose" | "anchor"`, and `PopoverView` passes on only the first and the last. The focus rule of B1 goes into `Floating`.
- **Worth:** P1 for the two repairs, P2 for the form with a reason. **Size:** S / M.

### APPS-R3: `UrlSuggestionsDropdownView` can be the `Suggestions` of the kit
- **Where:** `src/renderer/editors/browser/views/UrlSuggestionsDropdown.ts`, `BrowserUrlBarModel.handleUrlKeyDown`, `ui-kit/packages/advanced/src/components/suggestions/Suggestions.ts`.
- **Problem:** A second list below an input, with its own keys, its own active row (`hoveredIndex` is given into the list from outside) and its own focus rules. The kit's one has these solved, and sets what a screen reader
  needs (`role="combobox"`, `aria-expanded`), which the address bar does not have. It is not exported.
- **Proposal:** Export `Suggestions` with room for a header (title and "Clear"), and use it for the address bar.
- **Worth:** P2. **Size:** M.

### APPS-R4: Leftovers
- **Where:** `TraitTypeId.BrowserTab` in `src/renderer/core/traits/TraitRegistry.ts:10` (nobody uses it now); `background: "light"` in `DefaultBrowserSection.ts:35` (no option of `ButtonView`);
  `anchorEl: Element | null` and `open` in `UrlSuggestionsDropdownProps` (always set and `true`); the fixed English "Search History" / "Navigation History" in the same file (older than this change).
- **Worth:** P3. **Size:** S.

## 4. Checked and fine

- **Settings fields:** number, port, path, command, shortcut, text list, multiline, board choice, multi-select, checkbox. They save on the same event as before (blur, Enter, each letter for board texts), an empty or wrong
  number goes back to the stored one, a change from outside does not call `onChange`, a multiline text that has the focus is not overwritten, and is saved when its page closes. The new x in inputs goes through the
  same events. Values that are not in the list: kept and shown in the board multi-select and with `keepUnknownValue`.
- **Settings page:** contents tree, scroll selection, board sections that come and go, profile header with its two menus, colour dots, network line, theme cards.
- **Address bar:** arrows, Enter, Escape (first closes the list, then restores the address, and does not reach the page's own Escape), a press in the list keeps the focus, a focus that is given back opens nothing,
  search engine menu, order of the Escape listeners against `BrowserShortcutTable`.
- **Browser popovers:** zoom, site permissions, translation, downloads, page menu; the second click on their button closes them; a press in a webview, board or HTML frame closes them (`reportFramePress`); they
  close when their page is hidden or removed.
- **Browser tabs:** order and groups after moving (`moveTab` with the final place), closing the last one, middle button, context menu, icons through the page's own route for Tor and proxied pages, no address in `src`
  while there is no route, SVG icons without a size.
- **Board toolbar:** all control types, `declared` stamp and waiting input message, clear button tells the board at once, focus and caret after an update, disposal of open menus, hidden board-menu controls, icons that come late.
- **Page toolbar, status bar, history buttons, board-info, restore-failed, not-found, untrusted and disabled board views:** only names and looks changed; a refused editor switch puts the control back.
- **API and scripting:** `api/pages`, `api/window`, `api/catalog`, `api/internal`; every element name that the browser facade gives to agents still exists; the hit test, the page panel selector and the check for an open
  dialog in `automation` fit the new structure. No change in `src/shared/board` or the bridge, so no bridge version is due.
- **Not done:** no look at the running application; the behaviour of a real `<webview>` in B1; the look (CSS) of the pages beyond hidden states; the find bar in `editors/shared`; the boards tree, side panels, script panel and text
  chrome (other reviewers); the inner code of `Flyout`, `RowDrag` and `render-grid`.
