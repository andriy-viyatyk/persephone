/**
 * The one list of registered toolsets, for all windows. Registration ≡ trust: the tools of a listed folder may run.
 * The list is `<data>/trustedTools.txt`, one folder per line; it is never read from anything inside a toolset.
 */
import path from "node:path";
import type { ToolsetTrustSnapshot } from "../../ipc/api-types";
import { resolvedPathCompareKey } from "../../shared/path-containment";
import { SerialQueue } from "../../shared/serial-queue";
import { JsonFileStore } from "../storage/json-file-store";
import { LockedList } from "../storage/locked-list";
import { openWindows } from "../windows/open-windows";

/** Folder identity: the exact folder, never a parent of it. */
export function toolsetKey(root: string): string {
    return resolvedPathCompareKey(path.resolve(root));
}

/** UTF-8 or UTF-16 with BOM. Throws for anything else, so that the file is kept aside and not rewritten. */
function parseLines(content: Buffer): string[] {
    const encoding = content[0] === 0xff && content[1] === 0xfe ? "utf-16le"
        : content[0] === 0xfe && content[1] === 0xff ? "utf-16be" : "utf-8";
    const text = new TextDecoder(encoding, { fatal: true }).decode(content);
    if (text.includes("\0")) throw new Error("The toolset list is not a text file.");
    return text.split("\n").map((line) => line.trim()).filter((line) => line);
}

const trustStore = new JsonFileStore<string[]>("trustedTools.txt", {
    format: { parse: parseLines, serialize: (lines) => lines.join("\n") },
    validate: (raw) => Array.isArray(raw) ? raw as string[] : null,
    defaultValue: () => [],
    notice: "main.dataResetTrustedToolsets",
});

/** A line that is no absolute path stays in the file and names no toolset. */
const names = (line: string, key: string): boolean => path.isAbsolute(line) && toolsetKey(line) === key;

class ToolsetTrustService {
    /** The lines of the file, as last read or written. */
    private lines: string[] = [];
    private revision = 0;
    private readonly listeners = new Set<() => void>();
    private initialization: Promise<void> | undefined;
    private readonly queue = new SerialQueue();
    private readonly list = new LockedList({
        queue: this.queue,
        read: () => this.readList(),
        published: async () => this.broadcast(),
        lockedMessage: "The list of registered toolsets is locked by another program, so nothing was changed. Close that program and try again.",
    });

    onChange(listener: () => void): void { this.listeners.add(listener); }

    init(): Promise<void> {
        this.initialization ??= this.queue.run(async () => {
            // A locked list answers as empty and is read again later.
            await this.list.ensure();
        }).catch((error: unknown) => {
            this.initialization = undefined; // the next call reads again
            throw error;
        });
        return this.initialization;
    }

    async getSnapshot(): Promise<ToolsetTrustSnapshot> {
        await this.init();
        await this.queue.run(() => this.list.readNow());
        return this.copy();
    }

    /** A list that was never read registers nothing. */
    isRegistered(root: string): boolean {
        if (typeof root !== "string" || !root) return false;
        const key = toolsetKey(root);
        return this.lines.some((line) => names(line, key));
    }

    /** Throws when the list cannot be changed now. */
    async assertWritable(): Promise<void> {
        await this.mutate(() => undefined);
    }

    async trust(root: string): Promise<void> {
        if (typeof root !== "string" || !path.isAbsolute(root) || /[\r\n\0]/.test(root)) throw new Error("Invalid toolset folder.");
        const key = toolsetKey(root);
        await this.mutate((lines) => lines.some((line) => names(line, key)) ? undefined : [...lines, root]);
    }

    /** True when a registration was removed. */
    async revoke(root: string): Promise<boolean> {
        if (typeof root !== "string" || !root) throw new Error("Invalid toolset folder.");
        const key = toolsetKey(root);
        return this.mutate((lines) => {
            const next = lines.filter((line) => !names(line, key));
            return next.length === lines.length ? undefined : next;
        });
    }

    /** `change` returns undefined when nothing changes; then nothing is written. */
    private async mutate(change: (lines: string[]) => string[] | undefined): Promise<boolean> {
        await this.init();
        return this.queue.run(async () => {
            await this.list.require();
            // Read again first, so that a line added by hand is not overwritten.
            if (!await this.readList(true)) throw new Error("The list of registered toolsets cannot be read, so nothing was changed.");
            const next = change([...this.lines]);
            if (!next) return false;
            await trustStore.save(next);
            this.adopt(next, true);
            return true;
        });
    }

    private async readList(publish = false): Promise<boolean> {
        const { status, value } = await trustStore.load();
        if (status === "locked") return false;
        this.adopt(value, publish);
        return true;
    }

    private adopt(lines: string[], publish: boolean): void {
        if (lines.length === this.lines.length && lines.every((line, index) => line === this.lines[index])) return;
        this.lines = lines;
        this.revision++;
        if (publish) this.broadcast();
    }

    private broadcast(): void {
        for (const listener of this.listeners) listener();
        openWindows.send("eToolsetTrustChanged", this.copy());
    }

    private copy(): ToolsetTrustSnapshot {
        const paths = new Map<string, string>();
        for (const line of this.lines) {
            if (!path.isAbsolute(line)) continue;
            const key = toolsetKey(line);
            if (!paths.has(key)) paths.set(key, line);
        }
        return { revision: this.revision, paths: [...paths.values()] };
    }
}

export const toolsetTrustService = new ToolsetTrustService();
