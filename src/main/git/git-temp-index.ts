import fs from "node:fs/promises";
import path from "node:path";

let counter = 0;

/** A unique sibling of `index` for a short-lived temporary index: `<index>.<pid>.<time>.<counter>.<purpose>`. */
export function tempIndexPath(index: string, purpose: string): string {
    counter += 1;
    return `${index}.${process.pid}.${Date.now()}.${counter}.${purpose}`;
}

/**
 * Run `fn` with a temporary index file next to `index`. The parent folder is created first; the temporary file is
 * removed afterwards, whether `fn` returns or throws (a callback that renamed it into place leaves nothing to remove).
 */
export async function withTempIndex<T>(index: string, purpose: string, fn: (tempPath: string) => Promise<T>): Promise<T> {
    const tempPath = tempIndexPath(index, purpose);
    await fs.mkdir(path.dirname(index), { recursive: true });
    try { return await fn(tempPath); }
    finally { await fs.rm(tempPath, { force: true }).catch((): undefined => undefined); }
}
