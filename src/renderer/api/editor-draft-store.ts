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

    /** The content changed and is not on disk yet. */
    get pending(): boolean {
        return this.written < this.revision;
    }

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

    /** One write of the content as it is now. Text that keeps arriving (a streaming log) waits for its own write. */
    flushOnce(): Promise<void> {
        this.cancelTimer();
        return this.queue.run(() => this.writeDirty());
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
