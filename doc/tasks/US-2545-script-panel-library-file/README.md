# US-2545: The library script of the panel gets one owner

Epic: [EPIC-270](../../epics/EPIC-270.md). Findings: SCR2-B1 and SCR2-2 in
[07-scripting-agent-surface.md](../../reviews/code-review-2026-12-24/07-scripting-agent-surface.md).

## Goal

The script panel never runs an old copy of a library script without the user's knowledge and never overwrites a newer file without a
question. `ScriptPanelModel` owns "this text belongs to that file".

## Background

- `src/renderer/editors/base/script-panel/ScriptPanel.ts`: `ScriptPanelModel` with state `content`, `open`, `height`, `hasSelection`,
  `selectedScript`, `dirty`. The whole state is written (debounced 300 ms) to the editor cache of the page (`editorCache.saveFile`, name
  `script`) and read back by `restore`, which `TextFileModel.restore` calls. Restored text is never compared with the file.
- `src/renderer/scripting/script-library-actions.ts`: free functions `selectScript`, `saveScriptToLibrary`, `openScriptInTab` take a state
  and an update callback; a second type `ScriptPanelState`. Save calls `fs.write` with no look at the disk, then sets `dirty = false`.
- Callers: `ScriptPanelView.ts` (`selectProps`, `saveButtonProps`, `openInTab`), `TextPageKeymap.handleKeyDown` (Ctrl+S in the panel),
  `scripting/api-wrapper/TextEditorFacade.ts` (`selectScript`, `saveScript`, `openScriptInTab`).
- `libraryService` (`api/library-service.ts`) watches the library folder recursively (`subscribe` of `path-watch`, 300 ms). Every batch,
  also a content change, reads the library again and assigns new objects to `libraryService.state`, so its subscribers are called. It
  watches only after `ensureInitialized()`.
- `app.fs.write` (`api/fs.ts`) writes in place, as document saves do. `fs.exists` and `fs.read` are `async`, but the local file calls inside
  them are synchronous.
- Document saves ask through `askSaveProblem` (`editors/content-host/save-questions.ts`), title `editors.sourceChangedTitle`, messages
  `editors.sourceChangedMessage` / `sourceDiffersMessage`, hints `overwriteHint` / `reloadHint`, buttons Overwrite, Reload, Cancel. A save
  by a script or agent uses mode `"throw"` and never opens that question.
- Imports: `editors/` may import `scripting/` (no zone in `eslint.config.mjs` forbids it). `api/pages` imports `TextFileModel`, which imports
  `ScriptPanel.ts`, so **`ScriptPanel.ts` must not import `api/pages`** (import cycle). `library-service`, `api/ui`, `api/fs`, `settings` and
  `InputDialog` have no path back to `ScriptPanel.ts`.
- `MonacoEditorHostView.setValue` replaces the changed span as an undoable edit and does not call `onChange`.

## Rules (owner: `ScriptPanelModel`)

- `fileContent: string | null` is the text last read from or written to `selectedScript`. It is a new field of the persisted state; the other
  field names stay. An old cache has `null`.
- **The panel has no edits** when `!dirty` or `content === fileContent`.
- **Reload** (library change, and `restore`): with a selected script and no edits, read the file; after the await apply only if the same
  script is still selected and there are still no edits. Result: `content = fileContent = text`, `dirty = false`.
- **A reload that finds the panel's own text does not touch `content`**, and does not update the state at all when `fileContent` and `dirty`
  already agree (own save, another library file changed): no cache write, no cursor move. When only `fileContent` or `dirty` differ (an old
  cache), set those two, so a later save does not ask about a difference that is none.
- **File deleted or renamed:** keep the text and `selectedScript`, set `dirty = true`, so Save is enabled and can create the file again. When
  the file returns and the panel still has no edits, it is read again.
- **File there but unreadable:** change nothing.
- **Save compare:** ask only when the file exists, its text differs from the panel's text and differs from `fileContent`. With an old cache
  (`fileContent === null`) any difference asks, with `sourceDiffersMessage`.
