import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import type {
    ClipboardDropEffect,
    ClipboardFlavor,
    ClipboardHistoryChanged,
    ClipboardHistoryItem,
    ClipboardHistorySnapshot,
} from "../ipc/clipboard-ipc";
import { resolvedPathCompareKey } from "../shared/path-containment";
import { errMessage } from "../shared/utils";

export interface ClipboardCapturedPayload {
    flavor: ClipboardFlavor;
    bytes: Buffer;
}

export interface ClipboardHistoryStoredItem extends ClipboardHistoryItem {
    hash: string;
}

export interface ClipboardHistoryFileList {
    paths: string[];
    dropEffect: "copy" | "cut" | "none";
}

type ClipboardIndexItem = ClipboardHistoryStoredItem;

interface ClipboardIndexFile {
    version: 1;
    items: ClipboardIndexItem[];
}

const MAX_INDEX_ITEMS = 1000;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
// A file-list payload is written as one absolute path per line so that selecting the item
// opens a readable list in the text editor. It cannot share the plain `txt` suffix: a copy
// can carry both a file list and text, and both payloads of one item would collide on a
// single file name. `json` is still recognized for cleanup and still readable on load —
// it is the suffix earlier builds used for file lists.
const PAYLOAD_SUFFIXES: Record<ClipboardFlavor, string> = {
    text: "txt",
    html: "html",
    image: "png",
    files: "files.txt",
};
export const LEGACY_FILES_SUFFIX = "json";
const RECOGNIZED_PAYLOAD_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(?:files\.txt|txt|html|png|json)$/;

export const PAYLOAD_FLAVORS: ClipboardFlavor[] = ["text", "html", "image", "files"];

function isClipboardFlavor(value: unknown): value is ClipboardFlavor {
    return value === "text" || value === "html" || value === "image" || value === "files";
}

export function isDropEffect(value: unknown): value is ClipboardDropEffect {
    return value === "copy" || value === "cut" || value === "none";
}

function isSamePath(left: string, right: string): boolean {
    return resolvedPathCompareKey(path.resolve(left)) === resolvedPathCompareKey(path.resolve(right));
}

async function pathExists(filePath: string): Promise<boolean> {
    try {
        await fs.access(filePath);
        return true;
    } catch {
        return false;
    }
}

function compactHtmlPreview(html: string): string {
    return html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 240);
}

function getPreview(payloads: ClipboardCapturedPayload[], files: ClipboardHistoryFileList | null): string {
    const text = payloads.find((payload) => payload.flavor === "text");
    if (text) return text.bytes.toString("utf8").replace(/\s+/g, " ").trim().slice(0, 240);
    const html = payloads.find((payload) => payload.flavor === "html");
    if (html) return compactHtmlPreview(html.bytes.toString("utf8"));
    if (files) return `${files.paths.length} file(s)`;
    return "Image";
}

function getPrimary(payloads: ClipboardCapturedPayload[]): ClipboardFlavor {
    for (const flavor of ["files", "html", "image", "text"] as ClipboardFlavor[]) {
        if (payloads.some((payload) => payload.flavor === flavor)) return flavor;
    }
    throw new Error("Clipboard capture has no payload");
}

export interface ClipboardHistoryStoreOptions {
    /** Folder holding index.json and the payload files; read on every use, never cached. */
    directory: () => string;
    /** Called after every change a reader can observe (the service broadcasts it to the windows). */
    onChanged: (change: ClipboardHistoryChanged) => void;
    log: (message: string) => void;
}

/**
 * Clipboard history items, the index file and the payload files beside it.
 * Not reentrant: the caller serializes calls (clipboard-service runs them on its SerialQueue).
 */
export class ClipboardHistoryStore {
    private loaded = false;
    private items: ClipboardHistoryStoredItem[] = [];
    private limit = 100;
    private revision = 0;

    constructor(private readonly options: ClipboardHistoryStoreOptions) {}

    /** Read the index once (reconcile + repair); later calls return at once. */
    async load(): Promise<void> {
        if (this.loaded) return;
        this.loaded = true;

        let parsed: unknown;
        try {
            parsed = JSON.parse(await fs.readFile(this.indexPath(), "utf8"));
        } catch (err) {
            const code = (err as { code?: string }).code;
            if (code === "ENOENT") {
                this.options.log("Clipboard history index is absent; starting with empty history.");
            } else {
                this.options.log(`Clipboard history index could not be read; starting empty: ${errMessage(err)}`);
            }
            this.items = [];
            return;
        }

        if (!this.isValidIndex(parsed)) {
            this.options.log("Clipboard history index is malformed; starting empty without deleting files.");
            this.items = [];
            return;
        }

        try {
            const repaired = await this.reconcileIndex(parsed);
            this.items = repaired.items;
            if (repaired.changed) {
                await this.writeIndex(this.items);
                this.changed("reconciled");
            }
        } catch (err) {
            this.options.log(`Clipboard history reconciliation failed: ${errMessage(err)}`);
            this.items = parsed.items;
        }
    }

