# US-2588: The end of a private session ends its downloads and handles

**Epic:** [EPIC-278](../../epics/EPIC-278.md)
**Findings:** BRW2-3, BRW2-B9 and one small item ("the fourth download that waits for a Save dialog is cancelled without a
message") of [05-browser.md](../../reviews/code-review-2026-12-24/05-browser.md); the backlog lines "A kept download of a
private page that moved to another window" and "A popup's download Save dialog outlives the popup".

## Goal

One end for everything private: when a Tor or Incognito session ends, its running and unsaved downloads and its
`session-src` handles end with it. The user is asked before such a download is lost. The Save dialog of a private
download does not add the file to the recent files of Windows.

## Background

### Today

- `src/main/browser/private-session.ts` owns the life of a private partition. `endPrivateSession(partition)` runs on a
  release by the renderer (`BrowserTorModel.dispose`, `BrowserProfileNetworkModel.dispose` for Incognito) and on
  `onWebContentsGone(host)` (window destroyed, app renderer crashed, app window reloaded). Order: keep the route, empty
  the session (`empty-session.ts`), release. Nobody else learns about the end. Every Tor and Incognito page is registered
  here (`tor-handlers.ts` `open`, `browser-network-handlers.ts` `apply`).
- `src/main/downloads/download-service.ts` ties a private download to the **editor id** (`entry.privateOwnerId`) and to
  the host renderer (`record.privateHost`). Three places end only files whose save failed (`canSaveAgain`):
  `downloads.discardUnsaved` (renderer, `BrowserEditor` dispose unless `movedOut`), `discardWithPrivateHost` (host window
  destroyed) and `dispose` (quit). A running download goes on after the page is closed until `emptySession` closes the
  connections; a finished one waiting for its Save dialog stays in the temp folder.
- Queued Save dialogs (`SavePathQueue`, keyed by the initiating `webContents`) still open for downloads of a closed page.
- `src/main/network/session-src-protocol.ts`: a handle lives 5 minutes, also after its session ended. A board-bound
  handle (`bindSessionSourceToBoard`) is a second entry with the same `session`.
- Page close asks through `PageModel.runConfirmRelease`, which skips every editor whose `modified` is false.
  `BrowserEditor` is never `modified`, so it is never asked. Page navigation (`PageLeave.leaveThen`) calls
  `confirmRelease` for every editor.
- Window close: a **board window** asks per page (`RendererEventsService.runClose`). A **normal window never asks**: it
  saves its state and closes (or hides). Private pages are not saved. So a normal (not private) running download is lost
  at quit today without a question. This task does **not** change that.
- `askSavePath` calls `dialog.showSaveDialog(parent, { defaultPath })`. For a popup's download, `parent` is the popup.
- No code in `src/` calls `app.addRecentDocument`, `setJumpList` or `setUserTasks` (searched with those names).
  `rememberDirFromPick` is already skipped for private downloads.

### Which key ties a download to a session

The `Session` object of the initiating contents (`webContents.session`). It is the same object for the tab, for its
popups and for `session.fromPartition(partition)`. The editor id is not enough: a page that moves keeps its editor id and
gets a **new** session in the target window.

### A page that moves to another window

The source editor is disposed, which releases the old session; the target starts a new one. Downloads of the old session
cannot follow. So a move loses running and unsaved downloads, as a close does: the user is asked first, and after "Yes"
they are ended. The new page's Downloads list is empty. This also ends the backlog line about a kept download after a move.

## Design

### Owners

| Rule | Owner |
|------|-------|
| "This session has ended" (announced once per partition) | `private-session.ts` |
| What happens to a download at that moment | `download-service.ts` (subscriber) |
| What happens to a handle and its running fetches | `session-src-protocol.ts` (subscriber) |
| What a private page would lose, and the question | `BrowserEditor` (predicate `unsavedDownloads` in `api/downloads.ts`) |
| When a window or a move asks for it | new `src/renderer/api/pages/session-loss.ts` |
| "This close may only hide the window" | `open-windows.ts` with `trayService.mayHideLastWindow()` |

`download-service.ts` already imports `private-session.ts`, so the announcement is a subscription. `private-session.ts`
imports neither subscriber.

### States at the end of a session (main)

| State of the download | Partial file | Finished file in temp | List entry | Message |
|---|---|---|---|---|
| Running, no path chosen (queued or not) | cancelled, deleted | - | removed | none |
| Running, path chosen | cancelled, deleted; the chosen file is not touched | - | removed | none |
| Held at the 32 MB limit | as running | - | removed | none |
| Running, Save dialog open | cancelled, deleted; the answer of the dialog is ignored | - | removed | none |
| Finished, waiting in the queue | - | deleted; no dialog opens | removed | none |
| Finished, Save dialog open (first or "Save again") | - | kept until the answer: path -> saved there; cancel -> deleted | removed after the answer | on a failed save: warning toast with the reason |
| Finishing (move runs) | - | the move ends (`moveFileOver` puts the whole file or nothing at the target) | removed after it | on a failed save: warning toast, temp deleted |
| Kept after a failed save | - | deleted | removed | none |
| Completed | - | the saved file is never touched | removed | none |
| Failed or cancelled | - | - | removed | none |
| Arrives after the end | cancelled at once | - | never added | none |

### Which end does what

| End | Asked first? | Result |
|---|---|---|
| Browser inner tab closed (also the last one, which is replaced by a blank tab) | no | the session lives: downloads go on |
| Popup closed | no | downloads go on; the Save dialog now belongs to the app window |
| Page closed or navigated away (user, script, agent) | yes, if anything would be lost | table above |
| Page moved to another window | yes | table above; "No" leaves the page where it is |
| Window closed (destroyed) | yes, per private page | table above; "No" keeps the window and ends a quit |
| Last window hidden to the tray | no | the session lives: downloads go on |
| Quit | yes, per private page | table above; `dispose` also deletes temp files whose dialog is still open |
| App renderer crashed or hung window destroyed | cannot ask | table above |
| App window reloaded (also a language change) | no (private pages are lost without a question today) | table above |
| Process killed | cannot | the next start deletes `*.part` (existing) |
| Browser-session window of a board | no (the board owns it) | table above |

An agent that closes such a page gets the normal dialog answer of `pages.closePage` (attention with the open dialog) and
must answer `dialogs[0].click("Yes")` or `"Cancel"`. The text holds only a count. Which dialogs an agent may see is
US-2591: this dialog is raised by the page that loses the downloads.

## Implementation plan

Step 0 is applied **before** the tests run on the unfixed code; it changes only test instances.

### 0. `src/main/test-mode/downloads.ts`: a test can answer the Save dialog

```ts
// before
import { app } from "electron";
...
    if (!isTestInstance()) return undefined;

// after
import { app, dialog } from "electron";
...
    if (!isTestInstance()) return undefined;
    // A test that put its own stand-in in place of the native dialog answers it itself.
    if ((dialog.showSaveDialog as { persephoneTestStandIn?: boolean }).persephoneTestStandIn) return undefined;
```

### 1. `src/main/browser/private-session.ts`: announce the end

Add:

```ts
const endListeners = new Set<(ses: Session) => void>();
const endedSessions = new WeakSet<Session>();

/** Calls `listener` once for each private session that ends, synchronously, before the session is emptied. */
export function onPrivateSessionEnded(listener: (ses: Session) => void): () => void {
    endListeners.add(listener);
    return () => { endListeners.delete(listener); };
}

export function isEndedPrivateSession(ses: Session): boolean {
    return endedSessions.has(ses);
}
```

In `endPrivateSession`, after `current.stopWatching();` and **before** the first `await`:

```ts
    const ses = session.fromPartition(partition);
    endedSessions.add(ses);
    for (const listener of endListeners) {
        try { listener(ses); }
        catch (error) { console.warn(`[private-session] Could not announce the end of ${partition}: ${errMessage(error)}`); }
    }
```

Use `ses` for the existing `emptySession` call.

### 2. `src/main/downloads/download-service.ts`

**Record.** Remove `watchingHost`. Add `privateSession?: Session;` and `sessionEnded?: boolean;`. `choosingPath` now means
"a Save dialog is open" (first dialog or Save again).

**`init()`:** `onPrivateSessionEnded((ses) => this.endSession(ses));`

**New methods** (they replace `removeKept` and `discardWithPrivateHost`; `discardDownload` calls `drop`):

```ts
    /** The private session of a download ended. A finished file whose Save dialog is open, or whose move runs, settles first. */
    private endSession(ses: Session): void {
        for (const record of [...this.downloads.values()]) {
            if (record.privateSession !== ses) continue;
            record.sessionEnded = true;
            if (record.entry.status === "downloading") {
                record.item?.cancel();
                this.drop(record);
            } else if (!record.choosingPath && !(record.finishing && record.entry.status !== "completed")) {
                this.drop(record);
            }
        }
    }

    /** Remove the entry and its temp file. A saved file is never touched. */
    private drop(record: DownloadRecord): void {
        this.downloads.delete(record.entry.id);
        try { fs.rmSync(record.tempPath, { force: true }); } catch { /* Still open: the "done" handler or the next start removes it. */ }
        this.notify(record, "eDownloadRemoved", { id: record.entry.id });
    }
```

(`finishing` stays `true` after a successful move, so the condition above keeps only a move that still runs.)

**`dispose()`** (at quit): replace the loop body so it covers every private temp file whose move does not run:

```ts
        for (const record of this.downloads.values()) {
            if (record.entry.privateOwnerId === undefined || record.finishing) continue;
            try { fs.rmSync(record.tempPath, { force: true }); } catch { /* Best effort: the startup cleanup removes it. */ }
        }
```

**`handleWillDownload`**, first lines of the method:

```ts
        // A late event of a session that already ended must not become an entry or a claim.
        if (isEndedPrivateSession(webContents.session)) { item.cancel(); return; }
```

At its end:

```ts
// before
        const privateOwner = owner.isPrivate && owner.editorId ? { ownerId: owner.editorId, host: owner.host } : undefined;
        return this.handleOrdinaryDownload(item, webContents, privateOwner);
// after
        return this.handleOrdinaryDownload(item, webContents, owner.host, owner.isPrivate ? owner.editorId : undefined);
```

**`handleOrdinaryDownload(item, webContents, host?: WebContents, privateOwnerId?: string)`** (remove
`PrivateDownloadOwner`; the call without a page owner passes two arguments):

```ts
        // One Save dialog at a time per page; a page that already has a full queue loses the download, and is told.
        if (!this.savePaths.hasRoom(webContents.id)) {
            item.cancel();
            sendToRenderer(host ?? webContents.hostWebContents ?? webContents, "eBoardNotify",
                { message: t("main.downloadsQueueFull"), type: "warning" } satisfies BoardNotifyMsg);
            return;
        }
        ...
        // A popup's dialog belongs to the page's app window, so it does not outlive the popup.
        const parentWindow = this.getParentWindow(host ?? webContents);
        ...
        entry: ...(privateOwnerId !== undefined ? { privateOwnerId } : {}),
        record: ..., privateHost: privateOwnerId !== undefined ? host : undefined,
                privateSession: privateOwnerId !== undefined ? webContents.session : undefined,
```

`getParentWindow` keeps its body; fix its comment (a popup no longer parents to itself).

**`chooseDownloadPath`:**

- Before the `testPath` branch: `if (this.downloads.get(record.entry.id) !== record) return; // dropped while queued`
- After `const filePath = await this.askSavePath(...)`:
  `if (this.downloads.get(record.entry.id) !== record) return; // cancelled with its session while the dialog was open`
- In the `catch`, the same check before `removeUnselectedDownload()`.

**`askSavePath`:**

```ts
        record.choosingPath = true;
        try {
            const result = await withNativeDialog(parent, "file", () => dialog.showSaveDialog(parent, {
                defaultPath,
                // A private download leaves no entry in the recent files of Windows.
                ...(record.entry.privateOwnerId !== undefined ? { properties: ["dontAddToRecent" as const] } : {}),
            }));
            ...
        } finally {
            record.choosingPath = false;
        }
```

**`saveAgain`:** in its `finally`, after `record.choosingPath = false;`:
`if (record.sessionEnded && !record.finishing && this.downloads.get(id) === record) this.drop(record);`
(the dialog was cancelled after the session ended).

**`trackDownload`**, first lines of the `done` handler:

```ts
            if (!this.downloads.has(record.entry.id)) { // dropped with its session
                record.item = undefined;
                void fs.promises.unlink(record.tempPath).catch((): void => undefined);
                return;
            }
```

**`finishDownloadMove`:** remove the `discardWithPrivateHost` call. After the `try/catch`:

```ts
        if (record.sessionEnded) {
            if (record.entry.status === "failed") { // nothing can retry it: say why
                sendToRenderer(record.privateHost, "eBoardNotify",
                    { message: record.entry.error ?? "", type: "warning" } satisfies BoardNotifyMsg);
            }
            this.drop(record);
        }
```

### 3. `src/main/network/session-src-protocol.ts`

Import `isEndedPrivateSession`, `onPrivateSessionEnded` from `../browser/private-session`.

```ts
/** One abort signal per session: its running fetches end with it. */
const sessionEnds = new WeakMap<Session, AbortController>();

function endSignal(ses: Session): AbortSignal {
    let controller = sessionEnds.get(ses);
    if (!controller) sessionEnds.set(ses, controller = new AbortController());
    return controller.signal;
}

function dropSessionSources(ses: Session): void {
    for (const [handle, entry] of sessionSources) {
        if (entry.session !== ses) continue;
        clearTimeout(entry.expiryTimer);
        sessionSources.delete(handle);
    }
    sessionEnds.get(ses)?.abort();
}
```

- `registerSessionSrcProtocol`: add `onPrivateSessionEnded(dropSessionSources);`
- `serveSessionSrc`: extend the expiry check to `|| isEndedPrivateSession(entry.session)` (a handle registered after the
  end is refused). Pass `signal: endSignal(entry.session)` to `entry.session.fetch(...)` and to `pinnedSessionFetch`
  (add `signal: AbortSignal` to `PinnedSessionFetchOptions`, and `signal` to the `lib.request` options). The pinned fetch
  uses Node, so `ses.closeAllConnections()` does not stop it.

### 4. Renderer: what would be lost, and the question

`src/renderer/api/downloads.ts`: delete `discardUnsaved`; add

```ts
/** The downloads a private page loses with its session: running, not saved yet, or kept after a failed save. */
export function unsavedDownloads(entries: readonly DownloadEntry[], privateOwnerId: string): DownloadEntry[] {
    return downloadsInScope(entries, privateOwnerId)
        .filter((d) => d.status === "downloading" || d.status === "awaitingPath" || d.canSaveAgain);
}
```

`src/renderer/editors/base/EditorModel.ts`, next to `needsReleaseConfirmation`:

```ts
    /** True when the editor holds something that a close, a move or a restart cannot keep. */
    get unsavedSessionData(): boolean { return false; }

    /** Asks before that is lost. False: keep it. */
    confirmSessionLoss(): Promise<boolean> { return Promise.resolve(true); }
```

`src/renderer/editors/browser/BrowserEditor.ts`: delete the line
`this.own(() => { if (!this.movedOut) downloads.discardUnsaved(this.id); });`. Import `unsavedDownloads`,
`showConfirmationDialog` and `DialogButton` (`../../api/dialogs/...`). Add:

```ts
    private get unsavedDownloadCount(): number {
        return unsavedDownloads(downloads.state.get().downloads, this.id).length; // only private entries carry an owner
    }
    override get unsavedSessionData(): boolean { return this.unsavedDownloadCount > 0; }
    override needsReleaseConfirmation(): boolean { return this.unsavedSessionData; }
    override confirmRelease(): Promise<boolean> { return this.confirmSessionLoss(); }
    override async confirmSessionLoss(): Promise<boolean> {
        const count = this.unsavedDownloadCount;
        if (!count) return true;
        return await showConfirmationDialog({
            title: t("browser.downloadsTitle"),
            message: t("browser.downloadsLoseQuestion", { count }),
        }) === DialogButton.yes; // default buttons Yes / Cancel, focus on Cancel
    }
```

`src/renderer/api/pages/PageModel.ts`: ask whoever needs a question, not only modified editors. For every editor other
than `ImageEditor` and `BrowserEditor`, `needsReleaseConfirmation` returns `modified`, so nothing else changes.

```ts
// runConfirmRelease, before
            if (!editor.modified) continue;
        ...
        if (main && main.modified) {
// after
            if (!editor.needsReleaseConfirmation(reason)) continue;
        ...
        if (main && main.needsReleaseConfirmation(reason)) {

// needsReleaseConfirmationFor, before
        return this.editors.some((editor) => editor.id !== this._mainEditorId && editor.modified && editor.needsReleaseConfirmation(reason))
            || !!this.mainEditor?.modified && this.mainEditor.needsReleaseConfirmation(reason);
// after
        return this.editors.some((editor) => editor.needsReleaseConfirmation(reason));
```

New `src/renderer/api/pages/session-loss.ts`:

```ts
/**
 * A window that is destroyed, and a move, end the private sessions of their pages. Asks page by page, with the page in
 * front. False: the user keeps one.
 */
export async function confirmSessionLoss(model: PagesModel, pages: readonly PageModel[], onAsk?: () => void): Promise<boolean> {
    for (const page of pages) {
        const holders = page.editors.filter((editor) => editor.unsavedSessionData);
        if (!holders.length) continue;
        onAsk?.();
        model.navigation.showPage(page.id);
        // The window may be hidden in the tray, or covered by the window a move just opened.
        void api.showWindowPage(appWindow.windowIndex, page.id);
        for (const editor of holders) if (!(await editor.confirmSessionLoss())) return false;
    }
    return true;
}
```

(Import `PagesModel` and `PageModel` as types only, so no cycle appears.)

`src/renderer/api/pages/PageTransfer.ts` `giveUp`, after the right-pinned check and before the page is marked departing:

```ts
        // A move starts a new private session: ask before unsaved downloads end with the old one.
        if (!(await confirmSessionLoss(this.model, [page]))) return null;
        if (this.model.query.findPage(pageId) !== page || !canBeginDetach(page) || this.departing.has(page.id)) return null;
```

`null` already means "the page stays" (`page-move.ts` `runMove` rolls back and closes a window it created; `movePageOut`
has no time limit).

### 5. Window close and quit

`src/ipc/contracts/window.ts`: `eBeforeQuit: EventObject<{ mayHide: boolean }>;`

`src/main/windows/open-window.ts`: add `mayHideOnClose?: () => boolean;` next to `onCloseStart`, and
`ask: () => this.send("eBeforeQuit", { mayHide: this.mayHideOnClose?.() ?? false }),`.

`src/main/windows/open-windows.ts`, in `registerWindowCloseStart`:

```ts
        // Whether `setCanQuit` may hide this window instead of destroying it; the renderer adds the user's setting.
        window.mayHideOnClose = () => {
            const record = this.findWindowDataByOpenWindow(window);
            return !!record && !record.boardRoot && this.isLastNormalWindow(record) && !appLifecycle.isQuitting
                && !isTestInstance() && trayService.mayHideLastWindow();
        };
```

`src/main/windows/tray-service.ts`:

```ts
    /** False when a hidden window could not be brought back (no reachable tray). */
    mayHideLastWindow(): boolean { return !(this.supported && !this.backend.available()); }
```

(`resolveLastWindowClose` uses it for `strandsApp`: `const strandsApp = !this.mayHideLastWindow();`.)

`src/renderer/api/internal/RendererEventsService.ts`: `handleBeforeQuit` takes
`(data: EventPayload<"eBeforeQuit">)` and calls `this.runClose(data.mayHide)`. In `runClose(mayHide)`, in the normal-window
branch, before `saveState`:

```ts
        const hides = mayHide && settings.get("window.close-to-tray");
        if (!hides && !appWindow.isSessionMode
            && !(await confirmSessionLoss(pages, pages.state.get().pages, () => this.reportClose("prompting")))) {
            appWindow.resolveWindowClose("cancel");
            return;
        }
```

The board-window branch needs no change: it already asks through `needsReleaseConfirmationFor`. A `"cancel"` answer
already ends a quit (`openWindows.resolveWindowClose` -> `cancelQuit`).

### 6. Text

`src/shared/i18n/en/browser.ts`:

```ts
    downloadsLoseQuestion: { message: { one: "{count} download of this private page is not saved yet and will be lost. Continue?", other: "{count} downloads of this private page are not saved yet and will be lost. Continue?" }, note: "Asked before a private (Incognito or Tor) browser page is closed or moved to another window while downloads are running or unsaved. Buttons: Yes, Cancel." },
```

`src/shared/i18n/en/main.ts`:

```ts
    downloadsQueueFull: { message: "Downloads of this page are already waiting for a Save dialog. Answer those first, then download this file again." },
```

Both go into every pack in `assets/languages/` at completion (with all plural categories of the pack's language).

`src/renderer/scripting/api-wrapper/PageCollectionWrapper.ts`, `closePage` help (agent text, English only):

```ts
help: "A modified page, or a private browser page with unsaved downloads, raises a dialog, and the call returns dialog attention while it is open. Answer it with dialogs[i].click(button) or dialogs[i].cancel().",
```

No `window.persephone` change.

### 7. Documentation (at completion)

- `doc/architecture/browser-editor.md`, "Saving a finished download" (the sentences from "A private download's held file
  is also deleted ..."), "Download limits" (queue message) and the disposal paragraph that says a moved page keeps
  unsaved downloads: describe the end of a private session as above.
- `assets/guides/editors/browser/index.md`, "Downloads": closing or moving a private page asks; its downloads end with it;
  saved files stay. `whats-new.md`: one bug-fix line.
- `doc/tasks/backlog.md`: delete "A kept download of a private page that moved to another window" and the section
  "A popup's download Save dialog outlives the popup".

## Tests

New module `integration-test/tests/browser/downloads/private-downloads.test.mjs`. Existing tests do not change behavior:
the downloads module uses the test folder, and the Incognito claim test cancels its download before anything can ask.

### Shared steps

- In `integration-test/tests/helpers/save-dialog.mjs`, add `holdDownloadDialogs(ctx)` (needs
  `main.scripting.enabled`, restored in `finally`). Through `main.script.execute`:

  ```js
  const original = electron.dialog.showSaveDialog; const calls = [];
  const standIn = (parent, options) => new Promise((resolve) => calls.push({ parentId: parent?.id, options, resolve }));
  standIn.persephoneTestStandIn = true;
  globalThis.__uiDownloadDialog = { original, calls }; electron.dialog.showSaveDialog = standIn;
  ```

  Returns `{ calls(), answer(index, filePathOrUndefined), restore() }`; `answer` resolves
  `{ canceled: !filePath, filePath: filePath ?? "" }`. No native dialog is ever opened.
- Private entries are not in `app.downloads` for the runner, so read main:
  `return [...downloadService.downloads.values()].filter((r) => r.entry.privateOwnerId !== undefined).map((r) => ({ status: r.entry.status, temp: r.tempPath, url: r.entry.url }));`
  and check temp files with `fs.existsSync`. Each test asserts first that the temp file exists while running (if Chromium
  writes under another name, check the folder for files that start with the entry id).
- A running download: `/download?name=us2588-<case>.txt&bytes=65536&chunks=200&ms=200` (about 40 s) set on
  `#download-slow` of the fixture `browser/downloads/index.html`, opened with `{ incognito: true }`. A finished one: the
  same page's small download. Targets are in a per-test folder under `ctx.fixture`.
- Cleanup: restore the stand-in, answer open calls with "cancel", cancel running downloads, close pages and windows
  (answer the new question with "Yes").

### Cases

| Name | Steps and assertions | On the unfixed code |
|---|---|---|
| closing a private page with a running download asks | `pages.closePage` with `{ dialog: true }`; a dialog titled "Downloads"; click "Cancel": page and download remain. Close again, "Yes": page gone, no private record, temp file gone, no file in `test-downloads` | `closePage` returns `true` without a dialog |
| a queued private download gets no dialog after the page is closed | stand-in held; start two small downloads; wait for one call and two records; close, "Yes"; the queued record and its temp file are gone, the first one stays; answer call 0 with a target: the file has the fixture text, `calls()` stays 1, no private record is left | no dialog on close; answering call 0 opens a second dialog |
| a private Save dialog does not add to the recent files | stand-in; one Incognito and one normal download; `options.properties` of the first has `"dontAddToRecent"`, of the second has not | the property is missing |
| a popup's download dialog belongs to the app window | stand-in; local `node:http` server: parent page with `window.open('/popup','_blank','width=640,height=520')`, popup with a link to an attachment; click in the popup (`{ tabId: popup.id }`); `parentId` equals `openWindows.windows[0].window.window.id` (read in main) | the id is the popup window's |
| a download that does not fit the Save dialog queue is reported | stand-in held; four attachment links, clicked one after the other; `app.ui.alerts.list` gets a message with "waiting for a Save dialog" | no message |
| closing a window with a private download asks | second window (`moveToNewWindow` of an empty page), Incognito page there with a running download; `windows[i].window.close`; dialog in that window; "Cancel": window stays; close, "Yes": window gone, temp file gone | the window closes at once |
| moving a private page with a running download asks | tab menu "Open in New Window" (anchor page active); dialog; "Cancel": the page is still in window 0, the extra window is gone, the download runs | the page moves without a question |
| the end of a private session ends its session-src handles | trusted `download-claim` fixture board; in the app window record the handle: `require("electron").ipcRenderer.on("eOpenClaimedBrowserDownload", (_e, d) => { window.__us2588 = d.sessionHandle; })`; claim from an Incognito page; `window.fetch("session-src://<handle>/?u=<encoded url>")` gives 200; close the Incognito page; the same fetch gives 403 | 200 after the close |

Both claim-test and session-src steps use loopback only. The page and window close tests use `dialogs[0]` calls with
`{ dialog: true }`.

Not tested by a UI test, with the reason:

- Quit: the unfixed app would really quit and break the run; it uses the same handshake and code as the window case.
- Hidden to tray: a test instance always quits on the last window (`setCanQuit`). Check by hand: close-to-tray on, close
  the last window with a running private download: no question, the download goes on.
- Held at 32 MB: the same branch as "running".
- Dialog open at the end, and a move that runs at the end: the native dialog is modal, so a user cannot close the page;
  the queued-download case covers the kept record with its open dialog.
- The real recent-files list of Windows is not read.

### Results

Run on the unfixed code with step 0 applied (`--area browser/downloads`), 0 skipped.

| Test | Result before the fix | Result after the fix |
|------|-----------------------|----------------------|
| closing a private page with a running download asks | failed: no dialog | passed |
| a queued private download gets no dialog after the page is closed | failed: no dialog, queued record and temp file stay, a second dialog opens | passed |
| a private Save dialog does not add to the recent files | failed: `dontAddToRecent` missing | passed |
| a popup's download dialog belongs to the app window | failed: the parent is the popup window | passed |
| a download that does not fit the Save dialog queue is reported | failed: no message | passed |
| closing a window with a private download asks | failed: no dialog | passed |
| moving a private page with a running download asks | failed: no dialog | passed |
| the end of a private session ends its session-src handles | failed: 200 after the close | passed |

Existing tests of `browser/downloads` through the changed code passed after the fix: the failed save with "Save again",
saving over an existing file, and the Incognito claim.

The window test reads and answers the question of the second window from main: the runner stops on a dialog of a window
that is not its own.

In two of the runs a download stayed in `downloading` for 10 s (once with no temp file), and the tests that wait for it
timed out. It did not repeat in the four runs of the same group that followed. A stand-alone Electron script without Persephone (80 small
downloads) showed the same kind of stall once: the file was created 2.3 s late, normally 0.1 s. So the likely cause is the file scan of
the computer, not the app; it is not proven. The test records
now name the transfer's state for the next time.

### Implementation notes

- `BrowserEditor.confirmSessionLoss` passes `editorRaiser(this)` to `showConfirmationDialog`, so the dialog of a user's private
  page is marked as raised by that page (US-2591).

## Edge cases

- Several private pages in one window: one question per page, each page shown first; "Cancel" on any keeps the window.
  Pages already answered with "Yes" keep their downloads, because nothing was disposed.
- A download finishes while the question is open: the count stays as asked; "Yes" still deletes what was not saved.
- Navigating a private browser page to something else (`PageLeave`) asks the same question.
- A download claimed by a board from a private page: no record exists; its handle ends with the session, so the board
  page that stays open can no longer read the source (403). That is intended.
- Proxied profiles are not private: their downloads and handles are unchanged.
- A Tor daemon restart or "Reconnect" does not end the session.
- A script that closes a private page with downloads waits for the user's answer, as for a modified page.

## Concerns (resolved)

1. **The epic names page and window close only; the move asks too.** A move ends the session in the same way, and the
   epic's goal is that the user is asked before a running download is lost. It is three lines in `giveUp`.
2. **The epic says the branch in `dispose` goes.** It stays as a small sweep: a quit while a private Save dialog is open
   would otherwise leave the finished file in the temp folder until the next start.
3. **The window handshake has no "destroy or hide" fact.** `eBeforeQuit` gets one field (`mayHide`); no new message.
4. **The question also counts finished but unsaved files.** They are lost in the same way; one message covers both.
5. **BRW2-B9 stays only partly verified.** `dontAddToRecent` is in Electron 44's `SaveDialogOptions.properties`
   (`node_modules/electron/electron.d.ts`), and Electron maps it to `FOS_DONTADDTORECENT` of `IFileSaveDialog`, which keeps
   the item out of the recent documents. It was not run. Windows may still keep the common dialog's own registry history
   (`ComDlg32` MRU keys), which no Electron option controls.
6. **Other ways into Windows' recent files.** "Open in Windows Default App" (`shell.openPath`) on a private download can add
   the file through Windows or the opening program. It is the user's explicit action and stays. "Show in Folder" and "Open
   in Persephone" add nothing through Persephone.
7. **A partial file that is still open** may refuse the synchronous delete on Windows; the `done` handler deletes it again,
   and the next start cleans `*.part`.
8. **Overlap:** US-2586 and US-2587 also edit `BrowserEditor.ts`; US-2586 edits `RendererEventsService.ts`. The changes are
   in different members; implement after or merge with care. US-2591 must treat this dialog as raised by the page.

## Acceptance criteria

- [ ] After a private session ends, no running download, no temp file and no list entry of it remains; saved files are
      untouched; an open Save dialog of a finished file still saves it.
- [ ] No queued Save dialog opens for an ended session.
- [ ] Close, move, window close and quit ask when a private page would lose a download; "Cancel" keeps everything.
- [ ] No question when the window is only hidden to the tray.
- [ ] A `session-src` handle of an ended session is refused and its running fetches stop.
- [ ] A private Save dialog gets `dontAddToRecent`; a popup's dialog belongs to the app window.
- [ ] A download over the queue limit shows a message.
- [ ] `watchingHost`, `discardWithPrivateHost`, `removeKept`, `discardUnsaved` are gone.
- [ ] New tests fail before (with step 0 applied) and pass after; `npm run typecheck`, `lint`, `i18n:check` pass.

## Files changed

| File | Change |
|------|--------|
| `src/main/test-mode/downloads.ts` | a stand-in dialog switches the test folder off |
| `src/main/browser/private-session.ts` | announce the end; `isEndedPrivateSession` |
| `src/main/downloads/download-service.ts` | end of session, dialog options, popup parent, queue message |
| `src/main/network/session-src-protocol.ts` | drop handles, abort fetches |
| `src/main/windows/open-window.ts`, `open-windows.ts`, `tray-service.ts` | `mayHide` |
| `src/ipc/contracts/window.ts` | `eBeforeQuit` payload |
| `src/renderer/api/downloads.ts` | `unsavedDownloads`; `discardUnsaved` removed |
| `src/renderer/editors/base/EditorModel.ts` | `unsavedSessionData`, `confirmSessionLoss` |
| `src/renderer/editors/browser/BrowserEditor.ts` | the question |
| `src/renderer/api/pages/PageModel.ts` | ask by `needsReleaseConfirmation` |
| `src/renderer/api/pages/session-loss.ts` | new |
| `src/renderer/api/pages/PageTransfer.ts` | ask before a move |
| `src/renderer/api/internal/RendererEventsService.ts` | ask before a window is destroyed |
| `src/renderer/scripting/api-wrapper/PageCollectionWrapper.ts` | help text |
| `src/shared/i18n/en/browser.ts`, `main.ts`, `assets/languages/*` | two messages |
| `integration-test/tests/browser/downloads/private-downloads.test.mjs` | new |
| `integration-test/tests/helpers/save-dialog.mjs` | `holdDownloadDialogs` |
| `doc/architecture/browser-editor.md`, `assets/guides/`, `doc/tasks/backlog.md` | at completion |

## Files that need no change

- `src/main/downloads/download-path-queue.ts` (a dropped record returns at once), `download-capture.ts` (its waiter ends
  with the guest).
- `src/main/browser/empty-session.ts`, `page-owner.ts`, `download-request-limiter.ts`.
- `src/main/network/tor-service.ts`, `browser-network-service.ts`, `src/ipc/main/tor-handlers.ts`,
  `browser-network-handlers.ts`, `download-handlers.ts`, `src/ipc/contracts/downloads.ts`.
- `src/main/windows/window-close.ts` ("prompting" and "cancel" exist), `page-move.ts`, `src/main/app/main-services.ts`.
- `BrowserDownloadsPopup.ts`, `DownloadButton.ts` (removed entries leave the list through `eDownloadRemoved`),
  `BrowserTorModel.ts`, `BrowserProfileNetworkModel.ts`, `PageLeave.ts`, `ImageEditor.ts`.
