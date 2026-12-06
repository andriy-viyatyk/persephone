import { ClipboardHistoryModel } from "../../../api/clipboard-history";
import type {
    ClipboardFlavor,
    ClipboardHistoryItem,
    ClipboardHistorySnapshot,
} from "../../../../ipc/clipboard-ipc";
import type { AppWrapper } from "../../api-wrapper/AppWrapper";
import { getPlatformFeature } from "../../../../shared/platform-features";
import {
    choiceRule,
    numberRule,
    stringRule,
    validateCallArguments,
    type IAiMember,
    type IAiVisible,
    type IAiVisionDescriptor,
} from "ai-vision";

const MAX_PAGE_SIZE = 100;
const CLIPBOARD_FLAVORS: readonly ClipboardFlavor[] = ["text", "html", "image", "files"];

const LIST_ARGUMENTS = [
    numberRule("offset", "clipboard.list(0, 100)", { required: false, minimum: 0 }),
    numberRule("limit", "clipboard.list(0, 100)", { required: false, minimum: 1 }),
] as const;

const READ_ARGUMENTS = [
    stringRule("id", 'clipboard.read("<id>")'),
    choiceRule("flavor", CLIPBOARD_FLAVORS, 'clipboard.read("<id>", "text")', { required: false }),
] as const;

const REMOVE_ARGUMENTS = [
    stringRule("id", 'clipboard.remove("<id>")'),
] as const;

const CLIPBOARD_MEMBERS: readonly IAiMember[] = [
    { name: "items", kind: "property", summary: "Previews of the first page (100) of stored history." },
    { name: "list", kind: "method", signature: "list(offset = 0, limit = 100)", summary: "One page of previews with total and revision (detect changes while paging)." },
    { name: "read", kind: "method", signature: "read(id, flavor?: 'text' | 'html' | 'image' | 'files')", summary: "Stored content of an item: its primary flavor, or the one named.", help: "text/html return strings, files the stored absolute paths, image a PNG image record. Raise call maxLength if a value is reported as truncated." },
    { name: "remove", kind: "method", signature: "remove(id)", summary: "Delete one stored item; only when the user asks.", caution: "deletes stored history" },
    { name: "clear", kind: "method", signature: "clear()", summary: "Delete all stored history; only when the user asks.", caution: "deletes stored history" },
];

const CLIPBOARD_HELP = `Never the live OS clipboard and no arbitrary paths. On Windows, changes excluded by privacy metadata were never stored. Stored content is kept as readable files in the app's data folder.`;

interface ClipboardImageResult {
    type: "image";
    data: string;
    mimeType: "image/png";
}

function validateInteger(name: string, callName: string, value: number): void {
    if (!Number.isInteger(value)) {
        throw new Error(`Invalid argument "${name}" for ${callName}: expected a finite integer.`);
    }
}

function isAbsoluteWindowsPath(value: string): boolean {
    return /^[A-Za-z]:[\\/]/.test(value) || /^\\\\[^\\/]+[\\/]/.test(value);
}

function parseStoredFileList(stored: string, payloadPath: string): string[] | null {
    // A file list is stored as one absolute path per line. Earlier builds wrote the watcher's
    // {"paths":[...],"dropEffect":"..."} JSON under a `.json` suffix; those payloads stay readable.
    const lines = payloadPath.toLowerCase().endsWith(".json")
        ? readLegacyFileListJson(stored)
        : stored.split(/\r?\n/);
    const paths = lines.map((line) => line.trim()).filter((line) => line.length > 0);
    return paths.length > 0 && paths.every(isAbsoluteWindowsPath) ? paths : null;
}

function readLegacyFileListJson(stored: string): string[] {
    try {
        const parsed: unknown = JSON.parse(stored);
        const paths = (parsed as { paths?: unknown } | null)?.paths;
        return Array.isArray(paths) ? paths.filter((entry): entry is string => typeof entry === "string") : [];
    } catch {
        return [];
    }
}

export class ClipboardHistoryNode implements IAiVisible {
    private readonly clipboardHistory: ClipboardHistoryModel;

