import { isGitObjectId } from "../../shared/git-object-id";
import { parseBatchCheck } from "../git/git-output";
import { runGit, runGitCatFileBinary, type GitTarget } from "../git/git-runner";

export interface TreeEntry {
    readonly mode: string;
    readonly objectId: string;
    readonly name: string;
}

export interface CatalogManifestBatchPolicy {
    readonly manifestFile: string;
    readonly maxManifestBytes: number;
}

export function parseTreeDiffOutput(output: string, emptyTree: string, expectedTrees: string[]): Map<string, TreeEntry[]> {
    const entriesByTree = new Map<string, TreeEntry[]>();
    let offset = 0;
    for (const expectedTree of expectedTrees) {
        const headerEnd = output.indexOf("\n", offset);
        if (headerEnd < 0) throw new Error("Git returned a truncated tree diff header.");
        const header = output.slice(offset, headerEnd).replace(/\r$/, "");
        if (header !== `${emptyTree} ${expectedTree}`) throw new Error("Git returned a tree diff for an unexpected tree.");
        offset = headerEnd + 1;
        const entries: TreeEntry[] = [];
        while (offset < output.length && !output.startsWith(`${emptyTree} `, offset)) {
            const metadataEnd = output.indexOf("\0", offset);
            const pathEnd = metadataEnd < 0 ? -1 : output.indexOf("\0", metadataEnd + 1);
            if (metadataEnd < 0 || pathEnd < 0) throw new Error("Git returned a malformed NUL-framed tree diff.");
            const fields = output.slice(offset, metadataEnd).split(" ");
            if (fields.length !== 5 || !/^:[0-7]{6}$/.test(fields[0]) || !/^[0-7]{6}$/.test(fields[1])
                || !isGitObjectId(fields[2]) || !isGitObjectId(fields[3]) || !/^[A-Z][0-9]*$/i.test(fields[4])) {
                throw new Error("Git returned a malformed tree diff entry.");
            }
            entries.push({ mode: fields[1], objectId: fields[3], name: output.slice(metadataEnd + 1, pathEnd) });
            offset = pathEnd + 1;
        }
        entriesByTree.set(expectedTree, entries);
    }
    if (offset !== output.length) throw new Error("Git returned trailing data after the tree diff.");
    return entriesByTree;
}

export function parseCatalogTreeChecks(output: string, requests: string[], entryLabel: string): ({ treeHash: string } | { error: string })[] {
    const lines = output.split("\n");
    if (lines[lines.length - 1] === "") lines.pop();
    if (lines.length !== requests.length) throw new Error(`Git returned an incomplete ${entryLabel} tree lookup.`);
    return lines.map((line, index) => {
        const normalized = line.replace(/\r$/, "");
        if (normalized === `${requests[index]} missing` || normalized.endsWith(" missing")) return { error: `${entryLabel} path is missing.` };
        const [objectId, type, ...extra] = normalized.split(" ");
        if (extra.length || !isGitObjectId(objectId) || !type) throw new Error(`Git returned a malformed ${entryLabel} tree lookup.`);
        if (type !== "tree") return { error: `${entryLabel} path does not resolve to a tree.` };
        return { treeHash: objectId };
    });
}

const STRICT_UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function decodeManifest(content: Uint8Array): string | undefined {
    try { return STRICT_UTF8.decode(content); } catch { return undefined; }
}

function parseManifestBatch(bytes: Buffer, objectIds: string[]): Map<string, Buffer> {
    const contents = new Map<string, Buffer>();
    let offset = 0;
    for (const objectId of objectIds) {
        const headerEnd = bytes.indexOf(0x0a, offset);
        if (headerEnd < 0) throw new Error("Git returned a truncated cat-file batch header.");
        const fields = bytes.toString("ascii", offset, headerEnd).split(" ");
        if (fields.length !== 3 || fields[0].toLowerCase() !== objectId.toLowerCase() || fields[1] !== "blob" || !/^\d+$/.test(fields[2])) {
            throw new Error("Git returned a mismatched cat-file batch header.");
        }
        const size = Number(fields[2]);
        const contentStart = headerEnd + 1;
        const contentEnd = contentStart + size;
        if (contentEnd >= bytes.length || bytes[contentEnd] !== 0x0a) throw new Error("Git returned a cat-file batch with inconsistent object sizes.");
        contents.set(objectId, bytes.subarray(contentStart, contentEnd));
        offset = contentEnd + 1;
    }
    if (offset !== bytes.length) throw new Error("Git returned trailing data after the cat-file batch.");
    return contents;
}

export async function readCatalogManifestTexts(
    target: GitTarget,
    repository: string,
    objectIds: string[],
    policy: CatalogManifestBatchPolicy,
): Promise<{ texts: Map<string, string>; errors: Map<string, string> }> {
    const uniqueIds = [...new Set(objectIds)];
    const texts = new Map<string, string>();
    const errors = new Map<string, string>();
    if (uniqueIds.length === 0) return { texts, errors };

    const checks = parseBatchCheck(await runGit(target, ["cat-file", "--batch-check"], { noLazyFetch: true, input: `${uniqueIds.join("\n")}\n` }));
    const availableIds: string[] = [];
    const label = policy.manifestFile;
    for (const objectId of uniqueIds) {
        const object = checks.get(objectId);
        if (object?.type !== "blob" || object.size === undefined) errors.set(objectId, `${label} blob is unavailable locally.`);
        else if (object.size > policy.maxManifestBytes) errors.set(objectId, `${label} exceeds the ${policy.maxManifestBytes / (1024 * 1024)} MiB size limit.`);
        else availableIds.push(objectId);
    }
    if (availableIds.length === 0) return { texts, errors };

    let contents: Map<string, Buffer>;
    try {
        contents = parseManifestBatch(await runGitCatFileBinary(repository, ["--batch"], { noLazyFetch: true, input: `${availableIds.join("\n")}\n` }), availableIds);
    } catch {
        contents = new Map();
        for (const objectId of availableIds) contents.set(objectId, await runGitCatFileBinary(repository, ["blob", objectId], { noLazyFetch: true }));
    }
    for (const [objectId, content] of contents) {
        const text = decodeManifest(content);
        if (text === undefined) errors.set(objectId, `${label} is not valid UTF-8.`);
        else texts.set(objectId, text);
    }
    return { texts, errors };
}
