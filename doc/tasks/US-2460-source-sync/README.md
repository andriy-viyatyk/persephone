# US-2460: Save and reload check the document and the file

Epic: [EPIC-255](../../epics/EPIC-255.md). Findings: CORE-B5, B6, B7 (save guard), B10, CORE-2 in
[04-renderer-core.md](../../reviews/code-review-2026-12-21/04-renderer-core.md). Decisions: D1, D4.

**Status:** Done.

## Goal

Text typed during a save or a reload stays and stays unsaved, our own save is not an external change, saving over a
file that changed on disk asks first, and a source that could not be read is never overwritten by an empty document.

## Background (verified at `7a4eb3d2`)

- `TextFileIOModel.saveFile` captures `state.content`, awaits `pipe.writeText`, then sets `modified = false` and deletes
  the draft without looking whether the content changed. It never calls `stat`.
- `TextFileIOModel.onFileChanged` reads `modified` before two awaits, then writes the disk text into the document.
  After our own save the watcher batch (300 ms) finds `modified = false` and reloads the file, which replaces text
  typed during the write.
- `TextFileIOModel.restore`: a failed read leaves `content = ""`; Ctrl+S writes the empty text.
- `encodeString` writes `?` for characters a legacy codec cannot hold.
- `BrowserBookmarks` saves only when `modified` flips to `true`; an edit made during a write is never saved.
- `BoardEnvStore.set/delete` clone `this.parsed` (parsed at the last `ensureLoaded`); a watcher reload that has not
  arrived yet is overwritten.

### Callers of save

| Caller | File | `onProblem` |
|---|---|---|
| Ctrl+S / Ctrl+Shift+S | `editors/base/TextPageKeymap.ts` | `ask` (default, unchanged) |
| Save / Save As menu | `editors/shared/editor-menu-items.ts` | `ask` (unchanged) |
| Link sidebar Save button | `editors/link-editor/panels/LinkCategorySecondaryView.ts` | `ask` (unchanged) |
| Close / quit / navigate / editor switch question | `editors/content-host/TextFileActionsModel.confirmRelease` | `ask`, asks again if still modified |
| `page.save()` (scripts, `call`) | `scripting/api-wrapper/PageWrapper.save` | `throw` |
| `editor.saveFile()` (facade) | `scripting/api-wrapper/TextEditorFacade.saveFile` | `throw` |
| Board `host.save()` and Ctrl+S in the frame | `editors/board/BoardContentEditorModel.saveBoardContent` | `ask` when the page is visible, else `notify` |
| Bookmarks autosave | `editors/browser/BrowserBookmarks` | `notify` |
| Board variables | `api/board-vars/BoardEnvStore.set/delete` | `throw`, after a reload |

`confirmRelease` is also reached from `PageModel.runConfirmRelease`, `PageNavigator.confirmLeaveCurrentEditor`,
`editor-switch-strategies`, `board-lifecycle`, `open-board-info`, `RendererEventsService` (board window quit); all go
through `TextFileActionsModel` and need no change. `io.saveState` callers (`content-host-slot`,
`TextFileModel.saveState`) only flush drafts (US-2458). EnvVars, Grid, notebooks, REST Client and the log view call no
save method of their own: they write into the host, and the user saves through one of the rows above.

### Stamps per provider

| Provider | `stat` | Stamp | Change detection |
|---|---|---|---|
| File (also under `archive`: the ZIP file's stat) | yes, errors become `exists: false` | `mtime` + `size` | stamp |
| Proxy (board) | request; may fail or omit both fields | what it returns | stamp, else watch events |
| Guide | yes (read-only) | yes | not saved through the pipe |
| Mneme, script providers without `stat` | no | none | watch events; after a restart, one compare |
| Http, Data | no | none | read-only, save is Save As |

`ContentPipe.stat()` reads the whole source when there are transformers: use `pipe.provider.stat`.

### Order of stat and read/write

- **Load: stat, then read.** A change between the two gives new content with an old stamp: the next save reads the file
  and finds the same text. The reverse order would give an old content with a new stamp and overwrite silently.
- **Save: write, then stat.** A stamp taken before our write would never match it. The remaining window: another
  program writes between our write and our stat; that change is taken for ours (milliseconds).
- Other undetected cases: a tool that changes content and keeps both size and millisecond `mtime`; a change between the
  compare and the write of one queue step; a provider with neither `stat` nor `watch`.

## Interfaces taken from the US-2458 and US-2459 documents

| Name | From | Use here |
|---|---|---|
| `TextFileIOModel.queue: SerialQueue` | US-2459 ("US-2460 moves it into SourceSync") | Becomes `SourceSync.queue`; `TextFileEncryptionModel.change` calls `this.model.source.queue.run`; `io.queue` goes. |
| `content-host/document-state.ts`: `DocumentSnapshot`, `takeSnapshot`, `isCurrent`, `documentKind`, `pipeForDocument` | US-2459 | Used; SourceSync defines no second snapshot rule. |
| private `TextFileEncryptionModel.transition` | US-2459 | Not usable for a reload (it forces UTF-8 and can mark edits). This task adds `applySource` (step 8). |
| `IContentPipe.clone({ encoding })` | US-2459 | "Save as UTF-8" and `applySource`. |
| `TextFileModel.flushPendingEdits()` (hook set in `ContentHostSlot.adopt`; Links, Env Vars, Grid, LogView override it) | US-2459 Step 5a | Called before a save and before a reload reads the document, and again after the read or write. |
| the two marked places in `transition` | US-2459 | `source.rebase(before, after, edited)` for every change. |
| `TextFileModel.drafts: EditorDraftStore` (`schedule`, `flush`, `clear`) | US-2458 | `clear()` covers only what was scheduled before the call. |
| `TextFileIOModel.restore` with a draft branch and `readSource(pipe, filePath, options)` | US-2458 | Step 7. |
| `writeDocument(savePath)` (queued Save As with `decrypt` stage) | US-2459 | Replaced by step 7; its Save As pipe code is `createSaveAsPipe`. |

## Implementation plan

### 1. `src/renderer/core/utils/text-encoding.ts`

Add:

```ts
/** False when saving `content` in `encoding` would change characters. */
export function canEncode(content: string, encoding?: string): boolean {
    const enc = encoding?.toLowerCase() || "utf-8";
    if (/^utf-?(8|16|32)/.test(enc)) return true;
    try {
        return iconv.decode(iconv.encode(content, enc), enc, { stripBOM: false }) === content;
    } catch {
        return true; // `encodeString` writes UTF-8 for an unknown codec.
    }
}
```

### 2. New `src/renderer/editors/content-host/save-errors.ts`

```ts
import type { TextFileModel } from "./TextFileModel";
import type { SaveProblem } from "./SourceSync";

export type SaveRefusedCode = "source-changed" | "source-unreadable" | "encoding-lossy";

/** A script or agent save that wrote nothing. The message is what `call` shows to an agent. */
export class SaveRefusedError extends Error {
    constructor(readonly code: SaveRefusedCode, message: string) {
        super(message);
        this.name = "SaveRefusedError";
    }
}

export function saveRefused(model: TextFileModel, problem: SaveProblem): SaveRefusedError {
    const { title, filePath, password, encrypted } = model.state.get();
    const pipe = model.pipe;
    const askUser = "Ask the user to press Ctrl+S in Persephone and choose.";
    if (problem.kind === "encoding") {
        return new SaveRefusedError("encoding-lossy",
            `Not saved: the encoding of "${title}" (${problem.encoding}) cannot hold some characters in the page. `
            + `Nothing was written. Remove those characters (page.content) and call save() again, or ask the user `
            + `to press Ctrl+S in Persephone and choose "Save as UTF-8".`);
    }
    if (problem.kind === "unreadable") {
        return new SaveRefusedError("source-unreadable",
            `Not saved: the source of "${title}" could not be read (${problem.reason}), so it may differ from the `
            + `page. Nothing was written. Make the source readable and call save() again, or ask the user to press `
            + `Ctrl+S in Persephone.`);
    }
    const head = `Not saved: "${filePath || title}" changed on disk after this page loaded or last saved it, and `
        + `the page has other text. Nothing was written. `;
    // The app.fs ways are offered only for a plain file: for an encrypted one they would write plain text.
    const plainFile = !!filePath && pipe?.provider.type === "file" && pipe.transformers.length === 0
        && !password && !encrypted;
    if (!plainFile) return new SaveRefusedError("source-changed", head + askUser);
    const encoding = pipe.encoding && pipe.encoding !== "utf-8" ? `, ${JSON.stringify(pipe.encoding)}` : "";
    const path = JSON.stringify(filePath);
    return new SaveRefusedError("source-changed", head
        + `To keep the page's text: await app.fs.write(${path}, page.content${encoding}), then save() again. `
        + `To keep the file's text: page.content = await app.fs.read(${path}), then save() again. `
        + `Or ask the user to press Ctrl+S in Persephone and choose.`);
}
```

### 3. New `src/renderer/editors/content-host/SourceSync.ts`

```ts
import { t } from "../../../shared/i18n/t";
import { SerialQueue } from "../../../shared/serial-queue";
import { errMessage } from "../../../shared/utils";
import { shell } from "../../api/shell";
import { ui } from "../../api/ui";
import type { IContentPipe } from "../../api/types/io.pipe";
import { reportProviderError } from "../../content/source-recovery";
import { canEncode, decodeBuffer } from "../../core/utils/text-encoding";
import type { TextFileModel } from "./TextFileModel";
import { documentKind, isCurrent, takeSnapshot, type DocumentSnapshot } from "./document-state";
import { saveRefused } from "./save-errors";
import { askSaveProblem, openDiskCompare } from "./save-questions";

