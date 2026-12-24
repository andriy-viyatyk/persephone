/**
 * The one atomic writer and the one "what did the read find" rule for Persephone's data files (US-2465).
 *
 * Pure Node code for the main process and the renderer (never a Web Worker or a board bundle). The `*Sync`
 * functions block the thread and are for the main process only. Importing the module does nothing.
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/** Windows refuses a rename or an open for a moment (virus scanner, indexer, backup tool). */
const RETRY_CODES = new Set(["EPERM", "EACCES", "EBUSY"]);
/** Waits between async attempts: 5 attempts, 400 ms in total. */
const RETRY_DELAYS_MS = [50, 100, 100, 150];
/** Waits between blocking attempts (main only): 5 attempts, 200 ms in total. */
const SYNC_RETRY_DELAYS_MS = [20, 40, 60, 80];
/** fsync errors that mean the data is not stored; any other fsync error is ignored (best effort). */
const FSYNC_FATAL_CODES = new Set(["ENOSPC", "EDQUOT", "EIO"]);
/** Copies of an unreadable file kept beside the original. */
const KEPT_COPIES = 3;
/** Symbolic links followed before a chain counts as a loop. */
const MAX_LINKS = 32;

/** Temporary names of ours: this writer, the draft store, the clipboard index. */
const TEMPORARY_NAMES = [
    /\.\d+\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp$/i,
    /\.[0-9a-f]{8}\.tmp$/i,
    /\.tmp-\d+-\d+$/,
];

export type DataRead<T> =
    | { status: "ok"; value: T }
    /** There is no file. */
    | { status: "missing" }
    /** `parse` threw. */
    | { status: "invalid"; error: unknown; content: Buffer }
    /** The file is there and was not read, so it must not be overwritten. */
    | { status: "locked"; error: unknown };

function errorCode(error: unknown): string {
    if (typeof error !== "object" || error === null || !("code" in error)) return "";
    return typeof error.code === "string" ? error.code : "";
}

function wait(ms: number): Promise<void> {
    return new Promise((resolve) => { setTimeout(resolve, ms); });
}

function sleepSync(ms: number): void {
    try {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
    } catch {
        const end = Date.now() + ms;
        while (Date.now() < end) { /* This thread may not use Atomics.wait. */ }
    }
}

async function withRetry<T>(operation: () => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
        try {
            return await operation();
        } catch (error) {
            if (attempt >= RETRY_DELAYS_MS.length || !RETRY_CODES.has(errorCode(error))) throw error;
            await wait(RETRY_DELAYS_MS[attempt]);
        }
    }
}

function withRetrySync<T>(operation: () => T, retry = true): T {
    for (let attempt = 0; ; attempt++) {
        try {
            return operation();
        } catch (error) {
            if (!retry || attempt >= SYNC_RETRY_DELAYS_MS.length || !RETRY_CODES.has(errorCode(error))) throw error;
            sleepSync(SYNC_RETRY_DELAYS_MS[attempt]);
        }
    }
}

function linkLoop(file: string): Error {
    return Object.assign(new Error(`Too many symbolic links: ${file}`), { code: "ELOOP" });
}

/** The file behind `file` when it is a symbolic link, also when that file does not exist yet. */
async function linkedFile(file: string): Promise<string> {
    let current = file;
    for (let link = 0; link < MAX_LINKS; link++) {
        try {
            if (!(await fs.promises.lstat(current)).isSymbolicLink()) return current;
            current = path.resolve(path.dirname(current), await fs.promises.readlink(current));
        } catch (error) {
            if (errorCode(error) === "ENOENT") return current;
            throw error;
        }
    }
    throw linkLoop(file);
}

function linkedFileSync(file: string): string {
    let current = file;
    for (let link = 0; link < MAX_LINKS; link++) {
        try {
            if (!fs.lstatSync(current).isSymbolicLink()) return current;
            current = path.resolve(path.dirname(current), fs.readlinkSync(current));
        } catch (error) {
            if (errorCode(error) === "ENOENT") return current;
            throw error;
        }
    }
    throw linkLoop(file);
}

function temporaryFor(target: string, suffix: string): string {
    const name = path.basename(target).slice(0, 100); // leave room for the unique part
    return path.join(path.dirname(target), `${name}.${process.pid}.${randomUUID()}${suffix}`);
}

/** `fs.rename`, repeated while Windows refuses it for a moment. */
export function renameWithRetry(from: string, to: string): Promise<void> {
    return withRetry(() => fs.promises.rename(from, to));
}

export function renameWithRetrySync(from: string, to: string): void {
    withRetrySync(() => fs.renameSync(from, to));
}

export async function syncHandle(handle: fs.promises.FileHandle): Promise<void> {
    try {
        await handle.sync();
    } catch (error) {
        if (FSYNC_FATAL_CODES.has(errorCode(error))) throw error;
    }
}

