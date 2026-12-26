# US-2592: One owner of a board page's document path

Epic: [EPIC-279](../../epics/EPIC-279.md). Findings: BED-2, BED-B4, the path half of EDC-8
([14-board-editor.md](../../reviews/code-review-2026-12-24/14-board-editor.md)).

## Goal

One object answers "which file does this board page show". After Save As or a rename the running board, main's read exception and the materialized
copy all follow the new file.

## Background

### What holds today (verified in the current code)

BED-B4 is partly fixed (EPIC-270): `BoardContentEditorModel.onHostStateChanged` copies the host's `filePath` into `state.filePath`. So these claims of
the review **no longer hold** for a content board: a second tab for the new name, the old name still finding the tab, a missing or old path after a
board reload or app restart, the manifest name over the file name of a saved new drawing. The tab (it merges host state over editor state), the switch
widget (`findCompatibleEditors` asks the host) and the document watch (`TextFileIOModel.setupWatch`, `onMoved`) follow too.

The BED-B4 text "the board class replaces this with `state.filePath ?? sourceLink.filePath`, both written once" is therefore outdated.

### Failures that remain

| # | Failure | Cause |
|---|---------|-------|
| F1 | In a running frame `getFilePath()` returns the old path after Save As or rename. A board with file access then writes the old file | The shim settles `filePath` once from the handshake (`src/board-shim/source-api.ts` `initFilePath`); nothing tells it about a move |
| F2 | A board without file access may still read the old file and is refused the new one | `hostedFilePath` in main is set at `requestBoardPort` and only changed by a `filePath` request, which a plain local file never sends |
| F3 | A watch the board set on the hosted document stays on the old path | `recheckBoardWatches` runs only on a trust change |
| F4 | `getSourceUrl()` keeps the old address in a running frame. In a page switched to the board from another editor it stays old after reload and restart too | Shim settles `sourceUrl` once; `BoardSourceInbox.getSource` reads the board's own `state.sourceLink`, which is never rebased (only the document's link is, `TextFileIOModel.setSource`) |
| F5 | After a tab rename of an archive entry, `getFilePath()` returns the copy of the old entry, also after a board reload | `state.contentPath` is memoized and never cleared |
| F6 | Two frames that call `getFilePath()` together download twice, write one cache file at once and leak one pipe | `ensureContentPath` and `BoardStreamEditorModel.resolveStreamPipe` have no in-flight promise |
| F7 | A page closed during the download writes the copy after `dispose()` removed the folder; the folder is orphaned | `dispose()` does not know about the running copy |

| F8 | `getFilePath()` of a board page over a URL with a query string rejects on Windows (`ENOENT`): the answer is the error, not a path | The copy is named `fpBasename(source)`, which keeps `?` and the query (found by the tests, not in the review) |

`rememberFile`, `BoardSourceInbox.getOpened` and `navigateSource` have no path failure: `rememberFile` takes the path the board passes;
`getOpened` reads the document's link and path; `navigateSource` uses only `sourceId` and `sourceContext`.

### Owners and helpers to reuse

- Path of a document: `TextFileModel.state.filePath` (writer: `TextFileIOModel.setSource`), reached by `this.contentHost`.
- Collaborator pattern: `src/renderer/editors/board/model/BoardSourceInbox.ts` (options object, no import of the model).
- Pipes: `pipeForStoredSource` (`content/rebuild-pipe.ts`), `IContentPipe.clone()` / `removeTransformer()`.
- Main: `BoardBridgeConnection.updateHostedPath`, `recheckBoardWatches` logic in `src/main/board-host/rpc/watch.ts`,
  `pathWatchService.endSubscription(serviceId, "revoked")`.
- Current-frame check: `BoardFrameSession.current()`, `isCurrent()`, `hostedPathToken` (as `ContentHostBridge.filePath` does).

## Implementation plan

### 1. New file `src/renderer/editors/board/model/BoardContentFile.ts`

Owner of the rules "current path", "source address", "readable local copy" and "the pipe of a host-less board".

