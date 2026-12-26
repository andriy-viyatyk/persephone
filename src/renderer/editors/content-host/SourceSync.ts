import { t } from "../../../shared/i18n/t";
import { SerialQueue } from "../../../shared/serial-queue";
import { errMessage } from "../../../shared/utils";
import { shell } from "../../api/shell";
import { ui } from "../../api/ui";
import type { IContentPipe } from "../../api/types/io.pipe";
import { reportProviderError } from "../../content/source-recovery";
import { SourceUnavailableError, toLoadError, type LoadError } from "../../content/source-errors";
import { TOneState } from "../../core/state/state";
import { fileIdentity } from "../../core/utils/file-path";
import { canEncode, decodeBuffer, rememberedEncoding, type DecodedText } from "../../core/utils/text-encoding";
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
    /** `stat` threw: the source cannot be judged, so it counts as existing. */
    unknown?: boolean;
    error?: unknown;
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
    /** Set by `compare`: the file of a legacy document now holds UTF-8, so a save must write UTF-8. */
    private convertedToUtf8 = false;
    /**
     * Set while the source exists (or cannot be judged) and was never read: the document's text is unknown,
     * not empty. Nothing shows, saves or drafts it. A missing file is not a load error.
     */
    readonly loadError = new TOneState<LoadError | undefined>(undefined);
    private question: Promise<boolean> | undefined;
    private toastOpen = false;
    private lastProviderError: string | undefined;
    private disposed = false;

    constructor(private readonly model: TextFileModel) {}

    get stamp(): SourceStamp | undefined { return this.sourceStamp; }
    get encoding(): string | undefined { return this.sourceEncoding; }
    get inexact(): boolean { return this.sourceInexact; }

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
        this.loadError.set(undefined);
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
                // No toast: the page shows the reason.
                if (!this.disposed) {
                    this.changeSeen = true;
                    if (!source.exists) {
                        this.model.state.update((s) => { s.deleted = true; });
                        this.loadError.set(undefined);
                    } else {
                        // A script wrote during the read: the page has text of its own.
                        this.loadError.set(this.isCurrent(before)
                            // The read of a file on a missing drive says only "not found".
                            ? toLoadError(source.error instanceof SourceUnavailableError ? source.error : error)
                            : undefined);
                    }
                }
                throw error;
            }
            if (text === undefined) return;
            this.lastProviderError = undefined;
            const keepContent = !this.isCurrent(before);
            apply(text.content, keepContent);
            if (keepContent) {
                this.changeSeen = true;
                this.sourceEncoding = pipe.encoding;
                this.sourceInexact = !text.exact;
                this.loadError.set(undefined);
                return;
            }
            this.accept(this.snapshot(), source, pipe.encoding, text.exact);
        });
    }

    onSourceChanged = (): void => {
        // The read is queued first, so a change made during it is still seen by the event below.
        if (this.loadError.get()) void this.model.io.retryLoad();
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
            this.apply(await this.readSource(pipe, this.passwords()), source);
        });
    }

    private async handleSourceChanged(): Promise<void> {
        if (this.loadError.get()) return;
        const pull = this.model.remoteEdits.pull();
        if (pull) await pull;
        const pipe = this.model.pipe;
        if (this.disposed || !pipe) return;
        this.model.flushPendingEdits();
        const source = await this.probe(pipe);
        if (this.disposed) return;
        // A drive that goes away never marks a document deleted or modified.
        if (source.unknown) {
            this.changeSeen = true;
            return;
        }
        const wasDeleted = this.model.state.get().deleted;
        if (!source.exists) {
            if (wasDeleted) return;
            this.model.state.update((s) => { s.deleted = true; s.modified = true; });
            this.model.drafts.schedule();
            return;
        }
        if (wasDeleted) this.model.state.update((s) => { s.deleted = false; });
        // Our own save and a repeated event: the stamp is the one already known.
        if (!wasDeleted && !this.changeSeen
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
        this.apply(read, source);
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
        void ui.notify(message, "warning", { persistent: true }, this.model.page).then((result) => {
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
            let pipe = target ? target() : this.model.pipe;
            if (!pipe) return { saved: false };
            /** A new Save As pipe: ours until it is installed. */
            const fresh = pipe !== this.model.pipe;
            try {
                this.model.flushPendingEdits();
                const document = this.snapshot();
                if (!target) {
                    const source = await this.probe(pipe);
                    this.convertedToUtf8 = false;
                    const conflict = source.exists ? await this.compare(pipe, source, document) : undefined;
                    // Renamed or moved while comparing: writing the old pipe would recreate the old file.
                    if (this.model.pipe !== pipe) {
                        this.changeSeen = true;
                        return { saved: false };
                    }
                    // Before the question, so that "Overwrite" writes UTF-8 too.
                    if (this.convertedToUtf8) pipe = this.followConversion(pipe);
                    if (conflict && !this.covers(consent, conflict)) return { problem: conflict };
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

    /** Another program rewrote a legacy file as UTF-8: the document keeps it UTF-8. */
    private followConversion(pipe: IContentPipe): IContentPipe {
        const next = pipe.clone({ encoding: "utf-8" }); // keeps decrypt and the other stages
        this.model.io.setSource({ pipe: next });
        this.model.state.update((s) => { s.encoding = "utf-8"; });
        return next;
    }

    private covers(consent: SaveConsent, conflict: SaveProblem): boolean {
        if (!consent.overwrite || conflict.kind === "encoding" || conflict.kind === "inexact") return false;
        return consent.overwrite.raw === (conflict.kind === "unreadable" ? null : conflict.disk.raw);
    }

    /** A conflict when the source holds text that is neither the baseline nor the document. */
    private async compare(
        pipe: IContentPipe, source: Probe, document: DocumentSnapshot,
    ): Promise<SaveProblem | undefined> {
        const suspect = this.changeSeen || stampSuspect(this.sourceStamp, source.stamp);
        if (!suspect) return undefined;
        let disk: SourceText;
        try {
            disk = await this.readSource(pipe, this.passwords());
        } catch (error: unknown) {
            return { kind: "unreadable", reason: errMessage(error) };
        }
        // Cipher text is ASCII, so "UTF-8" says nothing about a conversion.
        this.convertedToUtf8 = disk.fileEncoding === "utf-8" && !/^utf/i.test(pipe.encoding ?? "utf-8")
            && !shell.encryption.isEncrypted(disk.raw);
        const same = (text: string | undefined) => text !== undefined && (disk.content === text || disk.raw === text);
        if (same(document.content) || same(this.baseline?.content)) {
            this.sourceStamp = source.stamp;
            this.sourceEncoding = disk.fileEncoding;
            this.sourceInexact = !disk.exact;
            this.changeSeen = false;
            return undefined;
        }
        return { kind: this.baseline ? "changed" : "unverified", disk };
    }

    private async write(
        pipe: IContentPipe, document: DocumentSnapshot, asUtf8: boolean, fresh: boolean,
    ): Promise<boolean> {
        const target = asUtf8 ? pipe.clone({ encoding: "utf-8" }) : pipe;
        const raiser = this.model.page;
        try {
            await target.writeText(document.content);
        } catch (error: unknown) {
            if (target !== pipe) target.dispose();
            ui.notify(errMessage(error, "Failed to save file."), "warning", undefined, raiser);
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
        this.accept(document, source, target.encoding, true);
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
        const raiser = this.model.page;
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
                if (this.isCurrent(before)) this.apply(read, source);
            });
        } catch (error: unknown) {
            ui.notify(errMessage(error, "Failed to reload file."), "warning", undefined, raiser);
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
        document: DocumentSnapshot, source: Probe, encoding: string | undefined, exact: boolean,
    ): void {
        this.baseline = document;
        this.sourceStamp = source.stamp;
        this.sourceEncoding = encoding;
        this.sourceInexact = !exact;
        // Without a stamp to go by, the next save reads the file and compares.
        this.changeSeen = source.unknown === true;
        this.loadError.set(undefined);
    }

    private apply(read: SourceText, source: Probe): void {
        // One state update: a subscriber must never see the new text still marked modified.
        this.model.encryption.applySource(read, (s) => { s.modified = false; s.deleted = false; });
        this.accept(this.snapshot(), source, read.fileEncoding, read.exact);
        void this.model.drafts.clear().catch((): void => undefined);
    }

    private async probe(pipe: IContentPipe): Promise<Probe> {
        try {
            const stat = await pipe.provider.stat?.();
            if (!stat) return { exists: true };
            if (!stat.exists) return { exists: false };
            const { mtime, size } = stat.stamp ?? stat;
            return { exists: true, stamp: mtime !== undefined || size !== undefined ? { mtime, size } : undefined };
        } catch (error: unknown) {
            return { exists: true, unknown: true, error };
        }
    }

    /** Read without touching the pipe; cipher text is decrypted with the first password that opens it. */
    private async readSource(pipe: IContentPipe, passwords: Array<string | undefined>): Promise<SourceText> {
        let bytes = await pipe.provider.readBinary();
        for (const stage of pipe.transformers) {
            if (stage.type !== "decrypt") bytes = await stage.read(bytes);
        }
        const decoded = decodeBuffer(bytes, rememberedEncoding(bytes, this.sourceEncoding ?? pipe.encoding));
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
