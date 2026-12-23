# US-2534: Settings fields, silent failures and the variables page

Epic: [EPIC-269](../../epics/EPIC-269.md). Findings: EDT-B16, EDT-B21, EDT-B20
([09-editors-tools.md](../../reviews/code-review-2026-12-21/09-editors-tools.md)).

## Goal

A board's text setting never loses typed characters. A failed action of the settings page shows a message.
`persephone.var.show()` and `app.boardVars.show()` show the variables editor also when the file is open in another editor.

## Background

All paths are under `src/renderer/` unless they say otherwise.

### Board settings (EDT-B16)

- `editors/settings/fields/BoardSettingFields.ts`: `BoardSettingController` serves five fields (checkbox, choice, string,
  multiselect, multiline). Number and folder-path settings do not use it: `NumberField` writes on blur or Enter,
  `PathField` writes after a dialog. They need no change.
- Order of a write: `setBoardSetting` runs in `requestQueue` (`api/board-settings/board-settings-bridge.ts`), inside it
  `boardSettings.set` runs in the store's queue (`BoardSettingsStore.ts`). Both are FIFO, so writes, resets and reads end
  in call order.
- Incoming values reach a field in three ways, all can be older than what the user typed:
  1. `write()` applies its own value when it ends, although newer writes wait.
  2. The store event. `subscribeBoardSettings` does not pass the event's value: it reads the stored value again when it
     delivers, which can be an earlier write of this same typing.
  3. `loadValue()` (start, failed write, reset).
- The file watcher: `BoardSettingsStore` holds a `TextFileModel` of `board-settings.json`. The watcher (300 ms batches)
  reads the file and `reloadFromModel()` takes `model.state.content` as the truth. `persist()` does not update the model.
  A read made before a later write and applied after it puts `parsed` back to the older content, notifies the older
  value, and a following `set()` of **another** id writes the old value back to disk. The next watcher batch corrects
  `parsed` only if no such `set()` came first.
- A failed write today calls `loadValue()`, which puts the stored text over what the user typed. A failed write of a
  disposed multiline field (`onDispose`) reports nothing.

### Silent failures (EDT-B21)

Detached promises of the Browser Profiles section (`editors/settings/sections/BrowserProfilesSection.ts`), all of them:

| # | Call | Today on failure |
|---|------|------------------|
| 1 | Clear data button: `void model.handleClearData(name)` | silent |
| 2 | Remove profile button: `void model.handleRemoveProfile(name)` | silent |
| 3 | Site permissions button: `void this.openPermissionsMenu()` (`getPermissionDecisions`) | silent |
| 4 | Menu item "Reset permissions": `void model.clearPermissionDecisions(name)` | silent |
| 5 | Menu item of one permission: `void model.removePermissionDecision(name, entry)` | silent |
| 6 | Bookmarks fields (default, named, Incognito, Tor): `onError` rethrows inside `void this.handleBrowse()` / `handleClear()` | silent |
| 7 | Tor program field: the same rethrow | silent |

- `void this.refreshTranslationTargets()` cannot reject: `listBrowserTranslationTargets` catches everything.
  `ProfileNetworkLineView` has no promise.
- The VLC field (`VideoPlayerSection.ts`) passes no `onError` and no `reportErrors`: `PathField.reportError` returns
  without a message. Owner of 7 and VLC: `fields/ExecutablePathField.ts`.
- `browserProfiles.remove` (`api/browser-profiles.ts`) awaits both main calls before it changes settings, so a failed
  removal already keeps the profile.
- The "Cleared" mark is set only after `clearData` resolves. A mark left by an earlier success can still be on screen
  (2 s) when a second attempt fails.
- Messages that exist in `src/shared/i18n/en/` and in all 17 packs, not used by any code today:
  `settings.failedClearProfileData` and `settings.failedDeleteProfile` (both `{name}`, `{error}`). Also used:
  `settings.failedChoose`, `settings.failedReset`, `settings.failedRead`, `browser.sitePermissions` as the `guard` label
  (`api.actionFailed`). **No new message, no translation work.**

### Variables page (EDT-B20)

- `editors/env-vars/open-env-vars.ts` dispatches `openRawLink` with target `env-vars-view`, finds the page by path and
  casts its main editor to `EnvVarsEditor`.
- `PagesLifecycleModel.openFile` with an existing page activates it and ignores the target. The open handler waits for
  `restore.ready` only for `app-api` links, so the page can still be restoring.
- `api/board-vars/admin-api.ts` `show()` without a namespace calls `app.openRawLink` itself: no error, but a text page
  stays a text page.