```ts
export interface BoardContentFileOptions {
    readonly state: IState<BoardEditorState>;          // type-only import
    readonly editorId: () => string;
    readonly host: () => TextFileModel | null;         // type-only import
    readonly getPipe: () => IContentPipe | null;       // the model's own pipe (host-less boards)
    readonly setPipe: (pipe: IContentPipe) => void;
    readonly sessionHandleFor: (source: string) => string | undefined;
}
```

Members:

```ts
/** The document's path; before the host exists, the persisted one (switch: state.filePath, open: sourceLink.filePath). */
currentPath(): string | undefined {
    const s = this.options.state.get();
    return this.options.host()?.state.get().filePath ?? s.filePath ?? s.sourceLink?.filePath;
}

/** The address the board was given. With a document it is the document's, which follows Save As and rename. */
sourceUrl(): string | undefined {
    const own = this.options.state.get().sourceLink?.url;
    const host = this.options.host();
    if (!host) return own;
    const { sourceLink, filePath } = host.state.get();
    return sourceLink?.url ?? filePath ?? own;
}

/** Called on every host state change: publish a new path for the session file and the views. */
hostChanged(filePath: string | undefined): void {
    const s = this.options.state.get();
    const before = s.filePath ?? s.sourceLink?.filePath;   // the published value, not currentPath()
    if (!filePath) return;
    if (s.filePath !== filePath) this.options.state.update((state) => { state.filePath = filePath; });
    if (before === filePath) return;
    this.local = undefined;
    this.pending = undefined;
    void this.run(() => this.removeCopy());
    for (const listener of [...this.movedListeners]) listener();
}

onMoved(listener: () => void): () => void;

/** What getRestoreData() persists for the path and the link. */
persisted(): { filePath: string | undefined; sourceLink: StoredLinkData | undefined }
// { filePath: this.options.host() ? this.currentPath() : s.filePath,
//   sourceLink: s.sourceLink ? cleanForStorage(s.sourceLink) : undefined }
// A host-less board opened by a link keeps its path only in sourceLink.filePath: nothing new is written to state.filePath for it.
```

Private state: `local?: { source: string; path: string }`, `pending?: { source: string; promise: Promise<string> }`, `pipePromise?`,
`work: Promise<unknown> = Promise.resolve()`, `disposed`, `movedListeners = new Set<() => void>()`.

`run(task)` serializes every access to the copy folder: `const next = this.work.then(task, task); this.work = next.catch((): void => undefined); return next;`

`removeCopy()`: if `state.contentCached && !editorCache.isProtected(id)`: `await appFs.removeDir(appFs.resolveCachePath(id), true)` inside
`try/catch` (best effort), then `state.contentCached = false`.

`ownPipe()` (used by simple and stream boards; one build for concurrent callers):

```ts
ownPipe(): Promise<IContentPipe> {
    const existing = this.options.getPipe();
    if (existing) return Promise.resolve(existing);
    return this.pipePromise ??= this.buildPipe().finally(() => { this.pipePromise = undefined; });
}
// buildPipe: source = currentPath(); pipeForStoredSource(state.sourceLink, source,
//   { unknownScheme: "file", sessionHandle: source ? sessionHandleFor(source) : undefined });
//   if disposed: pipe.dispose() and throw new Error("The board page is closed."); else setPipe(pipe); return pipe.
```

The stream board calls it without a session handle today (`resolveStreamPipe`): keep that by giving `ownPipe` a parameter `withSession: boolean`;
`ensureLocalPath` passes `true`, `resolveStreamPipe` passes `false`.

`ensureLocalPath()` (moved from `BoardEditorModel.ensureContentPath`):

```ts
async ensureLocalPath(): Promise<string | undefined> {
    const source = this.currentPath();
    if (!source) return undefined;
    if (this.local?.source === source) return this.local.path;
    let pending = this.pending;
    if (pending?.source !== source) {
        const promise = this.run(() => this.materialize(source));
        pending = this.pending = { source, promise };
    }
    try {
        const path = await pending.promise;
        // Save As or a rename during the read: the answer is for the current file.
        return this.currentPath() === source ? path : this.ensureLocalPath();
    } catch (error) {
        if (this.currentPath() !== source) return this.ensureLocalPath();
        throw error;
    } finally {
        if (this.pending === pending) this.pending = undefined;
    }
}
```

