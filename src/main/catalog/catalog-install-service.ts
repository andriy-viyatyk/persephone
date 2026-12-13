import path from "node:path";
import fs from "node:fs/promises";
import type { CatalogCheckoutStatus, CatalogInstallRequest, CatalogRecordedCheckoutRequest, CatalogReleaseCheckoutRequest } from "../../shared/catalog/catalog-checkout";
import { siteExtensionCatalogKind, toolsetCatalogKind } from "../../shared/catalog/catalog-kinds";
import { validateCatalogEntryPath } from "../../shared/catalog/catalog-format";
import { isCatalogSourceKey, isValidCatalogBranch } from "../../shared/board/catalog-source";
import { isGitObjectId } from "../../shared/git-object-id";
import { getDataFolder, isPathInside } from "../utils";
import { resolvedPathCompareKey } from "../../shared/path-containment";
import { boardCatalogService } from "../board-catalog/catalog-service";
import { catalogRepositoryDirectory } from "./catalog-repository";
import { onDemandCatalogService } from "./on-demand-catalog-service";
import { catalogCheckoutService, type MappedCatalogCheckout } from "./catalog-checkout";
import { catalogIndexLocation, refreshCatalogIndex } from "./catalog-index-store";
import { runGit } from "../git/git-runner";
import { assertToolsetCheckoutTreesSafe } from "./toolset-checkout-policy";
import { catalogAdoptionStore } from "./catalog-adoption-store";
import { siteExtensionTrustService } from "../site-extension-trust-service";
import { onDemandCatalogRepository } from "./on-demand-catalog-repository";
import { validateCatalogPublishManifest } from "./catalog-publish-kinds";

function nonBoardCatalogKind(kind: CatalogItemRequest["kind"]) {
    if (kind === "toolset") return toolsetCatalogKind;
    if (kind === "siteExtension") return siteExtensionCatalogKind;
    throw new TypeError("Unsupported catalog install kind.");
}

export type CatalogItemRequest = CatalogInstallRequest;
export type CatalogRecordedRequest = CatalogRecordedCheckoutRequest;
export type CatalogReleaseRequest = CatalogReleaseCheckoutRequest;

/** Release-only catalog checkout operations on the existing typed service channel. */
export class CatalogInstallService {
    async install(request: CatalogReleaseRequest): Promise<{ commit: string; treeHash: string; version: string }> {
        const { target, release } = await this.resolve(request);
        return catalogCheckoutService.run(target, async () => {
            await boardCatalogService.requireSource(request.sourceKey, { enabled: false });
            await this.assertTargetCurrent(target, request, release);
            if (request.kind === "toolset") await assertToolsetCheckoutTreesSafe(target, release.treeHash);
            return catalogCheckoutService.install(target, release);
        });
    }

    async status(request: CatalogRecordedRequest): Promise<CatalogCheckoutStatus> {
        const target = await this.target(request);
        return catalogCheckoutService.run(target, async () => {
            await boardCatalogService.requireSource(request.sourceKey, { enabled: false });
            const checkout = await catalogCheckoutService.currentCheckout(target, request,
                (commit, treeHash) => this.ensureIndex(target, commit, treeHash));
            return catalogCheckoutService.status(target, checkout.commit, checkout.treeHash, refreshCatalogIndex);
        });
    }

    async switch(request: CatalogRecordedRequest & { ref: CatalogReleaseRequest["ref"] }): Promise<{ commit: string; treeHash: string; version: string }> {
        const target = await this.target(request);
        const resolved = await this.resolve(request);
        return catalogCheckoutService.run(target, async () => {
            await boardCatalogService.requireSource(request.sourceKey, { enabled: false });
            const current = await catalogCheckoutService.currentCheckout(target, request, async () => undefined);
            await this.assertTargetCurrent(target, request, resolved.release);
            if (request.kind === "toolset") await assertToolsetCheckoutTreesSafe(target, resolved.release.treeHash, current.treeHash);
            const status = await catalogCheckoutService.status(target, current.commit, current.treeHash, refreshCatalogIndex);
            await catalogCheckoutService.switch(target, current, resolved.release, status, "Switch");
            return resolved.release;
        });
    }

