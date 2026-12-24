import { t } from "../../../shared/i18n/t";
import { SerialQueue } from "../../../shared/serial-queue";
import { errMessage } from "../../../shared/utils";
import { shell } from "../../api/shell";
import { ui } from "../../api/ui";
import type { IContentPipe } from "../../api/types/io.pipe";
import { reportProviderError } from "../../content/source-recovery";
import { fileIdentity } from "../../core/utils/file-path";
import { canEncode, decodeBuffer, type DecodedText } from "../../core/utils/text-encoding";
import type { TextFileModel } from "./TextFileModel";
import { documentKind, isCurrent, takeSnapshot, type DocumentSnapshot } from "./document-state";
import { saveRefused } from "./save-errors";
import { askSaveProblem } from "./save-questions";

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
    /** False when some bytes of the file were not text in `fileEncoding`. */
    readonly exact: boolean;
}

export type SaveProblem =
    | { kind: "changed" | "unverified"; disk: SourceText }
    | { kind: "unreadable"; reason: string }
    | { kind: "encoding"; encoding: string }
    | { kind: "inexact"; encoding: string };

/** What the user already agreed to for the save in progress. */
interface SaveConsent {
    /** The file text the user chose to overwrite (`null`: it could not be read). A newer change asks again. */
    overwrite?: { raw: string | null };
    utf8?: boolean;
    inexact?: boolean;
}

type Attempt = { problem: SaveProblem } | { saved: boolean };

interface Probe {
    exists: boolean;
    stamp?: SourceStamp;
}

