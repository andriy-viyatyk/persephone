# US-2449: A failed download save keeps both files

Epic: [EPIC-253](../../epics/EPIC-253.md). Finding BRW-B12 of the
[2026-12-21 review](../../reviews/code-review-2026-12-21/05-browser.md).

## Goal

The file a download replaces stays whole until the new one is completely in place. A download whose save fails is
kept, shows why, and can be saved again.

## Background

### The bug (confirmed by code trace and a node probe)

`DownloadService.finishDownloadMove()` in `src/main/download-service.ts`:

```ts
await fs.promises.rm(savePath, { force: true });            // 1. old file removed first
try { await fs.promises.rename(record.tempPath, savePath); }
catch (error) {
    if (code !== "EXDEV") throw error;
    await fs.promises.copyFile(record.tempPath, savePath);
    await fs.promises.unlink(record.tempPath);
}
...
} catch (error) {
    record.entry.status = "failed"; ...
    try { await fs.promises.unlink(record.tempPath); } catch {}   // 2. download destroyed
}
```

`record.finishing` is never reset and no code path can offer the save again.

Probe on Windows 11 (Node 24.18 and the Electron-as-Node 24.22, libuv 1.52.1):

| Target | `fs.promises.rename` over it | `fs.promises.rm(force)` |
|---|---|---|
| ordinary file | replaces | removes |
| read-only file | `EPERM`, old file intact, source intact | **removes it** |
| open in another program (any share mode) | `EPERM`, both intact | `EBUSY` |
| open by Node (`openSync`, shares delete) | `EPERM`, both intact | **removes it** |
| a directory | `EPERM`, intact | `ERR_FS_EISDIR` |
| parent folder missing | `ENOENT`, source intact | succeeds |

So `rename` alone replaces safely and needs no `rm`. A read-only or in-use target is refused, which is the wanted result.

### Code that stays relevant

- Temp file: `app.getPath("temp")/persephone-downloads[-<profile>]/<id>.part`. It is deleted on: Save dialog cancelled,
  transfer cancelled or interrupted, successful move, failed save (the bug), and at the next start by
  `cleanupTemporaryDownloads()`. Clearing the list, quitting and closing a private page do not delete it.
- Only `completed` entries are persisted (`persist()`).
- `download-capture.ts` (agent `waitForDownload`) takes its items in `handleWillDownload` before
  `handleOrdinaryDownload`, uses its own folder and `fs.link` with unique names, and never replaces a file. It does not
  reach `finishDownloadMove`. There is no `download.saveAs` member.
- A test instance never shows the Save dialog: `testInstanceDownloadPath()` returns a free name in
  `<userData>/test-downloads/`. The path is chosen when the download starts, the file is written when it ends.
- Staging helpers that exist: `JsonFileStore.writeAsync()` (main: sibling temp, rename, remove on failure) and
  `src/renderer/content/providers/file-write-session.ts` (renderer: chunked sibling staging; main cannot import it).
  The new main helper is extracted from the first (guardrail 9).

## Design decisions

1. **Owner of replacement:** new `src/main/replace-file.ts`. `replaceFile()` stages a sibling file and renames it over
   the target; `moveFileOver()` renames, and only on `EXDEV` stages a flushed copy. `JsonFileStore.writeAsync()` uses
   `replaceFile()`. MAIN-7 (one durable writer) can later absorb or move this module; it is not built here.
2. **State:** a failed save stays `status: "failed"` with `error`, plus a new `canSaveAgain: true`. Scripts, agents and
   waiters keep seeing a failure. Returning to `awaitingPath` was rejected: it looks like an active download, and
   cancelling the dialog there deletes the file.
3. **UX:** the row gets a **Save again** button. It opens the Save dialog; cancelling it changes nothing.
4. **Only the row's own Dismiss discards a kept download.** Clear (and Dismiss on other rows, which calls
   `clearCompleted`) skips entries with `canSaveAgain`.
5. **A move to another window does not delete the kept file.** `movePageOut` detaches the page without disposing its
   `BrowserEditor` (only keep-alive editors are disposed), so `discardUnsaved` does not run. The entry's `privateHost`
   is the source window, so the target window does not list it; the source window lists it again if the page moves
   back (the editor id is preserved). If the page is closed in the other window, the file is deleted when the source
   window is destroyed or at quit. Moving the last page closes the source window, which deletes it.
   **Lifetime of the kept file:** for the running app. It is not persisted; a normal download's temp file is removed by
   the existing startup cleanup, as for a download still waiting for its path. A private download's kept file is also
   deleted when its browser page is disposed, when its window goes, and at quit.