export type SaveProblemMode = "ask" | "notify" | "throw";

/** What the provider's `stat` said; persisted so a restart with a draft still notices a change. */
export interface SourceStamp {
    readonly mtime?: string;
    readonly size?: number;
}

export interface SourceText extends DocumentSnapshot {
    /** The document's encoding (UTF-8 when the text was decrypted). */
    readonly encoding: string | undefined;
    /** The encoding the file itself was decoded with. */
    readonly fileEncoding: string | undefined;
    /** The decoded file text before decryption. */
    readonly raw: string;
}

export type SaveProblem =
    | { kind: "changed" | "unverified"; disk: SourceText }
    | { kind: "unreadable"; reason: string }
    | { kind: "encoding"; encoding: string };

/** What the user already agreed to for the save in progress. */
interface SaveConsent {
    /** The file text the user chose to overwrite (`null`: it could not be read). A newer change asks again. */
    overwrite?: { raw: string | null };
    utf8?: boolean;
}

type Attempt = { problem: SaveProblem } | { problem?: undefined; saved: boolean };

interface Probe {
    exists: boolean;
    stamp?: SourceStamp;
}

/** A stamp without `mtime` cannot prove that a file is unchanged; a difference still proves a change. */
function provesSame(a: SourceStamp | undefined, b: SourceStamp | undefined): boolean {
    return a?.mtime !== undefined && a.mtime === b?.mtime && a.size === b.size;
}

/** The stamps alone say "look at the file". No stamp at all is not a reason: see `changeSeen`. */
function stampSuspect(known: SourceStamp | undefined, now: SourceStamp | undefined): boolean {
    if (known && now && (known.mtime !== now.mtime || known.size !== now.size)) return true;
    return known?.mtime !== undefined && now?.mtime === undefined;
}

/**
 * The one owner of "what is in the source" for a text document: the baseline (the snapshot equal to the
 * file), the file's stamp, and save, reload and watcher events, all in the document's queue. No dialog is
 * open inside the queue, and a result is applied only while the document is still the one it was made for.
 */
export class SourceSync {
    /** The one queue of the document: save, reload, watcher events and encryption changes. */
    readonly queue = new SerialQueue();
    private baseline: DocumentSnapshot | undefined;
    private sourceStamp: SourceStamp | undefined;
    /** The file's own encoding. The pipe's differs after Encrypt until the next save. */
    private sourceEncoding: string | undefined;
    /** A change event arrived that the document does not show, or the stamp says nothing. */
    private changeSeen = false;
    /** The source was never read successfully: its text is unknown, not empty. */
    private readFailed = false;
    private question: Promise<boolean> | undefined;
    private toastOpen = false;
    private lastProviderError: string | undefined;
    private disposed = false;

    constructor(private readonly model: TextFileModel) {}

    get stamp(): SourceStamp | undefined { return this.sourceStamp; }
    get encoding(): string | undefined { return this.sourceEncoding; }
    get providerError(): string | undefined { return this.lastProviderError; }

    /** From the persisted host descriptor. */
    restoreSource(stamp: SourceStamp | undefined, encoding: string | undefined): void {
        this.sourceStamp = stamp;
        this.sourceEncoding = encoding;
    }

    /** The document came from a draft: without a trusted stamp the first save compares with the file. */
    noteDraftRestored(): void {
        this.changeSeen = this.sourceStamp?.mtime === undefined;
    }

    /**
     * From `TextFileEncryptionModel.transition`, for every change. Lock and unlock do not change what the file
     * means, so a baseline equal to the old snapshot follows. A locked document keeps no password or plain text.
     */
    rebase(before: DocumentSnapshot, after: DocumentSnapshot, edited: boolean): void {
        if (!this.baseline) return;
        if (!edited && isCurrent(before, this.baseline)) {
            this.baseline = after;
        } else if (documentKind(after.content, after.password) === "locked" && this.baseline.password !== undefined) {
            this.baseline = undefined;
        }
    }

    dispose(): void {
        this.disposed = true;
    }

    // ── Load and watch ──────────────────────────────────────────────

