/**
 * Archive Service — read/write files inside archives.
 *
 * Reading uses libarchive-wasm (supports ZIP, RAR, 7z, TAR, etc.).
 * Writing uses jszip (ZIP-based formats only).
 *
 * All operations go through a per-archive sequential queue. This service is the only writer of an archive
 * entry: every write runs through `rewrite`, alone per archive (all windows, by a Web Lock), and leaves the
 * archive either fully written or unchanged. Reads take no window lock.
 *
 * This module uses `require("fs")` directly (documented exception) because
 * it is the low-level provider that fs.ts routes archive paths to — using
 * fs.ts would create a circular dependency.
 */

const nodefs = require("fs") as typeof import("fs");

import type { IFileStat, IDirEntry } from "./types/fs";
import { isZipBasedArchive, fpBasename, fpResolve, fpDirname, fpNormalizeForCompare } from "../core/utils/file-path";
import type { LibarchiveWasm } from "libarchive-wasm";
import type JSZip from "jszip";
import { underWindowLock } from "../core/utils/window-lock";
import { NotReplaceableError, replaceExistingFile } from "../../shared/node/durable-file";
import { t } from "../../shared/i18n/t";
import { errMessage } from "../../shared/utils";
import { KeyedSerialQueue } from "../../shared/serial-queue";
import { isKeyInside } from "../../shared/path-containment";

// =============================================================================
// Types
// =============================================================================

export interface ArchiveEntry {
    /** Inner path (e.g., "word/document.xml") — always forward slashes */
    path: string;
    /** True if this is a directory entry */
    isDirectory: boolean;
    /** Uncompressed size in bytes (0 for directories) */
    size: number;
    /** Last modified time (ms since epoch) */
    mtime: number;
}

// =============================================================================
// ZIP load and generate for writing
// =============================================================================

const strictUtf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** A ZIP ends with an end record ("PK\x05\x06"), inside the last 22 + 65535 (comment) bytes. */
const END_RECORD = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
const END_RECORD_SPAN = 65557;

/** The errors of a file that is read-only, locked, or open in another program. */
const IN_USE_CODES = new Set(["EPERM", "EACCES", "EBUSY"]);

/** Load a ZIP that will be written back. Refuses names or comments that the rewrite would damage. */
export async function loadZipForWrite(data: Buffer, archivePath: string): Promise<JSZip> {
    const JSZipLibrary = (await import("jszip")).default;
    return JSZipLibrary.loadAsync(data, {
        decodeFileName: (bytes) => {
            try {
                return strictUtf8.decode(bytes as Uint8Array);
            } catch {
                throw new Error(t("editors.archiveNamesNotUtf8", { name: fpBasename(archivePath) }));
            }
        },
    });
}

export function generateZip(zip: JSZip): Promise<Buffer> {
    return zip.generateAsync({
        type: "nodebuffer",
        compression: "DEFLATE",
        compressionOptions: { level: 6 },
    });
}

/** `error` of opening or replacing the archive, with a readable message when the file is in use. */
function writeFailure(archivePath: string, error: unknown): unknown {
    if (error instanceof NotReplaceableError) {
        const reason = error.kind === "hard-links" ? t("editors.archiveHasHardLinks") : errMessage(error.failure);
        return new Error(t("editors.archiveNotReplaceable", { name: fpBasename(archivePath), reason }));
    }
    if (!IN_USE_CODES.has((error as NodeJS.ErrnoException).code ?? "")) return error;
    return new Error(t("editors.archiveInUse", { name: fpBasename(archivePath), reason: errMessage(error) }));
}

function damaged(archivePath: string): Error {
    return new Error(t("editors.archiveDamaged", { name: fpBasename(archivePath) }));
}

// =============================================================================
// ArchiveService
// =============================================================================

class ArchiveService {
    private static readonly REWRITE_ATTEMPTS = 3;

    private readonly queues = new KeyedSerialQueue();
    private wasmModule: LibarchiveWasm | null = null;

    // ── WASM Module ──────────────────────────────────────────────────────

    private async getWasmModule(): Promise<LibarchiveWasm> {
        if (!this.wasmModule) {
            const { libarchiveWasm } = await import("libarchive-wasm");
            // Load WASM binary from assets folder via app-asset:// scheme.
            // Vite dev server can't serve .wasm with correct MIME type via import(),
            // so we fetch the binary and pass it directly.
            const response = await fetch("app-asset://libarchive/libarchive.wasm");
            const wasmBinary = await response.arrayBuffer();
            this.wasmModule = await libarchiveWasm({ wasmBinary });
        }
        return this.wasmModule;
    }