- `PageModel.switchMainEditor` → `editors/base/editor-switch.ts`: a text editor and a content-host board give the document
  to the variables editor (`hostTransferStrategy`, unsaved text goes with it). It returns silently when the page is inert
  or the user cancels a release question, and throws for an unknown id.
- `EnvVarsEditor.adoptHost` loads the data synchronously, so `focusNamespace` works right after the switch.

## Implementation plan

### 1. `editors/settings/fields/BoardSettingFields.ts`

- [x] `BoardSettingController`: count the writes and resets that have not ended. **Rule: while `pending > 0`, no incoming
  value is applied** (finished write, store event, `loadValue`). A write or reset also makes a read in flight stale.
  New constructor argument `keepDraftOnFailure`, `true` for the string and multiline fields.

```ts
// before
public start(): void {
    this.own(this.props.store.subscribe(this.props.id, (value) => this.applyValue(value as V)));
    void this.loadValue();
}
public async write(value: V): Promise<void> {
    try {
        await this.props.store.set(this.props.id, value);
        this.persistedValue = settingText(value);
        if (!this.isDisposed()) this.applyValue(value);
    } catch (error: unknown) {
        if (this.isDisposed()) return;
        this.props.onError?.("write", error);
        await this.loadValue();
    }
}

// after
/** Writes and resets that have not ended. While one waits, every incoming value is older than the user's. */
private pending = 0;

public start(): void {
    this.own(this.props.store.subscribe(this.props.id, (value) => {
        if (this.pending === 0) this.applyValue(value as V);
    }));
    void this.loadValue();
}

public async write(value: V): Promise<void> {
    this.pending++;
    this.readGeneration++;
    // A list or checkbox shows the choice at once, so the next choice is built on it.
    if (!this.keepDraftOnFailure && !this.isDisposed()) this.applyValue(value);
    try {
        await this.props.store.set(this.props.id, value);
        this.persistedValue = settingText(value);
    } catch (error: unknown) {
        this.pending--;
        // Also for a disposed field: the last text of a multiline field is written while it is disposed.
        this.props.onError?.("write", error);
        // Typed text stays; a choice goes back to what is stored.
        if (!this.keepDraftOnFailure && this.pending === 0 && !this.isDisposed()) await this.loadValue();
        return;
    }
    this.pending--;
    if (this.pending === 0 && !this.isDisposed()) this.applyValue(value);
}
```

- [x] `reset()`: the same count.

```ts
public async reset(): Promise<void> {
    this.pending++;
    this.readGeneration++;
    let failed = false;
    try {
        if (!this.props.store.reset) throw new Error("Board settings reset is unavailable.");
        await this.props.store.reset(this.props.id);
    } catch (error: unknown) {
        failed = true;
        if (!this.isDisposed()) this.props.onError?.("reset", error);
    }
    this.pending--;
    if (this.pending > 0 || this.isDisposed() || (failed && this.keepDraftOnFailure)) return;
    await this.loadValue();
}
```

- [x] `BoardStringField` and `BoardMultilineField` pass `true` as the fifth argument.
- [x] `loadValue()` stays as it is: the generation check covers a write that starts during the read.

### 2. `api/board-settings/BoardSettingsStore.ts` (the late watcher reload)