    /**
     * Load the source; stat comes first. `read` returns undefined when the load was cancelled. `apply` keeps the
     * document's content when something (a script) wrote into the page during the read.
     */
    load(
        pipe: IContentPipe,
        read: () => Promise<string | undefined>,
        apply: (text: string, keepContent: boolean) => void,
    ): Promise<void> {
        return this.queue.run(async () => {
            const source = await this.probe(pipe);
            const before = this.snapshot();
            let text: string | undefined;
            try {
                text = await read();
            } catch (error: unknown) {
                // A cancelled load (page closed while loading) is not a source error.
                if (!this.disposed) {
                    this.readFailed = true;
                    this.lastProviderError = reportProviderError(error, this.lastProviderError);
                }
                throw error;
            }
            if (text === undefined) return;
            this.lastProviderError = undefined;
            const keepContent = !this.isCurrent(before);
            apply(text, keepContent);
            if (keepContent) {
                this.changeSeen = true;
                this.readFailed = false;
                this.sourceEncoding = pipe.encoding;
                return;
            }
            this.accept(this.snapshot(), source.stamp, pipe.encoding);
        });
    }

    onSourceChanged = (): void => {
        void this.queue.run(() => this.handleSourceChanged())
            .catch((error: unknown) => console.warn("[source-sync] change event:", errMessage(error)));
    };

    /** Replace the document with the source, dropping edits. For hosts whose text a program owns. */
    reload(): Promise<void> {
        return this.queue.run(async () => {
            const pipe = this.model.pipe;
            if (!pipe) return;
            const source = await this.probe(pipe);
            if (!source.exists) throw new Error(`The file ${this.model.state.get().filePath} no longer exists.`);
            this.apply(await this.readSource(pipe, this.passwords()), source.stamp);
        });
    }

    private async handleSourceChanged(): Promise<void> {
        const pipe = this.model.pipe;
        if (this.disposed || !pipe) return;
        this.model.flushPendingEdits();
        const source = await this.probe(pipe);
        if (this.disposed) return;
        const wasDeleted = this.model.state.get().deleted;
        if (!source.exists) {
            if (wasDeleted) return;
            this.model.state.update((s) => { s.deleted = true; s.modified = true; });
            this.model.drafts.schedule();
            return;
        }
        if (wasDeleted) this.model.state.update((s) => { s.deleted = false; });
        // Our own save and a repeated event: the stamp is the one already known.
        if (!wasDeleted && !this.readFailed && !this.changeSeen
            && provesSame(this.sourceStamp, source.stamp)) return;
        if (this.hasEdits()) {
            this.changeSeen = true;
            return;
        }
        const before = this.snapshot();
        let read: SourceText;
        try {
            read = await this.readSource(pipe, this.passwords());
            this.lastProviderError = undefined;
        } catch (error: unknown) {
            this.lastProviderError = reportProviderError(error, this.lastProviderError);
            this.changeSeen = true;
            return;
        }
        if (this.disposed) return;
        this.model.flushPendingEdits();
        // Text typed during the read stays.
        if (!this.isCurrent(before)) {
            this.changeSeen = true;
            return;
        }
        this.apply(read, source.stamp);
    }

    // ── Save ────────────────────────────────────────────────────────

    /**
     * Write the document. Without `target`, to its own source after checking it. With `target`, to a pipe the
     * user chose in Save As (no source check); the target becomes the document's pipe when the write succeeds.
     */
    async save(onProblem: SaveProblemMode, target?: IContentPipe): Promise<boolean> {
        if (!target && onProblem === "ask" && this.question) return this.question;
        const first = await this.attempt({}, target);
        if (!first.problem) return first.saved;
        if (onProblem === "throw") throw saveRefused(this.model, first.problem);
        if (onProblem === "notify") {
            const { title } = this.model.state.get();
            this.notifyNotSaved(first.problem.kind === "encoding"
                ? t("editors.notSavedEncoding", { title })
                : t("editors.notSavedChanged", { title }));
            return false;
        }
        // Save As asks on its own: a joined "true" would name a path that was never written.
        if (target) return this.askUntilSettled(first.problem, target);
        // One question per document: a second save joins it.
        this.question ??= this.askUntilSettled(first.problem)
            .finally(() => { this.question = undefined; });
        return this.question;
    }

    /** One toast at a time; clicking it saves again, with the question. */
    notifyNotSaved(message: string): void {
        if (this.toastOpen) return;
        this.toastOpen = true;
        void ui.notify(message, "warning", { persistent: true }).then((result) => {
            this.toastOpen = false;
            if (result === "clicked" && !this.disposed) void this.model.saveFile();
        });
    }

    private async askUntilSettled(first: SaveProblem, target?: IContentPipe): Promise<boolean> {
        const consent: SaveConsent = {};
        let problem = first;
        for (;;) {
            const choice = await askSaveProblem(this.model, problem);
            if (this.disposed) return false;
            if (choice === "overwrite" && problem.kind !== "encoding") {
                consent.overwrite = { raw: problem.kind === "unreadable" ? null : problem.disk.raw };
            } else if (choice === "utf8") {
                consent.utf8 = true;
            } else if (choice === "reload") {
                await this.reloadOnRequest();
                return false;
            } else if (choice === "compare" && (problem.kind === "changed" || problem.kind === "unverified")) {
                openDiskCompare(this.model, problem.disk);
                return false;
            } else {
                return false;
            }
            const next = await this.attempt(consent, target);
            if (!next.problem) return next.saved;
            problem = next.problem;
        }
    }

    private attempt(consent: SaveConsent, target?: IContentPipe): Promise<Attempt> {
        return this.queue.run(async (): Promise<Attempt> => {
            const pipe = target ?? this.model.pipe;
            if (this.disposed || !pipe) return { saved: false };
            this.model.flushPendingEdits();
            const document = this.snapshot();
            if (!target) {
                const source = await this.probe(pipe);
                if (source.exists) {
                    const conflict = await this.compare(pipe, source, document);
                    if (conflict && !this.covers(consent, conflict)) return { problem: conflict };
                }
                // Renamed or moved while comparing: writing the old pipe would recreate the old file.
                if (this.model.pipe !== pipe) {
                    this.changeSeen = true;
                    return { saved: false };
                }
            }
            const encoding = document.password ? undefined : pipe.encoding;
            const lossy = !canEncode(document.content, encoding);
            if (lossy && !consent.utf8) return { problem: { kind: "encoding", encoding: encoding ?? "utf-8" } };
            return { saved: await this.write(pipe, document, lossy, target !== undefined) };
        });
    }

    private covers(consent: SaveConsent, conflict: SaveProblem): boolean {
        if (!consent.overwrite || conflict.kind === "encoding") return false;
        return consent.overwrite.raw === (conflict.kind === "unreadable" ? null : conflict.disk.raw);
    }