6. **Two downloads saved to the same name at once:** not serialised. Each `rename` is atomic, so the target is always
   one whole file and the last save wins; the user chose that name twice. No claim registry.
7. **Leftover `.part` next to a target** (crash during a cross-volume copy): not scanned for; the old target is intact
   and user folders are not swept.
8. **Target inside the temp download folder:** refused (renaming a file onto itself "succeeds" and the startup cleanup
   would later delete it).
9. **Free space is not checked in advance.** `ENOSPC` fails the copy, the partial file is removed, both files remain.

## Implementation plan

Write the UI test first (see below), run it on the unfixed code, record the failure here.

**Before the fix (win32):** "a failed save keeps the old file and the download, and Save again completes it" failed with
`Expected "completed" toBe "failed"`: the read-only target was removed and replaced.

**After the fix:** both new tests pass; the whole `browser/downloads` module passes (8 of 8). With the first `rename` in
`moveFileOver` temporarily replaced by a thrown `EXDEV` error, the module also passed (8 of 8); the change was reverted.
`guides:check` passes.

- [x] **1. `src/main/replace-file.ts`** (new)

```ts
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/** Put a new file at `target` without touching the old one until the new one is complete: `stage`
 *  writes a sibling file, which is then renamed over the target. */
export async function replaceFile(target: string, stage: (temporary: string) => Promise<void>, suffix = ".tmp"): Promise<void> {
    const name = path.basename(target).slice(0, 100); // leave room for the unique part
    const temporary = path.join(path.dirname(target), `${name}.${process.pid}.${randomUUID()}${suffix}`);
    try {
        await stage(temporary);
        await fs.promises.rename(temporary, target);
    } catch (error) {
        await fs.promises.rm(temporary, { force: true }).catch((): void => undefined);
        throw error;
    }
}

/** Move `source` to `target`, replacing it. On failure both files are left as they were. */
export async function moveFileOver(source: string, target: string): Promise<void> {
    try {
        await fs.promises.rename(source, target);
        return;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
    }
    await replaceFile(target, async (temporary) => {
        await fs.promises.copyFile(source, temporary, fs.constants.COPYFILE_EXCL);
        const handle = await fs.promises.open(temporary, "r+");
        try { await handle.sync(); } finally { await handle.close(); }
    }, ".part");
    // The new file is in place; a source that cannot be removed is not a failed save.
    await fs.promises.rm(source, { force: true }).catch((): void => undefined);
}
```

- [x] **2. `src/main/json-file-store.ts`**, `writeAsync()`: keep the `mkdir`, replace the handle / rename / cleanup block with (same semantics: flag `wx`, `writeFile` closes before the rename, no fsync)

```ts
await replaceFile(filePath, (temporary) => fs.promises.writeFile(temporary, text, { encoding: "utf8", flag: "wx" }));
```

`saveSync()` and `tempPath()` stay.

- [x] **3. `src/ipc/api-param-types.ts`**, `DownloadEntry`: add
  `/** The save failed and the finished file is still held: it can be saved again. */ canSaveAgain?: boolean;`

- [x] **4. `src/ipc/contracts/downloads.ts`**: add `saveDownloadAgain: (id: string) => Promise<void>;` and
  `discardDownload: (id: string) => Promise<void>;` to `DownloadsApi`; change the event to
  `eDownloadFailed: EventObject<{ id: string; error: string; canSaveAgain?: boolean }>`.

- [x] **5. `src/ipc/main/download-handlers.ts`**: bind both with `event.sender`. `saveDownloadAgain` must not hold the
  reply while a dialog is open: `async (event, id) => { void downloadService.saveAgain(id, event.sender); }`.

