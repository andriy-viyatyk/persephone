# US-2532: Compare mode sync and board page state

**Epic:** [EPIC-269](../../epics/EPIC-269.md). Findings EDC-B10, EDC-B6 of
[08-editors-content.md](../../reviews/code-review-2026-12-21/08-editors-content.md).
**Status:** implemented; typecheck and lint pass; tests and smoke test not yet run.

## Goal

Compare mode marks a file as modified only when the user edited it, and keeps the file's line endings. The
`persephone.pageState` of a content-host board stays with its page over a restart and an editor switch, and is
deleted with the page.

## Background

### Compare mode

- `editors/compare/CompareEditor.ts` creates its own two Monaco models through the diff host and syncs them with
  `model.setValue()`. `MonacoDiffEditorHostView` suppresses its change listener only inside `setDiffValues()`, so
  every sync is reported as typing: `changeContent(value, true)` sets `modified`.
- `SourceSync.handleSourceChanged()` skips the reload of a modified page, so later disk changes are lost.
- The other users of the host, `file-diff/FileDiffBodyView.ts` and `git-tree/CommitDiffPanel.ts`, already sync
  through `setDiffValues()`. They call only `setDiffValues`, `setLanguage`, `getEditor`, `listenToModifiedContent`.
- `PageContentView.updateCompare()` reuses one `CompareEditor` when the user moves between two compared pairs, so
  `onUpdate()` with other models is a real path.
- Each disk change reaches the diff synchronously: `SourceSync.apply()` makes one state update, and the state
  subscription runs in the same task.

### Line endings

A Monaco model has one line ending. `createModel()` and `setValue()` take the dominant one of the text.
`executeEdits()` keeps the model's and converts the inserted text to it.

| Sync | Today in Compare (`setValue`) | Plain `setDiffValues` (`executeEdits`) |
|---|---|---|
| LF file replaced by CRLF | model becomes CRLF | model stays LF; the next edit of the user writes the whole file as LF |
| Mixed endings, content unchanged | written again on each title/path change, marks modified | `getValue() !== content` is always true: an edit and an undo entry on every projection change |

The normal text editor (`MonacoEditorHostView.setValue`) uses `executeEdits` and has the first problem: checked in the
running app, a LF file replaced by a CRLF version and then edited is saved as LF. This task does not change the normal
editor (see Concerns).

### Board page state

- `BoardEditorModel` passes `editorId: this.id` to `BoardPageStateStore` in its constructor.
- `ContentHostSlot.adopt()` later sets `state.id` to the host's id (`content-host-slot.ts`), on a fresh open and on a
  switch. `getRestoreData()` persists that id, `createBoardEditor` restores with it, and `PageModel` deletes the cache
  files of that id. The store keeps using the constructor's id, which nothing else knows.
- Plain and stream boards never change id, so the function form gives them the same value as today.
- Two boards on one page (board A, Text, board B) share the page's editor id. The file name carries the board's
  storage key (`{id}_board-state-{boardKey}-{key}.txt`), so their namespaces stay separate.

## Implementation plan

### 1. `src/renderer/editors/shared/MonacoEditorHostView.ts`

- [x] Export the existing `findChangedSpan` (add `export`, nothing else). The diff host reuses it, so a sync does not
  keep two full copies of the text on the undo stack.

### 2. `src/renderer/editors/shared/MonacoDiffEditorHostView.ts`

- [x] Add the line-ending rule above the class:

```ts
/** `text` as a model holds it: one line ending, picked as Monaco picks it for a new model. */
function asModelText(text: string, fallbackEol: string): { value: string; eol: string } {
    const breaks = text.match(/\r\n|\r|\n/g);
    const eol = !breaks ? fallbackEol
        : breaks.filter((lineBreak) => lineBreak !== "\n").length > breaks.length / 2 ? "\r\n" : "\n";
    return { value: text.replace(/\r\n|\r|\n/g, eol), eol };
}
```

- [x] Replace `setDiffValues` and add `resetDiffValues`:

```ts
/** Sync both sides from the documents. An editable right side keeps its undo history and takes the text's
 *  line ending. `replaceModified` sets the right side without an undo entry (another document version). */
public setDiffValues(original: string, modified: string, replaceModified = false): void {
    const editor = this.assertReady();
    const originalModel = this.ownedOriginal;
    const modifiedModel = this.ownedModified;
    if (!originalModel || !modifiedModel) return;

    this.withoutChangeEvents(() => {
        if (originalModel.getValue() !== asModelText(original, originalModel.getEOL()).value) {
            originalModel.setValue(original);
        }
        const next = asModelText(modified, modifiedModel.getEOL());
        if (modifiedModel.getValue() === next.value) return;
        const modifiedEditor = editor.getModifiedEditor();
        if (replaceModified || modifiedEditor.getOption(monaco.editor.EditorOption.readOnly)) {
            modifiedEditor.setValue(modified);
            return;
        }
        if (modifiedModel.getEOL() !== next.eol) {
            modifiedModel.pushEOL(next.eol === "\r\n"
                ? monaco.editor.EndOfLineSequence.CRLF
                : monaco.editor.EndOfLineSequence.LF);
        }
        const current = modifiedModel.getValue();
        if (current !== next.value) {
            const span = findChangedSpan(current, next.value);
            modifiedEditor.executeEdits("external-sync", [{
                range: monaco.Range.fromPositions(
                    modifiedModel.getPositionAt(span.start),
                    modifiedModel.getPositionAt(span.currentEnd),
                ),
                text: next.value.slice(span.start, span.nextEnd),
                forceMoveMarkers: true,
            }]);
        }
        modifiedEditor.pushUndoStop();
    });
}

/** Another document (or another kind of it): both sides are replaced, with no undo back. */
public resetDiffValues(original: string, modified: string): void {
    this.assertReady();
    this.withoutChangeEvents(() => {
        this.ownedOriginal?.setValue(original);
        this.ownedModified?.setValue(modified);
    });
}

private withoutChangeEvents(write: () => void): void {
    const previous = this.suppressOnChange;
    this.suppressOnChange = true;
    try {
        write();
    } finally {
        this.suppressOnChange = previous;
    }
}
```

- [x] Remove the members that have no caller once `CompareEditor` stops managing models: `createModel`,
  `releaseOwnedModels`, `setModel`, the `MonacoModelOwnership` type, `ownedModels`, `ownedSubscriptions` (only one
  subscription exists: `modifiedContentSubscription`). `onMount` creates the two models with
  `monaco.editor.createModel` and calls `this.editor.setModel(...)`; `onDispose` disposes the subscription, detaches
  and disposes the editor, then disposes the two models in the existing `setTimeout`.

### 3. `src/renderer/editors/compare/CompareEditor.ts`

- [x] Delete `CompareProjection`, `selectCompareProjection`, `compareLabel`, `applyLeftProjection`,
  `applyRightProjection`, the fields `originalModel`, `modifiedModel`, `currentLanguage`,
  `modelSubscription`, `groupedModelSubscription`, and `import * as monaco`.
- [x] Three narrow selectors, so a title or path change never writes into the models:

```ts
const selectLabel = (s: TextFileEditorModelState) => s.filePath || s.title;
const selectLanguage = (s: TextFileEditorModelState) => s.language;
const selectDocument = (s: TextFileEditorModelState) => ({ content: s.content, password: s.password });

function hostProps(locked: boolean) {
    return { options: { readOnly: locked, renderSideBySide: true, automaticLayout: true } };
}
```

- [x] Create the host with the host's own models:

```ts
this.diffHost = this.child(new MonacoDiffEditorHostView({
    ...hostProps(false),
    initialOriginal: props.model.state.get().content,
    initialModified: props.groupedModel.state.get().content,
    language: props.model.state.get().language,
}));
```

- [x] The change listener reads `this.diffHost.getEditor().getModifiedEditor().getValue()` and calls
  `this.groupedModel.changeContent(value, true)` as today.
- [x] Bind, sync and unbind:

```ts
private unbind: Array<() => void> = [];
private rightKind: DocumentKind = "plain";

private bindModels(model: TextFileModel, groupedModel: TextFileModel): void {
    this.unbindModels();
    this.model = model;
    this.groupedModel = groupedModel;

    this.syncTexts(true);
    this.applyLeftLabel(selectLabel(model.state.get()));
    this.applyRightLabel(selectLabel(groupedModel.state.get()));
    this.applyLanguage(selectLanguage(model.state.get()));

    this.unbind = [
        this.ownSubscription(model.state.subscribe(() => this.syncTexts(false), selectDocument)),
        this.ownSubscription(groupedModel.state.subscribe(() => this.syncTexts(false), selectDocument)),
        this.ownSubscription(model.state.subscribe((label) => this.applyLeftLabel(label), selectLabel)),
        this.ownSubscription(groupedModel.state.subscribe((label) => this.applyRightLabel(label), selectLabel)),
        this.ownSubscription(model.state.subscribe((language) => this.applyLanguage(language), selectLanguage)),
    ];
}

/** A locked right side is read-only. A change of kind (locked, unlocked, plain) replaces the text: undo must
 *  not bring plain text back into a locked document. */
private syncTexts(replace: boolean): void {
    const left = this.model.state.get();
    const right = this.groupedModel.state.get();
    const kind = documentKind(right.content, right.password);
    if (replace || kind !== this.rightKind) {
        this.rightKind = kind;
        this.diffHost.update(hostProps(kind === "locked"));
        this.diffHost.resetDiffValues(left.content, right.content);
    } else {
        this.diffHost.setDiffValues(left.content, right.content);
    }
}

private applyLanguage(language: string | undefined): void {
    if (language) this.diffHost.setLanguage(language);
}
```

`applyLeftLabel` / `applyRightLabel` call the existing `updateLabel` with the right element. `unbindModels` calls
every entry of `unbind` and empties it; `onMount`'s `own()` cleanup calls it too.

### 4. `src/renderer/editors/board/model/BoardPageStateStore.ts`

- [x] Before → after:

```ts
readonly editorId: string;
```
```ts
/** Read on each use: a content-host board takes its host's id after construction. */
readonly editorId: () => string;
```

- [x] In `get`, `set`, `remove`: `this.options.editorId` → `this.options.editorId()`.

### 5. `src/renderer/editors/board/BoardEditorModel.ts`

- [x] `editorId: this.id,` → `editorId: () => this.id,`.

### 6. Checks

- [x] `npm run typecheck`, `npm run lint`.
- [x] The two test commands below.
- [x] Live smoke test: compare two files, change the right one on disk, type, undo; open File Diff and the commit
  diff of a repository once (they share the diff host).

## Concerns (resolved)

| Question | Answer |
|---|---|
| LF file replaced by a CRLF version | The right model takes CRLF (`pushEOL`), so the next edit saves CRLF, as Compare does today. |
| Mixed endings | The comparison is made on the normalized text, so an unchanged document writes nothing, and title/path changes do not reach the models at all. A real edit saves the dominant ending, as the normal editor does. |
| User edit in the same moment as a disk change | Typing calls `changeContent` synchronously; `SourceSync` then sees edits (or `!isCurrent`) and keeps the typed text. If the disk text is applied first, the model is updated in the same task, before the next keystroke. |
| Undo after a sync | The sync is one undo step (`pushEOL` + edit + `pushUndoStop`). Undoing it is a user edit and marks the page modified. |
| Pair replaced (`onUpdate` with other models) | `resetDiffValues`: no undo back into the previous pair's text, also when the two texts are equal. |
| Language changes | The left page's language drives both sides, as today, through `diffHost.setLanguage`. |
| Locked (encrypted) right side | Today it is editable, and typing damages the cipher text. It becomes read-only, as the normal editor is. |
| Encrypt / Unlock / Lock during compare | A change of `documentKind` resets the models, so undo cannot put plain text into a locked document. |
| Unlocked right side changed on disk | The same path as a plain file; `SourceSync` decrypts. |
| Read-only files | There is no read-only state for files in the editor; nothing to do. |
| File Diff and commit diff panel | Same `setDiffValues` signature. File Diff also gets the line-ending rule for the working tree. The commit panel is read-only and uses `setValue` as before. |
| State saved under the old id | Not read and not deleted, as the epic says. |
| Duplicate page | `PageTransfer.duplicate` copies `{id}_…` files for content-host editors, so the copy now gets the board state. Plain boards are not copied, as today. |
| Move to another window | Ids do not change and `cacheIds` are protected, so the state moves with the page. |
| Session-only pages | `keepInMemory` lists the host id. With the constructor's id the state of a content-host board is written to disk today; with the live id it stays in memory. |
| Simple boards (no content host) | The id never changes; no behaviour change. |
| `BOARD_BRIDGE_VERSION` | No change of `window.persephone`; no bump. |
| Guide (`assets/guides/boards/bridge-state.md`) | Already describes the fixed behaviour. |