    /** A conflict when the source holds text that is neither the baseline nor the document. */
    private async compare(
        pipe: IContentPipe, source: Probe, document: DocumentSnapshot,
    ): Promise<SaveProblem | undefined> {
        const suspect = this.readFailed || this.changeSeen || stampSuspect(this.sourceStamp, source.stamp);
        if (!suspect) return undefined;
        let disk: SourceText;
        try {
            disk = await this.readSource(pipe, this.passwords());
        } catch (error: unknown) {
            return { kind: "unreadable", reason: errMessage(error) };
        }
        const same = (text: string | undefined) => text !== undefined && (disk.content === text || disk.raw === text);
        if (same(document.content) || same(this.baseline?.content)) {
            this.sourceStamp = source.stamp;
            this.sourceEncoding = disk.fileEncoding;
            this.changeSeen = false;
            this.readFailed = false;
            return undefined;
        }
        return { kind: this.baseline ? "changed" : "unverified", disk };
    }

    private async write(
        pipe: IContentPipe, document: DocumentSnapshot, asUtf8: boolean, saveAs: boolean,
    ): Promise<boolean> {
        const target = asUtf8 ? pipe.clone({ encoding: "utf-8" }) : pipe;
        try {
            await target.writeText(document.content);
        } catch (error: unknown) {
            if (target !== pipe) target.dispose();
            ui.notify(errMessage(error, "Failed to save file."), "warning");
            return false;
        }
        // A rename replaced the pipe during a normal write: accept nothing and keep the new pipe.
        if (!saveAs && this.model.pipe !== pipe) {
            if (target !== pipe) target.dispose();
            this.changeSeen = true;
            return false;
        }
        // Only Save As and "Save as UTF-8" install a pipe, and only after the write succeeded.
        if ((saveAs || asUtf8) && target !== this.model.pipe) {
            if (asUtf8 && pipe !== this.model.pipe) pipe.dispose();
            this.model.io.setPrimary(target);
        }
        const source = await this.probe(target);
        this.accept(document, source.stamp, target.encoding);
        this.model.flushPendingEdits();
        // Text typed during the write stays unsaved.
        const saved = this.isCurrent(document);
        this.model.state.update((s) => {
            s.temp = false;
            s.deleted = false;
            s.encoding = target.encoding;
            if (saved) s.modified = false;
        });
        if (saved) await this.model.drafts.clear().catch((): void => undefined);
        else this.model.drafts.schedule();
        return true;
    }

    private async reloadOnRequest(): Promise<void> {
        try {
            await this.queue.run(async () => {
                const pipe = this.model.pipe;
                if (this.disposed || !pipe) return;
                this.model.flushPendingEdits();
                const before = this.snapshot();
                const source = await this.probe(pipe);
                const read = await this.readSource(pipe, this.passwords());
                this.model.flushPendingEdits();
                // The text changed while reading: leave it; the next save asks again.
                if (this.isCurrent(before)) this.apply(read, source.stamp);
            });
        } catch (error: unknown) {
            ui.notify(errMessage(error, "Failed to reload file."), "warning");
        }
    }

    // ── Shared steps ────────────────────────────────────────────────

    private snapshot(): DocumentSnapshot {
        return takeSnapshot(this.model.state.get());
    }

    private isCurrent(snapshot: DocumentSnapshot): boolean {
        return isCurrent(snapshot, this.model.state.get());
    }

    /** Edits are unsaved changes that differ from the file; a deleted and recreated file has none. */
    private hasEdits(): boolean {
        return this.model.state.get().modified && !(this.baseline && this.isCurrent(this.baseline));
    }

    /** No password for a locked document: a reload must not unlock what the user locked. */
    private passwords(): Array<string | undefined> {
        const { content, password } = this.model.state.get();
        if (documentKind(content, password) === "locked") return [];
        return [password, this.baseline?.password];
    }

    private accept(document: DocumentSnapshot, stamp: SourceStamp | undefined, encoding: string | undefined): void {
        this.baseline = document;
        this.sourceStamp = stamp;
        this.sourceEncoding = encoding;
        this.changeSeen = false;
        this.readFailed = false;
    }

    private apply(read: SourceText, stamp: SourceStamp | undefined): void {
        // One state update: a subscriber must never see the new text still marked modified.
        this.model.encryption.applySource(read, (s) => { s.modified = false; s.deleted = false; });
        this.accept(this.snapshot(), stamp, read.fileEncoding);
        void this.model.drafts.clear().catch((): void => undefined);
    }

    private async probe(pipe: IContentPipe): Promise<Probe> {
        try {
            const stat = await pipe.provider.stat?.();
            if (!stat) return { exists: true };
            if (!stat.exists) return { exists: false };
            const stamped = stat.mtime !== undefined || stat.size !== undefined;
            return { exists: true, stamp: stamped ? { mtime: stat.mtime, size: stat.size } : undefined };
        } catch {
            return { exists: true };
        }
    }

    /** Read without touching the pipe; cipher text is decrypted with the first password that opens it. */
    private async readSource(pipe: IContentPipe, passwords: Array<string | undefined>): Promise<SourceText> {
        let bytes = await pipe.provider.readBinary();
        for (const stage of pipe.transformers) {
            if (stage.type !== "decrypt") bytes = await stage.read(bytes);
        }
        const decoded = decodeBuffer(bytes, this.sourceEncoding ?? pipe.encoding);
        const fileEncoding = decoded.encoding;
        const raw = decoded.content;
        if (shell.encryption.isEncrypted(raw)) {
            for (const password of new Set(passwords)) {
                if (!password) continue;
                try {
                    const content = await shell.encryption.decrypt(raw, password);
                    return { content, password, encoding: "utf-8", fileEncoding, raw };
                } catch {
                    // Not this password: the next one, else the text stays locked.
                }
            }
        }
        return { content: raw, password: undefined, encoding: fileEncoding, fileEncoding, raw };
    }
}
```

### 4. New `src/renderer/editors/content-host/save-questions.ts`

```ts
import { t } from "../../../shared/i18n/t";
import { EditorId } from "../../../shared/editor-ids";
import { shell } from "../../api/shell";
import { ui } from "../../api/ui";
import { DialogButton } from "../../api/dialogs/dialog-buttons";
import { pages } from "../../api/pages";
import { canGroupLocked } from "../../api/pages/page-tab-state";
import { pageSessionPrivacy } from "../../api/pages/page-session-privacy";
import type { PageModel } from "../../api/pages/PageModel";
import type { EditorView } from "../../../shared/types";
import type { TextFileModel } from "./TextFileModel";
import type { SaveProblem, SourceText } from "./SourceSync";

export type SaveChoice = "overwrite" | "reload" | "compare" | "utf8" | "cancel";

/** The page a disk version can be grouped with; none for bookmarks, sidebar hosts and the popover. */
function comparablePage(model: TextFileModel): PageModel | undefined {
    const page = model.page ? pages.query.findPage(model.page.id) : undefined;
    if (!page || pages.query.isRightPinned(page.id) || !canGroupLocked(page)) return undefined;
    return pages.query.getTextFileHost(page.id) === model ? page : undefined;
}

