import { decodeBuffer, encodeString } from "../core/utils/text-encoding";
import { fpBasename, fpJoin } from "../core/utils/file-path";
import { fs as appFs } from "./fs";
import { dataWritesIdle, onDataPath, readDataPath, writeDataPath } from "./data-files";

const nodefs = require("fs");

/** The files a page keeps in the cache folder: `{id}.{ext}`, `{id}_{name}.txt` and the folder `{id}/`. */
class EditorCache {
    private readonly protectedIds = new Map<string, number>();

    protectIds(ids: string[]): void {
        for (const id of new Set(ids.filter(Boolean).map((value) => value.toLowerCase()))) {
            this.protectedIds.set(id, (this.protectedIds.get(id) ?? 0) + 1);
        }
    }

    releaseIds(ids: string[]): void {
        for (const id of new Set(ids.filter(Boolean).map((value) => value.toLowerCase()))) {
            const count = this.protectedIds.get(id);
            if (count === undefined) continue;
            if (count === 1) this.protectedIds.delete(id);
            else this.protectedIds.set(id, count - 1);
        }
    }

    isProtected(id: string): boolean {
        const lowerId = id.toLowerCase();
        return [...this.protectedIds.keys()].some((protectedId) =>
            lowerId.startsWith(protectedId)
            && (lowerId.length === protectedId.length
                || lowerId[protectedId.length] === "_"
                || lowerId[protectedId.length] === "."));
    }

    /** Ids whose cache files live in memory only ("session only" pages). An id stays listed for the life of the
     *  window, so a write that arrives after its page closed still cannot reach the disk. */
    private readonly memoryIds = new Set<string>();
    /** Contents of the listed ids, keyed by cache file name. */
    private readonly memory = new Map<string, string>();

    keepInMemory(id: string): void {
        this.memoryIds.add(id.toLowerCase());
    }

    isInMemory(id: string): boolean {
        return this.memoryIds.has(id.toLowerCase());
    }

    private memoryKey(id: string, name?: string): string {
        return (id + (name ? "_" + name : "")).toLowerCase();
    }

    /** Callers `await appFs.wait()` first. */
    filePath(id: string, name?: string): string {
        return appFs.resolveCachePath(`${id}${name ? `_${name}` : ""}.txt`);
    }

    getFile = async (id: string, name?: string): Promise<string | undefined> => {
        // No fallback to the disk for a kept-in-memory id.
        if (this.isInMemory(id)) return this.memory.get(this.memoryKey(id, name));
        await appFs.wait();
        const filePath = this.filePath(id, name);
        const content = await readDataPath(filePath);
        return content && decodeBuffer(content).content;
    };

    saveFile = async (id: string, content: string, name?: string): Promise<void> => {
        await appFs.wait();
        const filePath = this.filePath(id, name);
        // Asked after the wait: the page may have been marked while the path was resolved.
        if (this.isInMemory(id)) {
            this.memory.set(this.memoryKey(id, name), content);
            return;
        }
        await writeDataPath(filePath, encodeString(content));
    };

    deleteFile = async (id: string, name?: string): Promise<void> => {
        if (this.isInMemory(id)) {
            this.memory.delete(this.memoryKey(id, name));
            return;
        }
        await appFs.wait();
        const filePath = this.filePath(id, name);
        if (this.isProtected(id + (name ? "_" + name : ""))) {
            console.debug(`[cache] Skipping protected cache deletion for ${id}`);
            return;
        }
        if (!(await onDataPath(filePath, async () => this.unlink(filePath)))) {
            throw new Error(`Failed to delete cache file: ${fpBasename(filePath)}`);
        }
    };

    private unlink(filePath: string): boolean {
        if (!appFs.fileExistsSync(filePath)) return true;
        try {
            nodefs.unlinkSync(filePath);
            return true;
        } catch {
            return false;
        }
    }

    /** Cache file names owned by `id`: `{id}.txt` and `{id}_{name}.txt`. */
    private filesOf(id: string): string[] {
        const lowerId = id.toLowerCase();
        const root = appFs.resolveCachePath("");
        if (!appFs.fileExistsSync(root)) return [];
        return (nodefs.readdirSync(root) as string[]).filter((file) => {
            const lowerFile = file.toLowerCase();
            return lowerFile.startsWith(lowerId)
                && (lowerFile.length === lowerId.length
                    || lowerFile[lowerId.length] === "_"
                    || lowerFile[lowerId.length] === ".");
        });
    }

    /** Copy every cache file of `fromId`; a temporary file left by a crash and a folder are not copied. */
    copyFiles = async (fromId: string, toId: string): Promise<void> => {
        await appFs.wait();
        await dataWritesIdle();
        const root = appFs.resolveCachePath("");
        for (const file of this.filesOf(fromId)) {
            if (file.endsWith(".tmp")) continue;
            const source = fpJoin(root, file);
            if (!nodefs.statSync(source).isFile()) continue;
            await nodefs.promises.copyFile(source, fpJoin(root, toId + file.slice(fromId.length)));
        }
    };

    /** Drop everything cached for `id`, in memory and on disk. */
    deleteFiles = async (id: string): Promise<void> => {
        if (this.isInMemory(id)) {
            const lowerId = id.toLowerCase();
            for (const key of this.memory.keys()) {
                if (key === lowerId || key.startsWith(lowerId + "_")) this.memory.delete(key);
            }
        }
        await this.deleteDiskFiles(id);
    };

    /** Delete only the files on disk; what a kept-in-memory id holds stays. */
    deleteDiskFiles = async (id: string): Promise<void> => {
        await appFs.wait();
        // A write that is still queued must not bring a file back.
        await dataWritesIdle();
        if (this.isProtected(id)) {
            console.debug(`[cache] Skipping protected cache deletion for ${id}`);
            return;
        }
        const root = appFs.resolveCachePath("");
        for (const file of this.filesOf(id)) {
            if (this.isProtected(file)) continue;
            this.unlink(fpJoin(root, file));
        }
    };
}

export const editorCache = new EditorCache();
