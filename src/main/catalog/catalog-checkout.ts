import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import type { CatalogCheckoutStatus } from "../../shared/catalog/catalog-checkout";
import { isGitObjectId } from "../../shared/git-object-id";
import { hasTrackedCatalogChanges } from "../../shared/catalog/catalog-checkout";
import { CATALOG_FOLDER_EXISTS } from "../../shared/catalog/catalog-install";
import type { OnDemandCatalogKind } from "../../shared/catalog/catalog-result";
import { codedError } from "../../shared/coded-error";
import { isPathInside } from "../core/utils";
import { errMessage } from "../../shared/utils";
import { parseBatchCheck, parseNulList, type GitObjectCheck } from "../git/git-output";
import { runGit, type GitTarget } from "../git/git-runner";
import { catalogOperationQueue } from "../board-catalog/catalog-operation-queue";
import { installCatalogIndex, isNotFound, resolveCatalogIndexPin, type CatalogIndexTarget } from "./catalog-index-store";

export interface MappedCatalogCheckout extends CatalogIndexTarget {
    catalogKind?: OnDemandCatalogKind;
    sourceKey: string;
    itemId: string;
    itemPath: string;
    rootKey?: string;
}

export interface CatalogResolvedRelease {
    commit: string;
    treeHash: string;
    version: string;
}

/** Git mechanics shared by catalog kinds; callers own manifest, compatibility, and release policies. */
export class CatalogCheckoutService {
    async run<T>(target: MappedCatalogCheckout, operation: () => Promise<T>): Promise<T> {
        return catalogOperationQueue.runRootAndSource(target.rootKey ?? target.root, target.sourceKey, operation);
    }

    async install(target: MappedCatalogCheckout, release: CatalogResolvedRelease, recordInstall?: () => Promise<void>): Promise<CatalogResolvedRelease> {
        const exists = () => codedError(CATALOG_FOLDER_EXISTS, "The target catalog folder already exists.");
        try { await fs.access(target.root); throw exists(); }
        catch (error) { if (!isNotFound(error)) throw error; }
        await fs.mkdir(path.dirname(target.root), { recursive: true });
        // Recorded before the folder is made: a crash never leaves a folder that nothing owns.
        await recordInstall?.();
        await fs.mkdir(target.root);
        try {
            await fs.mkdir(path.dirname(target.index), { recursive: true });
            await this.raw(target, false, ["read-tree", "-u", "--reset", `${release.commit}:${target.itemPath}`]);
            await this.raw(target, true, ["update-ref", target.pin, release.commit]);
            return release;
        } catch (error) {
            const failures: string[] = [];
            let hasIndex = true;
            try { await fs.access(target.index); }
            catch (indexError) {
                if (isNotFound(indexError)) hasIndex = false;
                else failures.push(errMessage(indexError));
            }
            try {
                if (hasIndex) await this.cleanupCreatedInstall(target, true);
                else await fs.rmdir(target.root);
            }
            catch (cleanupError) { failures.push(errMessage(cleanupError)); }
            try { await this.dropIndex(target); }
            catch (cleanupError) { failures.push(errMessage(cleanupError)); }
            if (failures.length) throw new Error(`${errMessage(error)} Cleanup also failed: ${failures.join("; ")}`, { cause: error });
            throw error;
        }
    }

    async currentCheckout(
        target: MappedCatalogCheckout,
        fallback: { commit: string; treeHash: string },
        ensureIndex: (commit: string, treeHash: string) => Promise<void>,
    ): Promise<{ commit: string; treeHash: string }> {
        const checkout = await resolveCatalogIndexPin(target, target.itemPath, fallback);
        await ensureIndex(checkout.commit, checkout.treeHash);
        return checkout;
    }