export async function askSaveProblem(model: TextFileModel, problem: SaveProblem): Promise<SaveChoice> {
    const { title } = model.state.get();
    if (model.page) pages.navigation.showPage(model.id);
    if (problem.kind === "encoding") {
        const answer = await ui.confirm(
            t("editors.encodingMessage", { title, encoding: problem.encoding }),
            {
                title: t("editors.encodingTitle"),
                buttons: [DialogButton.saveAsUtf8, DialogButton.cancel],
                defaultButton: DialogButton.cancel,
            },
        );
        return answer === DialogButton.saveAsUtf8 ? "utf8" : "cancel";
    }

    const lines: string[] = [];
    const buttons: string[] = [DialogButton.overwrite];
    if (problem.kind === "unreadable") {
        lines.push(t("editors.sourceUnreadableMessage", { title, reason: problem.reason }), "",
            t("editors.overwriteHint"));
    } else {
        lines.push(t(problem.kind === "changed" ? "editors.sourceChangedMessage" : "editors.sourceDiffersMessage",
            { title }), "", t("editors.overwriteHint"), t("editors.reloadHint"));
        buttons.push(DialogButton.reload);
        // A locked disk text cannot be compared with an unlocked document.
        const comparable = !(model.state.get().password && !problem.disk.password
            && shell.encryption.isEncrypted(problem.disk.content));
        if (comparable && comparablePage(model)) {
            lines.push(t("editors.compareHint"));
            buttons.push(DialogButton.compare);
        }
    }
    buttons.push(DialogButton.cancel);
    const answer = await ui.confirm(lines.join("\n"), {
        title: t("editors.sourceChangedTitle"), buttons, defaultButton: DialogButton.cancel,
    });
    if (answer === DialogButton.overwrite) return "overwrite";
    if (answer === DialogButton.reload) return "reload";
    if (answer === DialogButton.compare) return "compare";
    return "cancel";
}

/** The disk version on the left, the user's document on the right (the editable side of compare mode). */
export function openDiskCompare(model: TextFileModel, disk: SourceText): void {
    const page = comparablePage(model);
    if (!page) return;
    const { title, language } = model.state.get();
    pages.layout.ungroup(page.id);
    const diskPage = pages.lifecycle.addEditorPage(
        EditorId.monaco as EditorView, language ?? "plaintext", t("editors.onDiskTitle", { title }),
        disk.content, undefined,
        { sessionOnly: pageSessionPrivacy(page) ?? false, password: disk.password },
    );
    // A pinned document stays in the pinned strip and is then the left side.
    if (page.pinSide !== "left") {
        const all = pages.state.get().pages;
        pages.layout.moveTabByIndex(all.indexOf(diskPage), all.indexOf(page));
    }
    pages.layout.groupTabs(page.id, diskPage.id, false);
    pages.layout.enterCompareMode(page.id);
    pages.navigation.showPage(page.id);
}
```

An already grouped document is ungrouped first: its old partner stays open as an ordinary tab.

### 5. `src/renderer/api/pages/PagesLifecycleModel.ts` — `addEditorPage`

```ts
// before
        options?: PageSessionOptions,
// after
        /** `password`: the content is the plain text of an unlocked document; its draft is written encrypted. */
        options?: PageSessionOptions & { password?: string },
```

```ts
// before
        if (content) {
            editorModel.changeContent(content);
        }
// after
        // Before the content: the first draft must already be encrypted.
        if (options?.password) editorModel.encryption.applySource({ content: "", password: options.password, encoding: "utf-8" });
        if (content) {
            editorModel.changeContent(content);
        }