- [x] **6. `src/main/download-service.ts`**
  - Imports: `moveFileOver` from `./replace-file`; `isPathInside` added to the `./utils` import.
  - One function `downloadTempDirectory()` for the path now spelled twice (`handleOrdinaryDownload`,
    `cleanupTemporaryDownloads`).
  - `DownloadRecord`: add `choosingPath?: boolean` (a Save again dialog is open).
  - New `private askSavePath(parent, record, defaultPath): Promise<string | undefined>`: the existing
    `withNativeDialog` + `dialog.showSaveDialog` + `rememberDirFromPick` (normal downloads only) block of
    `chooseDownloadPath`, returning `undefined` on cancel. `chooseDownloadPath` calls it and keeps its behaviour.
  - `finishDownloadMove`:

```ts
// before
await fs.promises.rm(savePath, { force: true });
try { await fs.promises.rename(record.tempPath, savePath); } catch (error) { ...EXDEV copy... }
...
} catch (error) {
    ...
    this.notify(record, "eDownloadFailed", { id, error });
    try { await fs.promises.unlink(record.tempPath); } catch { }
}

// after
if (isPathInside(downloadTempDirectory(), savePath)) throw new Error("Choose a folder outside the temporary download folder.");
await moveFileOver(record.tempPath, savePath);
...
} catch (error) {
    record.entry.status = "failed";
    record.entry.error = saveFailureMessage(error); // EPERM/EACCES/EBUSY: plain words, no temp path
    record.entry.canSaveAgain = true;
    record.targetPath = undefined;
    record.finishing = false;   // reset on failure only; a success must not run twice
    this.notify(record, "eDownloadFailed", { id: record.entry.id, error: record.entry.error, canSaveAgain: true });
}
```

  `saveFailureMessage(error)` returns "Failed to save download: " followed, for `EPERM`, `EACCES` and `EBUSY`, by
  "the file is read-only or open in another program, or the folder does not allow writing.", otherwise by
  `errMessage(error)`.
  On success also clear `record.entry.error` and `canSaveAgain` before notifying.
  - Public methods:

```ts
/** A kept download the caller may act on: a private one only from the window hosting its page. */
private keptDownload(id: string, sender: WebContents): DownloadRecord | undefined;

async saveAgain(id: string, sender: WebContents): Promise<void> {
    // return unless keptDownload && !choosingPath && !finishing
    // choosingPath = true
    // target = testInstanceDownloadPath(filename) ?? await askSavePath(BrowserWindow.fromWebContents(sender) ?? undefined,
    //          record, resolveDefaultPath({ kind: "save", defaultPath: record.entry.filename, location: "downloads" }))
    // after the await, return unless target && downloads.get(id) === record && record.entry.canSaveAgain  (guardrail 13)
    // targetPath = target; status "awaitingPath"; delete error and canSaveAgain; notify eDownloadAwaitingPath
    // await finishDownloadMove(record, record.hostUrl ?? record.entry.url, record.referrerUrl ?? "")
    // catch: console.warn (entry stays kept); finally: choosingPath = false
}

/** Delete a kept download and its file. */
discardDownload(id: string, sender: WebContents): void; // only canSaveAgain && !finishing; unlink temp, delete, notify eDownloadRemoved

/** At quit: a private download leaves no file behind. */
dispose(): void; // fs.rmSync(tempPath, { force: true }) in try/catch for every record with privateOwnerId and canSaveAgain
```

  - `clearCompleted`: add `if (dl.entry.canSaveAgain) continue;`.
  - In `finishDownloadMove`'s catch, when `record.entry.privateOwnerId !== undefined` and `privateHost` is set and not
    destroyed, register `record.privateHost.once("destroyed", ...)` once per record to delete the temp file and the entry
    if it is still kept. If `privateHost` is already destroyed, delete them at once.

- [x] **7. `src/main/main-services.ts`**, "download service" registration: add
  `dispose: () => downloadService.dispose()` and `disposalPhase: "quit"` (the shape used by "browser network"/"Tor";
  keep `startPhase`).

- [x] **8. `src/main/mcp/ai-vision/main-services.ts`**, `getDownloads` summary: add "a failed entry with canSaveAgain
  still holds the finished file."

- [x] **9. `src/renderer/api/downloads.ts`**
  - `eDownloadFailed`: set `dl.canSaveAgain = data.canSaveAgain`.
  - `eDownloadAwaitingPath`: also `delete dl.error; delete dl.canSaveAgain;`. `eDownloadCompleted`: the same.
  - Add `saveAgain = (id) => api.saveDownloadAgain(id);`, `discardDownload = (id) => api.discardDownload(id);` and