- A file changed while the app was closed: a panel without edits shows the new text after restore; a panel with edits keeps its text and the
  first Save asks.
- **Run** does not read the file. A panel with edits whose file changed runs the panel's text, as today.
- **Restore does not wait:** it starts the reload without awaiting it. A Run in the moment before the reload ends runs the cached text; this
  is not worth a lock or a queue.
- Two panels with the same script are two models. Each one without edits reads a saved change; one with edits asks on its own Save.

## Decisions

- **`selectScript` keeps replacing unsaved text without a question.** The replacement is one undoable edit (Ctrl+Z), the ad-hoc script is
  always "dirty" so a question would appear at almost every pick, and `selectScript` of the facade must not wait on a dialog. The epic
  design asks for no question here.
- **A facade save never asks about a changed file.** `saveScript()` throws and writes nothing, as `saveFile()` of the same facade does. The
  library setup, name and overwrite dialogs of `saveScript()` stay (its summary already says it may open them; the call tree reports an open
  dialog as pending).
- **Buttons are Overwrite, Reload, Cancel** (Cancel focused). No Compare: the panel has none.
- **Writes stay `fs.mkdir` + `fs.write`,** as today and as document saves. A temporary file in the library folder would also wake the watcher.

- **One save at a time.** A script's save during a running one is refused (the running one may wait for the user); the button or Ctrl+S joins it.

## Implementation plan

- [x] 1. `editors/content-host/save-questions.ts`: move the "file differs" question into one exported function that `askSaveProblem` (the
  `changed` / `unverified` branch) and the panel call; keys, button order and default do not change.

```ts
export async function askSourceChanged(
    title: string,
    message: "editors.sourceChangedMessage" | "editors.sourceDiffersMessage",
    canCompare = false,
): Promise<SaveChoice>
```

The `unreadable` and `encoding` branches stay as they are.

- [x] 2. `ScriptPanel.ts`:
  - State: add `fileContent: string | null` (default `null`).
  - Fields: `private readonly reloads = new LatestRequest()`, `private readonly selections = new LatestRequest()`,
    `private saving: Promise<void> | undefined`, `private disposed = false`.
  - Constructor: `this.own(libraryService.state.subscribe(() => { void this.reload(); }))`; on dispose cancel both requests and set
    `disposed`.
  - `restore`: after `this.state.set(merged)`, when `selectedScript`: `libraryService.ensureInitialized(); void this.reload();`
    (`TextFileModel.restore` awaits `script.restore`, so it must not wait for the file. A synchronous file call on a slow or offline
    network path still blocks the window while it runs, awaited or not, as any `app.fs` read does.)
  - `reload()` (private): the rules above, through `this.reloads.run`. Missing is `!(await fs.exists(path))`; a failed read of an existing
    file is ignored.
  - `selectScript(filePath: string | null)`: `null` sets `selectedScript = null`, `fileContent = null`, `dirty = true` (text stays) and
    cancels `selections`. A path: `ensureInitialized()`, then `this.selections.run(() => fs.read(path, "utf-8"), …)` sets `content`,
    `fileContent`, `selectedScript`, `dirty = false`; on a failed read keep the current script (as today).
  - `save(language: string | undefined, onProblem: "ask" | "throw" = "ask")`: return `this.saving` when one is running. Body = today's
    `saveScriptToLibrary` (library setup, name dialog, `scriptAlreadyExists` question, all dialog imports as lazy as now), with these
    changes:

```ts
const target = this.state.get().selectedScript;
let accepted: string | undefined;   // disk text the user chose to overwrite
for (;;) {
    const exists = await fs.exists(target);
    const disk = exists ? await fs.read(target, "utf-8") : undefined; // a throw: notify failedToSaveScript, write nothing
    const { content, fileContent, selectedScript } = this.state.get();
    if (this.disposed || selectedScript !== target) return;
    if (disk === undefined || disk === content || disk === fileContent || disk === accepted) break;
    if (onProblem === "throw") throw new Error(/* below */);
    const { askSourceChanged } = await import("../../content-host/save-questions");
    const choice = await askSourceChanged(fpBasename(target),
        fileContent === null ? "editors.sourceDiffersMessage" : "editors.sourceChangedMessage");
    if (this.disposed || this.state.get().selectedScript !== target) return;
    if (choice === "reload") { /* content = fileContent = disk, dirty = false */ return; }
    if (choice !== "overwrite") return;
    accepted = disk;                // loop: the file is read again before the write
}
await this.write(target);
```

  Error text in `throw` mode:
  `Not saved: "<path>" changed on disk after the script panel read it. Nothing was written. To take the file's text, call
  selectScript(<path>). To keep the panel's text, ask the user to press Save in the script panel and choose.`
  - `write(filePath)` (private, used for an existing and a new script): `const text = this.state.get().content;`
    for a new script `await fs.mkdir(folder)`, then `await fs.write(filePath, text, "utf-8");` then, if the panel still belongs to it, `selectedScript = filePath`,
    `fileContent = text`, `dirty = content !== text`. A failure notifies `editors.failedToSaveScript` and changes no state.
  - `openInTab(openers: ScriptTabOpeners)`: the body of `openScriptInTab`.
- [x] 3. New `editors/base/script-panel/script-tab-openers.ts`: the one `scriptTabOpeners` object (`openPath`, `openLibraryRoot`) now
  written twice in `ScriptPanelView.openInTab` and `TextEditorFacade.openScriptInTab`; `ScriptTabOpeners` is its interface in
  `ScriptPanel.ts`. It may import `api/pages` (only the view and the facade import it); `page-explorer` stays a lazy import.