/**
 * Replace the content of `target`, creating its folder. Until the final rename the old file is untouched; on any
 * failure the temporary file is removed and the error is thrown. A symbolic link stays a link.
 */
export async function writeFileAtomic(target: string, data: string | Buffer): Promise<void> {
    const file = await linkedFile(target);
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    const temporary = temporaryFor(file, ".tmp");
    try {
        const handle = await fs.promises.open(temporary, "wx");
        try {
            await handle.writeFile(data);
            await syncHandle(handle);
        } finally {
            await handle.close();
        }
        try {
            await fs.promises.chmod(temporary, (await fs.promises.stat(file)).mode & 0o777);
        } catch { /* A new file, or a file system without modes. */ }
        await renameWithRetry(temporary, file);
    } catch (error) {
        await fs.promises.rm(temporary, { force: true }).catch((): void => undefined);
        throw error;
    }
}

export function writeFileAtomicSync(target: string, data: string | Buffer): void {
    const file = linkedFileSync(target);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temporary = temporaryFor(file, ".tmp");
    try {
        const descriptor = fs.openSync(temporary, "wx");
        try {
            fs.writeFileSync(descriptor, data);
            try {
                fs.fsyncSync(descriptor);
            } catch (error) {
                if (FSYNC_FATAL_CODES.has(errorCode(error))) throw error;
            }
        } finally {
            fs.closeSync(descriptor);
        }
        try {
            fs.chmodSync(temporary, fs.statSync(file).mode & 0o777);
        } catch { /* A new file, or a file system without modes. */ }
        renameWithRetrySync(temporary, file);
    } catch (error) {
        try { fs.rmSync(temporary, { force: true }); } catch { /* Best effort cleanup. */ }
        throw error;
    }
}

/** The target cannot be replaced by a complete new file. Nothing was touched. */
export class NotReplaceableError extends Error {
    constructor(
        /** The file has other hard links, or no file can be created beside it. */
        readonly kind: "hard-links" | "no-sibling",
        readonly failure?: unknown,
    ) {
        super(kind === "hard-links" ? "The file has other hard links." : "No file can be created beside the file.");
        this.name = "NotReplaceableError";
    }
}

/** Make the open file hold exactly `data`, and flush it. */
async function storeAll(handle: fs.promises.FileHandle, data: Buffer): Promise<void> {
    for (let done = 0; done < data.length;) {
        done += (await handle.write(data, done, data.length - done, done)).bytesWritten;
    }
    await handle.truncate(data.length);
    await syncHandle(handle);
}

/**
 * Replace the content of an existing file; a missing `target` throws ENOENT and nothing is created.
 * The new content is built in a sibling that starts as a copy of the file (mode; on Windows also attributes and
 * alternate data streams, such as the downloaded-file mark), then renamed over it. `beforeReplace` runs when the
 * sibling is complete; when it throws, the file is untouched. A symbolic link stays a link. The file is never
 * written in place (a crash would leave it half written): a file with several hard links, or in a folder where no
 * file can be created, throws `NotReplaceableError`.
 * Limits: explicit ACL entries of the file are not copied (the new file inherits the folder's); on Linux the owner
 * becomes the saving user; a crash can leave the temporary file beside the target; a target deleted in the instant
 * between `beforeReplace` and the rename comes back.
 */
export async function replaceExistingFile(
    target: string, data: Buffer, beforeReplace: () => Promise<void>,
): Promise<void> {
    const file = await linkedFile(target);
    if ((await fs.promises.stat(file)).nlink > 1) throw new NotReplaceableError("hard-links");
    const temporary = temporaryFor(file, ".tmp");
    try {
        await fs.promises.copyFile(file, temporary);
    } catch (error) {
        await fs.promises.rm(temporary, { force: true }).catch((): void => undefined);
        if (errorCode(error) === "ENOENT") throw error;
        throw new NotReplaceableError("no-sibling", error);
    }
    try {
        const handle = await fs.promises.open(temporary, "r+"); // "w" fails on a hidden file
        try { await storeAll(handle, data); } finally { await handle.close(); }
        await beforeReplace();
        await renameWithRetry(temporary, file);
    } catch (error) {
        await fs.promises.rm(temporary, { force: true }).catch((): void => undefined);
        throw error;
    }
}

/**
 * Put a new file at `target` without touching the old one until the new one is complete: `stage` writes a sibling
 * file, which is then renamed over the target. Does not flush to disk (the stage does, if it must).
 */
export async function replaceFile(target: string, stage: (temporary: string) => Promise<void>, suffix = ".tmp"): Promise<void> {
    const temporary = temporaryFor(target, suffix);
    try {
        await stage(temporary);
        await renameWithRetry(temporary, target);
    } catch (error) {
        await fs.promises.rm(temporary, { force: true }).catch((): void => undefined);
        throw error;
    }
}