    // ── Reading (libarchive-wasm) ────────────────────────────────────────

    /** Read all entries from an archive (single-pass sequential scan). */
    private async readAllEntries(archivePath: string): Promise<ArchiveEntry[]> {
        const { ArchiveReader } = await import("libarchive-wasm");
        const mod = await this.getWasmModule();
        const data = nodefs.readFileSync(archivePath); // outside the try: ENOENT and EBUSY stay as they are
        let reader: InstanceType<typeof ArchiveReader> | undefined;
        try {
            reader = new ArchiveReader(mod, new Int8Array(data.buffer, data.byteOffset, data.byteLength));
            const entries: ArchiveEntry[] = [];
            for (const entry of reader.entries()) {
                let entryPath = entry.getPathname();
                const isDir = entry.getFiletype() === "Directory";
                // Normalize: strip trailing slash from directory paths
                if (isDir && entryPath.endsWith("/")) {
                    entryPath = entryPath.slice(0, -1);
                }
                entries.push({
                    path: entryPath,
                    isDirectory: isDir,
                    size: entry.getSize() ?? 0,
                    mtime: entry.getModificationTime() ?? 0,
                });
            }
            return entries;
        } catch {
            throw damaged(archivePath);
        } finally {
            reader?.free();
        }
    }

    /** libarchive answers "no entries" for some cut files: a ZIP without its end record cannot be judged. */
    private assertCompleteZip(archivePath: string): void {
        if (!isZipBasedArchive(archivePath)) return;
        const descriptor = nodefs.openSync(archivePath, "r");
        try {
            const size = nodefs.fstatSync(descriptor).size;
            const tail = Buffer.alloc(Math.min(size, END_RECORD_SPAN));
            nodefs.readSync(descriptor, tail, 0, tail.length, size - tail.length);
            if (!tail.includes(END_RECORD)) throw damaged(archivePath);
        } finally {
            nodefs.closeSync(descriptor);
        }
    }

    /** Read a single file's contents from an archive. */
    private async readEntryData(archivePath: string, innerPath: string): Promise<Buffer> {
        const { ArchiveReader } = await import("libarchive-wasm");
        const mod = await this.getWasmModule();
        const data = nodefs.readFileSync(archivePath);
        const reader = new ArchiveReader(mod, new Int8Array(data.buffer, data.byteOffset, data.byteLength));
        try {
            for (const entry of reader.entries()) {
                if (entry.getPathname() === innerPath || entry.getPathname() === innerPath + "/") {
                    const content = entry.readData();
                    if (!content) return Buffer.alloc(0);
                    return Buffer.from(content.buffer, content.byteOffset, content.byteLength);
                }
            }
            throw new Error(`File not found in archive: ${innerPath}`);
        } finally {
            reader.free();
        }
    }

    // ── Writing (jszip, ZIP-only) ────────────────────────────────────────

    /** The only write of an archive entry: alone per archive (all windows); fully written or unchanged. */
    private rewrite(archivePath: string, change: (zip: JSZip) => void | Promise<void>): Promise<void> {
        return this.enqueue(archivePath, () => underWindowLock(
            `persephone:archive:${fpNormalizeForCompare(archivePath)}`, async () => {
                this.assertZipFormat(archivePath);
                // Refuse a missing, locked or read-only archive before anything is built.
                try {
                    await (await nodefs.promises.open(archivePath, "r+")).close();
                } catch (error) {
                    throw writeFailure(archivePath, error);
                }
                for (let attempt = 1; ; attempt++) {
                    const before = await this.fileStamp(archivePath);
                    const zip = await loadZipForWrite(await nodefs.promises.readFile(archivePath), archivePath);
                    await change(zip);
                    const output = await generateZip(zip);
                    let changed = false;
                    try {
                        await replaceExistingFile(archivePath, output, async () => {
                            changed = before !== await this.fileStamp(archivePath);
                            if (changed) throw new Error("The archive changed during the save.");
                        });
                        return;
                    } catch (error) {
                        if (!changed) throw writeFailure(archivePath, error);
                        if (attempt < ArchiveService.REWRITE_ATTEMPTS) continue;
                        throw new Error(t("editors.archiveKeepsChanging", { name: fpBasename(archivePath) }), { cause: error });
                    }
                }
            }));
    }

