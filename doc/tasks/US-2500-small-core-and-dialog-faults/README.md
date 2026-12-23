# US-2500: File errors, library folder, and three dialog faults

Epic: [EPIC-263](../../epics/EPIC-263.md). Findings: CORE-B20, CORE-B21
([04-renderer-core.md](../../reviews/code-review-2026-12-21/04-renderer-core.md)), and items 1, 3, 4 and the `data-type` note of
[US-2494](../US-2494-dialog-faults-from-live-check/README.md). US-2494 item 2 (dialog header icons) is **not** part of this task.

## Goal

A file operation that fails says so, the script library shows the folder that is set, and the three dialog faults and the menu
`data-type` fault are fixed at their owners.

## Differences from the epic design

1. **CORE-B21 uses `LatestRequest`**, not a "is it still the setting?" comparison. The comparison misses A -> B -> A (the first A run passes
   and starts a second watcher) and two overlapping refreshes. `LatestRequest` covers all three.
2. **CORE-B21's trigger is narrower than the review says.** `fs.exists` and `fs.listDirWithTypes` use synchronous Node calls for plain
   folders, so a slow network folder blocks the window instead of overlapping. The race happens when the setting changes twice in one task
   (a script, or a reloaded settings file): the two scans then interleave at each `await`, and the deeper folder finishes last.
3. **`mkdir()` also throws when the path is a file.** Today `_ensureDir` returns as soon as anything exists at the path.
4. **The `data-type` fault is wider than the US-2494 note.** `AppPopupMenuView.onMount` binds its state, `bind` applies at once, and that
   calls `menuView.update`. So every app context menu has `data-type="popover"` from the moment it opens.
5. **Item 3 is mostly the `mkdir` fix.** With "Copy example scripts" on, the dialog already stays open (the copy fails later). No new
   catalog message is needed: `dialogs.libraryLinkError` ("Failed to link library: {error}") is used.

## Background

### File errors (CORE-B20)

`src/renderer/api/fs.ts`: `_unlinkFile` and `_ensureDir` return `false` on failure; `delete()` and `mkdir()` ignore it.
`types/fs.d.ts` promises a no-op only for a missing file and for an existing folder. A move in `copy-files.ts` falls through from a failed
`rename` to copy + `fs.delete`, so a file held by another program (or on another drive) is copied, not deleted, and reported as moved.
Folder moves already report this (`removeDir` throws).

### Library folder (CORE-B21)

`src/renderer/api/library-service.ts`: `activateAsync` and `refreshAfterChange` write state and `this.watcher` after awaits with no check.
`src/renderer/core/utils/latest-request.ts` is the helper.

### Progress overlay (item 1)

`ProgressOverlayView` (`.../uikit/Progress/`, mounted once in `src/renderer/index.ts`, z-index 200) draws over `.dialog-shell` (z-index 100).
It shows while `progressState` has an item (after a 300 ms delay) or a screen lock. Every way to get a dialog under it:

| Where the progress is | How a dialog appears under it |
|---|---|
| `tree-drop-actions.ts` `runTreeTransfer` | `onConflict` -> `showTreeTransferConflictDialog` (the reported case; the dialog opens first, the overlay 300 ms later) |
| `BoardInfoInstallModel` `ui.showProgress(start(), ...)`, `board-lifecycle.ts` `ui.showProgress(...)` | any question the awaited work or a background event raises |
| `delete-actions.ts`, `os-clipboard.ts`, `tree-drop-actions.ts` copy/move | no question of their own; a dialog from elsewhere (unsaved changes, password, agent `ui.confirm`, board dialog) |
| Script `app.ui.showProgress` / `createProgress` / `addScreenLock` | `app.ui.confirm` and other dialogs from the same or another script |

No dialog starts a progress overlay for its own action (dialog models use `runBusy`), so nothing relies on the overlay covering a dialog.

A dialog is itself modal: `.dialog-shell` covers the whole window (`position: absolute; inset 0`). So the rule that fixes all cases:
**the blocking branch of the overlay is hidden while any dialog is open.** The window stays blocked by the dialog; when the last dialog
closes, the overlay is back. Notifications (`notifyProgress`) do not block and stay as they are. Poppers are not dialogs and are not affected.

A z-order rule by opening time was rejected: the overlay appears 300 ms after `show()`, and a later unrelated `show()` would cover the
waiting dialog again.

### Edit Link (item 4)

`TextareaView.handleKeyDown` calls `preventDefault()` for every Enter of a `singleLine` textarea. It runs before the event bubbles to the
dialog, and `EditLinkDialogModel.handleKeyDown` returns on `defaultPrevented`.

