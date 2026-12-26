import path from "node:path";
import { keepAside, keepAsideSync, readDataFile, readDataFileSync, writeFileAtomic, writeFileAtomicSync, type DataRead } from "../../shared/node/durable-file";
import { SerialQueue } from "../../shared/serial-queue";
import { errMessage } from "../../shared/utils";
import { dataFileNotices, type DataFileNoticeKey } from "./data-file-notices";
import { getDataFolder } from "../core/utils";

export interface JsonLoadResult<T> {
    /** `invalid`: the file could not be parsed and has been moved away. `locked`: it is there and was not read. */
    status: "ok" | "missing" | "invalid" | "locked";
    value: T;
    dirty: boolean;
}

export interface JsonFileStoreOptions<T> {
    validate(raw: unknown, ctx: { markDirty(): void }): T | null;
    defaultValue(): T;
    indent?: number;
    onSaveError?: "throw" | "warn";
    /** The message shown when an unreadable file is kept aside; `null` keeps it silently (a cache). */
    notice: DataFileNoticeKey | null;
    /** The format of a file that is not JSON. `parse` throws for a file that is not of this format. */
    format?: { parse(content: Buffer): unknown; serialize(value: T): string };
}

/** Saves that have been asked for and have not finished, over all stores. */
const pendingSaves = new Set<Promise<void>>();

/**
 * Persists one JSON file in the data folder (or, with `format`, one file of another format). A store must use only one write mode:
 * sync stores must never call save(), and async stores must never call saveSync().
 * Validation runs only after an existing file has been read successfully.
 * A file that was not read is never overwritten: it is kept aside before the write, or the save fails.
 * An asynchronous store may use loadSync() as long as it has not asked for a save yet.
 */
export class JsonFileStore<T> {
    private readonly queue = new SerialQueue();
    /** The file is there and has not been read. */
    private unread = false;
    /** A read has been made. */
    private seen = false;

    constructor(readonly fileName: string, private readonly options: JsonFileStoreOptions<T>) {}

    load(): Promise<JsonLoadResult<T>> {
        return this.queue.run(() => this.read());
    }

    /** `retry: false`: one attempt, for a caller that already waited for this locked file once. */
    loadSync(options?: { retry?: boolean }): JsonLoadResult<T> {
        return this.readSync(options?.retry ?? true);
    }

    /** Resolves when no asynchronous save of any store is pending. */
    static async drainSaves(): Promise<void> {
        while (pendingSaves.size) await Promise.all([...pendingSaves]);
    }

    save(value: T): Promise<void> {
        const result = this.queue.run(async () => {
            try {
                if (!this.seen) await this.read();
                if (this.unread) this.claim(await keepAside(this.filePath()));
                await writeFileAtomic(this.filePath(), this.serialize(value));
            } catch (error) {
                this.handleSaveError(error);
            }
        });
        const settled = result.then((): void => undefined, (): void => undefined);
        pendingSaves.add(settled);
        void settled.then(() => { pendingSaves.delete(settled); });
        return result;
    }

    saveSync(value: T): void {
        try {
            if (!this.seen) this.readSync(false);
            if (this.unread) this.claim(keepAsideSync(this.filePath()));
            writeFileAtomicSync(this.filePath(), this.serialize(value));
        } catch (error) {
            this.handleSaveError(error);
        }
    }

    private async read(): Promise<JsonLoadResult<T>> {
        for (let attempt = 0; ; attempt++) {
            let dirty = false;
            const read = await readDataFile(this.filePath(), (content) => this.parse(content, () => { dirty = true; }));
            if (read.status !== "invalid") return this.result(read, dirty);
            this.warn(errMessage(read.error));
            try {
                const copy = await keepAside(this.filePath(), read.content);
                if (copy) return this.movedAway(copy);
            } catch (error) {
                return this.notRead(error);
            }
            // Gone or changed since the read: read once more.
            if (attempt > 0) return this.notRead(read.error);
        }
    }

    private readSync(retry: boolean): JsonLoadResult<T> {
        for (let attempt = 0; ; attempt++) {
            let dirty = false;
            const read = readDataFileSync(this.filePath(), (content) => this.parse(content, () => { dirty = true; }), { retry });
            if (read.status !== "invalid") return this.result(read, dirty);
            this.warn(errMessage(read.error));
            try {
                const copy = keepAsideSync(this.filePath(), read.content);
                if (copy) return this.movedAway(copy);
            } catch (error) {
                return this.notRead(error);
            }
            if (attempt > 0) return this.notRead(read.error);
        }
    }

    private parse(content: Buffer, markDirty: () => void): T {
        const raw: unknown = this.options.format
            ? this.options.format.parse(content)
            : JSON.parse(content.toString("utf8"));
        const value = this.options.validate(raw, { markDirty });
        if (value === null) throw new Error("JSON file validation failed.");
        return value;
    }

    private result(read: Exclude<DataRead<T>, { status: "invalid" }>, dirty: boolean): JsonLoadResult<T> {
        if (read.status === "locked") return this.notRead(read.error);
        this.seen = true;
        this.unread = false;
        if (read.status === "ok") return { status: "ok", value: read.value, dirty };
        return this.defaultResult("missing");
    }

    private notRead(error: unknown): JsonLoadResult<T> {
        this.warn(errMessage(error));
        this.seen = true;
        this.unread = true;
        return this.defaultResult("locked");
    }

    private movedAway(copy: string): JsonLoadResult<T> {
        this.seen = true;
        this.claim(copy);
        return this.defaultResult("invalid");
    }

    /** The unreadable file is out of the way; `copy` is set when this store moved it. */
    private claim(copy: string | undefined): void {
        this.unread = false;
        if (copy && this.options.notice) dataFileNotices.report(this.options.notice, { copy });
    }

    private defaultResult(status: "missing" | "invalid" | "locked"): JsonLoadResult<T> {
        return { status, value: this.options.defaultValue(), dirty: false };
    }

    private warn(message: string): void {
        console.warn(`[JsonFileStore] ${this.fileName}: ${message}`);
    }

    private serialize(value: T): string {
        return this.options.format?.serialize(value) ?? JSON.stringify(value, null, this.options.indent ?? 2);
    }

    private filePath(): string {
        return path.join(getDataFolder(), this.fileName);
    }

    private handleSaveError(error: unknown): void {
        if ((this.options.onSaveError ?? "throw") === "warn") {
            this.warn(`save failed: ${errMessage(error)}`);
            return;
        }
        throw error;
    }
}