    private async fileStamp(archivePath: string): Promise<string> {
        const stats = await nodefs.promises.stat(archivePath); // ENOENT: the archive is gone, never create it
        return `${stats.mtimeMs}|${stats.size}|${stats.ino}`;
    }

    /** Throw if the archive is not a ZIP-based format. */
    private assertZipFormat(archivePath: string): void {
        if (!isZipBasedArchive(archivePath)) {
            throw new Error(`Write operations are only supported for ZIP-based archives: ${archivePath}`);
        }
    }

    // ── Public API ───────────────────────────────────────────────────────

    /** List all entries in an archive. */
    async listEntries(archivePath: string): Promise<ArchiveEntry[]> {
        return this.enqueue(archivePath, () => this.readAllEntries(archivePath));
    }

    /**
     * Extract every entry of an archive into `targetDir` in a single pass (open once,
     * write each entry). Guards against zip-slip — entries resolving outside `targetDir`
     * are rejected. Creates parent directories as needed.
     */
    async extractTo(archivePath: string, targetDir: string): Promise<void> {
        return this.enqueue(archivePath, async () => {
            const { ArchiveReader } = await import("libarchive-wasm");
            const mod = await this.getWasmModule();
            const data = nodefs.readFileSync(archivePath);
            const reader = new ArchiveReader(mod, new Int8Array(data.buffer, data.byteOffset, data.byteLength));
            const rootKey = fpNormalizeForCompare(targetDir);
            try {
                nodefs.mkdirSync(targetDir, { recursive: true });
                for (const entry of reader.entries()) {
                    let entryPath = entry.getPathname();
                    const isDir = entry.getFiletype() === "Directory";
                    if (isDir && entryPath.endsWith("/")) entryPath = entryPath.slice(0, -1);
                    if (!entryPath || entryPath === ".") continue;

                    const dest = fpResolve(targetDir, entryPath);
                    const destKey = fpNormalizeForCompare(dest);
                    // zip-slip: dest must be inside targetDir (equal or under it)
                    if (!isKeyInside(rootKey, destKey)) {
                        throw new Error(`Unsafe archive entry (zip-slip): ${entryPath}`);
                    }
                    if (isDir) {
                        nodefs.mkdirSync(dest, { recursive: true });
                    } else {
                        nodefs.mkdirSync(fpDirname(dest), { recursive: true });
                        const content = entry.readData();
                        const buf = content
                            ? Buffer.from(content.buffer, content.byteOffset, content.byteLength)
                            : Buffer.alloc(0);
                        nodefs.writeFileSync(dest, buf);
                    }
                }
            } finally {
                reader.free();
            }
        });
    }

    /** List immediate children of a directory inside an archive. */
    async listDir(archivePath: string, innerDir: string): Promise<IDirEntry[]> {
        return this.enqueue(archivePath, async () => {
            const allEntries = await this.readAllEntries(archivePath);
            if (allEntries.length === 0) this.assertCompleteZip(archivePath);
            const prefix = innerDir ? innerDir.replace(/\/$/, "") + "/" : "";
            const seen = new Map<string, boolean>(); // name → isDirectory

            for (const entry of allEntries) {
                if (!entry.path.startsWith(prefix)) continue;
                const remainder = entry.path.slice(prefix.length);
                if (!remainder) continue; // the directory entry itself

                const slashIdx = remainder.indexOf("/");
                if (slashIdx === -1) {
                    // Direct child file or leaf directory
                    seen.set(remainder, entry.isDirectory);
                } else {
                    // Direct child folder (take first segment)
                    const folderName = remainder.slice(0, slashIdx);
                    if (!seen.has(folderName)) {
                        seen.set(folderName, true);
                    }
                }
            }

            const entries: IDirEntry[] = [];
            for (const [name, isDirectory] of seen) {
                entries.push({ name, isDirectory });
            }
            entries.sort((a, b) => {
                if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
                return a.name.localeCompare(b.name);
            });
            return entries;
        });
    }

    /** Read a file from inside an archive. Returns raw Buffer. */
    async readFile(archivePath: string, innerPath: string): Promise<Buffer> {
        return this.enqueue(archivePath, () => this.readEntryData(archivePath, innerPath));
    }

    /** Write a file into a ZIP archive (read → replace → write back). */
    writeFile(archivePath: string, innerPath: string, content: Buffer): Promise<void> {
        return this.rewrite(archivePath, (zip) => { zip.file(innerPath, content); });
    }