    /** Set the item limit, load, and trim to it. Broadcasts "removed" when items were evicted. */
    async setLimit(limit: number): Promise<void> {
        this.limit = limit;
        await this.load();
        if (await this.trim()) this.changed("removed");
    }

    snapshot(): ClipboardHistorySnapshot {
        return {
            revision: this.revision,
            items: this.items.map(({ hash: _hash, ...item }) => ({
                ...item,
                payloads: { ...item.payloads },
            })),
        };
    }

    find(id: string): ClipboardHistoryStoredItem | undefined {
        return this.items.find((candidate) => candidate.id === id);
    }

    readPayload(item: ClipboardHistoryStoredItem, flavor: ClipboardFlavor): Promise<Buffer | undefined> {
        const filePath = item.payloads[flavor];
        return filePath ? fs.readFile(filePath) : Promise.resolve(undefined);
    }

    async remove(id: string): Promise<void> {
        await this.load();
        const item = this.items.find((candidate) => candidate.id === id);
        if (!item) return;
        const nextItems = this.items.filter((candidate) => candidate.id !== id);
        await this.writeIndex(nextItems);
        this.items = nextItems;
        await this.deleteItemFiles(item);
        this.changed("removed");
    }

    async clear(): Promise<void> {
        await this.load();
        const oldItems = this.items;
        await this.writeIndex([]);
        this.items = [];
        let removedPayload = false;
        try {
            const names = await fs.readdir(this.options.directory());
            const payloadNames = names.filter((name) => RECOGNIZED_PAYLOAD_PATTERN.test(name));
            removedPayload = payloadNames.length > 0;
            await Promise.all(payloadNames.map((name) => this.removeFile(path.join(this.options.directory(), name))));
        } catch (err) {
            const code = (err as { code?: string }).code;
            if (code !== "ENOENT") this.options.log(`Failed to clear clipboard payloads: ${errMessage(err)}`);
        }
        if (oldItems.length > 0 || removedPayload) this.changed("cleared");
    }

    async capture(
        payloads: ClipboardCapturedPayload[],
        files: ClipboardHistoryFileList | null,
        capturedAt: number,
    ): Promise<void> {
        if (files) payloads.push({ flavor: "files", bytes: Buffer.from(files.paths.join("\r\n"), "utf8") });
        if (!payloads.length) return;

        const primary = getPrimary(payloads);
        const primaryPayload = payloads.find((payload) => payload.flavor === primary);
        if (!primaryPayload) return;

        const hash = createHash("sha256").update(primary).update("\0").update(primaryPayload.bytes).digest("hex");
        const currentItems = this.items;
        const duplicates = currentItems.filter((item) => item.hash === hash);
        const id = randomUUID();
        let payloadPaths: Record<ClipboardFlavor, string> | undefined;
        try {
            payloadPaths = await this.stagePayloads(id, payloads);
            const nextItem: ClipboardHistoryStoredItem = {
                id,
                capturedAt,
                primary,
                preview: getPreview(payloads, files),
                payloads: payloadPaths,
                hash,
                ...(files ? { dropEffect: files.dropEffect } : {}),
            };
            const duplicateIds = new Set(duplicates.map((item) => item.id));
            const nextItems = [nextItem, ...currentItems.filter((item) => !duplicateIds.has(item.id))];
            const kept = nextItems.slice(0, this.limit);
            await this.writeIndex(kept);
            this.items = kept;
            await Promise.all([...duplicates, ...nextItems.slice(this.limit)].map((item) => this.deleteItemFiles(item)));
            this.changed("captured");
        } catch (err) {
            if (payloadPaths) await Promise.all(Object.values(payloadPaths).map((p) => this.removeFile(p)));
            this.options.log(`Clipboard capture failed: ${errMessage(err)}`);
        }
    }

    private changed(reason: ClipboardHistoryChanged["reason"]): void {
        this.revision += 1;
        this.options.onChanged({ revision: this.revision, reason });
    }

    private indexPath(): string {
        return path.join(this.options.directory(), "index.json");
    }

    private getPayloadPath(id: string, suffix: string): string {
        return path.join(this.options.directory(), `${id}.${suffix}`);
    }

    private isExpectedPayloadPath(filePath: string, id: string, flavor: ClipboardFlavor): boolean {
        if (!UUID_PATTERN.test(id) || !path.isAbsolute(filePath)) return false;
        if (isSamePath(filePath, this.getPayloadPath(id, PAYLOAD_SUFFIXES[flavor]))) return true;
        return flavor === "files" && isSamePath(filePath, this.getPayloadPath(id, LEGACY_FILES_SUFFIX));
    }

    private isValidIndexItem(value: unknown): value is ClipboardIndexItem {
        if (!value || typeof value !== "object") return false;
        const item = value as Partial<ClipboardIndexItem>;
        if (!UUID_PATTERN.test(item.id ?? "") ||
            typeof item.capturedAt !== "number" ||
            !Number.isFinite(item.capturedAt) ||
            !isClipboardFlavor(item.primary) ||
            typeof item.preview !== "string" ||
            typeof item.hash !== "string" ||
            !/^[0-9a-f]{64}$/.test(item.hash) ||
            (item.dropEffect !== undefined && !isDropEffect(item.dropEffect)) ||
            !item.payloads ||
            typeof item.payloads !== "object") {
            return false;
        }

        for (const [flavor, filePath] of Object.entries(item.payloads)) {
            if (!isClipboardFlavor(flavor) || typeof filePath !== "string" ||
                !this.isExpectedPayloadPath(filePath, item.id, flavor)) {
                return false;
            }
        }
        return !!item.payloads[item.primary];
    }

