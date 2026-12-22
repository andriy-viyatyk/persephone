# US-2458: One draft store for unsaved work

**Epic:** [EPIC-255](../../epics/EPIC-255.md). Implemented first; US-2459 and US-2460 change the same files afterwards.
**Findings:** CORE-B1, CORE-B2, CORE-B8, CORE-B7 (restore part), CORE-1 in
[04-renderer-core.md](../../reviews/code-review-2026-12-21/04-renderer-core.md).

## Goal

Unsaved text survives restart, move to another window and Duplicate for every kind of document, a draft that cannot be
written is reported and retried, and an unlocked encrypted document never puts plain text on the disk. One class,
`EditorDraftStore`, owns every draft file.

## Background (verified against commit `7a4eb3d2`)

### Today

- `content/PipePair.ts` builds the draft pipe as `primary.cloneWithProvider(new CacheFileProvider(id))`, so the draft
  inherits the source encoding (CORE-B1) and the `archive` stage (CORE-B2). `CacheFileProvider` writes `{id}.txt`.
- `TextFileIOModel.doSaveModifications` sets `modificationSaved = true` before writing, has no queue, no atomic write,
  and on failure falls back to `appFs.saveCacheFile(id, text)`, which writes **plain text** unless the draft pipe has a
  `decrypt` stage. It logs with `console.log` when there is no draft pipe.
- An **untitled unlocked** document has no pipe, so its draft is plain text on disk (reproduced by a test below).
- `CacheFileProvider.writeBinary` does not create the cache folder. A plain document is rescued by the fallback; an
  **unlocked encrypted document in a profile without `data/cache` gets no draft at all** and no message (reproduced).
  This is not in the review. The new store creates the folder.
- `PagesPersistenceModel.saveStateDebounced` (500 ms) writes `modified: true` before the draft (1000 ms) exists.
- `PageModel.saveState` and `saveWindowStateForShutdown` use `Promise.all`; main destroys a window that has not
  answered `eBeforeQuit` within 2 s (`src/main/open-window.ts`, `quitTimeout`).
- `duplicatePage` has one caller, `ui/tabs/PageTabView.ts`, with no error handling. `movePageOut` is called from
  `api/internal/RendererEventsService.ts` through `guard(t("api.failedToMovePage"), …)`, so a rejected
  `page.saveState()` already shows a message and keeps the page.

### Who uses the cache methods of `api/fs.ts`

| Caller | Methods |
|---|---|
| `api/pages/PagesPersistenceModel.ts` | `protectCacheIds`, `releaseCacheIds` |
| `api/pages/RecoveryPlaceholder.ts` | `releaseCacheIds`, `deleteCacheFiles`, `isCacheIdProtected`, `resolveCachePath` |
| `api/pages/PageModel.ts` | `keepCacheInMemory`, `deleteDiskCacheFiles`, `deleteCacheFiles` |
| `api/pages/PageNavigator.ts`, `PagesLifecycleModel.ts`, `api/boards/board-page-router.ts`, `editors/image/image-pages.ts` | `keepCacheInMemory` |
| `api/pages/PagesLifecycleModel.ts` (`duplicatePage`) | `copyCacheFiles` |
| `editors/content-host/TextFileIOModel.ts`, `TextFileModel.ts` | `saveCacheFile`, `deleteCacheFile`, `deleteCacheFiles` |
| `editors/image/ImageAnnotationStore.ts` | `getCacheFile`, `saveCacheFile`, `deleteCacheFile` (name `annotations`) |
| `editors/image/ImageEditor.ts` | `isCacheInMemory`, `isCacheIdProtected`, `resolveCachePath` (`{id}.img`) |
| `editors/base/script-panel/ScriptPanel.ts` | `getCacheFile`, `saveCacheFile` (name `script`) |
| `editors/board/BoardEditorModel.ts` | `isCacheInMemory`, `resolveCachePath` (folder `{id}/`), `removeDir` |
| `editors/board/model/BoardPageStateStore.ts` | `getCacheFile`, `saveCacheFile`, `deleteCacheFile` (names `board-state-…`) |

`resolveCachePath` is documented (`api/types/fs.d.ts`, guide `scripting/api/fs.md`, ai-vision `fs` namespace) and
**stays on `app.fs`**. Every other method above is undocumented and moves to `api/editor-cache.ts`.

File names in the cache folder: `{id}.txt` (old draft), `{id}_script.txt`, `{id}_annotations.txt`,
`{id}_board-state-{hash}-{key}.txt`, `{id}.img`, `{id}/`. No existing name uses `_draft`; a board state key cannot
collide because its file name always starts `board-state-`.

### The `cache` provider

Registered in `content/registry.ts`; used only by `PipePair`. Its descriptor is never saved (the draft pipe is not part
of any page descriptor). No guide, `assets/editor-types` file or `api/types` file mentions it.
`editors/board/model/BoardContentResources.ts` allows `"cache"` without a grant, which lets a board read any page's
draft by id. Removing the provider removes that entry too.

### Passwords

`state.password` is the one fact, set for pipe-backed and pipe-less unlocked documents alike. Every path that changes
it changes `content` in the same `state.update`, so a `{ content, password }` snapshot is coherent.

### Hosts without a page

