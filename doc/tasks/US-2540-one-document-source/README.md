# US-2540: One place that changes the source of a text document

**Epic:** [EPIC-270](../../epics/EPIC-270.md) · **Findings:** CORE2-B1, CORE2-1, CORE2-B5
([review](../../reviews/code-review-2026-12-24/04-renderer-core.md)) · **Status:** Done

## Goal

A text document's pipe, `filePath`, tab title and `sourceLink` always name the same source, after Save As, rename, a
move on disk and Back/Forward. Stale history entries stored by older versions no longer open the wrong file.

## Background

The source is stored three times: `model.pipe`, `state.filePath` and `state.sourceLink` (`href`, `url`, `filePath`,
`pipeDescriptor`). Each operation updates a different part.

| Operation (today) | pipe | `filePath` / `title` | `sourceLink` |
|---|---|---|---|
| Open (`open-request.ts` `prepareOpenedEditor`) | set | set | set, with `pipeDescriptor` |
| Save As (`SourceSync.write`, then `TextFileIOModel.saveFile`) | set in the queue | set after `save()` returns | **not touched** (B1) |
| Watcher "moved" (`applyRenamedPath` → `movedSource`) | set | set | `url`/`filePath` only; `href`, `pipeDescriptor` stale |
| Tab rename of an archive entry (`renameFile`) | wrong (B5) | wrong | wrong |
| Encrypt, unlock, reload (`TextFileEncryptionModel`) | set | unchanged | unchanged |

`PageHistory.capture` stores `editor.filePath` with `editor.sourceLink`; `replay` calls `pipeFromPersistedSource`,
which prefers `sourceLink.pipeDescriptor`. After Save As that is the old file under the new name, and Ctrl+S
overwrites it. B5: `renameFile` passes the logical path `x.zip!new.txt` to `movedSource`, which expects the source
file path, so `cloneForMovedSource` yields `x.zip!new.txt!old.txt`.

`EditorModel.sourceLink` is `state.sourceLink ?? contentHost.state.sourceLink`. A content-host board holds its own
copy on the editor state (`editor-switch-strategies.ts`, `boardContentHostStrategy`, adds `sourceContext`) and its own
`state.filePath` (`initFromBoardRoot`), which shadow the host after a Save As.

## Design

Owners:

- **Rule "what a link looks like for a pipe":** `rebaseSourceLink` in `src/renderer/content/source-watch.ts`.
- **Rule "change the source of a text document":** `TextFileIOModel.setSource`.
- **Rule "a stored link must match its stored path":** `pipeForStoredSource` in `src/renderer/content/rebuild-pipe.ts`.

Reused: `cleanForStorage`, `ContentPipe.cloneForMovedSource` / `clone` / `toDescriptor`, `parseArchivePath`,
`fileIdentity`, `pipeFromLink`.

### 1. `rebaseSourceLink` (`content/source-watch.ts`)

```ts
/** The link of a document whose source is now `pipe`. Origin fields stay; location fields follow the pipe. */
export function rebaseSourceLink(link: StoredLinkData, pipe: IContentPipe, moved: boolean): StoredLinkData {
    const path = pipe.logicalPath;
    const descriptor = { ...pipe.toDescriptor() };
    delete descriptor.encoding; // a reopen detects it; a remembered one goes stale after encrypt or "Save as UTF-8"
    return cleanForStorage({
        ...link,
        ...(moved ? { href: path, url: path, ...(link.filePath !== undefined ? { filePath: path } : {}) } : {}),
        // A non-file link that did not move keeps its own descriptor (HTTP options the pipe does not write back).
        ...(moved || pipe.provider.type === "file" ? { pipeDescriptor: descriptor } : {}),
    } as ILinkData);
}
```

`movedSource` (still used by `ImageEditor.followMovedSource`) builds `pipe.cloneForMovedSource(newSourcePath)` and
returns `sourceLink: state.sourceLink && rebaseSourceLink(state.sourceLink, moved, true)`. Its return shape does not
change, so `ImageEditor.ts` needs no edit. The `filePathMatches` / `urlMatches` code goes.

Add `renamedPipe` in the same file:

```ts
/** `pipe` for the logical path a rename gave the document. An archive pipe keeps its file and changes the entry. */
export function renamedPipe(pipe: IContentPipe, logicalPath: string): IContentPipe {
    if (!pipe.transformers.some((stage) => stage.type === "archive")) return pipe.cloneForMovedSource(logicalPath);
    const { archivePath, innerPath } = parseArchivePath(logicalPath);
    const next = pipe.clone(); // keeps decrypt (with its password) and the encoding
    next.removeTransformer("archive");
    next.addTransformer(new ArchiveTransformer(archivePath, innerPath), 0); // archive runs before decrypt
    return next;
}
```

