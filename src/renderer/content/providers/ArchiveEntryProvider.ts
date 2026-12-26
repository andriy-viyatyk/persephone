import type { IProvider, IProviderDescriptor, IProviderStat, ProviderWatchDetails } from "../../api/types/io.provider";
import type { IFileStat } from "../../api/types/fs";
import { archiveService } from "../../api/archive-service";
import { fpBasename, isZipBasedArchive } from "../../core/utils/file-path";
import { FileProvider } from "./FileProvider";

/**
 * ArchiveEntryProvider — reads and writes one entry of an archive through `archiveService`, the only writer
 * of an archive. Its stored form stays `file` + `archive` (see `../archive-entry-form`).
 */
export class ArchiveEntryProvider implements IProvider {
    readonly type = "archive-entry";
    readonly restorable = true;
    /** The archive file, not the entry: callers derive folders, watches and links from it. */
    readonly sourceUrl: string;
    readonly displayName: string;
    /** Stat and watch of the archive file. */
    private readonly file: FileProvider;
    private known: { key: string; entry: IFileStat } | undefined;

    constructor(readonly archivePath: string, readonly entryPath: string) {
        this.sourceUrl = archivePath;
        this.displayName = fpBasename(archivePath);
        this.file = new FileProvider(archivePath);
    }

    get writable(): boolean {
        return isZipBasedArchive(this.archivePath);
    }

    async readBinary(options?: { signal?: AbortSignal }): Promise<Buffer> {
        if (options?.signal?.aborted) throw new Error("The archive read was aborted.");
        const data = await archiveService.readFile(this.archivePath, this.entryPath);
        if (options?.signal?.aborted) throw new Error("The archive read was aborted.");
        return data;
    }

    writeBinary(data: Buffer): Promise<void> {
        return archiveService.writeFile(this.archivePath, this.entryPath, data);
    }

    async stat(): Promise<IProviderStat> {
        const archive = await this.file.stat();
        if (!archive.exists) return { exists: false };
        const key = `${archive.mtime}|${archive.size}`;
        if (this.known?.key !== key) {
            // Throws when the archive cannot be read or is damaged: that is not "missing".
            this.known = { key, entry: await archiveService.stat(this.archivePath, this.entryPath) };
        }
        const { entry } = this.known;
        if (!entry.exists || entry.isDirectory) return { exists: false };
        return {
            exists: true,
            size: entry.size,
            mtime: archive.mtime,
            stamp: { mtime: archive.mtime, size: archive.size },
        };
    }

    watch(callback: (event: string, details?: ProviderWatchDetails) => void, label?: string): () => void {
        return this.file.watch(callback, label);
    }

    /** For `clone()` only; a stored pipe keeps the form of the released versions. */
    toDescriptor(): IProviderDescriptor {
        return { type: this.type, config: { archivePath: this.archivePath, entryPath: this.entryPath } };
    }
}