    async drop(request: CatalogItemRequest): Promise<void> {
        const target = await this.target(request);
        await catalogCheckoutService.run(target, () => catalogCheckoutService.dropIndex(target));
        if (request.kind !== "board") await catalogAdoptionStore.remove(request.kind, request.sourceKey, request.id, target.root);
    }

    private async target(request: CatalogItemRequest): Promise<MappedCatalogCheckout> {
        if (!request || request.kind === "board" || !isCatalogSourceKey(request.sourceKey)
            || typeof request.id !== "string" || typeof request.path !== "string" || !request.path) {
            throw new TypeError("Invalid catalog install request.");
        }
        const kind = nonBoardCatalogKind(request.kind);
        if (!kind.isValidId(request.id)) throw new TypeError("Invalid catalog install request.");
        if (validateCatalogEntryPath(request.id, request.path, request.kind === "toolset" ? "toolset" : "site extension") !== request.path) {
            throw new TypeError("Catalog item path does not match its registered kind policy.");
        }
        if (typeof request.parent !== "string" || !path.isAbsolute(request.parent) || !path.isAbsolute(request.root)) {
            throw new TypeError("Invalid catalog install folder.");
        }
        const parent = path.resolve(request.parent);
        const root = path.resolve(request.root);
        const extensionRoot = await siteExtensionTrustService.getBoundFolder() ?? path.join(getDataFolder(), "data", "site-extensions");
        const defaultParent = request.kind === "toolset"
            ? resolvedPathCompareKey(parent) === resolvedPathCompareKey(path.join(getDataFolder(), "tools"))
            : resolvedPathCompareKey(parent) === resolvedPathCompareKey(extensionRoot);
        const defaultRoot = path.join(parent, request.id);
        const isDefaultRoot = defaultParent && resolvedPathCompareKey(root) === resolvedPathCompareKey(defaultRoot)
            && isPathInside(parent, root, { allowSame: false });
        if (resolvedPathCompareKey(root) !== resolvedPathCompareKey(defaultRoot) && isPathInside(parent, root, { allowSame: false })) {
            throw new TypeError("Catalog install folder must be the item's direct folder under its approved parent.");
        }
        if (!isDefaultRoot) {
            const adoption = await catalogAdoptionStore.find(request.kind, request.sourceKey, request.id, root);
            if (!adoption || adoption.path !== request.path) throw new TypeError("Catalog folder is not an authorized mapped root.");
            if (path.basename(root) !== request.id
                || resolvedPathCompareKey(path.dirname(root)) !== resolvedPathCompareKey(parent)) {
                throw new TypeError("Catalog mapped root must be the registered item's direct folder.");
            }
            const rootInfo = await fs.lstat(root);
            const parentInfo = await fs.lstat(path.dirname(root));
            if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink() || !parentInfo.isDirectory() || parentInfo.isSymbolicLink()) {
                throw new TypeError("Catalog mapped root traverses an unsafe path.");
            }
            if (resolvedPathCompareKey(await fs.realpath(root)) !== resolvedPathCompareKey(root)
                || resolvedPathCompareKey(await fs.realpath(parent)) !== resolvedPathCompareKey(parent)) {
                throw new TypeError("Catalog mapped root resolves through a symbolic link.");
            }
        }
        if (isDefaultRoot) {
            const rootInfo = await fs.lstat(root).catch((error: unknown): undefined => {
                if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return undefined;
                throw error;
            });
            if (rootInfo && (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()
                || resolvedPathCompareKey(await fs.realpath(root)) !== resolvedPathCompareKey(root))) {
                throw new TypeError("Catalog install root is unsafe.");
            }
        }
        const repo = catalogRepositoryDirectory(request.sourceKey);
        const identity = { path: root };
        const { index, pin } = catalogIndexLocation(repo, request.kind, identity);
        return { repo, root, index, pin, sourceKey: request.sourceKey, itemId: request.id, itemPath: request.path, catalogKind: request.kind,
            rootKey: resolvedPathCompareKey(root) };
    }

    private async resolve(request: CatalogReleaseRequest): Promise<{ target: MappedCatalogCheckout; release: { commit: string; treeHash: string; version: string } }> {
        const target = await this.target(request);
        if (request.kind === "board") throw new TypeError("Unsupported catalog install kind.");
        const ref = request.ref;
        if (!ref || !isGitObjectId(ref.expectedCommit)) throw new TypeError("A validated catalog ref and expected commit are required.");
        const kind = nonBoardCatalogKind(request.kind);
        if (ref.kind === "release") {
            if (typeof ref.tag !== "string" || typeof ref.version !== "string" || ref.tag !== kind.formatTag(request.id, ref.version)) {
                throw new TypeError("Invalid catalog release ref.");
            }
            const results = await onDemandCatalogService.load(request.kind);
            const source = results.find((item) => item.sourceKey === request.sourceKey && !item.error);
            const entry = source?.entries.find((item) => item.id === request.id && item.path === request.path);
            const release = entry?.releases.find((item) => item.tag === ref.tag && item.version === ref.version);
            if (!release || release.commit.toLowerCase() !== ref.expectedCommit.toLowerCase()) {
                throw new Error("The selected release changed. Refresh and confirm again.");
            }
            return { target, release: { commit: release.commit, treeHash: release.treeHash, version: release.version } };
        }
        if (ref.kind !== "branch" || typeof ref.branch !== "string" || !isValidCatalogBranch(ref.branch)) {
            throw new TypeError("Invalid catalog branch ref.");
        }
        const source = await boardCatalogService.requireSource(request.sourceKey, { enabled: false });
        if (ref.branch !== source.branch) throw new TypeError("Only the registered source branch can be used as a mapped catalog ref.");
        const snapshot = await onDemandCatalogRepository.refresh(request.kind, request.sourceKey, source);
        const entry = snapshot.catalog.entries.find((item) => item.id === request.id && item.path === request.path);
        const commit = snapshot.branchCommit;
        const treeHash = entry ? (await runGit({ repo: target.repo }, ["rev-parse", "--verify", `${commit}:${entry.path}`], { noLazyFetch: true })).trim() : "";
        if (!entry || commit.toLowerCase() !== ref.expectedCommit.toLowerCase() || !isGitObjectId(treeHash)) {
            throw new Error("The selected catalog branch changed. Refresh and confirm again.");
        }
        const manifestText = await runGit({ repo: target.repo }, ["show", `${commit}:${entry.path}/${kind.manifestFile}`], { noLazyFetch: true });
        const { version } = validateCatalogPublishManifest(request.kind, request.id, manifestText);
        if (!version) throw new Error("The mapped catalog branch has no valid manifest version.");
        return { target, release: { commit, treeHash, version } };
    }

    /**
     * Re-checks the resolved ref with git alone. It runs under the root and source lock, so it must not call
     * `resolve`: the on-demand catalog load and refresh take the same source lock and would wait forever.
     * A release tag must still name the resolved commit; a branch ref pins its commit, so only its tree is checked.
     */
    private async assertTargetCurrent(target: MappedCatalogCheckout, request: CatalogReleaseRequest, expected: { commit: string; treeHash: string }): Promise<void> {
        const changed = () => new Error("The selected catalog ref changed. Refresh and confirm again.");
        const ref = request.ref;
        if (ref.kind === "release") {
            const commit = (await runGit({ repo: target.repo }, ["rev-parse", "--verify", `refs/tags/${ref.tag}^{commit}`], { noLazyFetch: true })).trim();
            if (commit.toLowerCase() !== expected.commit.toLowerCase()) throw changed();
        }
        const treeHash = (await runGit({ repo: target.repo }, ["rev-parse", "--verify", `${expected.commit}:${target.itemPath}`], { noLazyFetch: true })).trim();
        if (treeHash.toLowerCase() !== expected.treeHash.toLowerCase()) throw changed();
    }

    private ensureIndex(target: MappedCatalogCheckout, commit: string, treeHash: string): Promise<void> {
        return catalogCheckoutService.ensureIndex(target, commit, treeHash, async () => ({
            treeHash: (await runGit({ repo: target.repo }, ["rev-parse", "--verify", `${commit}:${target.itemPath}`], { noLazyFetch: true })).trim(),
        }), undefined, target.catalogKind === "toolset" ? "toolset" : "site extension");
    }
}

export const catalogInstallService = new CatalogInstallService();