### 2. `TextFileIOModel`

- Rename `setPrimary` to `installPipe` (same body). Only two construction paths call it: `ensurePipe` and
  `TextFileModel.setPipe` (session restore in `applyRestoreData`, `constructEditorFromFile`).
- Add:

```ts
/** The only writer of pipe, `filePath`, `title` and `sourceLink` after construction. */
setSource({ pipe, link }: { pipe: IContentPipe; link?: StoredLinkData }): void {
    const before = this.model.state.get();
    const filePath = pipe.logicalPath;
    const moved = filePath !== before.filePath;
    const sourceLink = link ?? (before.sourceLink && rebaseSourceLink(before.sourceLink, pipe, moved));
    this.installPipe(pipe); // first: a state subscriber must see the new pipe
    if (!moved && !sourceLink) return;
    this.model.state.update((s) => {
        if (moved) { s.filePath = filePath; s.title = fpBasename(filePath); }
        if (sourceLink) s.sourceLink = sourceLink;
    });
}
```

- `saveFile`: delete the `state.update` after the Save As save that writes `filePath` and `title`. Keep `recent.add`
  and `detectGitRepo`. **This closes the queue gap:** `SourceSync.write` calls `setSource` inside the queue, so no
  navigation, save or watcher event can see the new pipe with the old path.
- Keep the line that names the tab after the file on a normal save (`title = fpBasename(filePath)`). It is a naming
  rule of Save, not a source change. The other title writes left (untitled rename, default title on load) have no
  source.
- Replace `applyRenamedPath(newSourcePath, movedPipe?)` with a private `moveTo(pipe)`: remember `oldPath`,
  `setSource({ pipe })`, `recent.remove` / `recent.add` as today, `detectGitRepo`. Delete `movedPipe` and the dead
  link-update branch.
  - Watcher: `onMoved` → `moveTo(current.cloneForMovedSource(newPath))`.
  - `renameFile`, after `appFs.rename`: `const current = this.ensurePipe()!; await this.moveTo(renamedPipe(current, newPath))`
    (`!`: `filePath` is set here, so `ensurePipe` returns a pipe).

### 3. Other callers

- `SourceSync.write`: `this.model.io.setPrimary(target)` → `this.model.io.setSource({ pipe: target })`.
- `TextFileEncryptionModel.transition` and `applySource`: `setPrimary(x)` → `setSource({ pipe: x })`. Same logical
  path, so only the link's descriptor is refreshed. `toDescriptor` omits the decrypt stage.
- `TextFileModel.setPipe`: `this.io.installPipe(pipe)`; `setPipe(null)` stays possible.
- `BoardContentEditorModel`:

```ts
// the document's link, plus the sibling list this board page captured
override get sourceLink(): StoredLinkData | undefined {
    const own = this.state.get().sourceLink;
    const document = this.contentHost?.state.get().sourceLink;
    if (!document) return own;
    return own?.sourceContext ? { ...document, sourceContext: own.sourceContext } : document;
}
```

  and in `onHostStateChanged` mirror the path: `if (filePath && state.filePath !== filePath) state.filePath = filePath;`
  (inside the existing `this.state.update`).

### 4. Stored links (`content/rebuild-pipe.ts`)

```ts
/**
 * The pipe for a stored link and the path stored beside it. A descriptor for another path is ignored (versions up to
 * 5.0.25 kept the old one after Save As and rename), and the link is rebased on the pipe that was built.
 */
export async function pipeForStoredSource(
    link: StoredLinkData | undefined,
    filePath: string | undefined,
    options: { unknownScheme?: "reject" | "file"; sessionHandle?: string } = {},
): Promise<{ pipe: IContentPipe; sourceLink: StoredLinkData | undefined }> {
    const stored = link?.pipeDescriptor ? createPipeFromDescriptor(link.pipeDescriptor) : undefined;
    // Only a local path can be stale: Save As, rename and move always end in a file. A link of any other kind keeps
    // the descriptor it was opened with.
    if (stored && (!filePath || isVirtualPath(filePath)
        || fileIdentity(stored.logicalPath) === fileIdentity(filePath))) {
        return { pipe: stored, sourceLink: link };
    }
    stored?.dispose();
    const source = filePath || link?.href; // the path wins over `href`
    if (!source) throw new Error("No persisted content source is available.");
    const pipe = await pipeFromLink(source, {
        unknownScheme: options.unknownScheme ?? "reject",
        sessionHandle: options.sessionHandle,
    });
    return { pipe, sourceLink: stored && link ? rebaseSourceLink(link, pipe, true) : link };
}
```