```ts
/** Delete the unsaved downloads of a private page that is closing. */
discardUnsaved = (privateOwnerId: string): void => {
    for (const d of downloadsInScope(this.state.get().downloads, privateOwnerId)) {
        if (d.canSaveAgain) void this.discardDownload(d.id);
    }
};
```

- [x] **10. `src/renderer/api/types/downloads.d.ts`**: add `saveAgain(id: string): void;` (doc: a failed entry with
  `canSaveAgain`; opens the Save dialog) and `discardDownload(id: string): void;`. `assets/editor-types/downloads.d.ts`
  is copied from it by the `editor-types` plugin in `vite.renderer.config.ts` (the running dev server does it); check
  it changed.

- [x] **11. `src/renderer/scripting/ai-vision/namespaces/downloads.ts`**: two members, `saveAgain(id)` (caution
  "opens a Save dialog; writes the user's file") and `discardDownload(id)` (caution "deletes the unsaved download");
  `clearCompleted` summary: unsaved downloads stay; `help`: add "A failed entry with canSaveAgain still holds the file."

- [x] **12. `src/renderer/editors/browser/BrowserEditor.ts`**, constructor, beside `this.own(() => this.testRun.dispose())`:
  `this.own(() => downloads.discardUnsaved(this.id));` (normal editors have no entry in that scope).

- [x] **13. `src/renderer/editors/browser/BrowserDownloadsPopup.ts`**
  - `rowShapeKey`: add `entry.canSaveAgain ?? false`.
  - `renderDownloads` `hasCompleted`: `failed` entries count only without `canSaveAgain`.
  - In `createDownloadItem`, when `entry.canSaveAgain`, add `ButtonView` `name: "downloads-save-again"`, `size: "sm"`,
    `variant: "ghost"`, label `t("browser.downloadsSaveAgain")`, `onClick: () => { void downloads.saveAgain(id); }`.
  - `downloads-dismiss` `onClick`: `entry.canSaveAgain ? () => { void downloads.discardDownload(id); } : this.clearCompleted`.

- [x] **14. `src/shared/i18n/en/browser.ts`**: `downloadsSaveAgain: { message: "Save again…" }`. The error texts from
  main stay English, like the existing "Failed to save download: ". Translations at epic completion.

- [x] **15. UI test**, typecheck, lint; add the result below.

- [x] **16. Docs** (at epic completion): `assets/guides/editors/browser/layout.md` ("When the downloads popup is open":
  `downloads-save-again`), `assets/guides/editors/browser/network-and-agent.md` ("Downloads" bullet: a failed save keeps
  the old file and the download; a read-only or open file cannot be replaced),
  `assets/guides/scripting/api/downloads.md` (the two methods, `canSaveAgain`, Clear keeps unsaved ones),
  `doc/architecture/browser-editor.md` ("Downloads" bullets: `replace-file.ts`, kept-file lifetime).

## UI test

Extend `integration-test/tests/browser/downloads/downloads.test.mjs` (area `browser/downloads`). Imports: `node:fs`,
`profileFolder` is already imported. Target folder: `path.join(await profileFolder(ctx), "test-downloads")`. Both tests
remove the target and its `name (1)` variant first, point `#download-slow` at
`/download?name=<name>&bytes=65536&chunks=32&ms=100` with `page.editor.evaluate`, click it, wait for `downloading`
(the path is chosen by then), and create the target with the content `OLD` before the transfer ends.

1. **"a failed save keeps the old file and the download, and Save again completes it"** (`us2449-kept.txt`).
   Block the replacement: on win32 `fs.chmodSync(target, 0o444)`; elsewhere make the target a directory.
   Wait for `failed`; expect the old content (win32), `error` containing "Failed to save download", `canSaveAgain`.
   Call `ctx.app.downloads.clearCompleted()` and expect the entry to remain. Open the popup, click
   `[data-name="downloads-save-again"]`, wait for `completed` (looked up by id); expect `savePath` to end `us2449-kept (1).txt`, its
   content `expectedBody(65536)`, and the old target unchanged. `finally`: `chmodSync(target, 0o666)`, discard a
   leftover kept entry, remove both files, close popup and page.
   **Fails today (win32):** the read-only file is removed and replaced, so the entry is `completed`, never `failed`.
   Elsewhere: `rm` fails on the directory, the download is deleted and there is no Save again.
