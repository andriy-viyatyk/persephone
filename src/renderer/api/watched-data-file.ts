import { t } from "../../shared/i18n/t";
import { readDataFile, writeFileAtomic } from "../../shared/node/durable-file";
import { errMessage } from "../../shared/utils";
import { createEchoGuard } from "../core/utils/echo-guard";
import { fpBasename, fpDirname } from "../core/utils/file-path";
import { decodeBuffer } from "../core/utils/text-encoding";
import { readOrKeepAside, reportLocked, reportSaveFailed, warnDataFile } from "./data-file-report";
import { onDataPath, registerDataFlusher } from "./data-files";
import { FileWatcher } from "./file-watcher";
import { fs } from "./fs";

/** Wait before a failed save is tried again. */
const SAVE_RETRY_MS = 5000;
/** A locked file is read again after this, doubling up to the limit. */
const READ_RETRY_FIRST_MS = 2000;
const READ_RETRY_LIMIT_MS = 30_000;

/** A change of the value. It is applied again on each newer content of the file, so it must not mutate. */
export type DataChange<T> = (value: T) => T;

export interface DataParseProblem { error: string; line?: number; column?: number }
export type DataParse<T> = { ok: true; value: T; rewrite?: boolean } | { ok: false; problem: DataParseProblem };
export type DataOrigin = "start" | "reload" | "save";

export interface WatchedDataFileOptions<T> {
    /** Relative to the data folder. */
    fileName: string;
    /** Label of the path watch, for diagnostics. */
    watchName: string;
    debounceMs: number;
    /** `false`: a missing file is not written until something changes. Default `true`. */
    createMissing?: boolean;
    /** The value when the file is missing or unreadable at start. */
    defaultValue(): T;
    parse(text: string): DataParse<T>;
    serialize(value: T): string;
    /** Not called for `change()`: the owner already has the result. */
    onValue(value: T, origin: DataOrigin): void;
    /** Messages that say more than the general ones. */
    messages?: {
        invalidAtStart?(problem: DataParseProblem, copy: string): string;
        invalidRunning?(problem: DataParseProblem): string;
        keptBeforeSave?(copy: string): string;
    };
}

class DataParseError extends Error {
    constructor(readonly problem: DataParseProblem) {
        super(problem.error);
    }
}

/** Also for what is not a parse result: a migration or a decoder that threw on odd data. */
function parseProblem(error: unknown): DataParseProblem {
    return error instanceof DataParseError ? error.problem : { error: errMessage(error) };
}

/** `undefined`: a blank file, which counts as no file (an editor between truncate and write). */
type Content<T> = { text: string; value: T; rewrite: boolean } | undefined;

/**
 * A data file that the app changes and that other programs or windows may change too. Changes that are not
 * saved yet stay pending and are applied on top of every newer content; a save reads the file first. A file
 * that cannot be parsed is never written over without a copy.
 */
export class WatchedDataFile<T> {
    private path = "";
    private base: { value: T } | undefined;
    private readonly pending: DataChange<T>[] = [];
    /** The file must be written although nothing is pending (created, migrated). */
    private rewrite = false;
    /** The content of the file, or that there is none, is known. */
    private established = false;
    private readonly echoGuard = createEchoGuard<string>();
    private watcher: FileWatcher | undefined;
    private started: Promise<void> | undefined;
    private saveTimer: ReturnType<typeof setTimeout> | undefined;
    private readTimer: ReturnType<typeof setTimeout> | undefined;
    private readDelay = READ_RETRY_FIRST_MS;
    private failing = false;
    /** The invalid text already reported, so one text is reported once. */
    private reportedText: string | undefined;
    private disposed = false;
    private readonly unregisterFlusher: () => void;

    constructor(private readonly options: WatchedDataFileOptions<T>) {
        this.unregisterFlusher = registerDataFlusher(() => this.pending.length || this.rewrite
            ? this.flush()
            : Promise.resolve());
    }

    /** Empty before `start` resolved the data folder. */
    /** False while the file was not read: the value is a stand-in. */
    get isRead(): boolean {
        return this.established;
    }

    get filePath(): string {
        return this.path;
    }

    /** The first read. Never rejects. */
    start(): Promise<void> {
        this.started ??= this.begin().catch((error: unknown) => {
            console.warn(`[data-file] ${this.options.fileName}: ${errMessage(error)}`);
        });
        return this.started;
    }

    /** Reads again when the content is not known. `false`: the file was not read, so it must not count as empty. */
    async ensureRead(): Promise<boolean> {
        await this.start();
        if (!this.established) await this.reload();
        return this.established;
    }

    /** Save one change now. Rejects and forgets it when the file cannot be read or written. */
    async commit(change: DataChange<T>): Promise<void> {
        await this.start();
        await onDataPath(this.path, async () => {
            this.pending.push(change);
            try {
                await this.save();
            } catch (error) {
                const index = this.pending.indexOf(change);
                if (index >= 0) this.pending.splice(index, 1);
                throw error;
            }
        });
    }

    /** Apply at once, keep pending and save after the debounce. Returns the new value. */
    change(change: DataChange<T>): T {
        this.pending.push(change);
        this.arm(this.options.debounceMs);
        return this.current();
    }

    /** Save now if something is pending or a rewrite is due. Rejects when that fails. */
    async flush(): Promise<void> {
        await this.start();
        await this.saveNow();
    }

    /** Write the current value if there is no file. */
    async ensureExists(): Promise<void> {
        await this.start();
        if (fs.fileExistsSync(this.path)) return;
        this.rewrite = true;
        await this.saveNow();
    }

    dispose(): void {
        this.disposed = true;
        clearTimeout(this.saveTimer);
        clearTimeout(this.readTimer);
        this.watcher?.dispose();
        this.unregisterFlusher();
    }