- `PageHistory.replay`: call `pipeForStoredSource(entry.sourceLink, entry.filePath, { unknownScheme: "reject" })`;
  pass `structuredClone(result.sourceLink)` to `navigate` and use `result.sourceLink?.url` for
  `decodeFolderEditorLink`.
- `PagesLifecycleModel.retryOpen`: call `pipeForStoredSource(retrySource, filePath, …)` with its current options.
  When `result.sourceLink !== retrySource` (the stored one was stale), put `result.sourceLink` on the new editor,
  else the original `sourceLink` (never `retrySource`, which carries the session handle).
- `BoardEditorModel.ensureContentPath` and `BoardStreamEditorModel.resolveStreamPipe` use it too (added after the review): a board that takes over
  a page of a session stored by 5.0.25 can carry its stale link. `pipeFromPersistedSource` stays for video, which has no Save As.

## Who reads the source after the change

| Reader | Reads | Right after the change? |
|---|---|---|
| `TextFileModel.getDescriptor` / session restore, `PageTransfer`, window move | host `pipe`, `filePath`, `sourceLink` | Yes. Restore builds the pipe from `host.pipe`, not from the link |
| `PageHistory.capture` / `replay` | `editor.filePath`, `editor.sourceLink` | Yes; old entries are guarded |
| `retryOpen` | `sourceLink.pipeDescriptor`, `filePath` | Yes (guard) |
| `descriptor-migrations.ts` | `href`, `url`, descriptor path | Yes, no change |
| Recent files | paths only (`recent.add` / `remove`); no link | Yes |
| `findPageByFilePath`, `findEditorByFilePath`, navigator reuse | `filePath` | Yes |
| `ExplorerEditorModel.onMainEditorChanged` | `filePath`, `sourceLink.href` | Yes |
| `ArchiveEditor.onMainEditorChanged` | `sourceId`, `url` | Yes. After Save As out of an archive the panel stays (same `sourceId`); no entry is highlighted |
| Link, Git Tree panels | `sourceId` | Yes, kept |
| `shared/source-context.ts`, board switch | `sourceId`, `category`, `url`, `href` | Yes. A sibling list still names the old file; `currentIndex` is -1 |
| `board-page-router.ts`, `PageNavigator` request | the incoming link | Not affected |
| `BoardEditorModel` (`navigateSource`, `initialSourceContext`, `BoardSourceInbox`) | editor `state.sourceLink` | Yes; the board's own context |
| `BoardEditorModel.currentFilePath` on a content-host board | editor `state.filePath` | Yes (mirrored) |
| `EnvVarsEditor.envNamespace`, `VideoStreamSession` | fields a text document's stored link does not carry | Not affected |

## Writers after the change

`filePath`, `title`, `sourceLink`, pipe of a text document: `setSource` (Save As and "Save as UTF-8" through
`SourceSync.write`, encryption, rename, watcher move); construction (`newTextFileModel`, `applyRestoreData`,
`constructEditorFromFile`, `prepareOpenedEditor`, `retryOpen`, the board switch on its editor state);
title only: normal save, untitled rename, default title on load. `dispose` clears the pipe.

## Passwords and session handles

`ContentPipe.toDescriptor` keeps only `persistent` transformers; `DecryptTransformer.persistent` is `false`.
`HttpProvider.toDescriptor` omits `sessionHandle`; `ProxyProvider` returns its config as it is, so `rebaseSourceLink`
goes through `cleanForStorage`, which deletes `provider.config.sessionHandle`. A rebased link never adds a field that
the opening link did not already store.

## Implementation plan

- [x] `content/source-watch.ts`: `rebaseSourceLink`, `renamedPipe`, `movedSource` uses the former.
- [x] `editors/content-host/TextFileIOModel.ts`: `installPipe`, `setSource`, `moveTo`, `saveFile`, `renameFile`.
- [x] `SourceSync.ts`, `TextFileEncryptionModel.ts`, `TextFileModel.ts`: callers as above.
- [x] `editors/board/BoardContentEditorModel.ts`: `sourceLink` getter, mirrored path.
- [x] `content/rebuild-pipe.ts`: `pipeForStoredSource`; `PageHistory.ts` and `PagesLifecycleModel.retryOpen` use it.
- [x] Tests (below).
- [x] Documentation step: `doc/architecture/content-pipeline.md` says `sourceLink` "does not affect page content or
      I/O"; correct it (history and retry rebuild the pipe from it) and replace the `setPrimary()` mention.
- [x] `npm run typecheck`, `npm run lint`, smoke test (open, Save As, open another file, Back, save).

## Tests