**Open, outside this task:** the normal text editor keeps the old line ending after a disk change that only switches
LF/CRLF, and writes it back on the next edit (checked live). `asModelText` + `pushEOL` in
`MonacoEditorHostView.setValue` would fix it.

## Tests

Written, run once on the unfixed code (2026-12-23).

`integration-test/tests/editors/compare/compare.test.mjs`:

```
npm run test:ui -- --area editors/compare --test "Compare sync:" --with virtual-desktop,git --desktop 2
```

| Test | Before the fix |
|---|---|
| Compare sync: a change by another program is shown and does not mark the page modified | Failed: `modified` is true after the first disk change |
| Compare sync: typing after a disk change keeps the new line endings of the file | Failed: `modified` is true before the user typed. The rest (typed text saved with CRLF) passed in one run with that assertion removed: a guard against `executeEdits` keeping LF |
| Compare sync: a file that becomes locked cannot be typed into, and undo does not bring its plain text back | Written after the fix; fails with the read-only and reset code removed |
| Compare sync: a rename does not mark a file with mixed line endings modified | Failed: `modified` is true after the rename |

`integration-test/tests/boards/bridge/bridge-state.test.mjs`:

```
npm run test:ui -- --area boards/bridge --test "Page state:" --with virtual-desktop,git --desktop 2
```

| Test | Before the fix |
|---|---|
| Page state: a content-host board reads it again after a restart | Failed: `get` returns nothing after the restart |
| Page state: a content-host board reads it again after a switch to the text editor and back | Failed: `get` returns nothing after the switch |
| Page state: closing a content-host board page leaves no cache file of it | Failed: the `board-state` file is still in the cache folder |

After the fix (2026-12-23): all seven pass, 0 skipped. Live: Compare mode and Git Diff of a changed file follow a disk change and stay unmodified.

## Acceptance criteria

- [x] A disk change of a compared file is shown, leaves the page unmodified, and later changes load too.
- [x] After a sync, a typed edit saves the line endings of the new file.
- [x] A rename or title change writes nothing into the diff and does not mark a mixed-endings file modified.
- [x] A locked right side cannot be typed into; undo after Encrypt does not restore plain text.
- [x] A content-host board's page state survives a restart and an editor switch, and is deleted with the page.
- [x] The six new tests pass with 0 skipped; typecheck and lint pass.

## Files changed

| File | Change |
|---|---|
| `src/renderer/editors/compare/CompareEditor.ts` | Sync through the host; no own models; kind and read-only handling |
| `src/renderer/editors/shared/MonacoDiffEditorHostView.ts` | Line-ending rule, `resetDiffValues`, unused model members removed |
| `src/renderer/editors/shared/MonacoEditorHostView.ts` | Export `findChangedSpan` |
| `src/renderer/editors/board/model/BoardPageStateStore.ts` | `editorId: () => string` |
| `src/renderer/editors/board/BoardEditorModel.ts` | Pass `() => this.id` |
| `integration-test/tests/editors/compare/compare.test.mjs` | Three "Compare sync:" tests (done) |
| `integration-test/tests/boards/bridge/bridge-state.test.mjs` | Three "Page state:" tests (done) |

## Files that need no change

`file-diff/FileDiffBodyView.ts`, `file-diff/FileDiffBodyModel.ts`, `git-tree/CommitDiffPanel.ts`,
`content-host/TextFileModel.ts`, `content-host/SourceSync.ts`, `content-host/document-state.ts`,
`base/content-host-slot.ts`, `api/editor-cache.ts`, `api/pages/PageModel.ts`, `api/pages/PageTransfer.ts`,
`ui/app/PageContentView.ts`, `board/BoardContentEditorModel.ts`.