    async ensureIndex(
        target: MappedCatalogCheckout,
        commit: string,
        treeHash: string,
        resolveTree: () => Promise<{ treeHash: string; manifestText?: string }>,
        prepareIndex?: (target: Required<GitTarget>, manifestText: string) => Promise<void>,
        itemLabel = "catalog",
    ): Promise<void> {
        if (!isGitObjectId(commit) || !isGitObjectId(treeHash)) throw new TypeError("Invalid recorded commit or tree hash.");
        let indexExists = true;
        try { await fs.access(target.index); } catch { indexExists = false; }
        if (indexExists) {
            const localCommit = (await this.raw(target, true, ["rev-parse", "--verify", `${commit}^{commit}`])).trim();
            const localTree = (await this.raw(target, true, ["rev-parse", "--verify", `${localCommit}:${target.itemPath}`])).trim();
            if (localTree !== treeHash) throw new Error(`Recorded commit no longer resolves to the recorded ${itemLabel} tree.`);
            await this.raw(target, true, ["update-ref", target.pin, commit]);
            return;
        }
        const resolved = await resolveTree();
        if (resolved.treeHash !== treeHash) throw new Error(`Recorded commit no longer resolves to the recorded ${itemLabel} tree.`);
        await this.installIndex(target, { commit, treeHash, version: "" },
            prepareIndex ? (temporary) => prepareIndex(temporary, resolved.manifestText ?? "") : undefined, true);
    }

    raw(target: MappedCatalogCheckout, noLazyFetch: boolean, args: string[]): Promise<string> {
        return runGit(target, args, { noLazyFetch });
    }

    rawInput(target: MappedCatalogCheckout, noLazyFetch: boolean, args: string[], input: string): Promise<string> {
        return runGit(target, args, { noLazyFetch, input });
    }

    async resolveMappedTree(
        target: MappedCatalogCheckout,
        commit: string,
        itemPath: string,
        fetchMissingCommit: (() => Promise<void>) | undefined,
        label: string,
    ): Promise<string> {
        try {
            const treeHash = (await this.raw(target, true, ["rev-parse", "--verify", `${commit}:${itemPath}`])).trim();
            if (!isGitObjectId(treeHash)
                || (await this.raw(target, true, ["cat-file", "-t", treeHash])).trim() !== "tree") {
                throw new Error(`${label} path does not resolve to a tree.`);
            }
            return treeHash;
        } catch (error) {
            if (!fetchMissingCommit) throw error;
            await fetchMissingCommit();
            const treeHash = (await this.raw(target, true, ["rev-parse", "--verify", `${commit}:${itemPath}`])).trim();
            if (!isGitObjectId(treeHash) || (await this.raw(target, true, ["cat-file", "-t", treeHash])).trim() !== "tree") throw error;
            return treeHash;
        }
    }

    async readMappedBlob(
        target: MappedCatalogCheckout,
        objectId: string,
        maxBytes: number,
        label: string,
        fetchMissing?: () => Promise<void>,
        tooLargeMessage?: string,
    ): Promise<string | undefined> {
        const blobSize = async (): Promise<number | undefined> => {
            const check: GitObjectCheck | undefined = parseBatchCheck(await this.rawInput(target, true, ["cat-file", "--batch-check"], `${objectId}\n`)).get(objectId);
            return check?.type === "blob" ? check.size : undefined;
        };
        let size = await blobSize();
        if (size === undefined && fetchMissing) {
            await fetchMissing();
            size = await blobSize();
        }
        if (size === undefined) return undefined;
        if (size > maxBytes) throw new Error(tooLargeMessage ?? `${label} exceeds the ${maxBytes} byte size limit.`);
        return this.raw(target, true, ["cat-file", "blob", objectId]);
    }

    async status(
        target: MappedCatalogCheckout,
        commit: string,
        treeHash: string,
        refreshIndex: (target: Required<GitTarget>) => Promise<void>,
    ): Promise<CatalogCheckoutStatus> {
        const gitTarget = this.gitTarget(target);
        await refreshIndex(gitTarget);
        const diff = parseNulList(await runGit(gitTarget, ["diff-files", "--name-status", "-z"], { noLazyFetch: true }));
        const modified: string[] = [];
        const deleted: string[] = [];
        for (let index = 0; index < diff.length;) {
            const status = diff[index++];
            const filePath = diff[index++];
            if (status === "D") deleted.push(filePath);
            else if (status.startsWith("T") || status.startsWith("M") || status.startsWith("A") || status.startsWith("R")) modified.push(filePath);
        }
        const untracked = parseNulList(await runGit(gitTarget, ["ls-files", "--others", "--directory", "--no-empty-directory", "-z"], { noLazyFetch: true }));
        return { commit, treeHash, modified, deleted, untracked };
    }

