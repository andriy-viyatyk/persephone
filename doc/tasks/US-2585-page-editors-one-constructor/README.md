# US-2585: "Session only" is applied where a page's editor is created

Epic: [EPIC-278](../../epics/EPIC-278.md). Finding: CORE2-5 in
[04-renderer-core.md](../../reviews/code-review-2026-12-24/04-renderer-core.md). Done before US-2586.

## Goal

The functions that construct a page editor take the session fact and mark the editor's cache id as memory-only themselves,
before the first write. No call site calls `editorCache.keepInMemory` for a page editor. Behavior does not change.

## Background

- `editorCache.keepInMemory(id)` (`src/renderer/api/editor-cache.ts`) keeps every cache file of the id in memory for the
  life of the window. `EditorDraftStore` checks it before it writes a draft.
- `PageModel.keepEditorOffDisk` (`PageModel.ts`, used by `attach` and `markSessionOnly`) marks the editor id and the host
  id and deletes files that exist. It stays as the second layer. It is too late for a write made before `attach`.
- Manual calls today: `api/boards/board-page-router.ts` (two), `api/pages/PageNavigator.ts` (`keep` closure, four uses),
  `api/pages/PagesLifecycleModel.ts` (`retryOpen`, `addEmptyPage`, `addEditorPage`, `openLinks`, folder open, file open,
  `openDiff`), `editors/image/image-pages.ts`.
- `createEditorFromFolder` restores the editor before the caller can mark it.

## Implementation plan

Owner of the rule: `src/renderer/editors/editor-factory.ts`.

### 1. Factory (`editor-factory.ts`)

- [ ] Add one private function and use it in every constructing function:

```ts
/** A session-only editor keeps its cache in memory; call before anything that can write. */
function keepOffDisk(editor: EditorModelInstance, sessionOnly: boolean | undefined): void {
    if (!sessionOnly) return;
    editorCache.keepInMemory(editor.id);
    const hostId = editor.contentHost?.state.get().id;
    if (hostId) editorCache.keepInMemory(hostId);
}
```

- [ ] Add `sessionOnly?: boolean` to `EditorSelectionOptions` and export the interface.
- [ ] `buildEditorById(editorId, filePath, folderPath, options)`: all four return paths pass through `keepOffDisk`.
      `constructEditorFromFile` and `createEditorFromFile` get the mark through `newEditorModel` /
      `newEditorModelByTarget`, which already forward `options`.
- [ ] `createEditorFromFolder(editorId, folderPath, options)`: pass `options` to `buildEditorById`, so the mark is set
      before `restore()`.
- [ ] Add:

```ts
/** A registry editor without a file or host (image viewer and the like), marked before its restore. */
export async function createPageEditor(editorId: EditorId, options: { sessionOnly?: boolean } = {}): Promise<EditorModelInstance> {
    const editor = await editorRegistry.createEditor(editorId);
    keepOffDisk(editor, options.sessionOnly);
    return editor;
}

/** A new text page: host, settings, mark, content, restore, editor. */
export function newTextPageEditor(options: {
    sessionOnly?: boolean;
    /** Initial host state (title, language, editor, a fixed id). */
    state?: Parameters<TextFileModel["state"]["update"]>[0];
    /** Writes content or a password; runs after the mark. */
    fill?: (host: TextFileModel) => void;
}): { host: TextFileModel; editor: EditorModelInstance; restored: Promise<void> } {
    const host = newTextFileModel("");
    if (options.state) host.state.update(options.state);
    if (options.sessionOnly) editorCache.keepInMemory(host.state.get().id);
    options.fill?.(host);
    const restored = host.restore();
    const editor = createEditorFromContentHost(host);
    return { host, editor, restored };
}
```

  The mark comes after `state`, because a standalone page sets its own id there. The editor takes the host's id, so one
  mark covers both. Adjust the `restored` type to what `TextFileModel.restore` returns.

### 2. Call sites

- [ ] `PagesLifecycleModel.addEmptyPage`:

```ts
// before
const emptyFile = newTextFileModel("");
if (privacy) editorCache.keepInMemory(emptyFile.id);
emptyFile.restore();
return this.addPage(createEditorFromContentHost(emptyFile), ...);
// after
const { editor } = newTextPageEditor({ sessionOnly: !!privacy });
return this.addPage(editor, ...);
```