/** Move `source` to `target`, replacing it. On failure both files are left as they were. */
export async function moveFileOver(source: string, target: string): Promise<void> {
    try {
        await renameWithRetry(source, target);
        return;
    } catch (error) {
        if (errorCode(error) !== "EXDEV") throw error;
    }
    await replaceFile(target, async (temporary) => {
        await fs.promises.copyFile(source, temporary, fs.constants.COPYFILE_EXCL);
        const handle = await fs.promises.open(temporary, "r+");
        try { await handle.sync(); } finally { await handle.close(); }
    }, ".part");
    // The new file is in place; a source that cannot be removed is not a failed save.
    await fs.promises.rm(source, { force: true }).catch((): void => undefined);
}

function parsed<T>(content: Buffer, parse: (content: Buffer) => T): DataRead<T> {
    try {
        return { status: "ok", value: parse(content) };
    } catch (error) {
        return { status: "invalid", error, content };
    }
}

function unread<T>(error: unknown): DataRead<T> {
    return errorCode(error) === "ENOENT" ? { status: "missing" } : { status: "locked", error };
}

/** Read and parse a data file. Never writes, moves or throws. */
export async function readDataFile<T>(filePath: string, parse: (content: Buffer) => T): Promise<DataRead<T>> {
    let content: Buffer;
    try {
        content = await withRetry(() => fs.promises.readFile(filePath));
    } catch (error) {
        return unread(error);
    }
    return parsed(content, parse);
}

export function readDataFileSync<T>(
    filePath: string,
    parse: (content: Buffer) => T,
    options?: { retry?: boolean },
): DataRead<T> {
    let content: Buffer;
    try {
        content = withRetrySync(() => fs.readFileSync(filePath), options?.retry ?? true);
    } catch (error) {
        return unread(error);
    }
    return parsed(content, parse);
}

/** `<name>.<UTC time>.bad` beside the file; the names sort by age. */
function copyPath(file: string, time: number): string {
    return `${file}.${new Date(time).toISOString().replace(/[-:.]/g, "")}.bad`;
}

function freeCopyPath(file: string): string {
    let time = Date.now();
    while (fs.existsSync(copyPath(file, time))) time++;
    return copyPath(file, time);
}

/** The names among `names` that are kept copies of `fileName`, oldest first. */
function copiesOf(fileName: string, names: string[]): string[] {
    return names
        .filter((name) => name.startsWith(`${fileName}.`) && /^\d{8}T\d{9}Z\.bad$/.test(name.slice(fileName.length + 1)))
        .sort();
}

/**
 * Move an unreadable file aside and return the copy's full path, only to the caller whose rename succeeded.
 * `undefined`: the file is gone, or it no longer holds `content` (someone else claimed it), so read it again.
 * Throws when the file cannot be read or renamed; treat it as locked.
 */
export async function keepAside(filePath: string, content?: Buffer): Promise<string | undefined> {
    const file = await linkedFile(filePath);
    const copy = freeCopyPath(file);
    try {
        if (content && !content.equals(await withRetry(() => fs.promises.readFile(file)))) return undefined;
        await renameWithRetry(file, copy);
    } catch (error) {
        if (errorCode(error) === "ENOENT") return undefined;
        throw error;
    }
    try {
        const directory = path.dirname(file);
        const copies = copiesOf(path.basename(file), await fs.promises.readdir(directory));
        for (const name of copies.slice(0, -KEPT_COPIES)) await fs.promises.rm(path.join(directory, name), { force: true });
    } catch { /* The file is kept; an old copy that stays is harmless. */ }
    return copy;
}

export function keepAsideSync(filePath: string, content?: Buffer): string | undefined {
    const file = linkedFileSync(filePath);
    const copy = freeCopyPath(file);
    try {
        if (content && !content.equals(withRetrySync(() => fs.readFileSync(file)))) return undefined;
        renameWithRetrySync(file, copy);
    } catch (error) {
        if (errorCode(error) === "ENOENT") return undefined;
        throw error;
    }
    try {
        const directory = path.dirname(file);
        const copies = copiesOf(path.basename(file), fs.readdirSync(directory));
        for (const name of copies.slice(0, -KEPT_COPIES)) fs.rmSync(path.join(directory, name), { force: true });
    } catch { /* The file is kept; an old copy that stays is harmless. */ }
    return copy;
}

/** Delete our temporary files in `directory` (not its subfolders) last written before `olderThan`. Never throws. */
export async function removeStaleTemporaries(directory: string, olderThan: number): Promise<void> {
    let names: string[];
    try {
        names = await fs.promises.readdir(directory);
    } catch {
        return;
    }
    for (const name of names) {
        if (!TEMPORARY_NAMES.some((pattern) => pattern.test(name))) continue;
        const file = path.join(directory, name);
        try {
            const stat = await fs.promises.lstat(file);
            if (stat.isFile() && stat.mtimeMs < olderThan) await fs.promises.rm(file, { force: true });
        } catch { /* In use or already gone. */ }
    }
}