### Menu `data-type`

`PopoverView.ts`, `PopoverFloatingView.applyProps` writes `dataset.type = "popover"` on every update. The caller's `"data-type"`
(`MenuView` passes `"menu"`) is a rest prop, applied only at mount. What the user can notice: a context menu with more than 20 items has an
unpadded search box (`Menu.css` `[data-type="menu"] > [data-part="search"]`); a press on the parent menu while a submenu is open closes the
submenu at once (its outside-click ignore selector is `[data-type="menu"]`). Agents and tests cannot find context menus by `data-type`.

## Implementation plan

### 1. `src/renderer/api/fs.ts` (owner of the rule "a failed file operation throws")

- [x] Replace the two private methods:

```ts
/** A missing file is done already; anything else that leaves the item there is an error. */
private _unlinkFile(filePath: string): void {
    try {
        nodefs.unlinkSync(filePath);
    } catch (err) {
        if (this._isAbsent(filePath)) return;
        throw err;
    }
}

private _isAbsent(filePath: string): boolean {
    try {
        nodefs.lstatSync(filePath);
        return false;
    } catch (error: unknown) {
        const code = (error as NodeJS.ErrnoException).code;
        return code === "ENOENT" || code === "ENOTDIR";
    }
}

private _ensureDir(dirPath: string): void {
    try {
        nodefs.mkdirSync(dirPath, { recursive: true });
    } catch (err) {
        // Some roots refuse mkdir although they are folders.
        try { if (nodefs.statSync(dirPath).isDirectory()) return; } catch { /* not there */ }
        throw err;
    }
}
```

No other change in `fs.ts`: `delete`, `mkdir`, `write`, `append`, `writeBinary`, `copyFile`, `saveBinaryFile` and `_removeFile` call them.
For the writing methods the only difference is the error text when the parent cannot be created (they failed before too). `rename` does not
create folders. `deleteDataFile` / `deleteCacheMiscFile` have no callers. Archive paths are unchanged.

### 2. Callers of `delete` / `mkdir`

| Caller | Today on failure | After |
|---|---|---|
| `copy-files.ts` move, `fs.delete(source)` | success, two copies | No edit. The per-item `catch` reports it; both copies stay; the cut clipboard is kept (`os-clipboard.ts`) |
| `copy-files.ts` `copyEntry`, `fs.mkdir(dest)` | a file at `dest`: later error, or an empty folder "moved" and the source removed | No edit. Per-item error |
| `board-install.ts` (2 x temp zip) | ignored | No edit. Already in `try`/`catch`: a leftover download is harmless |
| `board-scaffold.ts` `generateBoardAuthoringGuide`, delete of `CLAUDE.md.tmp` in the `catch` | ignored | **Edit:** `await fs.delete(temporaryPath).catch((): void => undefined);` a leftover temp file must not replace the real error |
| `board-scaffold.ts` `createBoardFromTemplate` fallback `mkdir`, `copyDirInto` | fails at the next write | No edit. Rejects the create (the fallback) / goes to the fallback (the copy) |
| `board-version-install.ts` `mkdir(dir)`, `boards.ts` `create` | fails later | No edit. Rejects the call |
| `tools/tool-scaffold.ts` (3 x `mkdir`) | fails later | No edit. Rejects, or the existing template fallback |
| `tools/tool-log.ts` delete of an old log | ignored | No edit. In `try`/`catch`: the write below goes on |
| `custom-theme-storage.ts` `loadAll` and `initCustomThemeStorage`, `mkdir` | empty theme list | **Edit both:** `.catch((error: unknown) => console.warn("[Custom themes] No themes folder", error))`; startup must not fail for this |
| `custom-theme-storage.ts` `saveCustomTheme` `mkdir` | fails at the write | No edit |
| `custom-theme-storage.ts` `deleteCustomTheme` | resolves, theme stays | No edit. `app.themes.delete` rejects, the setting is not changed |
| `languages.ts` `delete` | `{ deleted: true }`, file stays | No edit. Rejects |
| `library-service.ts` `copyDirRecursive`, `LibrarySetupDialog.ts` `mkdir` | see item 3 | Inside `runBusy`: the message is shown, the dialog stays |
| `watched-data-file.ts` `begin` `mkdir` | the save reports and retries | **Edit:** `.catch((): void => undefined)` with a comment: the save creates the folder, reports and retries. A throw here would leave `start()` resolved with no watcher and nothing loaded |
| `window-recording.ts` `deleteTemporary` via `discardTemporaryRecording` | page closes, file stays | No edit. `VideoView.runTemporaryAction` shows the error, the page stays |
| the same via `VideoEditor.saveTemporaryRecording` | ignored | **Edit:** `.catch((): void => undefined)`; the copy is saved, the seven-day cleanup removes the temporary file |
| the same via `VideoEditor.deleteUnsavedRecording` | ignored | No edit (already in `try`/`catch`) |
| `editors/image/ImageEditor.ts` `dispose` | ignored | No edit (already in `try`/`catch`) |
| `editors/board/linux-board-shortcut-options.ts` `mkdir` | dialog opens anyway | **Edit:** `.catch((): void => undefined)`; the Save dialog still works, the user picks another folder |
| `scripting/script-library-actions.ts` `mkdir(scriptPanelDir)` | the write fails and is reported | **Edit:** move the line into the existing `try`, directly before `fs.write`, without the `exists` check |
| Scripts, `call` (`app.fs.delete` / `mkdir`), boards through `app.themes.delete` | resolves | Rejects (documented) |

