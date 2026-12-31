# US-2692: Layers: popovers, dialogs, progress

Part of [EPIC-294](../../epics/EPIC-294.md). In persephone-ui-kit (commit `ceb8319`) and in Persephone. What changed in the kit is in its `CHANGELOG.md`.

## Goal

A popover, menu, dialog or progress cover closes when the user wants it to, and only then, and the focus is afterwards where the user goes on working.

## What was done

| Finding | Cause | Repair |
|---|---|---|
| **APPS-R2** | "Closed" said nothing about by whom. | Kit: `onClose(reason)`: "user", "page", "dispose", "anchor". `PopoverView` has `onDismiss` for the first and the last; the pages that keep "open" in their state use it: URL suggestions and site permissions. |
| **APPS-B1** | While the focus moves on from the address bar, nothing has it, and the suggestions took it back. | Kit: a popover gives the focus back only when it had it. |
| **APPS-B2** | Disposing the suggestions counted as the user's wish, so they stayed away after a typing error. | `onDismiss` instead of `onClose`. |
| **CROS-R8**, first row | `PopoverView` overrode methods of the kit. | Kit: `content` may be a function, called at each opening. `PopoverView` overrides nothing. |
| **BASE-B3, CROS-B4** | The menu was opened at the whole split button, so a press on the main part didn't close it. | The arrow is the `button` of the menu. The kit places it at the split button and writes `aria-expanded`. |
| **BASE-B5** | A dialog remembered an element in a layer that had gone meanwhile. | Kit: it takes over what that layer would have given the focus back to. The menu bar takes part (`focusBefore` in its layer). |
| **KCOR-B9, B10, B11, B13, BASE-R4** | See the review. | Kit. |
| **KGRD-B6** | The filter of a column couldn't tell that its page was hidden. | Kit: option `within`. |
| **BASE-R3** | Persephone copied the kit's delay to block the header at the same moment. | Kit: `delay`, `beside`, `onFocusLost`. The timer and the counter in `progressModel.ts` are gone. |
| **BASE-B7** | The lock waited 300 ms, as progress does. | `delay: 0`. |
| **BASE-B4** | After progress the focus went back to a page that was hidden now. | `onFocusLost` calls the new `pages.focusPageInFront`, which the page popover uses too. |
| **BASE-B2** | The cover took the focus, and `PagesView` closed the popover of a pinned page. | One rule `ABOVE_PAGES` for what lies above the pages and is none of them: the cover, and the x in an input. |

Found while trying it: a page in its popover lay above the cover, so it hid the progress and looked usable. The cover lies above it now (`kit.css`).

## How it was tried

The same scripts ran in an application of their own (profile `dev`) before and after the change, with real clicks and keys. In the kit: unit tests, and a script in Chrome with the old and the new kit.

- **Address bar**, with an invented local page: Tab goes to the next button; a click into the web page closes the suggestions, and typing arrives in its field; after "tideq" and Backspace the suggestions are back.
- **Popovers:** site permissions, zoom, downloads, "+" with the categories, CSV options, columns and the revisions of a Git diff open, and close with their button and with Escape; the first and the grid's two also with a click elsewhere.
- **Split button:** Pull in the Git tree of a repository made for it: the menu closes, and it pulls.
- **Progress:** the lock is there at once, with the header; a file that is opened meanwhile gets the keyboard; the popover of a pinned page stays, also after a click on the cover, and has the focus at the end.
- **Column filter:** closes with Ctrl+Tab. **Menu bar:** Escape gives the focus back.
- **Agent input into a web page while a dialog is open:** clicks, text and keys arrive, although the page is `inert`. The focus is in the web page afterwards and not in the dialog, because `focusWebview` moves it there. That code
  is older than the kit and wasn't changed.

**Not tried:** the Boards panel's "Create" (the same `SplitButtonView`), the sessions of a browser tab, the popover of a page that is loading, the translation popover, a session window, Linux. No UI test was run or written, as decided in
EPIC-293.

## Files

- `src/renderer/controls/`: `PopoverView.ts`, `SplitButtonView.ts`, `progressModel.ts`, `kit.css`
- `src/renderer/ui/app/PagesView.ts`, `src/renderer/ui/sidebar/MenuBarView.ts`, `src/renderer/index.ts`, `src/renderer/api/pages/PagesModel.ts`
- `src/renderer/editors/browser/views/`: `UrlSuggestionsDropdown.ts`, `BrowserToolbarView.ts`
- `ui-kit` at `ceb8319`