    async switch(
        target: MappedCatalogCheckout,
        current: { commit: string; treeHash: string },
        next: CatalogResolvedRelease,
        status: CatalogCheckoutStatus,
        rollbackErrorLabel = "Checkout",
        /** `localOnly` never fetches a missing blob. */
        options: { localOnly?: boolean } = {},
    ): Promise<void> {
        const noLazyFetch = options.localOnly === true;
        if (hasTrackedCatalogChanges(status)) throw new Error("Tracked catalog files have local changes.");
        const gitTarget = this.gitTarget(target);
        try { await runGit(gitTarget, ["read-tree", "-u", "-m", current.treeHash, next.treeHash], { noLazyFetch }); }
        catch (error) {
            try { await runGit(gitTarget, ["read-tree", "-u", "--reset", current.treeHash], { noLazyFetch }); }
            catch (rollbackError) {
                throw new Error(`${rollbackErrorLabel} failed: ${errMessage(error)} Rollback failed: ${errMessage(rollbackError)}`, { cause: rollbackError });
            }
            throw error;
        }
        try { await runGit(gitTarget, ["update-ref", target.pin, next.commit], { noLazyFetch: true }); }
        catch (error) {
            const failures: string[] = [];
            try { await runGit(gitTarget, ["read-tree", "-u", "--reset", current.treeHash], { noLazyFetch }); }
            catch (rollbackError) { failures.push(`tree rollback: ${errMessage(rollbackError)}`); }
            try { await runGit(gitTarget, ["update-ref", target.pin, current.commit], { noLazyFetch: true }); }
            catch (pinError) { failures.push(`pin restore: ${errMessage(pinError)}`); }
            throw new Error(`Could not pin selected catalog commit: ${errMessage(error)}${failures.length ? `; ${failures.join("; ")}` : ""}`, { cause: error });
        }
    }

    async dropIndex(target: MappedCatalogCheckout): Promise<void> {
        await fs.rm(target.index, { force: true });
        try { await fs.access(target.repo); } catch { return; }
        await runGit(target, ["update-ref", "-d", target.pin], { noLazyFetch: true }).catch((error: unknown) => {
            if (!/could not lock|not found|cannot lock ref|reference does not exist/i.test(errMessage(error))) throw error;
        });
    }

    async installIndex(target: MappedCatalogCheckout, release: CatalogResolvedRelease, prepareIndex?: (target: Required<GitTarget>) => Promise<void>, refresh = false): Promise<void> {
        await installCatalogIndex(target, { commit: release.commit, tree: release.treeHash, prepareIndex, refresh });
    }

    /** Remove only files this private index says were created and whose bytes still match Git. */
    async cleanupCreatedInstall(target: MappedCatalogCheckout, removeRoot: boolean): Promise<void> {
        const records = parseNulList(await runGit(target, ["ls-files", "--stage", "-z"], { noLazyFetch: true }));
        const directories = new Set<string>(removeRoot ? [target.root] : []);
        for (const record of records) {
            const tab = record.indexOf("\t");
            if (tab < 0) continue;
            const relativePath = record.slice(tab + 1);
            const filePath = path.resolve(target.root, relativePath);
            if (!isPathInside(target.root, filePath, { allowSame: false })) continue;
            const status = await fs.lstat(filePath).catch((): undefined => undefined);
            if (!status) continue;
            const [mode, objectId] = record.slice(0, tab).split(" ");
            let content: Buffer;
            if (status.isSymbolicLink()) content = Buffer.from(await fs.readlink(filePath), "utf8");
            else if (status.isFile()) content = await fs.readFile(filePath);
            else continue;
            const algorithm = objectId.length === 64 ? "sha256" : "sha1";
            const actualObjectId = createHash(algorithm).update(`blob ${content.length}\0`).update(content).digest("hex");
            if (actualObjectId !== objectId || !/^(100644|100755|120000)$/.test(mode)) continue;
            await fs.rm(filePath, { force: true });
            let parent = path.dirname(filePath);
            while (isPathInside(target.root, parent, { allowSame: false })) {
                directories.add(parent);
                parent = path.dirname(parent);
            }
        }
        for (const directory of [...directories].sort((left, right) => right.length - left.length)) {
            await fs.rmdir(directory).catch((): undefined => undefined);
        }
    }

    private gitTarget(target: MappedCatalogCheckout): Required<GitTarget> {
        return { repo: target.repo, root: target.root, index: target.index };
    }
}

export const catalogCheckoutService = new CatalogCheckoutService();