```

`PageCollectionWrapper.addEditorPage` passes four arguments and cannot set a password.

### 6. `src/renderer/editors/content-host/TextFileModel.ts`

- `readonly` field after the other submodels: `source = new SourceSync(this);`.
- `getDescriptor()`: `if (this.source.stamp) metadata.sourceStamp = this.source.stamp;` and
  `if (this.source.encoding) metadata.sourceEncoding = this.source.encoding;`
- `applyRestoreData(data)`: before `setPipe`, `const { sourceStamp, sourceEncoding } = data as { sourceStamp?:
  SourceStamp; sourceEncoding?: string }; this.source.restoreSource(sourceStamp, sourceEncoding);`
- `saveFile = (saveAs?: boolean, onProblem?: SaveProblemMode) => this.io.saveFile(saveAs, onProblem);`
- `dispose()`: `this.source.dispose();` first.

Old session files have no `sourceStamp`: an unmodified page takes a fresh one at load; a modified one compares at its
first save (`noteDraftRestored`). Move to another window and Duplicate use `getDescriptor`, so they carry it.

### 7. `src/renderer/editors/content-host/TextFileIOModel.ts`

- Delete `onFileChanged`, `lastProviderError`, `recordProviderError`, `clearProviderError`; the `providerError`
  getter returns `this.model.source.providerError`. SourceSync reports load errors itself.
- `setupWatch`: `onChanged: this.model.source.onSourceChanged`, `onRecovered: this.model.source.onSourceChanged`.
- Delete `readonly queue` (moved). `onFileChanged`/`reloadFromSource` go with the watcher code.
- `restore`, source branch: the body of US-2458's `readSource(pipe, filePath, options)` runs inside
  `this.model.source.load(pipe, ...)`:

```ts
try {
    await this.model.source.load(pipe, async () => {
        const fileContent = await pipe.readText(options);
        return options?.signal?.aborted ? undefined : fileContent || "";
    }, (text, keepContent) => {
        this.model.state.update((s) => {
            if (!keepContent) {
                s.content = text;
                s.encrypted = documentKind(text, s.password) === "locked";
                s.modified = false;
            }
            // encoding, title, language, deleted, temp: as today
        });
    });
} catch (error: unknown) { /* existing catch: abort, deleted */ }
```

- `restore`, draft branch: before its `return`, `this.model.source.noteDraftRestored();`.
- `saveFile`, after:

```ts
saveFile = async (saveAs?: boolean, onProblem: SaveProblemMode = "ask"): Promise<boolean> => {
    const { filePath, title, deleted } = this.model.state.get();
    const pipe = this.model.pipe;
    if (!saveAs && pipe?.writable && filePath && !deleted) {
        const saved = await this.model.source.save(onProblem);
        if (!saved) return false;
        // As today: a save names the tab after the file.
        this.model.state.update((s) => { s.title = fpBasename(s.filePath ?? filePath); });
        void this.model.detectGitRepo();
        return true;
    }
    // A background save never opens a native dialog.
    if (onProblem === "notify") {
        this.model.source.notifyNotSaved(t("editors.notSavedNeedsSaveAs", { title }));
        return false;
    }
    const savePath = await api.showSaveFileDialog({
        title: saveAs || !pipe?.writable || deleted ? "Save File As" : "Save File",
        defaultPath: filePath || title,
    });
    if (!savePath) return false;

    // The same path keeps the pipe (and its transformers); the native dialog confirmed the overwrite.
    const target = savePath === filePath && pipe?.writable ? pipe : this.createSaveAsPipe(savePath);
    const saved = await this.model.source.save(onProblem, target);
    if (!saved) {
        if (this.model.pipe !== target && target !== pipe) target.dispose();
        return false;
    }
    if (savePath !== filePath && !isSessionOnlyPage(this.model.page)) recent.add(savePath);
    this.model.state.update((s) => {
        s.filePath = savePath;
        s.title = fpBasename(savePath);
    });
    void this.model.detectGitRepo();
    return true;
};
```

`createSaveAsPipe(path)` is the existing `new ContentPipe(new FileProvider(path), [], this.model.pipe?.encoding)` with
US-2459's `decrypt` stage for an unlocked document.

- `applyRenamedPath`, `renameFile`, `onMoved`: unchanged. A rename keeps `mtime` and `size`, so stamp and baseline
  stay valid.
- A `deleted` tab keeps Save As. After restart it restores its draft and `deleted = true` as today; its persisted stamp
  makes a later recreated file compare.

### 8. `src/renderer/editors/content-host/TextFileEncryptionModel.ts`

- `change()`: `this.model.io.queue.run` → `this.model.source.queue.run`.
- `transition` (US-2459 marks both places): `const before = takeSnapshot(this.model.state.get());` first, and after the
  state update `this.model.source.rebase(before, { content, password }, edited);` for **every** change.
- Add the apply used by reload and by the compare page:

```ts
/** A text read from the source: the stage follows its password; `modified` is the caller's. Call in the queue. */
applySource(
    { content, password, encoding }: { content: string; password: string | undefined; encoding: string | undefined },
    also?: (state: TextFileEditorModelState) => void,
): void {
    const pipe = this.model.pipe;
    const stored = password === undefined ? encoding : "utf-8";
    if (pipe && (password !== this.model.state.get().password || pipe.encoding !== stored)) {
        let next: IContentPipe;
        if (password === undefined) {
            next = pipe.clone({ encoding: stored });
            next.removeTransformer("decrypt");
        } else {
            next = pipeForDocument(pipe, password);
        }
        this.model.io.setPrimary(next);
    }
    this.model.state.update((s) => {
        s.content = content;
        s.password = password;
        s.encrypted = documentKind(content, password) === "locked";
        s.encoding = stored;
        also?.(s);
    });
}
```

### 9. `src/renderer/editors/content-host/TextFileActionsModel.ts`

```ts
confirmRelease = async (): Promise<boolean> => {
    // Asks again while text that arrived during a save is still unsaved.
    for (;;) {
        if (this.model.skipSave) return true;
        const { modified, title, temp } = this.model.state.get();
        if (!modified || temp) return true;
        pages.navigation.showPage(this.model.state.get().id);
        const answer = await ui.confirm(/* unchanged */);
        if (answer === DialogButton.dontSave) return true;
        if (answer !== DialogButton.save) return false;
        if (!(await this.model.io.saveFile())) return false;
    }
};
```

Overwrite closes the tab; Reload, Compare and Cancel keep it.

### 10. Scripts

`PageWrapper.save` → `return contentHost.saveFile(false, "throw");` and
`TextEditorFacade.saveFile` → `return this.requireTextHost().saveFile(saveAs, "throw");`.
Untitled and deleted pages still open Save As (documented behavior). Member help of `PageWrapper.save`: add
`Throws without writing when the file changed on disk or its encoding cannot hold the text; the error says what to do.`

### 11. `src/renderer/editors/board/BoardContentEditorModel.ts`

```ts
// before
override saveBoardContent(): void {
    void this.contentHostSlot.host?.saveFile();
}
// after
override saveBoardContent(): void {
    const visible = !!this.page && pages.query.isPageVisible(this.page.id);
    void this.contentHostSlot.host?.saveFile(false, visible ? "ask" : "notify");
}
```

`pages` is imported the way `BoardEditorModel.ts` imports it. No bridge API changes, so `BOARD_BRIDGE_VERSION` stays.

### 12. `src/renderer/editors/browser/BrowserBookmarks.ts`

```ts
// before
private saveDebounced = debounce(() => this.textFileHost.saveFile(), 300);
// after
private saveDebounced = debounce(() => {
    // A reload may have arrived during the delay.
    if (this.textFileHost.state.get().modified) void this.textFileHost.saveFile(false, "notify");
}, 300);
```

```ts
// before
this.subscriptions.add(this.textFileHost.state.subscribe(
    (modified) => { if (modified) this.saveDebounced(); },
    (state) => state.modified,
));
// after — by content, so an edit made during a write, or after a refused save, is saved too
this.subscriptions.add(this.textFileHost.state.subscribe(
    (content) => { if (content !== undefined) this.saveDebounced(); },
    (state) => state.modified ? state.content : undefined,
));
```

### 13. `src/renderer/api/board-vars/BoardEnvStore.ts`

- `private readonly writes = new SerialQueue();`
- `set` and `delete` run in `this.writes` and share one helper:

```ts
/** Reload the file, apply one change, save. A refused or failed save rejects and leaves the file text. */
private async change(apply: (next: BoardVarsFile) => boolean): Promise<void> {
    const model = this.model;
    if (!model) throw new Error("Board vars store is not loaded");
    await model.source.reload();
    const text = model.state.get().content || "";
    if (shell.encryption.isEncrypted(text)) throw new Error("Board environment variables file is locked.");
    const parsed = parseBoardVarsText(text);
    const next = (parsed && typeof parsed === "object" ? parsed : {}) as BoardVarsFile;
    if (!apply(next)) return;
    model.changeContent(JSON.stringify(next, null, 4));
    try {
        if (!(await model.saveFile(false, "throw"))) throw new Error("Failed to save the board environment variables.");
    } catch (error) {
        await model.source.reload().catch((): void => undefined);
        throw error;
    }
    this.parsed = next;
}
```

What a rejection reaches (no caller changes):

| Caller | Result |
|---|---|
| `board-vars-bridge.ts` (`set`, `delete`, from `persephone.var.*`) | both awaits are inside its `try`; it returns `codedFailure(error, "board-vars-unavailable")`, so the board's promise rejects with the message. |
| `admin-api.ts` `set` (`app.boardVars.set`, scripts and agents) | awaits without a `catch`: the caller's promise rejects. The admin API has no `delete`. |

`set` creates the namespace and profile and returns `true`; `delete` returns `false` when the key is absent. The early
`this.parsed` check in `delete` goes.

### 14. Dialog buttons and messages

`api/dialogs/dialog-buttons.ts`: add `reload: "Reload"`, `compare: "Compare"`, `saveAsUtf8: "Save as UTF-8"` and the
label keys `dialogs.buttonReload`, `dialogs.buttonCompare`, `dialogs.buttonSaveAsUtf8`.

`src/shared/i18n/en/dialogs.ts`: `buttonReload` "Reload", `buttonCompare` "Compare", `buttonSaveAsUtf8`
"Save as UTF-8".

`src/shared/i18n/en/editors.ts`:

| Key | Message |
|---|---|
| `sourceChangedTitle` | `File Changed on Disk` |
| `sourceChangedMessage` | `"{title}" changed on disk after you opened or last saved it.` |
| `sourceDiffersMessage` | `The file of "{title}" differs from your text. It may have changed on disk.` |
| `sourceUnreadableMessage` | `"{title}" could not be read, so the file may differ from your text: {reason}` |
| `overwriteHint` | `Overwrite: replace the file with your text.` |
| `reloadHint` | `Reload: replace your text with the file. In the Text Editor, Ctrl+Z brings your text back.` |
| `compareHint` | `Compare: see both side by side.` |
| `encodingTitle` | `Characters Cannot Be Saved` |
| `encodingMessage` | `"{title}" is saved as {encoding}, which cannot hold some characters of your text. Save it as UTF-8?` |
| `notSavedChanged` | `"{title}" was not saved: the file changed on disk. Click to choose what to keep.` |
| `notSavedEncoding` | `"{title}" was not saved: its encoding cannot hold some characters. Click to save.` |
| `notSavedNeedsSaveAs` | `"{title}" was not saved: it needs Save As. Click to save.` |
| `onDiskTitle` | `{title} (on disk)` |

Translations come at epic completion.

### 15. Documentation

- `assets/guides/getting-started.md` (saving), `shortcuts.md` needs no change.
- Agent-facing paragraph for `agents/pages.md` and `scripting/api/page.md`:

  > `save()` writes nothing and throws when the file changed on disk after the page loaded or last saved it and holds
  > other text than the page. For a plain file there are two ways out, then call `save()` again: keep the page's text
  > with `await app.fs.write(path, page.content)` (pass the file's encoding when it is not UTF-8), or take the file's
  > text with `page.content = await app.fs.read(path)`. For an encrypted or non-file document, ask the user to press
  > Ctrl+S in Persephone and choose.
- `assets/guides/scripting/api/page.md` (`page.save()` throws), `assets/guides/agents/pages.md` (`save()` row),
  `assets/guides/scripting/api/page-editor-facades.md` (`saveFile`), `assets/guides/encryption.md` (conflict on an
  unlocked file), `assets/guides/boards/custom-editors-advanced.md` (Saving: the question).
- Type definitions: comments on `save()` in `src/renderer/api/types/page.d.ts` and `saveFile` in
  `text-editor.d.ts` (the editor-types copy is generated from these).
- `assets/guides/whats-new.md`, 5.0.26 bug fixes.
- `doc/architecture/content-pipeline.md`: a SourceSync paragraph; `doc/architecture/key-files.md`: its row.

## Concerns (resolved)

1. **Second Ctrl+S.** It joins an open question only. A save while a write runs queues and writes the newer text.
2. **Queue and dialogs.** `attempt`, `load`, `reload` and the watcher run in `SourceSync.queue`; `askSaveProblem` never does.
3. **Restart without a stamp (old session, Mneme).** The epic says "no stamp and a change event was seen → read".
   After a restart there is no event and no baseline, so that rule would overwrite a change made while the app was
   closed. `noteDraftRestored` compares once. Cost: one question for such a page even when the file did not change.
4. **Restart with a stamp** after the file was only touched: compare finds other text than the draft and there is no
   baseline, so it asks, with "differs" wording.
5. **Stale stamp after a crash.** The stamp is saved with the window state; after a crash it can be older than the last
   save. The result is a question, not an overwrite.
6. **Deleted and recreated, stale `deleted`.** A save before the watcher batch still opens Save As (as today).
7. **Compare of an already grouped document** regroups it; the old partner stays as a tab.
8. **`confirmRelease` returning false after Reload:** the tab stays open with the disk text. Intended.
9. **Board variables `get`/`list`** still read the last parse; only writes reload first.

### Text that editors can still lose on reload (roadmap 1.3)

Links, Env Vars, Grid and LogView are covered by `flushPendingEdits()`. What stays: a board that debounces
`host.setContent` (Todo, notebooks, REST Client). A reload of a tab the host considers unedited can be followed by the
board's pending, older write; the baseline and stamp are then the reloaded file, so the next save overwrites the
external change without a question.

### Other known limits

- Two entries of one ZIP saved at the same moment are two queues; one write can drop the other (not new).
- Bookmarks and board variables have no tab: closing the browser tab with a refused bookmark save drops that edit.
- Reload of an unlocked document whose file now has another password shows it locked; Undo does not bring the edits
  back.
- A source with a stamp without `mtime` is re-read at every change event, also after our own save.
- A locked document holds no password: after Lock of an edited document the baseline is dropped, so a changed file asks
  with the "differs" wording.
- `FileProvider.stat` reports `exists: false` for any stat error, so such a file is saved without a compare (the write
  then usually fails too).

## Tests

`integration-test/tests/core/documents/save-reload.test.mjs`. Run:
`npm run test:ui -- --area core/documents` (all three files of the epic; add `--test save-reload:` for this one only). Slow reads and writes are gated on the renderer's
`fs.promises.readFile/writeFile`; a second watched file (`watcherSettled`) tells that the watcher batches were handled.

Results on the unfixed code (commit `7a4eb3d2`):

Test names start with `save-reload: ` (`--test save-reload:`). 27 tests: 24 fail for the stated reason, 3 pass and
guard behavior that must stay.

| Test | Unfixed code | Why |
|---|---|---|
| slow save keeps newer text, stays modified, close asks | fails: content `one saved` | save clears `modified`; the watcher reloads over the newer text |
| slow reload keeps typed text | fails: content is the disk text | `modified` is read before the await |
| unmodified tab reloads | passes | guard |
| own save is not reported | fails: one read after the save | the watcher reloads our own write |
| asks, focus on Cancel, quick Enter | fails: no dialog | no check |
| Overwrite | fails: no dialog | no check |
| Reload and Undo | fails: no dialog | no check |
| Compare, then asks again | fails: no dialog | no check |
| restart with draft, change after restart | fails: no dialog | no stamp |
| change just before restart | fails: no dialog | no stamp |
| unlocked encrypted: asks, Compare, no marker on disk | fails: no dialog | no check |
| Save in close question, then Cancel | fails: no dialog | no check |
| delete + recreate, unedited tab reloads | fails: content stays `original` | the deletion marks the tab modified, so it never reloads |
| delete + recreate, edited tab asks | fails: no dialog | no check |
| touched file does not ask | passes | guard |
| two ZIP entries | passes | guard |
| script and `call` save reject | fails: result `saved` | no check |
| the two offered ways work | fails at the first rejection: `saved` | no check |
| characters outside the encoding | fails: script result `saved` | `?` written silently |
| unreadable source not overwritten | fails: file is empty | the empty document is written |
| bookmarks conflict: toast, later saves | fails: no toast, the new bookmark is gone | the late reload replaces the edit |
| bookmarks: edit during a slow save | fails: one link in the file | `modified` does not flip again |
| board variables keep an outside key | fails: `OUTSIDE` missing | `set` writes the stale parse |
| board `host.save()` asks | fails: file overwritten | no check |
| after Encrypt, a changed windows-1251 file reloads | fails: no dialog | no check |
| a link added in the Link editor, saved at once | fails: the saved file has no link | the editor writes to the host 300 ms late |

The parts of a test after its first failing assertion (dialog buttons, the toast click, the Compare page, the marker
scan, the `call` rejection) have not run yet. The marker scan also covers anything the app logs in its profile; if it
reports a non-draft file, check which writer it is before changing the test.

Not covered by a test: the toast of a board `host.save()` from a page that is not visible, and a provider without
`stat`.

## Acceptance criteria

1. All tests above pass, together with `core/files` and the rest of `core/documents`.
2. `saveFile` never clears `modified` or a draft when the content or password changed during the write.
3. A watcher event with the known stamp reads nothing; a reload is dropped when the document changed during the read.
4. A save over other disk text writes nothing until the user chose; scripts and agents get the error text.
5. A source that was never read is not written without a question.
6. `npm run lint`, `npm run typecheck` and the i18n check of English keys pass.

## Implementation notes

All steps 1-15 are done, except `doc/architecture` (epic completion) and the translations in `assets/languages`.

Deviations from the plan:

- `SourceSync.save` takes a Save As **factory** (`SaveTarget`), called inside the queued attempt, instead of a built
  pipe. A pipe built after the dialog could carry the cipher stage of an earlier password, or none, when a queued
  Unlock or Change Password ran first: plain text of an encrypted document on disk. `SourceSync` disposes a new pipe
  that was not installed.
- `noteDraftRestored` only sets `changeSeen`, never clears it: a change event can arrive while the draft is read.
- `saveFile` returns `false` at once for a disposed document, so a late bookmark autosave shows no "needs Save As"
  toast.
- A page made by `addEditorPage` / `openLinks` is restored before its first draft write; `restore` took that for a
  missing draft (from US-2458), cleared `modified` and dropped the draft, which would lose the Compare page's text at a
  restart. `restore` now returns early when the page has no pipe and `EditorDraftStore.pending` is true (new getter).
- `Attempt` is discriminated with `"saved" in`, because this folder is not checked with `strictNullChecks`.

Test corrections (no assertion changed):

- `save-reload.test.mjs`, Compare: the two pages stay grouped after `compare.exit`, so the disk page is closed before
  the second Ctrl+S.
- `drafts.test.mjs`, move to another window (cleanup only): it saved text with `é` to a windows-1251 file, which was
  written as `?` before and is now refused; the window stayed open and broke the next restart test. The cleanup sets
  ASCII text before saving.

Results: `typecheck`, `lint`, `guides:check` (145 pages) pass. `core/documents`: 58 passed, 0 failed. `core/files`,
`core/session`, `core/mcp`, `editors/{env-vars,links,text,compare,grid,folder,markdown,switching}`,
`boards/{bridge,lifecycle,extensions,trees,excalidraw,rest-client}`, `browser/{navigation,profiles}`,
`shell/{dialogs,menu-bar}`, `published-boards/{claude-agent,speech-to-text,text-to-speech}`: 257 passed, 0 failed,
1 skipped.

Not covered by a test: the toast of a board `host.save()` from a page that is not visible, a provider without `stat`,
Save As (native dialog), and the `addEditorPage` restore fix on a plain page.

Review changes and their tests (added after the first implementation):

- `load` takes its "before" snapshot when it is called, not after the stat.
- A page closed during a write gets no pipe installed. A failed write that touched the file marks the document edited
  (`noteFailedWrite`), so the watcher cannot load a cut-off file over the text.
- `BrowserBookmarks.dispose` saves an edit still waiting for the debounced save.
- New tests in `save-reload.test.mjs`: half-failing write, bookmark then immediate tab close, `addEditorPage` over a
  restart, hidden board `host.save()` toast, board write into a locked document, provider without `stat`. The first
  three fail with their fix removed (checked). The two review changes on the load snapshot and on a close during a
  write have no test.
- Test support: the fixture board `extensions/ext-board` saves when its content becomes `save-now`; the board tests
  untrust before trusting, because the earlier board test can leave the board trusted.

This supersedes the "not covered" entries above for the hidden-board toast, a provider without `stat` and the
`addEditorPage` fix.

## Files changed

| File | Change |
|---|---|
| `editors/content-host/SourceSync.ts` | new |
| `editors/content-host/save-questions.ts` | new |
| `editors/content-host/save-errors.ts` | new |
| `editors/content-host/TextFileIOModel.ts` | save/restore use SourceSync; watcher code removed |
| `editors/content-host/TextFileModel.ts` | `source`, stamp in descriptor, `saveFile` signature |
| `editors/content-host/TextFileActionsModel.ts` | ask again while modified |
| `editors/content-host/TextFileEncryptionModel.ts` | queue owner, `applySource`, `rebase` call |
| `core/utils/text-encoding.ts` | `canEncode` |
| `api/pages/PagesLifecycleModel.ts` | `addEditorPage` password option |
| `api/editor-draft-store.ts` | `pending` getter |
| `api/dialogs/dialog-buttons.ts` | three buttons |
| `api/board-vars/BoardEnvStore.ts` | reload, apply, save with `throw` |
| `editors/board/BoardContentEditorModel.ts` | `ask` / `notify` |
| `editors/browser/BrowserBookmarks.ts` | `notify`, watch content |
| `scripting/api-wrapper/PageWrapper.ts`, `TextEditorFacade.ts` | `throw`, help text |
| `shared/i18n/en/editors.ts`, `dialogs.ts` | messages |
| docs and type comments (step 15) | |

(Paths are under `src/renderer/` except `shared/`, which is `src/shared/`.)

## No change needed

`TextPageKeymap.ts`, `editor-menu-items.ts`, `LinkCategorySecondaryView.ts`, `PageModel.ts`, `PageNavigator.ts`,
`editor-switch-strategies.ts`, `content-host-slot.ts`, `RendererEventsService.ts`, `ConfirmationDialog.ts` and its
view, `content/providers/*`, `ContentPipe.ts` (beyond US-2459), `source-watch.ts`, `editors/compare/*`,
`editors/env-vars/*`, `editors/link-editor/LinkEditor.ts`, `api/board-vars/board-vars-bridge.ts`, `admin-api.ts`, the
main process.