    constructor(private readonly app: Pick<AppWrapper, "fs">) {
        this.clipboardHistory = new ClipboardHistoryModel();
    }

    get items(): Promise<ClipboardHistoryItem[]> {
        return this.readPage(0, MAX_PAGE_SIZE).then((page) => page.items);
    }

    async list(...args: unknown[]): Promise<{
        revision: number;
        offset: number;
        limit: number;
        total: number;
        items: ClipboardHistoryItem[];
    }> {
        const [rawOffset, rawLimit] = validateCallArguments("clipboard.list", args, LIST_ARGUMENTS, { maxArgs: 2 });
        const offset = rawOffset ?? 0;
        const limit = rawLimit ?? MAX_PAGE_SIZE;
        validateInteger("offset", "clipboard.list", offset);
        validateInteger("limit", "clipboard.list", limit);
        if (limit > MAX_PAGE_SIZE) {
            throw new Error(`Invalid argument "limit" for clipboard.list: expected an integer no greater than ${MAX_PAGE_SIZE}.`);
        }
        return this.readPage(offset, limit);
    }

    async read(...args: unknown[]): Promise<string | string[] | ClipboardImageResult> {
        const [id, flavor] = validateCallArguments("clipboard.read", args, READ_ARGUMENTS, { maxArgs: 2 });
        const snapshot = await this.clipboardHistory.getSnapshot();
        const item = snapshot.items.find((candidate) => candidate.id === id);
        if (!item) throw new Error(`Clipboard history item ${JSON.stringify(id)} was not found.`);

        const selectedFlavor = flavor ?? item.primary;
        const payloadPath = item.payloads[selectedFlavor];
        if (typeof payloadPath !== "string" || payloadPath.length === 0) {
            throw new Error(`Clipboard history item ${JSON.stringify(id)} has no stored ${selectedFlavor} payload.`);
        }

        if (selectedFlavor === "text" || selectedFlavor === "html") {
            return this.app.fs.read(payloadPath, "utf8");
        }

        if (selectedFlavor === "files") {
            const paths = parseStoredFileList(await this.app.fs.read(payloadPath, "utf8"), payloadPath);
            if (!paths) {
                throw new Error(`Stored clipboard file list for ${JSON.stringify(id)} has an invalid shape.`);
            }
            return paths;
        }

        const image = await this.app.fs.readBinary(payloadPath);
        return {
            type: "image",
            data: image.toString("base64"),
            mimeType: "image/png",
        };
    }

    async remove(...args: unknown[]): Promise<void> {
        const [id] = validateCallArguments("clipboard.remove", args, REMOVE_ARGUMENTS, { maxArgs: 1 });
        return this.clipboardHistory.remove(id);
    }

    async clear(...args: unknown[]): Promise<void> {
        validateCallArguments("clipboard.clear", args, [], { maxArgs: 0 });
        return this.clipboardHistory.clear();
    }

    get aiVision(): IAiVisionDescriptor {
        return {
            kind: "ClipboardHistory",
            summary: "Stored clipboard history, newest first (not the live OS clipboard).",
            members: CLIPBOARD_MEMBERS,
            help: CLIPBOARD_HELP,
            restricted: () => {
                const availability = getPlatformFeature("clipboard.history");
                return "reason" in availability ? availability.reason : undefined;
            },
            summarize: async () => {
                const snapshot = await this.clipboardHistory.getSnapshot();
                return {
                    kind: "ClipboardHistory",
                    count: snapshot.items.length,
                    revision: snapshot.revision,
                    newestId: snapshot.items[0]?.id ?? null,
                };
            },
        };
    }

    private async readPage(offset: number, limit: number): Promise<{
        revision: number;
        offset: number;
        limit: number;
        total: number;
        items: ClipboardHistoryItem[];
    }> {
        const snapshot: ClipboardHistorySnapshot = await this.clipboardHistory.getSnapshot();
        return {
            revision: snapshot.revision,
            offset,
            limit,
            total: snapshot.items.length,
            items: snapshot.items.slice(offset, offset + limit),
        };
    }
}