`FileTreeProvider`, the editor cache, the draft store and the data files do not use these methods.

### 3. Script-facing text

- [x] `src/renderer/api/types/fs.d.ts`: `delete`: "Delete a file. No-op if the file doesn't exist; rejects when it is still there
  afterwards (in use, access denied, or a folder)." `mkdir`: "... No-op if the folder already exists; rejects when it cannot be created
  (also when a file has that name)." `assets/editor-types/fs.d.ts` is the generated copy (`vite.renderer.config.ts` plugin); keep it equal.
- [x] `assets/guides/scripting/api/fs.md`: the same two facts under `delete` and `mkdir`.
- [x] `assets/guides/agents/scripting/the-app-object.md`, `app.fs` block: the two comments get "throws if it cannot".
- [x] `src/renderer/scripting/ai-vision/namespaces/fs.ts`: summaries of `delete` and `mkdir` say "rejects on failure".

### 4. `src/renderer/api/library-service.ts` (CORE-B21)

- [x] Add `private readonly loads = new LatestRequest();`; the disposer becomes `this.own(() => { this.loads.cancel(); this.stopWatching(); });`.
- [x] `deactivate()` and the empty-path branch of `activate()` call `this.loads.cancel()`.
- [x] `scan` becomes a pure read; only `apply` callbacks write state and the watcher:

```ts
private async readLibrary(libraryPath: string) {
    if (!await fs.exists(libraryPath)) return { exists: false, scriptPanelIndex: {}, allFiles: [] };
    const scriptPanelIndex = await this.scanScriptPanel(libraryPath);
    return { exists: true, scriptPanelIndex, allFiles: await this.scanAllFiles(libraryPath) };
}
```

`activate`: `void this.loads.run(() => this.readLibrary(p), apply)`, where `apply` writes the two state fields and, when `exists`,
`startWatching(p)`. `refreshAfterChange`: `await this.loads.run(() => this.readLibrary(p), apply)`, where `apply` writes the state, calls
`scriptLibrary.invalidateLibraryCache()` and then does the `autoload-service` mark (the dynamic import stays).
A refresh cannot drop a pending activation: the watcher starts only after the activation applied.

### 5. `src/renderer/api/dialogs/LibrarySetupDialog.ts` (item 3)

```ts
// before
if (!await fs.exists(trimmed)) await fs.mkdir(trimmed);
// after: creates the folder or proves it is one; an archive path keeps the old check so the archive is not rewritten
if (!isArchivePath(trimmed) || !await fs.exists(trimmed)) await fs.mkdir(trimmed);
```

A file path, or a name the OS refuses, now throws into `runBusy`: message, dialog open, setting unchanged.

### 6. Progress overlay (item 1; owner: `ProgressOverlayView`)