    /** Check if a file or directory exists inside an archive. */
    async exists(archivePath: string, innerPath: string): Promise<boolean> {
        return this.enqueue(archivePath, async () => {
            if (!nodefs.existsSync(archivePath)) return false;
            const allEntries = await this.readAllEntries(archivePath);
            return allEntries.some(e =>
                e.path === innerPath
                || e.path === innerPath + "/"
                || e.path.startsWith(innerPath + "/"),
            );
        });
    }

    /** Delete a file from inside a ZIP archive. */
    deleteFile(archivePath: string, innerPath: string): Promise<void> {
        return this.rewrite(archivePath, (zip) => {
            zip.remove(innerPath);
        });
    }

    /** Rename a file or folder inside a ZIP archive. */
    renameFile(archivePath: string, oldInnerPath: string, newInnerPath: string): Promise<void> {
        return this.rewrite(archivePath, async (zip) => {
            const file = zip.file(oldInnerPath);
            if (file) {
                const content = await file.async("nodebuffer");
                zip.file(newInnerPath, content, { date: file.date });
                zip.remove(oldInnerPath);
            } else {
                const oldPrefix = oldInnerPath.endsWith("/") ? oldInnerPath : oldInnerPath + "/";
                const newPrefix = newInnerPath.endsWith("/") ? newInnerPath : newInnerPath + "/";
                const entriesToMove: { path: string; file: any }[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
                zip.forEach((relativePath: string, zipFile: any) => { // eslint-disable-line @typescript-eslint/no-explicit-any
                    if (relativePath === oldPrefix || relativePath.startsWith(oldPrefix)) {
                        entriesToMove.push({ path: relativePath, file: zipFile });
                    }
                });
                for (const entry of entriesToMove) {
                    const suffix = entry.path.slice(oldPrefix.length);
                    const renamedPath = newPrefix + suffix;
                    if (entry.file.dir) {
                        zip.file(renamedPath, "", { dir: true, date: entry.file.date });
                    } else {
                        const content = await entry.file.async("nodebuffer");
                        zip.file(renamedPath, content, { date: entry.file.date });
                    }
                    zip.remove(entry.path);
                }
            }
        });
    }

    /** Create an empty directory entry inside a ZIP archive. */
    mkdir(archivePath: string, innerPath: string): Promise<void> {
        return this.rewrite(archivePath, (zip) => {
            const dirPath = innerPath.endsWith("/") ? innerPath : innerPath + "/";
            zip.file(dirPath, "", { dir: true });
        });
    }

    /** Remove a directory and all its contents from a ZIP archive. */
    removeDir(archivePath: string, innerPath: string): Promise<void> {
        return this.rewrite(archivePath, (zip) => {
            const prefix = innerPath.endsWith("/") ? innerPath : innerPath + "/";
            const toRemove: string[] = [];
            zip.forEach((relativePath: string) => {
                if (relativePath === prefix || relativePath.startsWith(prefix)) {
                    toRemove.push(relativePath);
                }
            });
            if (zip.file(innerPath)) {
                toRemove.push(innerPath);
            }
            for (const p of toRemove) {
                zip.remove(p);
            }
        });
    }

    /** Get metadata for a file inside an archive. */
    async stat(archivePath: string, innerPath: string): Promise<IFileStat> {
        return this.enqueue(archivePath, async () => {
            if (!nodefs.existsSync(archivePath)) {
                return { size: 0, mtime: 0, exists: false, isDirectory: false };
            }
            const allEntries = await this.readAllEntries(archivePath);

            // Exact match
            const exact = allEntries.find(e => e.path === innerPath);
            if (exact) {
                return {
                    size: exact.size,
                    mtime: exact.mtime,
                    exists: true,
                    isDirectory: exact.isDirectory,
                };
            }

            // Implicit directory (has children under this prefix)
            const dirPrefix = innerPath.endsWith("/") ? innerPath : innerPath + "/";
            const hasChildren = allEntries.some(e => e.path.startsWith(dirPrefix));
            if (hasChildren) {
                return { size: 0, mtime: 0, exists: true, isDirectory: true };
            }

            this.assertCompleteZip(archivePath);
            return { size: 0, mtime: 0, exists: false, isDirectory: false };
        });
    }

    // ── Private ──────────────────────────────────────────────────────────

    /**
     * Sequential promise queue per archive file.
     * Ensures no concurrent operations on the same archive.
     */
    private enqueue<T>(archivePath: string, fn: () => Promise<T>): Promise<T> {
        return this.queues.run(fpNormalizeForCompare(archivePath), fn);
    }
}

export const archiveService = new ArchiveService();