    private async begin(): Promise<void> {
        this.path = await fs.dataFileName(this.options.fileName);
        // The save creates the folder too, reports and retries; a throw here would leave nothing watched or loaded.
        await fs.mkdir(fpDirname(this.path)).catch((): void => undefined);
        this.watcher = new FileWatcher(this.path, () => {
            void this.reload().catch((error: unknown) => {
                console.warn(`[data-file] ${this.options.fileName}: ${errMessage(error)}`);
            });
        }, this.options.watchName);
        const missing = await this.load();
        // A failure is reported and retried inside.
        if (missing) await this.saveNow().catch((): void => undefined);
    }

    /** The read at start. Resolves true when there is no file and it is to be created. */
    private load(): Promise<boolean> {
        return onDataPath(this.path, async () => {
            const read = await readOrKeepAside(this.path, this.parseContent);
            this.base = { value: this.options.defaultValue() };
            let missing = false;
            if (read.status === "ok" && read.value) {
                this.accept(read.value);
            } else if (read.status === "ok" || read.status === "missing") {
                if (this.options.createMissing !== false) {
                    missing = true;
                    this.rewrite = true;
                }
            } else if (read.status === "kept") {
                const problem = parseProblem(read.error);
                warnDataFile(this.options.messages?.invalidAtStart?.(problem, read.copy)
                    ?? t("api.dataFileDamaged", { file: fpBasename(this.path), copy: read.copy }));
            } else {
                reportLocked(this.path);
                this.retryRead();
            }
            this.established = read.status !== "locked";
            this.options.onValue(this.current(), "start");
            return missing;
        });
    }

    /** The file changed, or a locked file is tried again. Nothing is moved or written here. */
    private reload(): Promise<void> {
        return onDataPath(this.path, async () => {
            if (this.disposed) return;
            const read = await readDataFile(this.path, this.parseContent);
            if (read.status === "locked") {
                this.retryRead();
                return;
            }
            clearTimeout(this.readTimer);
            this.readTimer = undefined;
            this.readDelay = READ_RETRY_FIRST_MS;
            if (read.status === "invalid") {
                this.reportInvalid(read.content, parseProblem(read.error));
                return;
            }
            this.established = true;
            if (read.status === "missing" || !read.value) return;
            if (this.echoGuard.consume(read.value.text)) return;
            this.accept(read.value);
            this.options.onValue(this.current(), "reload");
        });
    }

    private saveNow(): Promise<void> {
        clearTimeout(this.saveTimer);
        this.saveTimer = undefined;
        return onDataPath(this.path, async () => {
            if (this.disposed || (!this.pending.length && !this.rewrite)) return;
            try {
                await this.save();
            } catch (error) {
                if (!this.failing) {
                    this.failing = true;
                    reportSaveFailed(this.path, error);
                }
                this.arm(SAVE_RETRY_MS);
                throw error;
            }
            this.failing = false;
            if (this.pending.length && !this.saveTimer) this.arm(this.options.debounceMs);
        });
    }

    /** Read, apply the pending changes, write. Runs inside the file's queue. */
    private async save(): Promise<void> {
        const read = await readOrKeepAside(this.path, this.parseContent);
        if (read.status === "locked") throw read.error;
        if (read.status === "kept") {
            warnDataFile(this.options.messages?.keptBeforeSave?.(read.copy)
                ?? t("api.dataFileDamaged", { file: fpBasename(this.path), copy: read.copy }));
        }
        if (read.status === "ok" && read.value) this.base = { value: read.value.value };
        const count = this.pending.length;
        const next = this.current();
        const text = this.options.serialize(next);
        this.echoGuard.arm(text);
        await writeFileAtomic(this.path, text);
        this.base = { value: next };
        this.pending.splice(0, count);
        this.rewrite = false;
        this.established = true;
        this.reportedText = undefined;
        this.options.onValue(this.current(), "save");
    }

    private current(): T {
        const base = this.base ? this.base.value : this.options.defaultValue();
        return this.pending.reduce((value, change) => change(value), base);
    }

    private accept(content: NonNullable<Content<T>>): void {
        this.base = { value: content.value };
        this.reportedText = undefined;
        if (content.rewrite) {
            this.rewrite = true;
            this.arm(this.options.debounceMs);
        }
    }

    private reportInvalid(content: Buffer, problem: DataParseProblem): void {
        const text = decodeBuffer(content).content;
        if (text === this.reportedText) return;
        this.reportedText = text;
        warnDataFile(this.options.messages?.invalidRunning?.(problem)
            ?? t("api.dataFileInvalidRunning", { file: fpBasename(this.path), error: problem.error }));
    }

    private readonly parseContent = (content: Buffer): Content<T> => {
        const text = decodeBuffer(content).content;
        if (!text.trim()) return undefined;
        const parsed = this.options.parse(text);
        if (parsed.ok === false) throw new DataParseError(parsed.problem);
        return { text, value: parsed.value, rewrite: parsed.rewrite === true };
    };

    private arm(delay: number): void {
        if (this.disposed) return;
        clearTimeout(this.saveTimer);
        this.saveTimer = setTimeout(() => {
            this.saveTimer = undefined;
            // The failure is reported and retried inside.
            void this.flush().catch((): void => undefined);
        }, delay);
    }

    private retryRead(): void {
        if (this.disposed || this.readTimer) return;
        this.readTimer = setTimeout(() => {
            this.readTimer = undefined;
            void this.reload().catch((): void => undefined);
        }, this.readDelay);
        this.readDelay = Math.min(this.readDelay * 2, READ_RETRY_LIMIT_MS);
    }
}