- [x] `ProgressOverlayView.ts`: prop `dialogOpen?: boolean` ("A dialog is open: the blocking overlay steps back, the dialog blocks the
  window"). In `onMount` and `onUpdate`: `this.root.toggleAttribute("data-dialog-open", Boolean(props.dialogOpen));`. The projection and
  `data-mode` do not change.
- [x] `Progress.css`: `[data-type="progress-overlay"][data-dialog-open] [data-part="blocking"] { display: none; }`
- [x] `src/renderer/index.ts` (uikit must not import `api/`, so the mounting code connects them; reuse `dialogsState` and `isModalOpen`):

```ts
const progress = new ProgressOverlayView({ dialogOpen: isModalOpen() });
container.append(progress.root);
progress.mount();
const releaseDialogWatch = dialogsState.subscribe(() => progress.update({ dialogOpen: isModalOpen() }));
// in the disposer, before progress.dispose(): releaseDialogWatch();
```

### 7. `src/renderer/uikit/Textarea/TextareaView.ts` (item 4; owner of the single-line Enter rule)

- [x] `handleKeyDown`: suppress only an unmodified or Shift Enter:
  `if (this.props.singleLine && event.key === "Enter" && !event.ctrlKey && !event.metaKey) event.preventDefault();`
- [x] So that a modified Enter still cannot insert a line in a field without a host handler, add a `beforeinput` listener in
  `syncEditableListeners`: when `singleLine` and `inputType` is `insertLineBreak` or `insertParagraph`, `preventDefault()`.
- [x] Update the `singleLine` doc comment: Enter never inserts a line; Ctrl/Cmd+Enter is left to the host.

The other single-line users (`TextListField`, `VideoView`, Mneme search) handle their own Enter and keep working.

### 8. `src/renderer/uikit/Popover/PopoverView.ts` (`data-type`)

```ts
// applyProps: add to the destructuring
"data-type": dataType,
// before
this.root.dataset.type = "popover";
// after
this.root.dataset.type = dataType ?? "popover";
```

This also keeps `header-quick-settings` and `page-pipe-status-popover`, whose CSS selects on their own type. Nothing selects
`[data-type="popover"]`.

### 9. Docs

- [x] `doc/tasks/US-2494-dialog-faults-from-live-check/README.md`: note that items 1, 3, 4 and the `data-type` note are done here; item 2 stays.

## Tests

All new tests start with "Small faults:" so `--area <module> --test "Small faults"` runs only them.

- [x] New helper `integration-test/tests/helpers/lock-file.mjs`: move `lockFile` out of `core/data-files/main-stores.test.mjs`, with a
  `share` parameter (default `"None"`). `"Read"` lets a copy read but refuses delete and rename. Import it in `main-stores.test.mjs`.

| Module | Test | What the user does, and what is checked | Why it fails today |
|---|---|---|---|
| `core/files/files.test.mjs` (`windows`) | Small faults: a script learns that delete and mkdir failed | Holds a file (`"Read"`), then `app.fs.delete` rejects and the file is there; `mkdir` under a file and on a file reject; `delete` of a missing file and `mkdir` of an existing folder resolve | All of them resolve |
| `sidebar/explorer/explorer.test.mjs` (`windows`) | Small faults: a cut file that cannot be deleted is reported | Holds `locked.txt` (`"Read"`), Cut and Paste into a folder through the tree menu; a warning names the file, both copies exist | The rename fails, the copy works, the delete is silent: no warning |
| `boards/trees/transfer.test.mjs` (`launch`) | Small faults: the name conflict question is answered with the mouse | Copy board `Readme.md`, paste into a local folder that has one; wait for the dialog **and** for `[data-type="progress-overlay"][data-mode="progress"]`; `window.screen.click('[data-name="tree-transfer-overwrite"]')`; the file has the board's text | The click fails: covered by the overlay |
| `shell/dialogs/lifecycle.test.mjs` | Small faults: a dialog over a screen lock can be clicked and the lock still blocks | A script takes `await app.ui.addScreenLock()`, asks `app.ui.confirm`, writes the answer, then waits for `window.__releaseLock`. Click the answer with `window.screen.click`; then `elementFromPoint` on the tab strip is inside the overlay; release | The click fails: covered |
| `shell/dialogs/forms.test.mjs` | Small faults: Link Script Library keeps a folder it cannot use | Uncheck "Copy example scripts"; type a path with `bad\|name`, click Link: alert, dialog open, setting empty. Then the path of a file: the same | The setting is saved and the dialog closes |
| `editors/links/link-operations.test.mjs` | Small faults: Ctrl+Enter saves from the title field | Edit a link, type a new title, press Control+Enter; the dialog closes and the saved file has the title | The dialog stays open |
| `shell/menus/menus.test.mjs` | Small faults: a tab context menu is a menu | Right-click a tab; `[data-name="app-popup-menu"]` has `data-type="menu"` | It is `"popover"` |
| `core/scripting/scripting.test.mjs` | Small faults: the script library shows the folder set last | Open the script panel with a library; one script sets `script-library.path` to a deep folder and at once to a small one; `scriptAvailableScripts` has only the small folder's script | The deep scan ends last and wins |

Timing: the conflict test waits for the overlay's `data-mode`, which is set in old and new code, so no sleep. The lock shows with no delay.
The library race has no timers: all file calls are synchronous, so the order depends only on the number of awaits; give the deep folder about
30 nested folders. It is settled when the script call returns. `forms.test.mjs` "A dialog keeps the keyboard..." stays valid (its `mkdir`
now fails first) and needs no change.

## Test results

| Test (all "Small faults: ...") | Before | After |
|---|---|---|
| a script learns that delete and mkdir failed | failed: `delete` resolved | passed |
| a cut file that cannot be deleted is reported | failed: no message | passed |
| the name conflict question is answered with the mouse | failed: button not clickable (covered; reported as "clipped by body") | passed |
| a dialog over a screen lock can be clicked and the lock still blocks | failed: button not clickable | passed |
| Link Script Library keeps a folder it cannot use | failed: the dialog closed | passed |
| Ctrl+Enter saves from the title field | failed: the dialog stayed open | passed |
| a tab context menu is a menu | failed: `"popover"` | passed |
| the script library shows the folder set last | failed: the deep folder's script | passed |

In `core/data-files/main-stores.test.mjs`, the two tests that use the moved `lockFile` helper pass after the change. The locked trust list
test failed once and passed when run again.

## Concerns (resolved)

- **A caller that relied on silence:** listed and handled in section 2.
- **`mkdirSync` on a drive or share root:** the `stat` fallback in `_ensureDir` covers it.
- **Dialog open while a lock is held:** an older dialog becomes clickable too. It is waiting for the user, which is the intent.
- **Progress Cancel button** is hidden under a dialog. The only cancelable progress is the tree transfer, whose dialog has Cancel.
- **Keyboard under the overlay** is not blocked today and is not changed here.
- **Errors after a failed move** are the Node text (`EBUSY: ... unlink`), like the other paste errors. No new message.

## Acceptance criteria

- `app.fs.delete` and `mkdir` reject when the item is still there or was not created; missing file and existing folder stay no-ops.
- A move whose source cannot be deleted reports that item and leaves both copies.
- Two library changes in a row leave the last folder shown and one watcher.
- A dialog shown during a progress or screen lock can be used with the mouse, and the window stays blocked; the overlay returns afterwards.
- Link Script Library never saves a path that is not a folder.
- Ctrl+Enter saves from the Edit Link title field and inserts no line break anywhere.
- An app context menu keeps `data-type="menu"`.
- The new tests fail before and pass after; `npm run typecheck` and `npm run lint` pass.

## Found, not fixed

- `assets/guides/scripting/api/ui.md` and the `ai-vision` text show `addScreenLock` / `createProgress` as synchronous; both return a promise.
- `ProgressOverlayView` shows a notification instead of a running blocking overlay for its two seconds, so the window is not blocked then.
- Link Script Library accepts a relative path (created under the app's working folder).

## Files changed

| File | Change |
|---|---|
| `src/renderer/api/fs.ts` | `_unlinkFile`, `_ensureDir` throw |
| `src/renderer/api/boards/board-scaffold.ts`, `custom-theme-storage.ts`, `watched-data-file.ts` | handle the new rejection |
| `src/renderer/editors/video/VideoEditor.ts`, `editors/board/linux-board-shortcut-options.ts`, `scripting/script-library-actions.ts` | handle the new rejection |
| `src/renderer/api/library-service.ts` | `LatestRequest` |
| `src/renderer/api/dialogs/LibrarySetupDialog.ts` | verify the folder |
| `src/renderer/uikit/Progress/ProgressOverlayView.ts`, `Progress.css`, `src/renderer/index.ts` | step back under a dialog |
| `src/renderer/uikit/Textarea/TextareaView.ts` | leave Ctrl/Cmd+Enter to the host |
| `src/renderer/uikit/Popover/PopoverView.ts` | keep the caller's `data-type` |
| `src/renderer/api/types/fs.d.ts`, `assets/editor-types/fs.d.ts`, `scripting/ai-vision/namespaces/fs.ts`, two guides | failure behavior |
| `integration-test/tests/helpers/lock-file.mjs` (new), the eight modules above, `core/data-files/main-stores.test.mjs` | tests |
| `doc/tasks/US-2494-dialog-faults-from-live-check/README.md` | what moved here |

## Files that need no change

`copy-files.ts`, `os-clipboard.ts`, `tree-drop-actions.ts`, `delete-actions.ts`, `TreeTransferConflictDialog*.ts`, `progressModel.ts`,
`DialogView.ts`, `DialogFrameView.ts`, `focus-restore.ts`, `EditLinkDialog*.ts`, `MenuView.ts`, `AppPopupMenuView.ts`,
`latest-request.ts`, `board-install.ts`, `tool-scaffold.ts`, `tool-log.ts`, `languages.ts`, `ImageEditor.ts`, `src/shared/i18n/`.
