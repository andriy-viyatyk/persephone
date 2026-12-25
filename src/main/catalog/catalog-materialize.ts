import { createHash } from "node:crypto";
import type { Stats } from "node:fs";
import path from "node:path";
import { CATALOG_CHECKOUT_REFUSED, CATALOG_FILES_PARTIAL, CATALOG_OBJECT_MISSING } from "../../shared/catalog/catalog-error";
import { codedError } from "../../shared/coded-error";
import { pathsAreCaseInsensitive } from "../../shared/platform";
import { errMessage } from "../../shared/utils";
import { emptyTreeIdFor, parseBatchCheck, parseNulList } from "../git/git-output";
import { gitErrorOutput, gitTransferLimits, runGit, runGitCatFileBinary } from "../git/git-runner";
import { withTempIndex } from "../git/git-temp-index";
import { originalFs } from "../os/original-fs";
import type { MappedCatalogCheckout } from "./catalog-checkout";
import { clearAbandonedLocks } from "./catalog-index-store";
import { assertNoItemLinks, lookUpItemPath, type ItemLookUp } from "./catalog-item-links";
import type { CatalogOperation } from "./catalog-operations";
import { fetchRepositoryBlobs } from "./catalog-repository";

export interface MaterializeRequest {
    /** The tree in the folder now; absent for an install. */
    from?: string;
    to: string;
    /** `restore` overwrites local changes (`--reset`); it has no put-back, because it can be repeated. */
    mode: "install" | "switch" | "restore";
    /** Never fetch a missing blob. */
    localOnly?: boolean;
    operation?: CatalogOperation;
    /** Runs when nothing can refuse the change any more. Resolves `true` when it made the item folder. */
    beforeApply?: () => Promise<boolean | void>;
    /** A failure here puts the files back. */
    afterApply?: () => Promise<void>;
}

interface TreeChange {
    path: string;
    oldMode: string;
    newMode: string;
    oldId: string;
    newId: string;
    status: string;
}

const DRY_RUN_REFUSAL = /not uptodate|would be (overwritten|removed)|would lose untracked/i;

/** A gitlink (a commit id, an empty folder) has no blob. */
const isFileMode = (mode: string): boolean => mode === "100644" || mode === "100755" || mode === "120000";

const caseKey = (relative: string): string => pathsAreCaseInsensitive ? relative.toLowerCase() : relative;

async function treeChanges(repo: string, from: string, to: string): Promise<TreeChange[]> {
    const fields = parseNulList(await runGit({ repo }, ["diff-tree", "-r", "-z", "--no-renames", from, to], { noLazyFetch: true }));
    const changes: TreeChange[] = [];
    for (let index = 0; index + 1 < fields.length; index += 2) {
        const [oldMode, newMode, oldId, newId, status] = fields[index].slice(1).split(" ");
        changes.push({ path: fields[index + 1], oldMode, newMode, oldId, newId, status });
    }
    return changes;
}

async function missingObjects(repo: string, ids: string[]): Promise<string[]> {
    if (!ids.length) return [];
    const checks = parseBatchCheck(await runGit({ repo }, ["cat-file", "--batch-check"], { noLazyFetch: true, input: `${ids.join("\n")}\n` }));
    return ids.filter((id) => checks.get(id)?.type === "missing");
}

/** For the steps after a failure: what cannot be read is left alone. */
const lookUp = (root: string, relative: string): Promise<ItemLookUp> =>
    lookUpItemPath(root, relative).catch((): ItemLookUp => ({ kind: "blocked" }));

/** The bytes Git would hash: a file's content or a link's target; `undefined` for anything else. */
async function contentOf(filePath: string, stats: Stats): Promise<Buffer | undefined> {
    try {
        if (stats.isSymbolicLink()) return Buffer.from(await originalFs.promises.readlink(filePath), "utf8");
        if (stats.isFile()) return await originalFs.promises.readFile(filePath);
    } catch { /* unreadable: the content is unknown */ }
    return undefined;
}

function blobId(content: Buffer, likeId: string): string {
    return createHash(likeId.length === 64 ? "sha256" : "sha1").update(`blob ${content.length}\0`).update(content).digest("hex");
}

export async function blobIdOnDisk(filePath: string, stats: Stats, likeId: string): Promise<string | undefined> {
    const content = await contentOf(filePath, stats);
    return content && blobId(content, likeId);
}

/** The release's blob, or the start of it: a write that Git did not finish. */
async function isFromRelease(repo: string, content: Buffer, id: string): Promise<boolean> {
    if (blobId(content, id) === id) return true;
    const blob = await runGitCatFileBinary(repo, ["blob", id], { noLazyFetch: true, maxOutputBytes: Number.POSITIVE_INFINITY });
    return content.length < blob.length && blob.subarray(0, content.length).equals(content);
}

