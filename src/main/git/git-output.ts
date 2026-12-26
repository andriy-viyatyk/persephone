/** stderr then stdout, with the progress text before each `\r` dropped; the last `maxChars` of it. */
export function outputText(maxChars: number, ...streams: Buffer[][]): string {
    return streams
        .map((chunks) => Buffer.concat(chunks).toString("utf8"))
        .join("\n")
        .split("\n")
        .map((line) => {
            const complete = line.replace(/\r$/, "");
            return complete.slice(complete.lastIndexOf("\r") + 1);
        })
        .join("\n")
        .trim()
        .slice(-maxChars);
}

export interface GitTreeEntry {
    mode: string;
    type: string;
    object: string;
    name: string;
}

export interface GitObjectCheck {
    type: string;
    size?: number;
}

/** Split NUL-terminated `-z` output; one trailing terminator is not an element. */
export function parseNulList(output: string): string[] {
    if (!output) return [];
    const values = output.split("\0");
    if (values[values.length - 1] === "") values.pop();
    return values;
}

/** `parseNulList` for output whose every element is terminated: a cut-off list is an error. */
export function requireNulList(output: string): string[] {
    if (output && !output.endsWith("\0")) throw new Error("Git returned a truncated list.");
    return parseNulList(output);
}

/** One `ls-tree -z` record (the output of a single-path query); undefined when there is none. */
export function parseTreeEntry(output: string): GitTreeEntry | undefined {
    const record = output.replace(/\0$/, "");
    if (!record) return undefined;
    const tab = record.indexOf("\t");
    if (tab < 0) throw new Error("Git returned a malformed tree entry.");
    const [mode, type, object] = record.slice(0, tab).split(" ");
    return { mode, type, object, name: record.slice(tab + 1) };
}

/** `cat-file --batch-check` rows (`<oid> <type> [<size>]`, `<oid> missing`), keyed by the object name Git printed. */
export function parseBatchCheck(output: string): Map<string, GitObjectCheck> {
    const objects = new Map<string, GitObjectCheck>();
    for (const line of output.trim().split(/\r?\n/)) {
        if (!line) continue;
        const [oid, type, size] = line.split(" ");
        objects.set(oid, { type, ...(size && /^\d+$/.test(size) ? { size: Number(size) } : {}) });
    }
    return objects;
}

export const GIT_EMPTY_TREE_SHA1 = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
export const GIT_EMPTY_TREE_SHA256 = "6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321";

/** The empty tree id in the same hash format as `objectId` (64 hex characters means SHA-256). */
export function emptyTreeIdFor(objectId: string): string {
    return objectId.length === 64 ? GIT_EMPTY_TREE_SHA256 : GIT_EMPTY_TREE_SHA1;
}
