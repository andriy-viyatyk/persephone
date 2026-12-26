# US-2549: Copies from private pages are not recorded

Epic: [EPIC-271](../../epics/EPIC-271.md). Finding: BRW2-B2 ([05-browser.md](../../reviews/code-review-2026-12-24/05-browser.md)).

## Goal

What the user copies in an Incognito or Tor page, or in a session-only page, is not stored in Persephone's clipboard history. What
Persephone itself writes to the clipboard for such a page also stays out of the history of Windows and of other tools.

## Background (confirmed in the source)

- `clipboard-service.ts` `startWatcher` passes `--trusted-pid <main pid>`. The watcher (`snip-tool/src/clipboard_watch.rs`) then
  ignores Chromium's `CanIncludeInClipboardHistory = 0` for copies that our process owns (`exclusion.ownerTrusted`), and
  `captureChange` stores them. Nobody asks which page they came from. `ExcludeClipboardContentFromMonitorProcessing` is always obeyed.
- Persephone's own writes (`src/main/clipboard/system-clipboard.ts`) set no exclusion format at all.
- Main knows private guests and popups: `pageOwnerOf(contents)?.isPrivate` (`src/main/browser/page-owner.ts`).
- Main does **not** know about session-only documents, or which page a window shows: the fact is `PageModel.sessionPrivacy` in the
  renderer (`isSessionOnlyPage`, `page-session-privacy.ts`), and session-only pages are not written to the window state file.
  `openWindows` (`open-windows.ts`) only knows windows and their focus order (`byRecentFocus`).
- `ExcludeClipboardContentFromMonitorProcessing` written through `electron.ClipboardItem` as
  `electron application/osclipboard;format="..."` is obeyed by our watcher (`capture-guard.test.mjs` relies on it).

### Every clipboard write