/** An adopted ZIP install has the files but not their blobs: take those from the folder. */
async function storeFilesAsBlobs(target: MappedCatalogCheckout, paths: string[]): Promise<void> {
    const files: string[] = [];
    for (const relative of paths) {
        const found = await lookUp(target.root, relative);
        if (found.kind === "present" && found.stats.isFile()) files.push(found.path);
    }
    if (!files.length) return;
    await runGit({ repo: target.repo }, ["hash-object", "-w", "--no-filters", "--stdin-paths"], { noLazyFetch: true, input: `${files.join("\n")}\n` })
        .catch((error: unknown) => console.warn(`[catalog checkout] files not stored: ${errMessage(error)}`));
}

/** Every blob the change and its put-back need, before the folder is touched. */
async function prepareBlobs(target: MappedCatalogCheckout, changes: TreeChange[], request: MaterializeRequest): Promise<void> {
    const { repo } = target;
    const signal = request.operation?.signal;
    const unique = (ids: string[]) => [...new Set(ids)];
    const newIds = unique(changes.filter((change) => isFileMode(change.newMode)).map((change) => change.newId));
    let missingOld = request.mode === "switch"
        ? await missingObjects(repo, unique(changes.filter((change) => isFileMode(change.oldMode)).map((change) => change.oldId)))
        : [];
    if (missingOld.length) {
        const wanted = new Set(missingOld);
        await storeFilesAsBlobs(target, changes.filter((change) => wanted.has(change.oldId)).map((change) => change.path));
        missingOld = await missingObjects(repo, missingOld);
    }
    let missingNew = await missingObjects(repo, newIds);
    if (missingNew.length && request.mode === "restore") {
        const wanted = new Set(missingNew);
        await storeFilesAsBlobs(target, changes.filter((change) => wanted.has(change.newId)).map((change) => change.path));
        missingNew = await missingObjects(repo, missingNew);
    }
    const fetch = (ids: string[]) => fetchRepositoryBlobs({ repo }, ids, { ...gitTransferLimits(repo), signal });
    if (missingNew.length) {
        if (request.localOnly) throw codedError(CATALOG_OBJECT_MISSING, "A file of this version is not in the local repository.");
        await fetch(missingNew);
    }
    if (missingOld.length && !request.localOnly) {
        await fetch(missingOld).catch((error: unknown) => {
            signal?.throwIfAborted();
            console.warn(`[catalog checkout] old files not fetched: ${errMessage(error)}`);
        });
    }
}

/** Let Git say, without changing anything, whether local files are in the way. */
async function dryRun(target: MappedCatalogCheckout, args: string[]): Promise<void> {
    try { await runGit(target, ["read-tree", "-n", ...args], { noLazyFetch: true }); }
    catch (error) {
        if (!DRY_RUN_REFUSAL.test(gitErrorOutput(error))) throw error;
        throw codedError(CATALOG_CHECKOUT_REFUSED, `Local files in the item folder are in the way of this version: ${errMessage(error)}`);
    }
}

/** The folders, relative to the root, that would hold the added files. */
function foldersOfAdded(changes: TreeChange[]): string[] {
    const folders = new Set<string>();
    for (const change of changes) {
        if (change.status !== "A") continue;
        const parts = change.path.split("/");
        const depth = change.newMode === "160000" ? parts.length : parts.length - 1;
        for (let length = 1; length <= depth; length += 1) folders.add(parts.slice(0, length).join("/"));
    }
    return [...folders].sort((left, right) => right.length - left.length);
}

/** Those that are there before the apply: a put-back must not remove them, also when they are empty. */
async function existingFolders(root: string, changes: TreeChange[]): Promise<Set<string>> {
    const existing = new Set<string>();
    for (const folder of foldersOfAdded(changes)) {
        const found = await lookUp(root, folder);
        if (found.kind === "present" && found.stats.isDirectory()) existing.add(folder);
    }
    return existing;
}

/**
 * Take a failed change back, file by file. Only what holds the release's bytes is deleted or overwritten.
 * Returns the paths that are not as before.
 */