- [x] In `reloadFromModel`, apply the model content only while it is still the file's content. Compare through
  `readDataPath` (`api/data-files.ts`, queued behind this store's write of the same path) and `decodeBuffer`
  (`core/utils/text-encoding.ts`), as `watched-data-file.ts` does. When they differ, do nothing: the watcher reports the
  newer content next. A failed read goes to the existing `catch`.

```ts
const content = model.state.get().content || "";
const bytes = await readDataPath(fs.resolveDataPath("board-settings.json"));
// The watcher read the file some time ago; a later write may have replaced it since.
if (!bytes || decodeBuffer(bytes).content !== content) return;
const next = parseSettingsFile(content);
```

### 3. Profile actions

- [x] `editors/settings/sections/BrowserProfilesSectionModel.ts`: report in the model (it owns the actions).

```ts
// handleRemoveProfile
try {
    await browserProfiles.remove(name);
} catch (error: unknown) {
    ui.notify(t("settings.failedDeleteProfile", { name, error: errMessage(error) }), "error");
}

// handleClearData, after the confirmation
this.state.update((state) => { if (state.clearedProfile === profileName) state.clearedProfile = null; });
try {
    await browserProfiles.clearData(profileName);
} catch (error: unknown) {
    ui.notify(t("settings.failedClearProfileData", { name: label, error: errMessage(error) }), "error");
    return;
}

// permission actions
getPermissionDecisions = (name: string): Promise<BrowserPermissionDecisionEntry[] | undefined> =>
    guard(t("browser.sitePermissions"), () => browserProfiles.listPermissionDecisions(name));
removePermissionDecision = (name: string, entry: BrowserPermissionDecisionEntry): Promise<boolean | undefined> =>
    guard(t("browser.sitePermissions"), () => browserProfiles.removePermissionDecision(name, entry));
clearPermissionDecisions = (name: string): Promise<boolean | undefined> =>
    guard(t("browser.sitePermissions"), () => browserProfiles.clearPermissionDecisions(name));
```

- [x] `BrowserProfilesSection.ts` `openPermissionsMenu`: `if (this.isDisposed || !decisions) return;` (a failed read must
  not show "No saved site permissions").

### 4. Path fields

- [x] `BrowserProfilesSection.ts` `createBookmarksField`: replace `onError: (_operation, error) => { throw error; },`
  with `reportErrors: true,`.
- [x] `BrowserProfilesSection.ts` `TorProfileRowView`: remove the `onError` line of `createExecutablePathField`.
- [x] `fields/ExecutablePathField.ts`: remove the `onError` option (no caller is left) and pass `reportErrors: true`.
  This also reports the VLC field.

### 5. Variables page

- [x] `editors/env-vars/open-env-vars.ts`: one function for both callers, namespace optional.

```ts
export async function openEnvVarsPage(namespace?: string): Promise<void> {
    // ... path check and openRawLink as today; `envNamespace` only when `namespace` is given
    const { pages } = await import("../../api/pages");
    const page = pages.query.findPageByFilePath(path);
    if (!page) throw new Error(`The environment variables file could not be opened: ${path}`);
    // An existing page can still be restoring; a failed restore rejects here.
    await page.restore.ready;
    // An existing page keeps its editor when the file is opened again.
    if (page.mainEditor?.editorId !== EditorId.envVarsView) await page.switchMainEditor(EditorId.envVarsView);
    const editor = page.mainEditor;
    if (editor?.editorId !== EditorId.envVarsView) {
        throw new Error(`The environment variables file is open in an editor that was not switched: ${path}`);
    }
    if (namespace) (editor as unknown as EnvVarsEditor).focusNamespace(namespace);
}
```

The errors go to a board or a script, like the other literals of this file and of `board-vars-bridge.ts`.

- [x] `api/board-vars/admin-api.ts` `show()`: both branches become `await openEnvVarsPage(namespace)` (keep the dynamic
  import).

## Concerns

**Change from another window while the user types.** While a write waits, the event is dropped; the waiting write then
replaces the other window's value (last write wins, and it is the text on screen). With no write waiting, the other value
is applied, as today. The multiline field keeps its own rule: a focused, unsaved draft stays and wins on blur.

**The multiline field needs nothing of its own** apart from `keepDraftOnFailure`. `persistedValue` can lag behind while a
blur write waits, which at worst writes the same text twice. After a failed write the draft differs from
`persistedValue`, so the next blur tries again.

**Failed write.** String and multiline keep the typed text and show `settings.boardSettingSaveFailed` (or the error's own
text). The field then differs from the stored value until the next save or Reset. Checkbox, choice and multiselect go
back to the stored value.

**Reset while writes wait.** The queues are FIFO, so the reset runs after the writes, and the count keeps their results
and events away from the field. The field shows the default once. Clicking Reset from a focused multiline field blurs it
first, so the order is write, then reset.

**Variables page cases.**

| Case | Result |
|------|--------|
| Text editor with unsaved valid edits | switched, the edits move with the document, the page stays modified, the file on disk is unchanged |
| Unsaved invalid JSON | switched; the editor shows its error state and does not serialize over the text. Invalid JSON **on disk** already fails earlier, in `ensureInteractiveReady` |
| Encrypted, page not unlocked | switched; the editor shows Locked with the Unlock button. `focusNamespace` is kept and `loadData` keeps it after unlock |
| Content-host board is the page's editor | switched with `host-transfer` |
| File open only as a secondary editor | `findPageByFilePath` looks at main editors only: a new page opens. Unchanged |
| Page still restoring | waits on `page.restore.ready`; a failed or cancelled restore is the reported error |
| Switch refused (inert page, release question cancelled) | the second `editorId` check throws |
| File open in another window | `openFile` has no search across windows: this window opens its own page. Unchanged |
| `boardVarsAdmin.show()` without a namespace | same function, no focus |

The "Open Environment Variables" button of Settings (`SettingsSections.ts`) calls `app.openRawLink` and also only
activates a text page. It raises no error and no finding names it; it is not changed here.

**Where the epic design is incomplete** (it stays binding; these add to it):

1. It does not say what a failed write does to the field. Today the stored text replaces the typed one.
2. The controller cannot see that a value from the late watcher reload is old, so step 2 is in the store.
3. The multiselect and checkbox need the choice applied at once, or the gate would delay what they show.
4. A failed write of a disposed field reported nothing.

## Tests

Run with `npm run test:ui -- --area <module> --test "<prefix>" --with virtual-desktop,git --desktop 2`.
Before column: run on the unfixed code on 2026-12-23, 0 skipped.

| Test | File (`integration-test/tests/`) | Before |
|------|------|--------|
| Board text setting: fast typing never shows an older text and stores the whole text | `boards/bridge/board-text-setting.test.mjs` | failed: the input was set to `t`, `ty`, `typ`, … after the whole text was typed |
| Board text setting: a failed save keeps the typed text and shows a message (Windows) | same | failed: the input shows `saved` again, not `not-saved` |
| Browser profiles: a failed Clear Data shows a message and no cleared mark | `tools/settings-page/settings-page.test.mjs` | failed: no message (main log has the injected failure, renderer has an uncaught rejection) |
| Browser profiles: a failed Remove Profile shows a message and keeps the profile | same | failed: no message |
| Browser profiles: a failing file dialog shows a message for the bookmarks, Tor and VLC path fields | same | failed: silent for all three |
| Variables page: show() switches a page that has the file open as text | `editors/env-vars/env-vars.test.mjs` | failed: `focusNamespace is not a function` |
| Variables page: show() keeps unsaved text edits of the variables file | same | failed: `focusNamespace is not a function` |

After the fix (2026-12-23): all seven pass, 0 skipped. The file dialog test was corrected once: the window keeps three toasts, so each
made-up failure has its own number.

Added after the first run: the messages of failed profile actions showed Electron's "Error invoking remote method …" text. The rule that
removes it existed three times (`CdpSession.ts`, `page-events.ts`, `BrowserProfileNetworkModel.ts`); it is now `ipcErrorMessage` in
`src/shared/utils.ts`, used by all four.

The board setting tests are in a new file because `bridge-state.test.mjs` is changed by another task of the epic.
Their four small page helpers are copies of the ones there.

The profile tests replace the main handler through `inMain` (`ipcMain._invokeHandlers` for `invoke` channels,
`ipcMain.listeners` for the dialog request) and restore it in `finally`. No native dialog can open.

## Acceptance criteria

- [x] Fast typing in a board's string setting never changes the field to an older text; the whole text is stored.
- [x] A failed save of a text setting keeps the typed text and shows a message.
- [x] Failures of Clear data, Remove profile, the site permission actions and the bookmarks, Tor and VLC path fields
  show a message. A failed Clear data shows no "Cleared" mark; a failed removal keeps the profile.
- [x] `persephone.var.show()` and `app.boardVars.show()` end on the variables editor, also from a text page, with
  unsaved edits kept.
- [x] No new message. `npm run typecheck`, `npm run lint` and the seven tests above pass.
- [x] Live smoke test: type in a board's string setting; open the variables file as text and call
  `app.boardVars.show()`.

## Files changed

| File | Change |
|------|--------|
| `src/renderer/editors/settings/fields/BoardSettingFields.ts` | pending-write rule, draft kept on failure |
| `src/renderer/api/board-settings/BoardSettingsStore.ts` | ignore a reload of content that is no longer on disk |
| `src/renderer/editors/settings/sections/BrowserProfilesSectionModel.ts` | report profile and permission failures |
| `src/renderer/editors/settings/sections/BrowserProfilesSection.ts` | `reportErrors` for bookmarks, no menu after a failed read |
| `src/renderer/editors/settings/fields/ExecutablePathField.ts` | `reportErrors`, `onError` option removed |
| `src/renderer/editors/env-vars/open-env-vars.ts` | wait, switch, check; namespace optional |
| `src/renderer/api/board-vars/admin-api.ts` | `show()` uses the one function |
| the four test files above | written with this plan |

## Files that need no change

`fields/settings-store.ts`, `fields/PathField.ts`, `fields/NumberField.ts`, `sections/BoardSettingsSection.ts`,
`sections/VideoPlayerSection.ts`, `api/board-settings/board-settings-bridge.ts`, `api/browser-profiles.ts`,
`core/utils/guard.ts`, `editors/env-vars/EnvVarsEditor.ts`, `api/board-vars/board-vars-bridge.ts`,
`api/pages/PageModel.ts`, `api/pages/PagesLifecycleModel.ts`, `editors/base/editor-switch.ts`, `src/shared/i18n/**`,
`assets/languages/**`, `src/main/**`. No `window.persephone` change.