/** Builds the Save As target. Called in the queue, so its cipher stage follows the document being written. */
export type SaveTarget = () => IContentPipe;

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
    /** The source holds bytes the document shows as U+FFFD: a save over it asks. */
    private sourceInexact = false;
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
    get inexact(): boolean { return this.sourceInexact; }
    get providerError(): string | undefined { return this.lastProviderError; }
    /** The source was never read successfully: the document's text is unknown, not empty. */
    get unread(): boolean { return this.readFailed; }

    /** From the persisted host descriptor. */
    restoreSource(stamp: SourceStamp | undefined, encoding: string | undefined, inexact = false): void {
        this.sourceStamp = stamp;
        this.sourceEncoding = encoding;
        this.sourceInexact = inexact;
    }

    /** The document came from a draft: without a trusted stamp the first save compares with the file. */
    noteDraftRestored(): void {
        // Never cleared here: a change event can arrive while the draft is read.
        if (this.sourceStamp?.mtime === undefined) this.changeSeen = true;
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
        read: () => Promise<Pick<DecodedText, "content" | "exact"> | undefined>,
        apply: (text: string, keepContent: boolean) => void,
    ): Promise<void> {
        const before = this.snapshot();
        return this.queue.run(async () => {
            const source = await this.probe(pipe);
            let text: Pick<DecodedText, "content" | "exact"> | undefined;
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
            apply(text.content, keepContent);
            if (keepContent) {
                this.changeSeen = true;
                this.readFailed = false;
                this.sourceEncoding = pipe.encoding;
                this.sourceInexact = !text.exact;
                return;
            }
            this.accept(this.snapshot(), source.stamp, pipe.encoding, text.exact);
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
        const pull = this.model.remoteEdits.pull();
        if (pull) await pull;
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
        // Another program is between truncating and writing: an unlocked document must not become plain.
        if (before.password !== undefined && !read.raw) {
            this.changeSeen = true;
            return;
        }
        const late = this.model.remoteEdits.pull();
        if (late) {
            await late;
            if (this.disposed) return;
        }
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
     * Write the document. Without `target`, to its own source after checking it. With `target`, to the path the
     * user chose in Save As (no source check); a new pipe becomes the document's pipe when the write succeeds,
     * and is disposed when it does not.
     */
    async save(onProblem: SaveProblemMode, target?: SaveTarget): Promise<boolean> {
        if (!target && onProblem === "ask" && this.question) return this.question;
        const first = await this.attempt({}, target);
        if ("saved" in first) return first.saved;
        if (onProblem === "throw") throw saveRefused(this.model, first.problem);
        if (onProblem === "notify") {
            const { title } = this.model.state.get();
            const { kind } = first.problem;
            this.notifyNotSaved(kind === "encoding"
                ? t("editors.notSavedEncoding", { title })
                : kind === "inexact"
                    ? t("editors.notSavedInexact", { title })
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

    private async askUntilSettled(first: SaveProblem, target?: SaveTarget): Promise<boolean> {
        const consent: SaveConsent = {};
        let problem = first;
        for (;;) {
            const choice = await askSaveProblem(this.model, problem);
            if (this.disposed) return false;
            if (choice === "overwrite" && problem.kind === "inexact") {
                consent.inexact = true;
            } else if (choice === "overwrite" && problem.kind !== "encoding" && problem.kind !== "inexact") {
                consent.overwrite = { raw: problem.kind === "unreadable" ? null : problem.disk.raw };
            } else if (choice === "utf8") {
                consent.utf8 = true;
            } else if (choice === "reload") {
                await this.reloadOnRequest();
                return false;
            } else if (choice === "compare" && (problem.kind === "changed" || problem.kind === "unverified")) {
                this.model.page?.documentPages?.openDiskCompare(this.model, problem.disk);
                return false;
            } else {
                return false;
            }
            const next = await this.attempt(consent, target);
            if ("saved" in next) return next.saved;
            problem = next.problem;
        }
    }

    private attempt(consent: SaveConsent, target?: SaveTarget): Promise<Attempt> {
        return this.queue.run(async (): Promise<Attempt> => {
            if (this.disposed) return { saved: false };
            if (!target) {
                await this.secureDraft();
                if (this.disposed) return { saved: false };
            }
            const pipe = target ? target() : this.model.pipe;
            if (!pipe) return { saved: false };
            /** A new Save As pipe: ours until it is installed. */
            const fresh = pipe !== this.model.pipe;
            try {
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
                // The identity test also covers a Save As that names the source file in another spelling.
                const current = this.model.pipe;
                const replacesSource = !!current
                    && fileIdentity(pipe.logicalPath) === fileIdentity(current.logicalPath);
                if (this.sourceInexact && replacesSource && !consent.inexact) {
                    const source = this.sourceEncoding ?? pipe.encoding ?? "utf-8";
                    return { problem: { kind: "inexact", encoding: source } };
                }
                const encoding = document.password ? undefined : pipe.encoding;
                const lossy = !canEncode(document.content, encoding);
                if (lossy && !consent.utf8) {
                    return { problem: { kind: "encoding", encoding: encoding ?? "utf-8" } };
                }
                return { saved: await this.write(pipe, document, lossy, fresh) };
            } finally {
                if (fresh && this.model.pipe !== pipe) pipe.dispose();
            }
        });
    }

    /**
     * The document is about to be overwritten: its text and the "modified" session must be on disk first. Done
     * before the pipe and the snapshot are taken, so a rename or typing during the writes is seen.
     */
    private async secureDraft(): Promise<void> {
        this.model.flushPendingEdits();
        if (!this.model.drafts.pending) return;
        // Taken before the wait: the session is written also when the page lets the document go meanwhile.
        const documentPages = this.model.page?.documentPages;
        await this.model.drafts.flushOnce().catch((): void => undefined); // the store reports its failure
        await documentPages?.writeSession().catch((): void => undefined);
    }

    private covers(consent: SaveConsent, conflict: SaveProblem): boolean {
        if (!consent.overwrite || conflict.kind === "encoding" || conflict.kind === "inexact") return false;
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
            this.sourceInexact = !disk.exact;
            this.changeSeen = false;
            this.readFailed = false;
            return undefined;
        }
        return { kind: this.baseline ? "changed" : "unverified", disk };
    }

    private async write(
        pipe: IContentPipe, document: DocumentSnapshot, asUtf8: boolean, fresh: boolean,
    ): Promise<boolean> {
        const target = asUtf8 ? pipe.clone({ encoding: "utf-8" }) : pipe;
        try {
            await target.writeText(document.content);
        } catch (error: unknown) {
            if (target !== pipe) target.dispose();
            ui.notify(errMessage(error, "Failed to save file."), "warning");
            if (!fresh) await this.noteFailedWrite(pipe);
            return false;
        }
        // The page was closed during the write: there is no document left to install a pipe in.
        if (this.disposed) {
            if (target !== pipe) target.dispose();
            return true;
        }
        // A rename replaced the pipe during a normal write: accept nothing and keep the new pipe.
        if (!fresh && this.model.pipe !== pipe) {
            if (target !== pipe) target.dispose();
            this.changeSeen = true;
            return false;
        }
        // Only Save As and "Save as UTF-8" install a pipe, and only after the write succeeded.
        if ((fresh || asUtf8) && target !== this.model.pipe) this.model.io.setSource({ pipe: target });
        const source = await this.probe(target);
        // The file now holds what was written.
        this.accept(document, source.stamp, target.encoding, true);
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

    /**
     * A failed write can leave a cut-off file. The document is then the only good copy: it counts as edited, so
     * the watcher does not load the damaged text over it.
     */
    private async noteFailedWrite(pipe: IContentPipe): Promise<void> {
        const source = await this.probe(pipe);
        if (this.disposed || provesSame(this.sourceStamp, source.stamp)) return;
        this.baseline = undefined;
        this.changeSeen = true;
        this.model.state.update((s) => { s.modified = true; });
        this.model.drafts.schedule();
    }

    private async reloadOnRequest(): Promise<void> {
        try {
            await this.queue.run(async () => {
                const pull = this.model.remoteEdits.pull();
                if (pull) await pull;
                const pipe = this.model.pipe;
                if (this.disposed || !pipe) return;
                this.model.flushPendingEdits();
                const before = this.snapshot();
                const source = await this.probe(pipe);
                const read = await this.readSource(pipe, this.passwords());
                const late = this.model.remoteEdits.pull();
                if (late) {
                    await late;
                    if (this.disposed) return;
                }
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

    private accept(
        document: DocumentSnapshot, stamp: SourceStamp | undefined, encoding: string | undefined, exact: boolean,
    ): void {
        this.baseline = document;
        this.sourceStamp = stamp;
        this.sourceEncoding = encoding;
        this.sourceInexact = !exact;
        this.changeSeen = false;
        this.readFailed = false;
    }

    private apply(read: SourceText, stamp: SourceStamp | undefined): void {
        // One state update: a subscriber must never see the new text still marked modified.
        this.model.encryption.applySource(read, (s) => { s.modified = false; s.deleted = false; });
        this.accept(this.snapshot(), stamp, read.fileEncoding, read.exact);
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
        const { encoding: fileEncoding, content: raw, exact } = decoded;
        if (shell.encryption.isEncrypted(raw)) {
            for (const password of new Set(passwords)) {
                if (!password) continue;
                try {
                    const content = await shell.encryption.decrypt(raw, password);
                    return { content, password, encoding: "utf-8", fileEncoding, raw, exact };
                } catch {
                    // Not this password: the next one, else the text stays locked.
                }
            }
        }
        return { content: raw, password: undefined, encoding: fileEncoding, fileEncoding, raw, exact };
    }
}