- [ ] `addEditorPage`: title, language and editor go to `state`; password `applySource`, `changeContent` and
      `setEditorState` go to `fill` in the same order.
- [ ] `openLinks`: title, language `json` and `linkView` go to `state`; `changeContent(content)` goes to `fill` (the same
      order as `addEditorPage`). The `secondaryView` / `page.attach` lines stay.
- [ ] `standalone-pages.ts` `requireTextPage`: `newTextPageEditor({ state })`; it passes no `sessionOnly`, on purpose.
- [ ] `PageNavigator.buildEditor`: delete the `keep` closure.
      Missing file: `const { editor, restored } = newTextPageEditor({ sessionOnly, state: (s) => { s.title = fpBasename(newFilePath); } }); await restored; return editor;`
      Build failure: the same without `state`. Folder: `createEditorFromFolder(target, folderPath, { sessionOnly })`.
      File: add `sessionOnly` to the options of `constructEditorFromFile`.
- [ ] `PagesLifecycleModel.retryOpen`: `{ forceText: ..., sessionOnly: !!page.sessionPrivacy }`; delete the manual line.
- [ ] `openFile`: pass `sessionOnly: !!privacy` to `createEditorFromFolder` and `constructEditorFromFile`; delete both lines.
- [ ] `openDiff` `addFile`: `constructEditorFromFile(path, pipe, undefined, undefined, { sessionOnly: !!privacy })`.
- [ ] `board-page-router.addBundledBoardPage`: `buildEditorById(editorId, undefined, undefined, { sessionOnly: !!privacy })`;
      delete the `if (privacy) { ... }` block.
- [ ] `image-pages.openImageInNewTab`: `createPageEditor(EditorId.imageView, { sessionOnly: !!privacy })`; delete the line.
- [ ] Remove unused imports. Check with `grep -rn "keepInMemory" src/renderer`: what remains is `editor-cache.ts`,
      `editor-factory.ts`, `PageModel.keepEditorOffDisk` and non-page users, if any.

## Tests

No bug is fixed, so no test can fail on the old code. Run, do not add more than one:

- [ ] Existing, unchanged: `tests/core/documents/drafts.test.mjs`, "a session-only page writes no draft" (the
      `addEditorPage` path).
- [ ] New, same file: "a session-only link list writes no draft". Open a fixture page in Incognito, choose "Show
      Resources" from the page menu, type a marker into the new link page, edit an ordinary page and wait for its draft,
      then `expectNoMarkersOnDisk`. It passes before and after (regression guard for `openLinks`).
- [ ] Smoke: open a missing path from a tab's navigation (fallback page), an ordinary empty page, a standalone log page.

### Results before the change (2026-12-24, dev)

| Test | Result |
|------|--------|
| `a session-only page writes no draft` (existing) | pass |
| `a session-only link list writes no draft` (new, guard) | pass |

### Result after the fix (2026-12-24, dev, 0 skipped)

Both draft tests pass.

## Concerns (resolved)

- `newTextPageEditor` in the navigator fallback starts `restore()` just before the editor wraps the host; before, just
  after. Both are in the same synchronous turn, and `addEditorPage` and `addEmptyPage` already use this order.
- Folder editors are now marked before `restore()`. This is stricter than before.
- Editor switches and `transferHostInto` keep the host id; `PageModel.attach` marks them. No change.

## Acceptance criteria

- No call of `editorCache.keepInMemory` for a page editor outside the factory and `PageModel.keepEditorOffDisk`.
- `npm run typecheck` and `npm run lint` pass; the two draft tests pass with 0 skipped.

## Files changed

| File | Change |
|------|--------|
| `src/renderer/editors/editor-factory.ts` | session option, `keepOffDisk`, `createPageEditor`, `newTextPageEditor` |
| `src/renderer/api/pages/PagesLifecycleModel.ts` | use them |
| `src/renderer/api/pages/PageNavigator.ts` | use them |
| `src/renderer/api/pages/standalone-pages.ts` | `newTextPageEditor` |
| `src/renderer/api/boards/board-page-router.ts` | option |
| `src/renderer/editors/image/image-pages.ts` | `createPageEditor` |
| `integration-test/tests/core/documents/drafts.test.mjs` | one test |

## Files that need no change

`editor-cache.ts`, `editor-draft-store.ts`, `PageModel.ts`, `PagesPersistenceModel.ts`, `mcp-inspector-pages.ts`,
`editor-switch-strategies`, `video-pages.ts`.