Run on the changed code on 2026-12-24: 4 passed, 0 skipped; the rewritten encryption test and the 32 `save-reload` tests (their helpers moved) passed. Live: a REST Client page followed a rename on disk, and Back returned to the renamed file.

New module `integration-test/tests/core/documents/source-change.test.mjs`. All files are created under
`ctx.fixture`. Move into `core/documents/helpers.mjs` (second use): the dialog and key helpers of
`save-reload.test.mjs` (`dialogTitle`, `waitDialog`, `click`, `waitNoDialog`, `pressSave`) and, from
`encryption.test.mjs` ("Save As of an unlocked document writes cipher text"), the Save As answer as
`withSaveDialogAnswer(ctx, path, action)`: it patches `window.electron.ipcRenderer.sendMessage` once, so the
`showSaveFileDialog` request is answered with `path` without a native dialog, and restores it in `finally`.
Save As itself is clicked as the user does: `openTabMenu` + `clickTabMenuItem(ctx, "save-as")`. Back is
`pressWindowShortcut(ctx, "Alt+ArrowLeft")` (`tests/helpers/shell-helpers.mjs`).

| Test | Steps and expectation | Today |
|---|---|---|
| Back after Save As shows the new file | open `a.txt`; type; Save As `b.txt`; `pages.navigatePageTo` to `c.txt`; Back; content is `b.txt`'s; type, Ctrl+S; `b.txt` changed, `a.txt` unchanged | Back shows `a.txt` under the name `b.txt` and writes into `a.txt` |
| Back after a tab rename | open `a.txt`; rename to `b.txt` in the tab menu; navigate to `c.txt`; Back; content and not "deleted"; Ctrl+S writes `b.txt`; `a.txt` does not exist | the stale descriptor opens `a.txt`: empty, marked deleted |
| Rename of an archive entry | zip with `old.txt` (JSZip); open `zip!old.txt`; tab rename to `new.txt`; title `new.txt`, `filePath` ends `!new.txt`; type, Ctrl+S, no dialog; the zip entry `new.txt` has the text | title `new.txt!old.txt`, the document is read-only |
| A stale history entry from an older version (`requires: ["launch"]`) | open `a.txt`, navigate to `b.txt`, wait for `savedState` to hold `historyBack`; `ctx.restartApp(callback)`, the callback rewrites `openFiles0.json` so the entry's `pipeDescriptor.provider.config.path` and `href` name `other.txt`; Back shows `a.txt`'s text | shows `other.txt` under the name `a.txt` |

Also run the rewritten test: `encryption.test.mjs` "Save As of an unlocked document writes cipher text".
Baseline on the unfixed code (before the source change): the 4 `source change` tests failed as expected; the
rewritten encryption test passed. Results after the change: not run yet.

## Concerns (decided)

- **`link?` of `setSource` has no caller.** The epic fixes the signature; every current change rebases. Reopening
  writes the link at construction.
- **Back after "Don't Save" of an Encrypt:** the link has no encoding, so the file is detected again.
- **Explorer rename of an archive entry that is open in a tab** does not reach the tab (archives have no watch).
  Not part of B5.
- **`ensurePipe` splits a path at the first `!`** also for a plain file name that contains one. Existing, unrelated.
- Restore does not rewrite a stale link in a live session; history and retry are guarded where it would be used.

## Acceptance criteria

- After Save As, rename or a move on disk, `filePath`, title, pipe and `sourceLink` name the same file.
- Back and Forward open the file their entry names, also for entries stored by older versions.
- A renamed archive entry stays editable and survives a restart.
- No stored descriptor holds a decrypt stage or a session handle.
- The new tests pass.

## Files Changed

| File | Change |
|---|---|
| `src/renderer/content/source-watch.ts` | `rebaseSourceLink`, `renamedPipe` |
| `src/renderer/content/rebuild-pipe.ts` | `pipeForStoredSource` |
| `src/renderer/editors/content-host/TextFileIOModel.ts` | `setSource`, `installPipe`, `moveTo` |
| `src/renderer/editors/content-host/SourceSync.ts` | install through `setSource` (US-2541 also edits this file) |
| `src/renderer/editors/content-host/TextFileEncryptionModel.ts`, `TextFileModel.ts` | callers |
| `src/renderer/editors/board/BoardContentEditorModel.ts` | link and path follow the document |
| `src/renderer/api/pages/PageHistory.ts`, `PagesLifecycleModel.ts` | guard |
| `integration-test/tests/core/documents/source-change.test.mjs`, `helpers.mjs`, `encryption.test.mjs`, `save-reload.test.mjs` | tests and shared helpers |

**No change:** `ImageEditor.ts`, `open-request.ts`, `ContentPipe.ts`, `shared/link-data.ts`, `editor-factory.ts`.