| Writer | Kind | For a private or session-only page after this task |
|--------|------|------------------------------------|
| `toClipboard` callers: browser context menu (link, image address, selection) | native | marked (explicit option, and main's rule) |
| `toClipboard` callers: `showPopupMenu` Copy, `CodeBlock`, `MarkdownBlockView`, `LinkTooltipView`, `link-item-actions`, `item-menus`, `plural-actions`, `editor-menu-items`, `GitTreeEditorModel`, `BoardEditorModel`, `BoardsSecondaryView`, `EditorsTreeView`, `McpSectionModel`, `VoiceTypingService` | native | marked by main's rule; no caller change |
| `htmlToClipboard`: `markdown/TableBlock.ts` | native | marked by main's rule; no caller change |
| `copyPngBlobToClipboard` (`ImageActions.copy`: image, SVG, Mermaid, HTML pages; script facades) | native | marked (`ImageActions.sessionOnly`, and main's rule) |
| Board RPC `clipboardWriteText` / `clipboardWriteImage` (`src/main/board-host/rpc/app.ts`) | native | marked by main's rule on the host window |
| Voice typing fallback (`voice-typing-controller.ts` `insertText`) | native | marked by main's rule on the target |
| Ctrl+C / Cut / Electron menu, `webview.copy()` / `cut()`, Monaco, grids, markdown selection, a page's own `navigator.clipboard`, `board-context-menu.ts`, Excalidraw | Chromium | Windows already skips them (Chromium's mark); part B keeps them out of our history |
| `copyClipboardItem` (a row of our own history) | native | no change: the content was recorded from a normal page |
| File lists: `writeClipboardFiles` (`clip-service*.ts`) | helper / native | no change: paths of files on disk |
| `page.clipboard` recorder (test-run), `persephone-snip` screen snip | none | never writes text or image to the OS clipboard |

There is no "Copy image" of a web page in our menu (only the address). `page.screenshot` returns data and does not touch the clipboard.

## Differences from the epic design

- `toClipboard` does not need the caller to say "private" in general: main answers it for every write from one rule, so no caller can
  forget it, and `src/renderer/api/clipboard.ts` needs no import of `pages` (which would risk an import cycle). The option stays for
  the two callers that know their source better than "what is in front": the browser context menu and `ImageActions`.
  `htmlToClipboard` gets no parameter (its only caller needs none).
- "The focused app window shows a private or session-only page": the page in front is not always `pages.query.focusedPage`. In a
  grouped pair, clicking the other pane does not change the active page. The renderer therefore uses the pane that last had DOM focus
  or the selection (`[data-page-id]` of `PageSlot`), else the focused page.
- When no Persephone window is focused at event time (the user copied and switched away), the most recently focused window answers.

## Design

One rule in main, new module `src/main/clipboard/private-copy.ts`:

```ts
import { webContents, type WebContents } from "electron";
import { pageOwnerOf } from "../browser/page-owner";

/** App windows whose page in front is private or session only, as their renderer last said. */
const privateFront = new WeakSet<WebContents>();

export function setFrontPagePrivacy(window: WebContents, isPrivate: boolean): void {
    if (isPrivate) privateFront.add(window);
    else privateFront.delete(window);
}

/** A browser page (tab, popup) answers for itself; an app window answers for the page in front of it. */
export function isPrivateCopySource(contents: WebContents | null | undefined): boolean {
    if (!contents || contents.isDestroyed()) return false;
    const owner = pageOwnerOf(contents);
    return owner ? owner.isPrivate : privateFront.has(contents);
}

/** For a copy that Chromium wrote: the focused contents, else the window the user used last. */
export function isPrivateCopyInFront(lastUsedWindow: WebContents | undefined): boolean {
    return isPrivateCopySource(webContents.getFocusedWebContents() ?? lastUsedWindow);
}
```

The caller passes the last used window: `private-copy.ts` must not import `open-windows.ts` (import cycle through
`voice-typing-controller.ts`).

The renderer pushes the window's answer whenever it changes. Main evaluates the rule synchronously when the watcher line arrives.
A pushed value is chosen over asking the renderer at event time: a question is asynchronous (it runs after the user may have switched,
and waits for a busy renderer), and the push travels on the same IPC channel as `clipboardWriteText`, so it always arrives first.

## Implementation plan

1. [x] Add `src/main/clipboard/private-copy.ts` (above).
2. [x] `src/main/clipboard/clipboard-service.ts`, `processSidecarLine`: decide before the queue (before any await).

   ```ts
   // before
   markEmittedSequence(parsed.sequence);
   void enqueue(() => captureChange(parsed));
   // after
   markEmittedSequence(parsed.sequence);
   // Chromium writes a page's copy as our own process, so "not for history" is decided here.
   const lastUsedWindow = openWindows.liveRenderers({ includeBoardMode: true, readyOnly: true })[0];
   if (!(parsed.exclusion.ownerTrusted && isPrivateCopyInFront(lastUsedWindow))) void enqueue(() => captureChange(parsed));
   ```

   Keep `markEmittedSequence` for skipped events: health needs it, and an earlier queued capture then sees a newer sequence and does
   not read the live clipboard.
3. [x] `src/main/clipboard/system-clipboard.ts`: the only place that builds the format. `writeClipboardText(text, isPrivate = false)`,
   `writeClipboardHtml(html, text, isPrivate = false)`, `writeClipboardPng(bytes, isPrivate = false)`.

   ```ts
   const EXCLUDE_TYPE = 'electron application/osclipboard;format="ExcludeClipboardContentFromMonitorProcessing"';

   async function writeItem(data: Record<string, Blob>, isPrivate: boolean): Promise<void> {
       await clipboard.write([new ClipboardItem(isPrivate ? { ...data, [EXCLUDE_TYPE]: new Blob(["1"]) } : data)]);
   }
   ```

   `writeClipboardText` keeps `clipboard.writeText(text)` when not private, else `writeItem({ "text/plain": ... }, true)`.
4. [x] `src/ipc/contracts/clipboard.ts`: add `setClipboardSourcePrivacy: (isPrivate: boolean) => Promise<void>`; add the optional
   `sessionOnly?: boolean` to `clipboardWriteText` and `clipboardWritePng`.
   `src/ipc/renderer/api.ts` is a proxy over the contract and needs no change.
5. [x] `src/ipc/main/clipboard-handlers.ts`:

   ```ts
   setClipboardSourcePrivacy: async (event, isPrivate) => setFrontPagePrivacy(event.sender, isPrivate === true),
   clipboardWriteText: async (event, text, sessionOnly) => writeClipboardText(text, !!sessionOnly || isPrivateCopySource(event.sender)),
   clipboardWriteHtml: async (event, html, text) => writeClipboardHtml(html, text, isPrivateCopySource(event.sender)),
   clipboardWritePng: async (event, bytes, sessionOnly) => writeClipboardPng(bytes, !!sessionOnly || isPrivateCopySource(event.sender)),
   ```
6. [x] `src/main/board-host/rpc/app.ts`: `clipboardWriteImage` and `clipboardWriteText` call `writeClipboardPng` / `writeClipboardText`
   with `isPrivateCopySource(entry.hostWebContents)` (keep the input checks; `clipboardWriteImage` passes `image.toPNG()`; drop the
   imports that become unused).
7. [x] `src/main/windows/voice-typing-controller.ts` `insertText`: `clipboard.writeText(text)` becomes
   `writeClipboardText(text, isPrivateTarget(target))`. `isPrivateTarget` is passed in by
   `src/ipc/main/voice-typing-handlers.ts` (it gives `isPrivateCopySource`) through `OpenWindow.insertVoiceTypingText`:
   the window layer must not import `private-copy.ts` (import cycle through `page-owner.ts`). A destroyed target gives
   `false`.
8. [x] New `src/renderer/api/internal/CopySourcePrivacyService.ts`, started in the `event-services` step of
   `src/renderer/api/app-startup.ts` beside `GlobalEventService`. Its one job: tell main whether the source page is session only.
   - State: `focusedId`, `paneId`, `sent: boolean | undefined` (undefined at start, so a reloaded window overwrites main's old value).
   - `refresh()`: `focused = pages.query.focusedPage`; when its id changed, clear `paneId` and move the `focused.state.subscribe`
     subscription to it (`markSessionOnly` changes only the page's state). `source = pages.query.findPage(paneId) ?? focused`;
     `value = isSessionOnlyPage(source)`; when `value !== sent`, call `api.setClipboardSourcePrivacy(value)`.
   - Triggers: `pages.state.subscribe` (active page, popover), the page state above, `document` `focusin` (the target) and
     `selectionchange` (`getSelection()?.anchorNode`). From the node, take `closest("[data-page-id]")`; only a page for which
     `pages.query.isPageVisible(id)` is true sets `paneId`. Focus outside a pane (popup menu, dialog, sidebar) keeps the last one.
9. [x] `src/renderer/api/clipboard.ts`: `toClipboard(text: string, options?: { sessionOnly?: boolean })`, passed to
   `api.clipboardWriteText`. Extend the doc comment: main marks copies of private and session-only pages.
10. [x] `src/renderer/editors/browser/webview-context-menu.ts`: `const sessionOnly = isPrivateBrowserSession(model.state.get());`
    (`src/shared/browser-agent-access.ts`), passed to the three `toClipboard` calls (`linkURL`, `srcURL`, `selectionText`).
11. [x] `src/renderer/editors/shared/image-actions.ts`: `copyPngBlobToClipboard(blob, sessionOnly?: boolean)`; `copy()` passes
    `!!this.sessionOnly` (read it before the export is awaited).
12. [x] Add the test (below); `npm run typecheck`, `npm run lint`.

Files that need no change: `clipboard_watch.rs` and all of `snip-tool`, `clip-service*.ts`, `copyClipboardItem`, `page-owner.ts`,
`page-session-privacy.ts`, `open-windows.ts`, `BrowserGuest.ts`, the other `toClipboard` callers, `board-context-menu.ts`.

## Concerns (decided)

- **Copy, then switch at once.** The event arrives some milliseconds after the copy (longer if the watcher retries a busy clipboard).
  A tab or window switch inside that gap is judged by the new page. Accepted: it needs a human action in that time.
- **Two copies in quick succession.** Each line is judged on arrival. A normal copy followed by a private one: the first capture
  finds a newer sequence and drops the live payloads (existing guard), so it never stores the private content.
- **Over-skipping.** A copy from the app sidebar or a dialog while a private page is in front is not recorded. Accepted: history only.
- **Background writers** (a board timer, a script) while the last used window shows a private page are skipped too. Accepted.
- **Under-skipping.** A copy inside DevTools of a private page is judged as a normal one; a copy in a private popup, then a switch to
  another program inside the event gap, is judged by the app window's page. Accepted.
- **Board RPC and voice typing** judge by the window's front page, not by the exact board frame. Accepted.
- **Linux:** history is unavailable, so part B and the renderer push have no effect there. Part A runs; the custom format is one more
  target that nothing reads (`clip-service-linux.ts` already writes a custom format this way). No platform branch. Not verified live.
- **Third-party clipboard managers** may still read a Chromium copy (Ctrl+C); we cannot add a format to Chromium's own write.

## Acceptance criteria

- With history on, a copy in an Incognito or Tor page (keys or menu) and in a session-only page adds no item; in a normal page it does.
- "Copy link address", "Copy image address", "Copy" of a private web page write the exclusion format; in a normal page they do not.
- Copy of a code block, link or image in a session-only page writes the exclusion format.
- Copies from normal pages, Monaco and other programs are recorded as before, also with a private page in a background tab.

## Test

Both tests use stand-ins in the main process of the test app: **nothing reads, writes or clears the real clipboard**.

**Helpers**, both run through `inMain`:

- `integration-test/tests/helpers/clipboard-stand-in.mjs` (written by US-2553, used unchanged): the in-memory
  `electron.clipboard`, `installClipboardStandIn` (throws unless every property was replaced), `lastWrite`,
  `removeClipboardStandIn`.
- `integration-test/tests/helpers/clipboard-watch-stand-in.mjs` (this task):
  - `installWatchStandIn(ctx)`: throws unless the five methods of `process.mainModule.require("electron").clipboard` (the
    object that the bundled app code calls) are the stand-in's functions. This check compares references and writes nothing.
    Then it replaces `spawn` of `process.getBuiltinModule("child_process")`; for `clipboard-watch` it returns a fake child
    that prints the ready line, answers pings with a pong on a later tick (the app counts a ping only after writing it) and
    closes with its stdin or `kill`.
  - `watchStandInStarted(ctx)`, `sendCopy(ctx, text)` (sets the stand-in content and prints one `clipboard-change` line
    with `ownerTrusted: true`), `removeWatchStandIn(ctx)` (waits for the close, then puts `spawn` back).
- The test asserts that history is off before the install. **Order in `finally`:** close the new pages, clear the history,
  set `clipboard.enabled` false, `removeWatchStandIn`, `removeClipboardStandIn`.

**File** `integration-test/tests/tools/clipboard/private-copies.test.mjs`; fixture
`integration-test/fixtures/http/browser/private-copies/page.html` (a title and one link). Use `openBrowserPage`, `activatePage`
(`tests/browser/helpers.mjs`); close all new pages in `finally`. Install the stand-in **before** history is enabled.

To open the context menu of a guest: blur the active element in the app (`ctx.script`; `window.screen` is refused while a
visible page is in Incognito mode), then in main find the webview by a `?m=` marker in its URL and
`guest.emit("context-menu", { preventDefault() {} }, { linkURL, mediaType: "none", editFlags: {}, x: 100, y: 100 })`;
click with `menus[0].click` (`{ dialog: true }`).

1. `"a copy in a private or session-only page is not stored"`, `requires: ["windows"]` (no `desktop`: nothing needs a
   visible window, and the tag skips the test on the second desktop): enable history; open and activate
   an Incognito page; `sendCopy("private")`. From its context menu choose `view-source`, wait for the new page to be active;
   `sendCopy("session")`. Open and activate a normal page; `sendCopy("normal")`; wait until the history holds "normal"; assert
   "private" and "session" are absent (the queue is FIFO, so they would be there). Fails today: all three are stored.
2. `"copy link address of a private page is marked"`, no requirement: in an Incognito page choose `copy-link-address`; wait for the
   write; assert its types contain `EXCLUDE_TYPE` and the text is the link. Same in a normal page: the types do not contain it.
   Fails today: the Incognito write has no exclusion format.

**Result on the unfixed code** (2026-12-24, `--test "Private copies"`, 0 skipped): both fail for the expected reason.
"not stored": the private and the session copy are both in the history (`[true, true]`, expected `[false, false]`).
"is marked": the Incognito link write has no exclusion format (`private: false`).

**Result on the fixed code** (2026-12-24, same command): 2 passed, 0 failed, 0 skipped.

**Proved:** the Incognito and the session-only copy are not stored and the normal one is; "Copy link address" writes the
exclusion format in an Incognito page and not in a normal page.

**Not proved by these tests:** that real Chromium copies (Ctrl+C, Cut) arrive with `ownerTrusted` and are skipped; that the real
format reaches Windows and its history obeys it; OS window focus; the grouped-pane rule; popups; images; board and voice writes.

**Manual check for the user** (made-up text; clipboard history on in Persephone and Windows): copy text in an Incognito page with
Ctrl+C, then with the menu, then copy a link address: neither Persephone's Clipboard panel nor Win+V shows any. Repeat in a normal
page: both show it (Win+V does not list Ctrl+C copies of a web page, which is Chromium's own mark). Group a private page with a text
page, copy in the text page: the panel shows it. Copy in a private page and switch to another program at once: the panel stays clean.

## Documents at epic end

- `doc/architecture/clipboard-history.md`: replace "without making capture depend on the source editor or page" with the rule, its
  owner (`private-copy.ts`), the renderer push and the known limits.
- `doc/architecture/key-files/main-process.md` (`private-copy.ts`), `key-files/app-api.md` (`CopySourcePrivacyService.ts`).
- `assets/guides/editors/browser/index.md` ("How to Open", after "save nothing to disk"): text copied in them is not kept in
  clipboard history.
- `assets/guides/editors/browser/layout.md` "Session-only pages": the same for these pages.
- `assets/guides/screens/settings.md` "Clipboard history": "including copies from Text Editor/Monaco and Browser" gets the
  exception: not from Incognito, Tor and session-only pages.
- `assets/guides/whats-new.md`: one fix line. No new English messages, so no translations.

## Files Changed

| File | Change |
|------|--------|
| `src/main/clipboard/private-copy.ts` | new: the rule "is this copy private" |
| `src/main/clipboard/clipboard-service.ts` | skip our own process's copy when a private page is in front |
| `src/main/clipboard/system-clipboard.ts` | `isPrivate` adds the exclusion format |
| `src/main/board-host/rpc/app.ts` | board writes go through `system-clipboard.ts` |
| `src/main/windows/voice-typing-controller.ts`, `open-window.ts`, `src/ipc/main/voice-typing-handlers.ts` | fallback write goes through `system-clipboard.ts`; the privacy predicate is passed in |
| `src/ipc/contracts/clipboard.ts`, `src/ipc/main/clipboard-handlers.ts` | new call, `sessionOnly` |
| `src/renderer/api/internal/CopySourcePrivacyService.ts` | new: pushes the source page's privacy |
| `src/renderer/api/app-startup.ts` | start the service |
| `src/renderer/api/clipboard.ts` | `sessionOnly` option of `toClipboard` |
| `src/renderer/editors/browser/webview-context-menu.ts` | pass the option |
| `src/renderer/editors/shared/image-actions.ts` | pass the option |
| `integration-test/tests/helpers/clipboard-watch-stand-in.mjs`, `tests/tools/clipboard/private-copies.test.mjs`, `fixtures/http/browser/private-copies/page.html` | tests (the clipboard stand-in is US-2553's file) |