2. **"saving over an existing file replaces it"** (`us2449-replace.txt`): writable `OLD` target; wait `completed`;
   expect `expectedBody(65536)` and no file in the folder starting `us2449-replace` and ending `.part`. A guard for the
   new path; it passes today too.

Not testable by the suite: the `EXDEV` branch (this machine has one volume). The implementer exercises it once by
temporarily throwing an error with `code: "EXDEV"` in place of the first `rename` in `moveFileOver`, running both tests,
and reverting. The private-page discard is verified by code review only (the kept file's folder is outside the profile).

## Other delete-then-write or overwrite-in-place sites (backlog, not fixed here)

| Site | Verdict |
|---|---|
| `renderer/api/window-recording.ts` `saveAs` → `app.fs.copyFile` | Overwrites the chosen file in place; a failed copy can lose the old one. The recording is kept. Backlog. |
| `renderer/api/copy-files.ts` `copyEntry` | Same in-place overwrite; a move deletes the source only after the copy. Backlog. |
| `renderer/api/boards/board-scaffold.ts` `generateBoardAuthoringGuide` | Deletes `CLAUDE.md` before writing the new one; a failure leaves none. Generated file, low. Backlog. |
| `main/catalog/catalog-index-store.ts` | Safe: backup, temp index, rename. |
| `renderer/api/boards/board-install.ts` | Safe: old folder renamed to a backup and restored on failure. |
| `clipboard-history-store.ts`, `custom-theme-storage.ts`, `languages.ts`, `recording-service.ts`, `download-capture.ts` | Safe: temp then rename or link. |
| `main/board-storage.ts` | Writes in place (no delete); durable writing is MAIN-7. |

## Concerns

- A target that is read-only or open in another program can no longer be replaced (before: read-only files were silently
  removed). The message says so in plain words, without the temp path.
- A scanner briefly holding the temp or target file now produces a failed save that Save again resolves.

## Acceptance criteria

- [x] No code in `download-service.ts` removes the target before the new file is in place.
- [x] After a failed save the old file is unchanged, the entry shows the error, and Save again writes the right bytes.
- [x] Clear keeps unsaved downloads; their Dismiss deletes the file.
- [x] A private page's unsaved download is deleted with the page, its window, or at quit.
- [x] A successful save over an existing file replaces it and leaves no partial file.
- [x] Both UI tests pass; typecheck and lint pass.

## Files that need no change

`src/main/download-capture.ts`, `src/main/download-path-queue.ts`, `src/main/test-mode/downloads.ts`,
`src/main/board-download-service.ts`, `src/renderer/editors/browser/DownloadButton.ts`,
`src/renderer/content/providers/file-write-session.ts`, `src/shared/write-session-lifecycle.ts`,
`src/renderer/api/window-recording.ts`, `eslint.config.mjs`.

## Files changed

| File | Change |
|---|---|
| `src/main/replace-file.ts` | New: `replaceFile`, `moveFileOver` |
| `src/main/json-file-store.ts` | Async write uses `replaceFile` |
| `src/main/download-service.ts` | Safe move, kept download, Save again, discard, dispose |
| `src/main/main-services.ts` | Download service disposal at quit |
| `src/main/mcp/ai-vision/main-services.ts` | Summary text |
| `src/ipc/api-param-types.ts`, `src/ipc/contracts/downloads.ts`, `src/ipc/main/download-handlers.ts` | Flag, two endpoints |
| `src/renderer/api/downloads.ts`, `src/renderer/api/types/downloads.d.ts`, `assets/editor-types/downloads.d.ts` | State and API |
| `src/renderer/scripting/ai-vision/namespaces/downloads.ts` | Two members |
| `src/renderer/editors/browser/BrowserEditor.ts`, `BrowserDownloadsPopup.ts` | Discard on dispose; Save again button |
| `src/shared/i18n/en/browser.ts` | `browser.downloadsSaveAgain` |
| `integration-test/tests/browser/downloads/downloads.test.mjs` | Two tests |
| guides and `doc/architecture/browser-editor.md` | See step 16 |