`materialize(source)`:

1. Pipe. With a host that has a pipe: call `sessionHandleFor(source)` (it throws for an ended private session, as today), then
   `pipe = host.pipe.clone(); pipe.removeTransformer("decrypt");` and dispose `pipe` in a `finally` (a clone, never the host's own pipe). Removing
   `decrypt` keeps today's behavior: the copy of an encrypted source holds the encrypted bytes, never clear text on disk.
   Without a host: `pipe = await this.ownPipe(true)`; do not dispose it.
2. `pipe.provider.type === "file" && pipe.transformers.length === 0` -> `local = { source, path: pipe.provider.sourceUrl }`; return it.
3. `editorCache.isInMemory(id)` -> throw the existing "session only" error (same text).
4. `const buffer = await pipe.readBinary();` then `if (this.disposed) throw new Error("The board page is closed.");`
5. `await this.removeCopy();` `await appFs.writeBinary(cachePath, buffer)` with `cachePath = appFs.resolveCachePath(fpJoin(id, copyName(source)))`;
   `state.contentCached = true`; `local = { source, path: cachePath }`; return `cachePath`.

`copyName(source)` (private function of the module) keeps the base name a board shows as its label and makes it a legal file name:

```ts
// An address keeps only its path part: a query is not part of the name. Paths and archive entries are unchanged.
const name = source.includes("://") ? urlPathFileName(source) : fpBasename(source);   // content/link-utils.ts
return name.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_") || "content";
```

`dispose()`: set `disposed`, clear `movedListeners`, dispose `getPipe()`; `const removal = this.run(() => this.removeCopy());` await `removal` only
when `this.pending` is undefined, else `void removal` (closing a page must not wait for a download). Keep the existing comments on the cache folder
layout (base name preserved) and on `editorCache.isProtected`.

### 2. `src/renderer/editors/board/BoardEditorModel.ts` (must shrink)

- Add `readonly contentFile: BoardContentFile`, built first in the constructor (before `sourceInbox`), with
  `host: () => this.contentHost`, `getPipe: () => this.pipe`, `setPipe: (pipe) => { this.pipe = pipe; }`,
  `sessionHandleFor: (source) => this.sourceInbox.sessionHandleFor(source)`.
- `sourceInbox` options:

```ts
// before
getSource: () => ({ url: this.state.get().sourceLink?.url, filePath: this.state.get().filePath }),
sources: [this.sourceLink?.url, this.currentFilePath(), this.contentHost?.state.get().filePath],
// after
getSource: () => ({ url: this.contentFile.sourceUrl(), filePath: this.contentFile.currentPath() }),
sources: [this.sourceLink?.url, this.contentFile.currentPath()],
```

  `getSource().filePath` was `state.filePath` only; `currentPath()` also answers `sourceLink.filePath`, which for a local open equals the url that is
  tried first, so `currentSourceUrl()` is unchanged.
- `currentFilePath()` -> `return this.contentFile.currentPath();` `ensureContentPath()` -> `return this.contentFile.ensureLocalPath();`
  (keep both names: toolbar, frame session and subclasses use them; short doc comment only).
- `resolveStreamPipe()` stays as it is.
- `getRestoreData()`: replace `sourceLink: s.sourceLink ? ... : undefined` with `...this.contentFile.persisted()`; remove `contentPath: undefined` and
  its comment.
- `restore()`: remove the `s.contentPath` clearing lines.
- `dispose()`: replace the `pipe?.dispose?.()` block and the `contentCached` block with `await this.contentFile.dispose();` at the same place.
- `BoardEditorState`: remove `contentPath` (transient, read by nothing else). Keep `filePath` and `contentCached` (persisted names). New comment on
  `filePath`: "The persisted copy of the page's file path. `BoardContentFile` is the only reader rule; it is rewritten when the document moves."
- Remove unused imports (`pipeForStoredSource`, `editorCache`, `appFs` only if unused: `openExplorer` is in `BoardToolbar.ts`, not here).
- Comments:
  - delete the orphan line `/** State-type discriminator. */` above `/** EditorView id. */`;
  - delete the orphan block "The raw persisted source identity for this board ... rather than in each board." above the `editorKind` doc, and put
    its reason (a plain board's `persephone-board://` link is its own address, not a source) as a comment on the prefix test in
    `BoardSourceInbox.currentSourceUrl()`;
  - `contentHostError` is wrong today ("file missing / unreadable": a source that cannot be read is the host's `loadError`, `readSource` does not
    throw). New text: `/** Content-host boards only: restoring the content host threw an unexpected error. An unreadable source is not this; the
    document reports it as its load error. */`

### 3. `src/renderer/editors/board/BoardStreamEditorModel.ts`

`resolveStreamPipe()` becomes `return this.contentFile.ownPipe(false);`. Remove the `pipeForStoredSource` import. Keep the `ensureContentPath` override.

### 4. `src/renderer/editors/board/BoardContentEditorModel.ts`

```ts
// before (onHostStateChanged)
this.state.update((state) => {
    if (state.title !== nextTitle) state.title = nextTitle;
    if (filePath && state.filePath !== filePath) state.filePath = filePath;
});
// after
if (this.state.get().title !== nextTitle) this.state.update((state) => { state.title = nextTitle; });
this.contentFile.hostChanged(filePath);
```

Class comment: line "... through Persephone's content host Ã¢â‚¬â€" ends in broken characters; replace them with a plain `-`.

### 5. Frame protocol and shim

`src/ipc/board-bridge/frame-protocol.ts`, `HostToBoardEvents`:

```ts
"document.moved": { filePath?: string; sourceUrl?: string; materialize: boolean };
```

`src/board-shim/source-api.ts`:

```ts
let moved: { filePath?: string; sourceUrl?: string; materialize: boolean } | undefined;
let moves = 0;
hostFrame.on("document.moved", (data) => { moved = data; moves += 1; materializedPath = undefined; materializedPromise = null; });

async getFilePath() {
    await whenHandshake();
    const value = moved ? moved.filePath : filePath.peek();
    if (!(moved ? moved.materialize : filePathNeedsMaterialize)) return value;
    if (materializedPath) return materializedPath;
    if (!materializedPromise) {
        const seen = moves;
        materializedPromise = hostFrame.request("filePath", {}).then(
            (path) => { if (seen === moves) materializedPath = path; return path; },
            (error: unknown) => { if (seen === moves) materializedPromise = null; throw error; },
        );
    }
    return materializedPromise;
},
getSourceUrl() { return sourceUrl.get().then((value) => (moved ? moved.sourceUrl : value)); },
```

No new member of `window.persephone`.

### 6. Renderer: tell each frame

`src/renderer/editors/board/frame/content-host-bridge.ts`:

- Field `detachMoved`; in `start()`: `this.detachMoved?.(); this.detachMoved = this.model.contentFile.onMoved(() => void this.documentMoved());`
  and release it in `dispose()`. `start()` runs once per frame session, so secondary frames get the event too (check the caller in
  `board-frame-composition.ts`).

```ts
/** Main first: the board's next read of the new path must be allowed. */
private async documentMoved(): Promise<void> {
    const stamp = this.session.current();
    if (!stamp) return;
    const token = this.session.hostedPathToken;
    const filePath = this.model.contentFile.currentPath();
    const materialize = !!filePath && !isPlainLocalPath(filePath);
    await api.updateBoardHostedPath(this.session.frameSessionId, token, filePath && !materialize ? filePath : null);
    if (!this.session.isCurrent(stamp.generation, stamp.frame) || token !== this.session.hostedPathToken
        || this.model.contentFile.currentPath() !== filePath) return;
    this.endpoint.emit("document.moved", { filePath, sourceUrl: this.model.sourceInbox.currentSourceUrl(), materialize });
}
```

  The event is sent also when main answers `false` (the port does not exist yet; the port is created with the current path).
  A content board is never a stream host, so `materialize` needs no stream test.
- `filePath()` needs no change: `ensureContentPath()` already answers for the current source.

`src/renderer/editors/board/frame/BoardFrameSession.ts`, `transferPort()`: the path can move during `await grantBoardSourceReads(...)`. Next to
`init.pageVisible = ...` after the await, also re-read:

```ts
init.filePath = this.model.currentFilePath();
init.sourceUrl = this.model.sourceInbox.currentSourceUrl();
init.materialize = !!init.filePath && !isPlainLocalPath(init.filePath) && !this.model.isStreamHost;
```

### 7. Main: end the watches of the old document

`src/main/board-host/rpc/watch.ts`, new export:

```ts
/** A hosted-document watch is valid only for the document the page hosts now. */
export function endStaleHostedWatches(entry: BoardBridgeConnection): void {
    const hosted = entry.hostedFilePath ? normalizeWatchPath(entry.hostedFilePath) : undefined;
    for (const record of [...entry.watches.values()]) {
        if (record.hostedDocument && normalizeWatchPath(record.authorizedPath) !== hosted) {
            pathWatchService.endSubscription(record.serviceId, "revoked");
        }
    }
}
```

`src/main/board/board-bridge.ts` `updateBoardHostedPath`: remember `entry.hostedFilePath`, call `entry.updateHostedPath(...)`, and when it returned
true and the value changed, call `endStaleHostedWatches(entry)`. A watch of a board with file access is not hosted and stays on the path it asked for.

### 8. Bridge version and documents

- `src/shared/board-bridge-version.ts`: next version, history line: "<next> makes persephone.getFilePath() and getSourceUrl() answer the current file
  after Save As or a rename, and ends a watch of the hosted document when the document moves to another path; window.persephone is unchanged."
- `assets/guides/agents/boards/bridge-versions.md`: the same entry.
- At the end of the epic: `assets/guides/agents/boards/files-and-app-access.md` (getFilePath, getSourceUrl, hosted read and watch follow a move; read
  the value again, do not keep it), `doc/architecture/board-bridge.md` (owner `BoardContentFile`, `document.moved`), the board page of
  `doc/architecture/key-files.md` (new file).

## Tests

Module (written) `integration-test/tests/boards/bridge/document-path.test.mjs`; every test name starts with `board path:`. Reuse `fixtureBoard`, `trustFixtureBoard`, `untrustBoard`
(`helpers/boards.mjs`), `openTabMenu` / `clickTabMenuItem` (`helpers/shell-helpers.mjs`), `withSaveDialogAnswer` (`helpers/save-dialog.mjs`),
`readFromBoard` (`boards/helpers.mjs`), and the rename dialog steps of `renameTab` in `core/documents/source-change.test.mjs`. File contents are read
with `node:fs/promises`. Synthetic data only; only the loopback HTTP fixture.

Fixture board (written) `integration-test/fixtures/boards/document-path/path-board/`:

- `board-manifest.json`: as `flush/delay-board` (all permissions false), `"editorKind": "content-host"`, `"fileMasks": ["*.us2592"]`,
  `"secondaryViews": [{ "id": "side", "html": "side.html", "title": "Side" }]`, `minBridgeVersion` "1.81.0".
- `index.html` and `side.html` load `frame.js`, which holds, with `VIEW` = "main" or "side" set by the page:
  `persephone.state.onChange((s) => { if (s.go && !asked) { asked = true; persephone.getFilePath().then((p) => persephone.state.merge({ [VIEW]: p }),
  (e) => persephone.state.merge({ [VIEW]: String(e) })); } });`

| Test | Steps | Assertions | Today |
|------|-------|------------|-------|
| `board path: Save As and rename: getFilePath names the new file and only it is written` | Open `a.us2592`, wait `frameReady`. Save As `b` (tab menu "save-as" with `withSaveDialogAnswer`). In the board: `host.setContent("one")`, `host.save()`. Then tab rename to `c.us2592`, `setContent("two")`, `save()` | `getFilePath()` and `getSourceUrl()` become `b`, later `c`, without a reload; `b` = "one" and `a` keeps the seed; `c` = "two", `b` does not exist, `a` keeps the seed | Fails: `getFilePath()` stays `a` (F1, F4) |
| `board path: after Save As a board without file access reads and watches the new file only` | Open `a`; in the board `persephone.watch(a, batch => window.batches.push(batch))`. Save As `b`. `readFromBoard` both; watch `b` | read `b` gives its text; read `a` gives a refusal; a batch with `ended` arrived for the first watch; watching `b` resolves | Fails: `b` refused, `a` readable, watch stays (F2, F3) |
| `board path: a rename outside the tab is followed, also after reload and restart` (`requires: ["launch"]`, added by the runner itself; `--with launch` is refused) | Open `a`; `app.fs.rename(a, b)` (what the Explorer does). `editor.reload()`. `pages.openFile(b)`. Write a new `a`, open it. Restart (`ctx.restartApp()`), show the page | `getFilePath()` = `b` after move, reload and restart; `openFile(b)` returns the same page id; opening `a` gives another page | Fails before the reload (F1); the rest is a regression guard |
| `board path: a renamed archive entry gets a new copy` | Zip with `sample.us2592` (JSZip), open `zip!sample.us2592`, `p1 = getFilePath()`. Tab rename to `other.us2592`. `p2 = getFilePath()`; reload, `p3` | basename of `p2`/`p3` is `other.us2592`; `p1` does not exist; `p2` holds the entry text | Fails: `p2 === p1` (F1, F5) |
| `board path: two frames that ask together share one read` | `app.pages.openUrl(ctx.httpUrl("/guarded?m=us2592"), { editor: "board-editor:<root>" })`; `editor.switchTab("board-secondary:side")`, wait for it, `switchTab("main")`. Read `/guarded/stats?m=us2592`, then `persephone.state.set({ go: true })`; wait for both `main` and `side` in the state; read the stats again | both values are the same path named `guarded`, holding the served text; the request count rose by exactly 1 | Fails: both are `ENOENT` errors, rose by 2 (F6, F8) |

F4 after a switch and F7 have no deterministic test; check F4 in the smoke test (open from the Explorer as Text, switch to the board, rename, reload,
`getSourceUrl()`). Run after implementation: `npm run test:ui -- --area boards --test "getFilePath"` and the names above;
`boards/bridge/content-flush.test.mjs` and `editors/switching/held-switch.test.mjs` cover the unchanged save path.

Run one test with `--area boards --test "board path:"` (or a longer part of a name).

## Test results

Run on the unfixed code (2026-12-24, dev target): 0 passed, 5 failed, 0 skipped.

| Test (`board path: ...`) | Result | Reason of the failure |
|--------------------------|--------|-----------------------|
| `Save As and rename: getFilePath names the new file and only it is written` | fails | after Save As `getFilePath()` and `getSourceUrl()` still answer `a` (F1, F4); the steps after it did not run |
| `after Save As a board without file access reads and watches the new file only` | fails | new file: read `permission-denied`, watch "not authorized"; old file still readable; its watch did not end (F2, F3) |
| `a rename outside the tab is followed, also after reload and restart` | fails | `getFilePath()` still answers `a` (F1); reload, open and restart steps did not run |
| `a renamed archive entry gets a new copy` | fails | name stays `sample.us2592` before and after reload, the old copy stays (F1, F5) |
| `two frames that ask together share one read` | fails | 2 reads instead of 1 (F6); both frames got `ENOENT` for a copy named `guarded?m=...` (F8) |

After the fix (2026-12-24, dev target): 5 passed, 0 failed, 0 skipped. `npm run typecheck` and `npm run lint` exit 0.

The second test was corrected. It expected the file the page was opened with to be refused after Save As, but that file
stays readable through the delivered-source grant (see Concerns), which the first run after the fix showed. The test now
moves the document twice (`a` to `b` to `c`): `b`, which was only ever the hosted document, is refused and its watch
ends; `c` is read; the watch on `a` ends after the first move.

Implementation notes: all steps done as written. `BoardContentFile` has one `eslint-disable` for the control characters
in `copyName`. Bridge version 1.86.0. Not done: the live smoke test (F4 after a switch, a new drawing opened from the
Explorer), and the guides and architecture texts of step 8 that belong to the end of the epic.

## Concerns and decisions

- **`state.filePath` stays.** The epic says nothing keeps a second copy, but the field is persisted, answers before the host is restored, and views
  subscribe to it. It is now written only by `initFromBoardRoot` and `BoardContentFile.hostChanged`, never read while a host exists, and
  for a page with a document
  `getRestoreData` derives it from `currentPath()`. A host-less board persists `state.filePath` exactly as today (a link-opened one keeps only
  `sourceLink.filePath`), so `getFilePath()` of simple boards does not change.
- **No new board API.** A board that keeps the value of `getFilePath()` from its start still holds the old string; calling again gives the new one.
  A change callback would be a new member with no user. Content boards write through `persephone.host`, which always writes the new file.
- **Watches with file access stay** on the asked path: the board chose that path, like any other file.
- **Reload instead of an event** was rejected: it drops the board's view state on every Save As.
- **Simple and stream boards** have no document and no watch: an Explorer rename of their file is not followed today, and this task does not add it.
- **Read grant of the old source:** `grantBoardSourceReads` given earlier in the session is not withdrawn; the board was handed that file.
- **Copy of an unchanged source** is still a snapshot (it is not refreshed after a save); unchanged behavior.
- **Published boards** (`persephone-boards`, searched for `getFilePath` / `getSourceUrl`): none breaks. drawio-viewer, force-graph, notebook and todo
  are content boards that read the path once; drawio builds its export name from it, so an export after Save As is proposed next to the old name,
  as today.
- **Races:** `ensureLocalPath` and `documentMoved` check the source again after each await; the shim drops the answer of a request made before a move.
- **Production bundle:** only static imports; no `require`.
- **F8 is fixed here:** it is in the code this task moves, and the two-frames test reads a URL with a query.
- **Messages:** no new or changed English message.

## Acceptance criteria

- After Save As and after a rename, a running board's `getFilePath()` and `getSourceUrl()` name the new file; `host.save()` writes only the new file.
- A board without file access reads and watches the new file. The hosted-document exception and watch leave the old
  file; a file the board was opened with stays readable as its delivered source (see Concerns).
- A renamed archive entry gets a new copy and the old copy is removed; a closed page leaves no copy folder.
- Concurrent `getFilePath()` calls read the source once.
- Reload and restart keep the new path; opening the new name finds the tab.
- `getFilePath()` of a simple board on a plain local file returns the same string as before.
- `BoardEditorModel.ts` is shorter than its current 935 lines; `npm run typecheck` and `npm run lint` pass; the tests above pass.
- Smoke: a new drawing saved as a file and opened from the Explorer activates the same tab.

## Files changed

| File | Change |
|------|--------|
| `src/renderer/editors/board/model/BoardContentFile.ts` | new owner of path, source address, local copy, own pipe |
| `src/renderer/editors/board/BoardEditorModel.ts` | delegates; path code removed; comments fixed |
| `src/renderer/editors/board/BoardContentEditorModel.ts` | publishes through `contentFile`; class comment |
| `src/renderer/editors/board/BoardStreamEditorModel.ts` | uses `ownPipe` |
| `src/renderer/editors/board/model/BoardSourceInbox.ts` | comment on the `persephone-board://` filter |
| `src/renderer/editors/board/frame/content-host-bridge.ts` | `documentMoved` |
| `src/renderer/editors/board/frame/BoardFrameSession.ts` | re-read path after the await in `transferPort` |
| `src/ipc/board-bridge/frame-protocol.ts` | `document.moved` |
| `src/board-shim/source-api.ts` | follows `document.moved` |
| `src/main/board-host/rpc/watch.ts`, `src/main/board/board-bridge.ts` | end stale hosted watches |
| `src/shared/board-bridge-version.ts`, `assets/guides/agents/boards/bridge-versions.md` | next version |
| `integration-test/tests/boards/bridge/document-path.test.mjs`, `integration-test/fixtures/boards/document-path/path-board/*` | tests |

## Files that need no change

`PagesQueryModel.ts` (`findPageByFilePath` already gets the new path), `PageTabView.ts`, `board-editor-source.ts`, `editor-switch-strategies.ts`,
`BoardToolbar.ts`, `editors/board/index.ts`, `TextFileIOModel.ts`, `content-host-slot.ts`, `board-file-access.ts` (`authorizeHostedRead` is right for
the path it is given), `rpc/files.ts` (`rememberFile`), `BoardBridgeConnection.ts`, `src/board-shim.ts`, `ipc/contracts/boards.ts`.