async function putBack(
    target: MappedCatalogCheckout, from: string, changes: TreeChange[], keptFolders: Set<string>, removeRoot: boolean,
): Promise<string[]> {
    const { repo, root } = target;
    const skipped = new Set(parseNulList(await runGit(target, ["ls-files", "-v", "-z"], { noLazyFetch: true }))
        .filter((record) => record.startsWith("S ")).map((record) => record.slice(2)));
    const relevant = changes.filter((change) => !skipped.has(change.path));
    const left: string[] = [];

    for (const change of relevant) {
        if (change.status !== "A" || !isFileMode(change.newMode)) continue;
        const found = await lookUp(root, change.path);
        // A link made meanwhile: nothing behind it is touched, and the error names the path.
        if (found.kind === "link") left.push(change.path);
        if (found.kind !== "present") continue;
        const content = await contentOf(found.path, found.stats);
        if (!content || !await isFromRelease(repo, content, change.newId)) continue;
        await originalFs.promises.rm(found.path, { force: true }).catch(() => { left.push(change.path); });
    }
    for (const folder of foldersOfAdded(relevant)) {
        if (keptFolders.has(folder)) continue;
        const found = await lookUp(root, folder);
        if (found.kind === "present" && found.stats.isDirectory()) {
            await originalFs.promises.rmdir(found.path).catch((): undefined => undefined);
        }
    }

    const before = relevant.filter((change) => change.status !== "A" && isFileMode(change.oldMode));
    const restore: string[] = [];
    for (const change of before) {
        const found = await lookUp(root, change.path);
        if (found.kind === "missing") restore.push(change.path);
        if (found.kind !== "present") continue;
        const content = await contentOf(found.path, found.stats);
        if (content && blobId(content, change.oldId) !== change.oldId
            && isFileMode(change.newMode) && await isFromRelease(repo, content, change.newId)) restore.push(change.path);
    }
    if (restore.length) {
        // A temporary index: the real one can already hold the new tree.
        await withTempIndex(target.index, "putback", async (index) => {
            const temporary = { repo, root, index };
            await runGit(temporary, ["read-tree", from], { noLazyFetch: true });
            await runGit(temporary, ["checkout-index", "-f", "-z", "--stdin"], { noLazyFetch: true, input: `${restore.join("\0")}\0` });
        }).catch((error: unknown) => console.warn(`[catalog checkout] files not restored: ${errMessage(error)}`));
    }
    for (const change of before) {
        const found = await lookUp(root, change.path);
        if (found.kind !== "present" || await blobIdOnDisk(found.path, found.stats, change.oldId) !== change.oldId) left.push(change.path);
    }
    if (removeRoot) await originalFs.promises.rmdir(root).catch((): undefined => undefined);
    return left;
}

/** A file that Windows keeps open survives a successful checkout; try once more. */
async function removeLeftFiles(root: string, changes: TreeChange[]): Promise<void> {
    // A case-only rename: the old name finds the new file.
    const added = new Set(changes.filter((change) => change.status === "A").map((change) => caseKey(change.path)));
    for (const change of changes) {
        if (change.status !== "D" || !isFileMode(change.oldMode) || added.has(caseKey(change.path))) continue;
        const found = await lookUp(root, change.path);
        if (found.kind !== "present" || await blobIdOnDisk(found.path, found.stats, change.oldId) !== change.oldId) continue;
        await originalFs.promises.rm(found.path, { force: true }).catch((): undefined => undefined);
    }
}

/**
 * Bring the folder from `from` to the tree `to`: prepare (download, dry run) without touching it, then apply.
 * A failed install or switch is taken back. Call it under the item's root and source lock, only as
 * `CatalogCheckoutService.materialize`.
 */
export async function materializeCheckout(
    target: MappedCatalogCheckout, request: MaterializeRequest, dropIndex: () => Promise<void>,
): Promise<void> {
    const { to, mode, operation } = request;
    const from = mode === "switch" && request.from ? request.from : emptyTreeIdFor(to);
    await clearAbandonedLocks(target, operation?.signal);
    const assertNoLinks = () => assertNoItemLinks(target.root, target.repo, [from, to]);
    await assertNoLinks();
    const changes = await treeChanges(target.repo, from, to);
    await prepareBlobs(target, changes, request);
    operation?.commit();
    // Again: the download can take long.
    await assertNoLinks();
    const readTree = mode === "switch" ? ["-u", "-m", from, to] : ["-u", "--reset", to];
    if (mode !== "install") await dryRun(target, readTree);
    const madeRoot = await request.beforeApply?.() === true;
    const keptFolders = await existingFolders(target.root, changes);
    let applied = false;
    try {
        await originalFs.promises.mkdir(path.dirname(target.index), { recursive: true });
        // An index left by an earlier install of this folder says nothing about it.
        if (mode === "install") await originalFs.promises.rm(target.index, { force: true });
        await runGit(target, ["read-tree", ...readTree], { noLazyFetch: true });
        applied = true;
        await request.afterApply?.();
    } catch (error) {
        if (mode === "restore") throw error;
        const failures: string[] = [];
        let left: string[] = [];
        try { left = await putBack(target, from, changes, keptFolders, madeRoot); }
        catch (cleanupError) { failures.push(errMessage(cleanupError)); }
        try {
            // A failed `read-tree` has not written the index.
            if (mode === "install") await dropIndex();
            else if (applied) await runGit(target, ["read-tree", "--reset", from], { noLazyFetch: true });
        } catch (cleanupError) { failures.push(errMessage(cleanupError)); }
        if (left.length) throw Object.assign(codedError(CATALOG_FILES_PARTIAL, left.join("\n")), { cause: error });
        if (failures.length) throw new Error(`${errMessage(error)} Cleanup also failed: ${failures.join("; ")}`, { cause: error });
        throw error;
    }
    if (mode === "switch") await removeLeftFiles(target.root, changes);
}