- [x] 4. `scripting/script-library-actions.ts`: keep `ScriptDropdownEntry`, `getAvailableScripts`, `getSelectedDropdownEntry` (its `Pick`
  uses the model's `ScriptPanelState` with `import type`). Delete `selectScript`, `saveScriptToLibrary`, `openScriptInTab`, the second
  `ScriptPanelState`, `UpdateScriptPanelState` and the unused imports.
- [x] 5. Callers:
  - `ScriptPanelView.ts`: `onChange: (item) => { void this.scriptModel.selectScript(item.entry?.path ?? null); }`,
    `onClick: () => { void this.scriptModel.save(this.model.state.get().language); }`,
    `this.scriptModel.openInTab(scriptTabOpeners)`. In `onMount` of the Monaco host also call
    `hostView.setValue(this.scriptModel.state.get().content)`: a reload that ends before the editor is ready must not be lost.
  - `TextPageKeymap.ts`: `void host.script.save(host.state.get().language);`
  - `TextEditorFacade.ts`: `selectScript` keeps the "path not found" check, then `host.script.selectScript(scriptPath ?? null)`;
    `saveScript` returns `host.script.save(language, "throw")`; `openScriptInTab` returns `host.script.openInTab(scriptTabOpeners)`.
    `saveScript` member summary: `"Save the related script to the library; may open setup, name or overwrite dialogs. Throws without
    writing when the file changed on disk."`
  - Add the same sentence to the `saveScript` comment in `api/types/text-editor.d.ts` and `assets/editor-types/text-editor.d.ts`.

No new message keys. Reused: `editors.sourceChangedTitle`, `sourceChangedMessage`, `sourceDiffersMessage`, `overwriteHint`, `reloadHint`,
`failedToSaveScript`, `scriptAlreadyExists`. `reloadHint` names the Text Editor's Ctrl+Z; the panel's reload is undoable the same way.

## Tests

Run on the changed code on 2026-12-24: 4 passed, 0 skipped, and the existing "a selected script-library entry runs". One expectation now ignores line endings: the panel editor writes its own.

New file `integration-test/tests/core/scripting/script-panel-file.test.mjs` (`closePages` from `./helpers.mjs`). Each test makes its own
library under `ctx.fixture('us-2545/<test>/library/script-panel/all')`, sets `script-library.path` and restores it in `finally`, opens its
own text file, opens the panel, and picks the script with `editor.selectScript`.

1. **A change saved in a tab reaches the panel.** Click `[data-name="script-open-tab"]`, change the script in that page, Ctrl+S, show the
   source page, wait, click `[data-name="script-run"]`: the source page gets the new script's result. Today: the old result.
2. **A panel with edits asks before it overwrites.** Type into `[data-name="script-monaco-host"]`, then write other text to the script file
   with `ctx.app.fs.write`. Click `[data-name="script-save"]` with `{ dialog: true }`: the confirmation has Overwrite, Reload, Cancel. Cancel:
   the file has the other text and `scriptDirty` is true. `editor.saveScript()` fails with "changed on disk" and the file is unchanged.
   Save again, Overwrite: the file has the panel's text. Save again after another outside write and typing, choose Reload: running the script
   gives the file's text. Today: the first Save overwrites without a question.
3. **A change made while the app was closed is shown.** `requires: ["launch"]`. Select the script, then
   `ctx.restartApp(() => fs.writeFileSync(script, newText))` (`node:fs`); run the panel: the new result. Today: the cached text runs.
4. **A deleted script can be saved again.** Delete the file with `ctx.app.fs`; wait for `scriptDirty`; click Save: the file exists with the
   panel's text and no question appeared. Today: `dirty` stays false and Save is disabled.

Keep passing (they use `selectScript`): the script-library tests in `tests/core/scripting/scripting.test.mjs`. Run the new tests with
`npm run test:ui -- --area core/scripting --test "script panel:"`.

Baseline (2026-12-24, source unchanged): all 4 new tests failed for the expected reason. Not yet run on the changed source.

## Concerns / Open questions

None open.

- A library script that is not UTF-8 is read and written as UTF-8, as today; decoding rules of documents (US-2541) do not cover the panel.
- A script outside the watched folder (the library path was changed) gets no reload; the save compare still protects it.
- After an undo of a `selectScript` or a reload, the older text is an edit of the selected file, and Save writes it without a question, as
  in the Text editor.

## Acceptance criteria

- [x] A panel without edits shows the file's current text after a change on disk and after a restart.
- [x] No save path (button, Ctrl+S, facade) overwrites a file changed since the panel read it without the user's answer.
- [x] `dirty` is false only when the panel's text is the text that was written or read.
- [x] `selectScript`, `save` and `openInTab` exist only on `ScriptPanelModel`; `npm run typecheck` and `npm run lint` (import cycles) pass;
  the new tests pass.

## Files changed

| File | Change |
|---|---|
| `src/renderer/editors/base/script-panel/ScriptPanel.ts` | model owns select, save, open, reload, `fileContent` |
| `src/renderer/editors/base/script-panel/script-tab-openers.ts` | new: the openers |
| `src/renderer/editors/base/script-panel/ScriptPanelView.ts` | calls the model |
| `src/renderer/editors/base/TextPageKeymap.ts` | calls the model |
| `src/renderer/scripting/api-wrapper/TextEditorFacade.ts` | calls the model; summary |
| `src/renderer/scripting/script-library-actions.ts` | only the dropdown list helpers remain |
| `src/renderer/editors/content-host/save-questions.ts` | `askSourceChanged` |
| `src/renderer/api/types/text-editor.d.ts`, `assets/editor-types/text-editor.d.ts` | `saveScript` comment |
| `integration-test/tests/core/scripting/script-panel-file.test.mjs` | new tests |

No change: `api/fs.ts`, `library-service.ts`, `TextFileModel.ts`, `SourceSync.ts`, `run-page-script.ts`, `TextChromeView.ts`, `BoardEditorView.ts`,
`src/shared/i18n/en/`.