    private isValidIndex(value: unknown): value is ClipboardIndexFile {
        if (!value || typeof value !== "object") return false;
        const index = value as Partial<ClipboardIndexFile>;
        if (index.version !== 1 || !Array.isArray(index.items) || index.items.length > MAX_INDEX_ITEMS) return false;
        const ids = new Set<string>();
        return index.items.every((item) => {
            if (!this.isValidIndexItem(item) || ids.has(item.id)) return false;
            ids.add(item.id);
            return true;
        });
    }

    private async removeFile(filePath: string): Promise<void> {
        try {
            await fs.unlink(filePath);
        } catch (err) {
            const code = (err as { code?: string }).code;
            if (code !== "ENOENT") {
                this.options.log(`Failed to remove ${filePath}: ${errMessage(err)}`);
            }
        }
    }

    private async writeIndex(items: ClipboardIndexItem[]): Promise<void> {
        const directory = this.options.directory();
        await fs.mkdir(directory, { recursive: true });
        const temporaryPath = path.join(directory, `index.json.tmp-${process.pid}-${Date.now()}`);
        try {
            await fs.writeFile(
                temporaryPath,
                `${JSON.stringify({ version: 1, items } satisfies ClipboardIndexFile, null, 2)}\n`,
                "utf8",
            );
            await fs.rename(temporaryPath, this.indexPath());
        } catch (err) {
            await this.removeFile(temporaryPath);
            throw err;
        }
    }

    private async sweepOrphans(referencedNames: Set<string>): Promise<boolean> {
        let changed = false;
        let names: string[];
        try {
            names = await fs.readdir(this.options.directory());
        } catch (err) {
            const code = (err as { code?: string }).code;
            if (code === "ENOENT") return false;
            throw err;
        }

        for (const name of names) {
            if (RECOGNIZED_PAYLOAD_PATTERN.test(name) && !referencedNames.has(name)) {
                await this.removeFile(path.join(this.options.directory(), name));
                changed = true;
            }
        }
        return changed;
    }

    private async reconcileIndex(index: ClipboardIndexFile): Promise<{ items: ClipboardIndexItem[]; changed: boolean }> {
        const items: ClipboardIndexItem[] = [];
        let changed = false;

        for (const item of index.items) {
            const primaryPath = item.payloads[item.primary];
            if (!primaryPath || !(await pathExists(primaryPath))) {
                for (const filePath of Object.values(item.payloads)) {
                    if (filePath) await this.removeFile(filePath);
                }
                changed = true;
                continue;
            }

            const payloads = { ...item.payloads };
            for (const flavor of PAYLOAD_FLAVORS) {
                const filePath = payloads[flavor];
                if (filePath && !(await pathExists(filePath))) {
                    delete payloads[flavor];
                    changed = true;
                }
            }
            items.push({ ...item, payloads });
        }

        const referencedNames = new Set(
            items.flatMap((item) => Object.values(item.payloads)
                .filter((filePath): filePath is string => !!filePath)
                .map((filePath) => path.basename(filePath))),
        );
        if (await this.sweepOrphans(referencedNames)) changed = true;
        return { items, changed };
    }

    private async deleteItemFiles(item: ClipboardIndexItem): Promise<void> {
        await Promise.all(
            Object.values(item.payloads).filter((filePath): filePath is string => !!filePath).map((p) => this.removeFile(p)),
        );
    }

    private async trim(): Promise<boolean> {
        if (this.items.length <= this.limit) return false;
        const kept = this.items.slice(0, this.limit);
        const evicted = this.items.slice(this.limit);
        await this.writeIndex(kept);
        this.items = kept;
        await Promise.all(evicted.map((item) => this.deleteItemFiles(item)));
        return true;
    }

    private async stagePayloads(id: string, payloads: ClipboardCapturedPayload[]): Promise<Record<ClipboardFlavor, string>> {
        const paths: Record<string, string> = {};
        const staged: string[] = [];
        const committed: string[] = [];
        try {
            await fs.mkdir(this.options.directory(), { recursive: true });
            for (const payload of payloads) {
                const target = this.getPayloadPath(id, PAYLOAD_SUFFIXES[payload.flavor]);
                const temporaryPath = `${target}.tmp`;
                await fs.writeFile(temporaryPath, payload.bytes);
                staged.push(temporaryPath);
                await fs.rename(temporaryPath, target);
                committed.push(target);
                paths[payload.flavor] = target;
            }
            return paths as Record<ClipboardFlavor, string>;
        } catch (err) {
            await Promise.all([...staged, ...committed].map((p) => this.removeFile(p)));
            throw err;
        }
    }
}