`BrowserBookmarks`, `api/board-vars/BoardEnvStore` and `api/board-settings/BoardSettingsStore` create a `TextFileModel`
with `skipSave = true` and a **random id on every load**. Their `{id}.txt` draft can never be read back: dispose
deletes it, a crash leaves an orphan. **Decision: they write no draft** (`content()` returns `undefined` when
`skipSave`). Nothing that could be restored is lost, and no copy of a secrets or bookmarks file is left in the cache.
Their edits live in memory until their own save, as they effectively do today.

These three are the only text hosts with `skipSave` (a search of `src/renderer` for `skipSave`): the assignments are
`BoardSettingsStore.ts:116`, `BoardEnvStore.ts:174` and `BrowserBookmarks.ts:32`, and each builds its host from
`getDefaultTextFileEditorModelState()`, whose `id` is `crypto.randomUUID()`. Every other `skipSave = true` is a class
field of an `EditorModel` that is not a text host (or `ScriptPanel`'s own private flag), and the store reads only the
host's flag. Log view, notebooks, output pages and compare never set it on a host, so they keep their drafts.

### Identity

`TextFileModel.applyRestoreData` sets `state.id` before `setPipe`. An editor switch moves the same host
(`ContentHostSlot.transferFrom` sets the editor id, then `adopt` sets it back to the host id), so the host id is stable
for the life of the host and `id: () => state.id` is enough.

## Implementation plan

**Order.** Step 1 is one mechanical, commit-sized move and rename: the app runs after it, and `npm run typecheck` (through
the heavy-command lock) must pass before going on. Steps 2 to 11 are one change: the app is expected to build and run
only after all of them, not after each one.

### Step 1: `src/renderer/api/editor-cache.ts` (new), renames only

Move the block `// ── Cache operations ──` of `api/fs.ts` (from `protectedCacheIds` to the end of
`deleteDiskCacheFiles`) into `class EditorCache`, exported as `editorCache`. Delete it from `fs.ts`. Method names lose
the word `Cache`; behavior is unchanged except `copyFiles`:

| `fs.ts` today | `editorCache` |
|---|---|
| `protectCacheIds` / `releaseCacheIds` / `isCacheIdProtected` | `protectIds` / `releaseIds` / `isProtected` |
| `keepCacheInMemory` / `isCacheInMemory` | `keepInMemory` / `isInMemory` |
| `_cacheFileName` | `filePath(id, name?)` (sync; callers `await appFs.wait()` first) |
| `getCacheFile` / `saveCacheFile` / `deleteCacheFile` | `getFile` / `saveFile` / `deleteFile` |
| `copyCacheFiles` / `deleteCacheFiles` / `deleteDiskCacheFiles` | `copyFiles` / `deleteFiles` / `deleteDiskFiles` |

It uses `require("fs")` directly and `appFs.resolveCachePath` for the folder. `getFile` keeps
`decodeBuffer(buffer).content`; `saveFile` keeps `mkdirSync` + `writeFileSync(encodeString(content))`.

```ts
filePath(id: string, name?: string): string {
    return appFs.resolveCachePath(`${id}${name ? `_${name}` : ""}.txt`);
}
```

Update every caller in the table above (imports `editorCache` from `../editor-cache`; `fs.resolveCachePath` and
`fs.removeDir` stay). Run `npm run typecheck`.

Then, as the first edit of the second part, change `copyFiles`:

```ts
/** Copy every cache file of `fromId`; a temporary file left by a crash and a folder are not copied. */
copyFiles = async (fromId: string, toId: string): Promise<void> => {
    await appFs.wait();
    const root = appFs.resolveCachePath("");
    for (const file of this.filesOf(fromId)) {
        if (file.endsWith(".tmp")) continue;
        const source = fpJoin(root, file);
        if (!nodefs.statSync(source).isFile()) continue;
        await nodefs.promises.copyFile(source, fpJoin(root, toId + file.slice(fromId.length)));
    }
};
```

`fpJoin` comes from `core/utils/file-path`. `filesOf` is today's `_cacheFilesOf`, so temporary files
(`{id}_draft.txt.xxxxxxxx.tmp`) are removed with the page by `deleteFiles` / `deleteDiskFiles`. Skipping folders is new:
`copyFile` on a `{id}/` folder would reject a Duplicate.

### Step 2: `core/utils/text-encoding.ts` — add the old-draft rules

```ts
/**
 * Decode a draft written by 5.0.26 or earlier. Such drafts are UTF-8 in most cases (also for non-UTF-8 sources
 * and archive entries); after a restart, rename or Save As some were written in the source encoding.
 */
export function decodeLegacyDraft(buffer: Buffer, sourceEncoding?: string): string {
    const source = sourceEncoding?.toLowerCase();
    try {
        const text = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
        // BOM-less UTF-16 is often valid UTF-8 full of NUL characters.
        if (!(source?.startsWith("utf-16") && text.includes("\0"))) return text;
    } catch { /* not UTF-8 */ }
    const hasUtf16Bom = buffer.length >= 2
        && ((buffer[0] === 0xff && buffer[1] === 0xfe) || (buffer[0] === 0xfe && buffer[1] === 0xff));
    if (!hasUtf16Bom && source && iconv.encodingExists(source)) return iconv.decode(buffer, source);
    return decodeBuffer(buffer).content;
}
```

(`iconv` directly, not `decodeBuffer(buffer, source)`, which ignores the encoding above 20 MB.)

### Step 3: `src/renderer/api/editor-draft-store.ts` (new, full code)

```ts
import { t } from "../../shared/i18n/t";
import { SerialQueue } from "../../shared/serial-queue";
import { errMessage } from "../../shared/utils";
import { fpDirname } from "../core/utils/file-path";
import { decodeLegacyDraft } from "../core/utils/text-encoding";
import { editorCache } from "./editor-cache";
import { fs as appFs } from "./fs";
import { encryption } from "./shell/encryption";
import { ui } from "./ui";

const nodefs = require("fs");

/** A burst of typing becomes one write. */
const DRAFT_WRITE_DELAY_MS = 1000;
/** Wait before a failed write is tried again. */
const DRAFT_RETRY_DELAY_MS = 5000;
/** Windows can refuse a rename over an existing file for a moment (virus scanner, indexer). */
const RENAME_ATTEMPTS = 5;
const RENAME_RETRY_MS = 100;
const RENAME_RETRY_CODES = new Set(["EPERM", "EACCES", "EBUSY"]);
/** The draft name whose old form is `{id}.txt`. */
export const TEXT_DRAFT_NAME = "draft";

export interface DraftContent {
    text: string;
    /** Set for an unlocked encrypted document: the draft is then written encrypted, or not at all. */
    password?: string;
}

export interface EditorDraftStoreOptions {
    /** Read on each use: a restored editor gets its saved id after construction. */
    id: () => string;
    name: string;
    /** Called when the write starts, so text and password belong together. `undefined` means "no draft". */
    content: () => DraftContent | undefined;
    /** What the user calls the document, for the failure message. */
    label: () => string;
    delayMs?: number;
}

export interface Draft {
    text: string;
    /** Read from the old `{id}.txt`; the caller writes it again, which removes the old file. */
    legacy: boolean;
}

/** A draft exists but cannot be read. Never to be treated as "no draft". */
export class DraftReadError extends Error {}

/**
 * Owns one draft file, `{id}_{name}.txt` in the cache folder: UTF-8, written one at a time to a temporary file
 * and renamed, never in plain text when a password is present. An id marked "session only" stays in memory.
 */
export class EditorDraftStore {
    private readonly queue = new SerialQueue();
    private timer: ReturnType<typeof setTimeout> | undefined;
    /** Raised by `schedule`; the draft is dirty while `written` is behind it. */
    private revision = 0;
    private written = 0;
    private failing = false;
    private disposed = false;

    constructor(private readonly options: EditorDraftStoreOptions) {}

    /** The content changed: write it after a pause. */
    schedule(): void {
        if (this.disposed) return;
        this.revision++;
        this.arm(this.options.delayMs ?? DRAFT_WRITE_DELAY_MS);
    }

    /**
     * Write until the newest content is on disk, also content that changed while a write ran. Rejects when it
     * cannot be written. Shutdown limits how long it waits.
     */
    flush(): Promise<void> {
        this.cancelTimer();
        return this.queue.run(async () => {
            while (!this.disposed && this.written < this.revision) await this.writeDirty();
        });
    }

    /**
     * The stored text, or `undefined` when there is none.
     * @param sourceEncoding the encoding of the document's source, used only for an old-form draft.
     * @throws DraftReadError
     */
    async read(sourceEncoding?: string): Promise<Draft | undefined> {
        const id = this.options.id();
        const { name } = this.options;
        if (editorCache.isInMemory(id)) {
            const text = await editorCache.getFile(id, name);
            return text === undefined ? undefined : { text, legacy: false };
        }
        await appFs.wait();
        try {
            const current = await readIfPresent(editorCache.filePath(id, name));
            // No detection and no BOM handling: exactly the bytes this class wrote.
            if (current) return { text: current.toString("utf-8"), legacy: false };
            if (name !== TEXT_DRAFT_NAME) return undefined;
            const old = await readIfPresent(editorCache.filePath(id));
            // An empty old draft is what a crash during the old in-place write leaves: it is no draft. (An empty
            // new draft is real, because the write is atomic: the user emptied the text.)
            return old?.length ? { text: decodeLegacyDraft(old, sourceEncoding), legacy: true } : undefined;
        } catch (error) {
            throw new DraftReadError(
                t("editors.draftUnreadable", { title: this.options.label(), error: errMessage(error) }),
                { cause: error },
            );
        }
    }

    /** Drop the draft and any write still waiting (the document was saved). */
    clear(): Promise<void> {
        this.cancelTimer();
        const upTo = this.revision;
        return this.queue.run(async () => {
            if (this.disposed) return;
            // Marked before the delete: if it fails, a saved document must not make every later flush reject.
            // A stale draft of an unmodified page is ignored on restore, and the next write replaces it.
            this.written = Math.max(this.written, upTo);
            this.failing = false;
            await this.remove();
        });
    }

    /** Stop writing and wait for a running write, so no file appears after the page's files were deleted. */
    dispose(): Promise<void> {
        this.disposed = true;
        this.cancelTimer();
        return this.queue.run((): void => undefined);
    }

    private arm(delay: number): void {
        this.cancelTimer();
        this.timer = setTimeout(() => {
            this.timer = undefined;
            // The failure is reported and retried inside.
            void this.queue.run(() => this.writeDirty()).catch((): void => undefined);
        }, delay);
    }

    private cancelTimer(): void {
        if (this.timer) clearTimeout(this.timer);
        this.timer = undefined;
    }

    private async writeDirty(): Promise<void> {
        if (this.disposed || this.written >= this.revision) return;
        const revision = this.revision;
        try {
            const content = this.options.content();
            if (content) await this.write(content);
            else await this.remove();
        } catch (error) {
            this.report(error);
            if (!this.disposed && !this.timer) this.arm(DRAFT_RETRY_DELAY_MS);
            throw error;
        }
        this.written = revision;
        this.failing = false;
    }

    private report(error: unknown): void {
        if (this.failing) return;
        this.failing = true;
        void ui.notify(
            t("editors.draftWriteFailed", { title: this.options.label(), error: errMessage(error) }),
            "error",
        );
    }

    private async write({ text, password }: DraftContent): Promise<void> {
        await appFs.wait();
        const id = this.options.id();
        const { name } = this.options;
        // A failed encryption throws: there is no plain-text fallback.
        const payload = password === undefined ? text : await encryption.encrypt(text, password);
        if (editorCache.isInMemory(id)) {
            await editorCache.saveFile(id, payload, name);
            return;
        }
        const target = editorCache.filePath(id, name);
        const temporary = `${target}.${crypto.randomUUID().slice(0, 8)}.tmp`;
        await nodefs.promises.mkdir(fpDirname(target), { recursive: true });
        try {
            const handle = await nodefs.promises.open(temporary, "w");
            try {
                await handle.writeFile(payload, "utf-8");
                await handle.sync();
            } finally {
                await handle.close();
            }
            // The page can be marked "session only" while the write runs.
            if (editorCache.isInMemory(id)) {
                await unlinkIfPresent(temporary);
                await editorCache.saveFile(id, payload, name);
                return;
            }
            await renameOver(temporary, target);
        } catch (error) {
            await unlinkIfPresent(temporary).catch((): void => undefined);
            throw error;
        }
        if (editorCache.isInMemory(id)) await unlinkIfPresent(target);
        // The new form holds the text now, so the old file goes, also while the id is protected during a restore.
        if (name === TEXT_DRAFT_NAME) {
            await unlinkIfPresent(editorCache.filePath(id)).catch((): void => undefined);
        }
    }

    private async remove(): Promise<void> {
        const id = this.options.id();
        await editorCache.deleteFile(id, this.options.name);
        if (this.options.name === TEXT_DRAFT_NAME) await editorCache.deleteFile(id);
    }
}

async function readIfPresent(filePath: string): Promise<Buffer | undefined> {
    try {
        return await nodefs.promises.readFile(filePath);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
        throw error;
    }
}

async function unlinkIfPresent(filePath: string): Promise<void> {
    try {
        await nodefs.promises.unlink(filePath);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
}

async function renameOver(from: string, to: string): Promise<void> {
    for (let attempt = 1; ; attempt++) {
        try {
            await nodefs.promises.rename(from, to);
            return;
        } catch (error) {
            const code = (error as NodeJS.ErrnoException).code ?? "";
            if (attempt >= RENAME_ATTEMPTS || !RENAME_RETRY_CODES.has(code)) throw error;
            await new Promise<void>((resolve) => setTimeout(resolve, RENAME_RETRY_MS));
        }
    }
}
```

One `fsync` per draft write is accepted.

Only `flush` loops. A timer write is one pass: text typed while it runs has armed its own timer, so typing keeps the
1 s debounce. A `flush` during continuous typing returns at the first pause longer than one write.

### Step 4: `editors/content-host/TextFileModel.ts`

Add the member before `io`:

```ts
drafts = new EditorDraftStore({
    id: () => this.state.get().id,
    name: TEXT_DRAFT_NAME,
    label: () => this.state.get().title,
    content: () => {
        const { modified, content, password } = this.state.get();
        // Hosts without a page (`skipSave`) get a new id on each load, so their draft could never be read.
        return this.skipSave || !modified ? undefined : { text: content, password };
    },
});
```

`dispose()` — before → after:

```ts
this.io.dispose();
this.script.dispose();
await appFs.deleteCacheFiles(this.state.get().id);
```

```ts
const draftStopped = this.drafts.dispose();   // synchronously stops new writes
this.io.dispose();
this.script.dispose();
await draftStopped;
await editorCache.deleteFiles(this.state.get().id);
```

`PageModel.dispose` and `setMainEditor` already await `editor.dispose()` before they delete cache files, so the order
holds for them too.

### Step 5: `editors/content-host/TextFileIOModel.ts`

1. Delete the imports and members `PipePair`, `pipes`, `cachePipe`, `modificationSaved`, `isSavingModifications`,
   `doSaveModifications` (with its `console.log`), `saveModifications`, `debounce`, and the constructor's
   `disposables.add(this.saveModifications.cancel)`.
2. Pipe ownership moves here:

```ts
/** Replace the source pipe (disposing the old one) and watch the new source. */
setPrimary(pipe: IContentPipe | null): void {
    this.sourceWatch?.();
    this.sourceWatch = null;
    const old = this.model.pipe;
    // Assigning `pipe` publishes on `pipeState` — it is an accessor over that channel.
    this.model.pipe = pipe;
    if (old && old !== pipe) old.dispose();
    this.setupWatch();
}

dispose() {
    this.sourceWatch?.();
    this.sourceWatch = null;
    this.disposables.dispose();
    this.model.pipe?.dispose();
    this.model.pipe = null;
}
```

   Add the method `movePageOut` needs (Step 5a):

```ts
/** Stop watching the source without disposing the pipe. */
stopWatch(): void {
    this.sourceWatch?.();
    this.sourceWatch = null;
}
```

3. `markModificationUnsaved = () => this.model.drafts.schedule();` (name kept: `TextFileEncryptionModel` calls it).
4. In `onFileChanged`, the last block becomes
   `if (!modified && this.model.state.get().modified) this.model.drafts.schedule();`.
5. `saveFile`: replace `await appFs.deleteCacheFile(id).catch(…)` with
   `await this.model.drafts.clear().catch((): void => undefined);` and drop `id` from the destructuring.
6. `saveState()` becomes `await this.model.drafts.flush();` (rejects on failure).
7. `restore()` — replace the `if (pipe) … else if (modified) ensureCache()` block and the `modified && cachePipe` /
   `else if (pipe)` branches:

```ts
async restore(options?: { signal?: AbortSignal }) {
    const { modified, filePath } = this.model.state.get();
    const pipe = this.ensurePipe();
    if (pipe) this.setupWatch();

    let draftMissing = false;
    if (modified) {
        // Throws DraftReadError: the page must not open as if there were nothing to restore.
        const draft = await this.model.drafts.read(pipe?.encoding ?? this.model.state.get().encoding);
        if (options?.signal?.aborted) return;
        if (draft) {
            // A draft never changes `encoding`: that belongs to the source.
            this.model.state.update((s) => {
                s.content = draft.text;
                s.encrypted = shell.encryption.isEncrypted(draft.text);
            });
            if (draft.legacy) {
                this.model.drafts.schedule();
                // A failure is reported and retried by the store; the old file stays until then.
                await this.model.drafts.flush().catch((): void => undefined);
            }
            if (pipe) await this.markIfSourceDeleted(pipe, options);   // today's stat block, unchanged
            return;
        }
        draftMissing = true;
        this.model.state.update((s) => { s.modified = false; });
    }

    if (pipe) await this.readSource(pipe, filePath, options);          // today's "Normal restore" block, unchanged
    if (draftMissing && !options?.signal?.aborted) {
        const title = this.model.state.get().title;
        void ui.notify(t(pipe ? "editors.draftMissing" : "editors.draftMissingUntitled", { title }), "warning");
    }
}
```

`markIfSourceDeleted` and `readSource` are the two existing blocks moved into private methods without changes (the
`return` on abort inside them stays). `ui` is imported from `../../api/ui`.

The save guard of CORE-B7 (a source that was never read) belongs to US-2460.

### Step 5a: a moved page's source window must not touch the draft

The target window restores with the same ids, so from the move on it owns the draft. The source model of a moved page is
not disposed (CORE-B17); its watcher could mark it modified later and write over the target's draft, or `clear()` it.

`TextFileModel`:

```ts
private handedOver = false;

/** The page moved to another window, which owns its cache files now: stop watching and writing. Deletes nothing. */
handOver(): void {
    this.handedOver = true;
    this.io.stopWatch();
    void this.drafts.dispose();
}
```

In `dispose()` the last cache line becomes `if (!this.handedOver) await editorCache.deleteFiles(this.state.get().id);`,
so a later fix that disposes moved editors cannot delete the target's files.

`api/pages/PagesLifecycleModel.movePageOut`, before the `closeWindow` branch, so it covers both branches:

```ts
const descriptor = page.getDescriptor();
const closeWindow = this.model.state.get().pages.length === 1;
// The target owns the drafts from here; both branches leave the source models alive.
for (const editor of page.editors) editor.contentHost?.handOver();
```

No `await` lies between this and `removePage`, so no write can be queued in between. In the `closeWindow` branch the
page is removed before the window's shutdown save, which therefore does not flush it again; the flush at the start of
`movePageOut` already wrote it. The `keepAliveOnNavigation` editors disposed in the other branch are busy boards without
a text host (`BoardContentEditorModel` returns `false`), so no draft is deleted there.

Still open after this task: the source models stay in memory (memory leak, CORE-B17 / CORE-8), and their other
subscriptions stay alive.

### Step 6: a restore failure must reach the placeholder

`TextHostEditorModel.restore` already rethrows for a persisted host. Two hosts swallow the error and keep an empty,
"modified" host that Ctrl+S would write over the file.

`editors/board/BoardContentEditorModel.restore` and `editors/board-info/BoardInfoEditorModel.restore`:

```ts
} catch (err) {
    // An unreadable draft becomes the "restore failed" page with Retry.
    if (err instanceof DraftReadError) throw err;
    …existing handling…
}
```

`constructPage` then disposes the editor; the draft files survive because the ids are protected.

### Step 7: page save, window state, shutdown

`api/pages/PageModel.ts`:

```ts
/** Flush every editor; one failure does not stop the others, the first one is then thrown. */
async saveState(): Promise<void> {
    const results = await Promise.allSettled(this.editors.map(async (e) => e.saveState?.()));
    const failed = results.find((result) => result.status === "rejected");
    if (failed) throw failed.reason;
}
```

`api/pages/PagesPersistenceModel.ts`: split `saveState`.

```ts
saveState = async (): Promise<void> => {
    if (!this.restored || appWindow.isEphemeral) return;
    // A draft is on disk before the state says `modified`. Failures are reported by the draft store.
    await Promise.allSettled(this.model.state.get().pages.flatMap((page) => page.editors)
        .map(async (editor) => editor.contentHost?.saveState()));
    await this.writeState();
};

/** Write the window state as it is now. */
writeState = async (): Promise<void> => {
    if (!this.restored || appWindow.isEphemeral) return;
    …today's body of saveState, unchanged: descriptors are built here, after the flush…
};
```

No loop: a flush writes no host state, so it raises no `descriptorChanged`. Concurrent calls need no lock: each builds
its descriptors after its own flush and writes them in the same order it built them. A clean document costs one
resolved promise per editor.

`api/internal/save-window-state.ts`:

```ts
/** A draft write longer than this tells main to stop its 2 s "renderer does not answer" timer. */
const SLOW_SAVE_MS = 1000;
/** The longest the window waits for its pages before it closes anyway. */
const SAVE_LIMIT_MS = 30_000;

export async function saveWindowStateForShutdown(): Promise<void> {
    …recording block and ephemeral return unchanged…
    const slow = setTimeout(() => appWindow.resolveWindowClose("prompting"), SLOW_SAVE_MS);
    let limit: ReturnType<typeof setTimeout> | undefined;
    try {
        const saved = Promise.allSettled(pages.state.get().pages.map((page) => page.saveState()));
        const results = await Promise.race([
            saved,
            new Promise<never>((_, reject) => {
                limit = setTimeout(() => reject(new Error("Saving unsaved changes timed out.")), SAVE_LIMIT_MS);
            }),
        ]).finally(() => clearTimeout(limit));
        const failed = results.find((result) => result.status === "rejected");
        if (failed) throw failed.reason;
    } finally {
        clearTimeout(slow);
        // Written also after a failure; no second flush, so a hung write cannot hang this.
        await pages.persistence.writeState();
    }
}
```

`RendererEventsService.handleBeforeQuit` needs no change (both branches log and close). `handleReloadForLanguage` does
not reload after a failure already; add in its `catch`:
`void ui.notify(t("settings.languageReloadBlocked"), "error");`.

`src/main/open-windows.ts`, comment in `resolveWindowClose`: `"prompting"` means "still working or waiting for the
user". No code change in main.

### Step 8: Duplicate reports a failure

`ui/tabs/PageTabView.ts` (`guard` from `../../core/utils/guard`):

```ts
onClick: () => pages.lifecycle.duplicatePage(page.id),
```

```ts
onClick: () => { void guard(t("api.failedToDuplicatePage"), () => pages.lifecycle.duplicatePage(page.id)); },
```

`duplicatePage` itself is unchanged apart from `editorCache.copyFiles`: `page.saveState()` now rejects before anything
is copied.

### Step 9: `editors/image/ImageAnnotationStore.ts` (whole file)

Keeps only serialization; the file stays `{id}_annotations.txt`. The read no longer detects an encoding.

```ts
import { EditorDraftStore } from "../../api/editor-draft-store";
import { t } from "../../../shared/i18n/t";
import type { ImageAnnotationModel } from "./ImageAnnotationModel";

// Debounce consolidates dense pen gestures while saveState() still flushes the latest snapshot.
const ANNOTATION_SAVE_DEBOUNCE_MS = 250;

export class ImageAnnotationStore {
    private size = { width: 0, height: 0 };
    private readonly drafts: EditorDraftStore;

    /** `editorId` is read on each use: a restored editor gets its saved id stamped after construction. */
    constructor(editorId: () => string, model: ImageAnnotationModel) {
        this.drafts = new EditorDraftStore({
            id: editorId,
            name: "annotations",
            delayMs: ANNOTATION_SAVE_DEBOUNCE_MS,
            label: () => t("editors.imageViewer"),
            content: () => model.markCount
                ? { text: model.serialize(this.size.width, this.size.height) }
                : undefined,
        });
    }

    async read(): Promise<string | undefined> { return (await this.drafts.read())?.text; }

    schedule(width: number, height: number): void {
        this.size = { width, height };
        this.drafts.schedule();
    }

    async flush(width: number, height: number): Promise<void> {
        this.schedule(width, height);
        await this.drafts.flush();
    }

    async delete(): Promise<void> { await this.drafts.clear(); }

    async dispose(): Promise<void> { await this.drafts.dispose(); }
}
```

`delete()` rejects on failure where it used to toast: wrap its calls in `ImageEditor.ts` in
`guard("Failed to clear image annotations", …)` (`delete` keeps the current wording through `guard`).

### Step 10: remove the old draft pipe

- Delete `content/PipePair.ts` and `content/providers/CacheFileProvider.ts`.
- `content/registry.ts`: remove the import and `registerProvider("cache", …)`.
- `editors/board/model/BoardContentResources.ts`: `["http", "data", "cache", "mneme", "guide"]` →
  `["http", "data", "mneme", "guide"]`.
- `content/tree-providers/FileTreeProvider.ts`: drop `CacheFileProvider` from the comment about direct `fs` use.
- `doc/standards/coding-style.md`: in the `require("fs")` exceptions replace `CacheFileProvider.ts` with
  `api/editor-cache.ts` and `api/editor-draft-store.ts`.
- `ContentPipe.cloneWithProvider` stays (part of the public `IContentPipe` type).

### Step 11: messages

`src/shared/i18n/en/editors.ts`:

| Key | Message |
|---|---|
| `draftWriteFailed` | `Unsaved changes of {title} could not be written to disk: {error}. Persephone will try again.` |
| `draftUnreadable` | `The unsaved changes of {title} could not be read: {error}` |
| `draftMissing` | `The unsaved changes of {title} were not found. The saved file is shown.` |
| `draftMissingUntitled` | `The unsaved changes of {title} were not found. The page is empty.` |

`src/shared/i18n/en/settings.ts`: `languageReloadBlocked` = `The language was not reloaded: unsaved changes could not
be written.` — `src/shared/i18n/en/api.ts`: `failedToDuplicatePage` = `Failed to duplicate page`.

### Step 12: checks

- [x] Steps 1-11
- [x] `npm run typecheck`, `npm run lint` (through the heavy-command lock)
- [x] `npm run test:ui`: the drafts tests of `core/documents` (not the later tasks' files), `core/session`,
  `core/files`, `editors/image`
- [x] `grep` finds no `PipePair`, `CacheFileProvider`, `cachePipe`, `CacheFile(` or `keepCacheInMemory` in `src/`

Developer docs for `/document` at completion: `architecture/content-pipeline.md` (provider table, "Cache pipe" section,
key files), `architecture/overview.md` ("Dual pipe pattern"), `architecture/state-management.md`,
`architecture/pages-architecture.md`, `architecture/folder-structure.md`, `architecture/key-files.md`, and the "Content
pipes" paragraph of `doc/agents-common.md` ("TextFileIOModel uses dual pipes").

## Concerns (resolved)

1. **Unlock after restart shows the disk version** until US-2459: `decrypt` reads the source (CORE-B3). This task only
   guarantees that the draft holds the right cipher text and that the page shows it locked and modified.
2. **A draft that fails at quit is lost.** The quit still happens (an unresponsive or unquittable app is worse); the
   toast has been up since the first failure, retries ran every 5 s, and an older draft stays. A language reload is
   cancelled. Move and Duplicate are cancelled.
3. **Moved page, source window.** CORE-B17 as a whole is out of scope (the source model is still not disposed); its
   draft overwrite is closed by `handOver()` (Step 5a).
4. **Window state written after a failed flush** says `modified` without a current draft. The restore then loads an
   older draft, or the source with a message. Accepted.
5. **`BrowserBookmarks`, board variables, board settings** write no draft (see Background).
6. **`ScriptPanel`** keeps its own 300 ms cache write, not cancelled on dispose. It holds script text, not document
   text; unchanged.
7. **A save while the user keeps typing** still drops the draft (CORE-B5, US-2460, which calls `clear()` only when the
   snapshot is still current).
8. **Encryption cost:** one key derivation per draft write, as today.

## Acceptance criteria

- All tests of `integration-test/tests/core/documents/drafts.test.mjs` pass.
- Drafts written by 5.0.26 load in each form (UTF-8, source encoding, UTF-16 with BOM, `ENC-v…`, archive entry,
  untitled), are rewritten as `{id}_draft.txt`, and `{id}.txt` is removed only after that write succeeded.
- An empty old `{id}.txt` is no draft: a file-backed page shows its source, unmodified, with a message; an untitled
  page is empty and unmodified. An empty `{id}_draft.txt` is the emptied text, modified.
- Move, Duplicate and quit hold the last text, also text typed while a write ran. After a move the source window
  writes and deletes nothing of the page.
- No file of the profile holds text typed into an unlocked encrypted document, also after a failed write.
- A failed draft write shows one error toast per failure streak and is retried; Move and Duplicate stop.
- A modified page with no draft shows the source, unmodified, with a message; an unreadable draft gives the
  "restore failed" page.
- A session-only page writes nothing.

## UI tests and their result on the unfixed code

`integration-test/tests/core/documents/drafts.test.mjs`, helpers in `helpers.mjs` beside it. Disk scans use
`tests/helpers/profile-scan.mjs` over the whole test profile (UTF-8 and UTF-16LE, content and file names). Its only
exclusions concern files that are **locked** by the running app and so cannot be read: Chromium `LOCK` files (empty by
design) and `Partitions/browser-default/` (the storage of the app's own browser pages, which never receive document
text). Nothing readable is excluded.

| Test | Unfixed | Why |
|---|---|---|
| windows-1251, UTF-16LE, ZIP entry and untitled survive a restart | **Fails** | cp1251 is mojibake, UTF-16LE is CJK noise, the ZIP entry shows the source. The untitled short non-ASCII text survives |
| cp1251, UTF-16LE, ZIP entry survive Duplicate (twice) | **Fails** | same corruption in the copy |
| cp1251, UTF-16LE, ZIP entry survive a move, and an edit typed in the target window survives a restart | **Fails** | same corruption in the target window; the cp1251 draft never holds the new text as UTF-8 |
| Emptied text stays empty and modified after a restart (new 0-byte draft) | Passes | regression guard |
| An edit made just before quitting is kept | Passes | regression guard |
| Old `{id}.txt` drafts load, are rewritten, the old file is removed; empty old drafts are no draft | **Fails** | encoding damage, no new form; an empty old draft gives an empty, modified document without a message |
| Missing draft: source text, unmodified, message; untitled empty | **Fails** | the page is empty |
| Unreadable draft gives "restore failed" with Retry | **Fails** | no placeholder |
| Failed write is reported and retried | **Fails** | no toast |
| Duplicate stops with a message when the write fails | **Fails** | no message |
| One unwritable draft does not stop the other tabs' drafts at restart | **Fails** | the failing write rejects the shutdown save and the other tab's edit, typed just before, is lost |
| Unlocked encrypted file: never plain on disk; locked ciphertext after restart | **Fails** | a failed write is not reported. In a profile without `data/cache` it fails earlier: no draft is written at all |
| Unlocked untitled page: never plain on disk | **Fails** | `data/cache/{id}.txt` holds the plain text |
| A session-only page writes no draft | Passes | regression guard |

The tests use no fixed delays. A restart in the test runner quits through the test window only, so the move test closes
the moved windows before it restarts and reopens them with `windows[i].open()`; the test window keeps a page with text,
because a window with only an empty page is forgotten.

## Implementation notes

Deviations:

- Step 1's intermediate typecheck also needed the method renames in `ImageAnnotationStore.ts`, `TextFileIOModel.ts`,
  `TextFileModel.ts` and `CacheFileProvider.ts`, which later steps rewrite or delete.
- `drafts.test.mjs`, unreadable draft: a page that fails during **startup** restore stays on the loading shell, so Retry
  is `page-loading-retry`, not `restore-failed-retry`.
- `drafts.test.mjs`, one unwritable draft: the teardown closes the blocked page last; its "discard" question stayed in
  front of the other page's "Unsaved Changes" question.
- `tests/helpers/profile-scan.mjs`: Chromium's GPU shader cache (`GPUPersistentCache/`) is locked by the running app and
  is now excluded from the "locked file" check. Readable files are still all scanned.
- `--area` cannot select one file, so the drafts tests were selected with `--rerun-failed` and a generated
  `reports/last-failed.json`.

Results: typecheck and lint pass; drafts 14 passed, 0 failed; `core/files`, `core/session`, `editors/image` 26 passed,
0 failed.

Not covered by a test: the 30 s shutdown limit, the blocked language reload, the `DraftReadError` rethrow of the two
board hosts, and an annotation write that fails.

## Files changed

| File | Change |
|---|---|
| `src/renderer/api/editor-cache.ts` | New: cache files, protection, memory-only ids |
| `src/renderer/api/editor-draft-store.ts` | New: `EditorDraftStore`, `DraftReadError` |
| `src/renderer/api/fs.ts` | Cache section removed; `resolveCachePath` stays |
| `src/renderer/core/utils/text-encoding.ts` | `decodeLegacyDraft` |
| `src/renderer/editors/content-host/TextFileModel.ts` | `drafts` member; dispose order |
| `src/renderer/editors/content-host/TextFileIOModel.ts` | Draft pipe removed; pipe ownership; restore |
| `src/renderer/editors/board/BoardContentEditorModel.ts`, `board-info/BoardInfoEditorModel.ts` | Rethrow `DraftReadError` |
| `src/renderer/editors/board/BoardEditorModel.ts`, `board/model/BoardPageStateStore.ts`, `base/script-panel/ScriptPanel.ts`, `image/ImageEditor.ts`, `image/image-pages.ts` | `editorCache` |
| `src/renderer/editors/board/model/BoardContentResources.ts` | `"cache"` removed from the allowlist |
| `src/renderer/editors/image/ImageAnnotationStore.ts` | Uses `EditorDraftStore` |
| `src/renderer/api/pages/PagesLifecycleModel.ts` | also `handOver()` in `movePageOut` |
| `src/renderer/api/pages/PageModel.ts`, `PagesPersistenceModel.ts`, `PagesLifecycleModel.ts`, `PageNavigator.ts`, `RecoveryPlaceholder.ts`, `api/boards/board-page-router.ts` | `editorCache`; flush and `writeState` |
| `src/renderer/api/internal/save-window-state.ts`, `RendererEventsService.ts` | Settle all saves, keep-waiting, reload message |
| `src/renderer/ui/tabs/PageTabView.ts` | Duplicate failure message |
| `src/renderer/content/PipePair.ts`, `content/providers/CacheFileProvider.ts` | Deleted |
| `src/renderer/content/registry.ts`, `content/tree-providers/FileTreeProvider.ts` | `cache` removed |
| `src/main/open-windows.ts` | Comment only |
| `src/shared/i18n/en/editors.ts`, `settings.ts`, `api.ts` | Six messages |
| `doc/standards/coding-style.md` | `require("fs")` exceptions |
| `integration-test/tests/core/documents/drafts.test.mjs`, `helpers.mjs` | New (already written) |

## Files that need no change

- `editors/base/content-host-slot.ts`, `TextHostEditorModel.ts` — `saveState` and `restore` already delegate and rethrow.
- `editors/content-host/TextFileEncryptionModel.ts` — keeps calling `io.setPrimary` and `markModificationUnsaved`
  (US-2459 changes it).
- `editors/content-host/TextFileActionsModel.ts`, `editors/env-vars/EnvVarsEditor.ts`,
  `editors/link-editor/LinkEditor.ts`.
- `api/pages/PageRecovery.ts` — Retry goes through `constructPage`.
- `api/board-vars/BoardEnvStore.ts`, `api/board-settings/BoardSettingsStore.ts`, `editors/browser/BrowserBookmarks.ts` —
  `skipSave` already marks them.
- `src/main/open-window.ts`, `src/main/page-move.ts`.
- `api/types/fs.d.ts`, `assets/editor-types/`, `assets/guides/`.
