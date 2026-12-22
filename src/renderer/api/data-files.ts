import { replaceFile, readDataFile, writeFileAtomic } from "../../shared/node/durable-file";
import { KeyedSerialQueue } from "../../shared/serial-queue";
import { fpDirname, fpNormalizeForCompare } from "../core/utils/file-path";

const nodefs = require("fs");

/** The longest a closing window waits for its data files. */
const FLUSH_LIMIT_MS = 10_000;

/** One queue per data file: reads, writes and deletes of one file happen in call order. */
const queue = new KeyedSerialQueue();
const flushers = new Set<() => Promise<void>>();

/**
 * Any task on a data file (delete, prepare, read and merge and write), in the file's queue. A task must not
 * call `writeDataPath` or `readDataPath` for its own path: it would wait for itself.
 */
export function onDataPath<T>(filePath: string, task: () => Promise<T>): Promise<T> {
    return queue.run(fpNormalizeForCompare(filePath), task);
}

/** Atomic write, queued per path. */
export function writeDataPath(filePath: string, data: Buffer | string): Promise<void> {
    return onDataPath(filePath, () => writeFileAtomic(filePath, data));
}

/** Queued read. `undefined`: there is no file. Throws when the file is there and cannot be read. */
export function readDataPath(filePath: string): Promise<Buffer | undefined> {
    return onDataPath(filePath, async () => {
        const read = await readDataFile(filePath, (content) => content);
        if (read.status === "ok") return read.value;
        if (read.status === "missing") return undefined;
        throw read.error;
    });
}

/**
 * Copy `source` to `destination`. A copy over an existing file is staged beside it, so a failed copy keeps the old
 * one. A new name is copied directly: no temporary file shows up in the user's folder.
 */
export async function copyFileOver(source: string, destination: string): Promise<void> {
    if (nodefs.existsSync(destination)) {
        await replaceFile(destination, (temporary) => nodefs.promises.copyFile(source, temporary));
        return;
    }
    nodefs.mkdirSync(fpDirname(destination), { recursive: true });
    nodefs.copyFileSync(source, destination);
}

/** For a store with a change that still waits in a timer. Returns the unregister function. */
export function registerDataFlusher(flush: () => Promise<void>): () => void {
    flushers.add(flush);
    return () => { flushers.delete(flush); };
}

/** Resolves when no data write is running or queued. Does not run the flushers. */
export function dataWritesIdle(): Promise<void> {
    return queue.drain();
}

/** Save what is waiting, then wait for the writes. Never rejects and gives up after a limit. */
export async function flushDataFiles(): Promise<void> {
    const flushed = (async () => {
        await Promise.allSettled([...flushers].map(async (flush) => flush()));
        await queue.drain();
    })();
    let limit: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
        flushed,
        new Promise<void>((resolve) => { limit = setTimeout(resolve, FLUSH_LIMIT_MS); }),
    ]).finally(() => clearTimeout(limit));
}
