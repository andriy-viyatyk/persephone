import fs from "node:fs/promises";
import path from "node:path";
import { BoardRoot } from "../../shared/board/board-root";
import { isSafeBoardId } from "../../shared/board/board-data-id";
import { isCatalogSourceKey, isValidCatalogBranch } from "../../shared/catalog/catalog-source";
import { BOARD_INCOMPATIBLE, BOARD_LOCAL_CHANGES, BOARD_TARGET_MOVED, MAX_BOARD_MANIFEST_BYTES, parseBoardCheckoutManifest, type BoardAdoptionResult, type BoardBranchEntry, type BoardCheckoutRef, type BoardCheckoutStatus, type BoardCommitEntry, type BoardReleaseEntry } from "../../shared/board/board-checkout";
import { codedError } from "../../shared/coded-error";
import { getBoardCompatibility, parseStrictSemVer } from "../../shared/version-utils";
import { isGitObjectId } from "../../shared/git-object-id";
import { hasTrackedCatalogChanges } from "../../shared/catalog/catalog-checkout";
import { validateCatalogEntryPath } from "../../shared/catalog/catalog-format";
import { errMessage } from "../../shared/utils";
import { boardCatalogRepository } from "./board-catalog-repository";
import { catalogRepositoryDirectory } from "../catalog/catalog-repository";
import { catalogSourceService } from "../catalog/catalog-source-service";
import { boardCatalogResults } from "./board-catalog-results";
import { catalogOperationQueue } from "../catalog/catalog-operation-queue";
import { catalogCheckoutService } from "../catalog/catalog-checkout";
import { getAppVersion } from "../app/version-service";
import { parseNulList, parseTreeEntry } from "../git/git-output";
import { GIT_FETCH_DEADLINE_MS, runGit } from "../git/git-runner";
import { boardIndexLocation, boardIndexTarget, catalogGitTarget, installIndex, markBoardIndexOmissions, refreshIndex } from "./board-index-store";
import { CATALOG_BRANCH_FETCH_REFSPEC, CATALOG_BRANCH_NAMESPACE, catalogBranchRef } from "../catalog/catalog-branch-ref";

interface RequestBase { sourceKey: string; boardId: string; root: string; path?: string; }
interface RecordedRequest extends RequestBase { commit: string; treeHash: string; }
/** `path` is where the installed files live in the repository; `catalogPath` is what the catalog says now. */
interface BoardLocation { repo: string; root: BoardRoot; index: string; pin: string; path: string; catalogPath?: string; sourceKey: string; boardId: string; }
interface Resolved { commit: string; treeHash: string; version: string; tag?: string; minAppVersion?: string; rawManifest?: string; }

/** The catalog path kept in the install record; absent for older records and for an invalid value. */
function recordedPath(request: RequestBase): string | undefined {
    if (request.path === undefined) return undefined;
    try { return validateCatalogEntryPath(request.boardId, request.path, "board"); } catch { return undefined; }
}

export class BoardCheckoutService {
    async install(request: RequestBase & { ref: BoardCheckoutRef }): Promise<{ commit: string; treeHash: string; version: string; path: string }> {
        const location = await this.location(request);
        return catalogOperationQueue.runRootAndSource(location.root.key, request.sourceKey, async () => {
            await catalogSourceService.requireSource(request.sourceKey, { enabled: false });
            const existing = await fs.stat(location.root.path).catch((): undefined => undefined);
            if (existing && (!existing.isDirectory() || (await fs.readdir(location.root.path)).length > 0)) {
                throw new Error("The board install folder already exists and is not empty.");
            }
            await this.assertLocationCurrent(location);
            const resolved = await this.resolve(location, request.ref);
            try {
                await fs.mkdir(location.root.path, { recursive: true });
                await fs.mkdir(path.dirname(location.index), { recursive: true });
                await this.raw(location, false, ["read-tree", "-u", "--reset", `${resolved.commit}:${location.path}`]);
                const installedManifest = await fs.readFile(path.join(location.root.path, "board-manifest.json"), "utf8");
                const installed = parseBoardCheckoutManifest(installedManifest);
                if (installed.version !== resolved.version) throw new Error("Installed manifest version does not match the selected ref.");
                await this.raw(location, true, ["update-ref", location.pin, resolved.commit]);
                return { commit: resolved.commit, treeHash: resolved.treeHash, version: installed.version, path: location.path };
            } catch (error) {
                const failures: string[] = [];
                try { await catalogCheckoutService.cleanupCreatedInstall(this.checkoutTarget(location), !existing); } catch (cleanupError) { failures.push(errMessage(cleanupError)); }
                try { await fs.rm(location.index, { force: true }); } catch (cleanupError) { failures.push(errMessage(cleanupError)); }
                if (failures.length) throw new Error(`${errMessage(error)} Cleanup also failed: ${failures.join("; ")}`, { cause: error });
                throw error;
            }
        });
    }

    async status(request: RecordedRequest): Promise<BoardCheckoutStatus> {
        const location = await this.location(request);
        return catalogOperationQueue.runRootAndSource(location.root.key, request.sourceKey, async () => {
            await catalogSourceService.requireSource(request.sourceKey, { enabled: false });
            await this.assertLocationCurrent(location);
            const installed = await this.currentCheckout(location, request);
            return this.readStatus(location, installed.commit, installed.treeHash);
        });
    }

    async switch(request: RecordedRequest & { ref: BoardCheckoutRef }): Promise<{ commit: string; treeHash: string; version: string; path: string }> {
        const location = await this.location(request);
        return catalogOperationQueue.runRootAndSource(location.root.key, request.sourceKey, async () => {
            await catalogSourceService.requireSource(request.sourceKey, { enabled: false });
            await this.assertLocationCurrent(location);
            // The target follows the catalog; a board that left it stays on the recorded path.
            const next = { ...location, path: location.catalogPath ?? location.path };
            const target = await this.resolve(next, request.ref);
            const installed = await this.currentCheckout(location, request);
            const changes = await this.readStatus(location, installed.commit, installed.treeHash);
            if (hasTrackedCatalogChanges(changes)) {
                throw codedError(BOARD_LOCAL_CHANGES, "Tracked board files have local changes. Discard them before switching.");
            }
            await catalogCheckoutService.switch(this.checkoutTarget(next), installed, target, changes, "Switch");
            return { commit: target.commit, treeHash: target.treeHash, version: target.version, path: next.path };
        });
    }

    async discard(request: RecordedRequest): Promise<BoardCheckoutStatus> {
        const location = await this.location(request);
        return catalogOperationQueue.runRootAndSource(location.root.key, request.sourceKey, async () => {
            await catalogSourceService.requireSource(request.sourceKey, { enabled: false });
            await this.assertLocationCurrent(location);
            const installed = await this.currentCheckout(location, request);
            const skipped = parseNulList(await this.raw(location, true, ["ls-files", "-v", "-z"]))
                .filter((record) => record.startsWith("S ")).map((record) => record.slice(2));
            if (skipped.length) await this.rawInput(location, true, ["update-index", "--no-skip-worktree", "-z", "--stdin"], `${skipped.join("\0")}\0`);
            await this.raw(location, false, ["read-tree", "-u", "--reset", installed.treeHash]);
            return this.readStatus(location, installed.commit, installed.treeHash);
        });
    }

    async adopt(request: RequestBase & { version: string }): Promise<BoardAdoptionResult> {
        const location = await this.location(request);
        return catalogOperationQueue.runRootAndSource(location.root.key, request.sourceKey, async () => {
            await catalogSourceService.requireSource(request.sourceKey, { enabled: true });
            await this.assertLocationCurrent(location);
            const release = await boardCatalogResults.resolveRelease(request.sourceKey, request.boardId, request.version);
            if (!release?.treeHash) return { kind: "no-release" };
            const target = await this.resolve(location, { kind: "release", version: request.version });
            const indexExists = await fs.access(location.index).then(() => true, () => false);
            const pinnedCommit = (await this.raw(location, true, ["for-each-ref", "--format=%(objectname)", location.pin])).trim();
            if (indexExists && pinnedCommit.toLowerCase() === target.commit.toLowerCase()) {
                const changes = await this.readStatus(location, target.commit, target.treeHash);
                return { kind: "adopted", tag: target.tag ?? release.tag, commit: target.commit, treeHash: target.treeHash, path: location.path, changes };
            }
            await installIndex(boardIndexTarget(location), { commit: target.commit, tree: target.treeHash, manifestText: target.rawManifest ?? "" });
            const changes = await this.readStatus(location, target.commit, target.treeHash);
            return { kind: "adopted", tag: target.tag ?? release.tag, commit: target.commit, treeHash: target.treeHash, path: location.path, changes };
        });
    }

    /** Needs no catalog entry and no registered source: a removed board must stay removable. */
    async dropIndex(request: RequestBase): Promise<void> {
        if (!request || !isCatalogSourceKey(request.sourceKey) || !isSafeBoardId(request.boardId)) throw new TypeError("Invalid board checkout request.");
        const root = BoardRoot.from(request.root);
        return catalogOperationQueue.runRootAndSource(root.key, request.sourceKey, async () => {
            const repo = catalogRepositoryDirectory(request.sourceKey);
            await catalogCheckoutService.dropIndex({ ...boardIndexTarget({ repo, root, ...boardIndexLocation(repo, root) }),
                sourceKey: request.sourceKey, itemId: request.boardId, itemPath: "" });
        });
    }

    async listReleases(sourceKey: string | undefined, boardId: string): Promise<BoardReleaseEntry[]> {
        const state = await boardCatalogResults.getLastResult(sourceKey);
        // The refresh stores releases in ascending semver order; Board Info lists them newest first.
        return state.result?.boards.find((board) => board.id === boardId)?.releases.slice().reverse().map(({ version, tag, commit, treeHash, date, subject, body, error }) => ({
            version,
            tag,
            commit,
            ...(treeHash ? { treeHash } : {}),
            ...(date ? { date } : {}),
            ...(subject !== undefined ? { subject } : {}),
            ...(body !== undefined ? { body } : {}),
            ...(error ? { error } : {}),
            prerelease: (parseStrictSemVer(version)?.prerelease.length ?? 0) > 0,
        })) ?? [];
    }

    async listCommits(request: RequestBase): Promise<BoardCommitEntry[]> {
        const location = await this.location(request);
        return catalogOperationQueue.runRootAndSource(location.root.key, request.sourceKey, async () => {
            await catalogSourceService.requireSource(request.sourceKey, { enabled: false });
            await this.assertLocationCurrent(location);
            const result = await boardCatalogResults.getLastResult(request.sourceKey);
            const branchCommit = result.result?.branchCommit;
            if (!branchCommit) return [];
            const output = await this.raw(location, true, ["log", "-n", "200", "--format=%H%x00%aI%x00%s%x00%an%x00", branchCommit, "--", location.path]);
            const fields = output.split("\0");
            const entries = [];
            for (let i = 0; i + 3 < fields.length; i += 4) {
                const commit = fields[i].replace(/^\r?\n/, "");
                if (!isGitObjectId(commit)) continue;
                entries.push({ commit, date: fields[i + 1], subject: fields[i + 2], author: fields[i + 3].replace(/\r?\n$/, "") });
            }
            return entries;
        });
    }

    async listBranches(request: RequestBase): Promise<BoardBranchEntry[]> {
        const location = await this.location(request);
        return catalogOperationQueue.runRootAndSource(location.root.key, request.sourceKey, async () => {
            await catalogSourceService.requireSource(request.sourceKey, { enabled: false });
            await this.assertLocationCurrent(location);
            await this.networkRaw(location, ["fetch", "--no-tags", "--no-write-fetch-head", "--recurse-submodules=no", "--prune", "--filter=blob:none", "origin", CATALOG_BRANCH_FETCH_REFSPEC]);
            const output = await this.raw(location, true, ["for-each-ref", "--format=%(refname)%00%(objectname)%00", CATALOG_BRANCH_NAMESPACE]);
            const values = output.split("\0");
            const candidates: BoardBranchEntry[] = [];
            for (let index = 0; index + 1 < values.length; index += 2) {
                const ref = values[index].replace(/^\r?\n/, "");
                const commit = values[index + 1].replace(/\r?\n$/, "");
                if (ref.startsWith(CATALOG_BRANCH_NAMESPACE) && isGitObjectId(commit)) candidates.push({ name: ref.slice(CATALOG_BRANCH_NAMESPACE.length), commit });
            }
            if (!candidates.length) return [];
            const checks = await this.rawInput(location, true, ["cat-file", "--batch-check=%(objectname) %(objecttype)"], `${candidates.map(({ commit }) => `${commit}:${location.path}`).join("\n")}\n`);
            const lines = checks.trim().split(/\r?\n/);
            return candidates.filter((_entry, index) => lines[index]?.endsWith(" tree"));
        });
    }

    private async location(request: RequestBase): Promise<BoardLocation> {
        if (!request || !isCatalogSourceKey(request.sourceKey) || !isSafeBoardId(request.boardId)) throw new TypeError("Invalid board checkout request.");
        const root = BoardRoot.from(request.root);
        const state = await boardCatalogResults.getLastResult(request.sourceKey);
        const catalogPath = state.result?.boards.find((entry) => entry.id === request.boardId)?.path;
        const itemPath = recordedPath(request) ?? catalogPath;
        if (!itemPath) throw new Error("This board is not present in the last successful catalog result.");
        const repo = catalogRepositoryDirectory(request.sourceKey);
        const { index, pin } = boardIndexLocation(repo, root);
        return { repo, root, index, pin, path: itemPath, catalogPath, sourceKey: request.sourceKey, boardId: request.boardId };
    }

    private async assertLocationCurrent(location: BoardLocation): Promise<void> {
        const state = await boardCatalogResults.getLastResult(location.sourceKey);
        const board = state.result?.boards.find((entry) => entry.id === location.boardId);
        if (board?.path !== location.catalogPath) throw new Error("The board path changed in the catalog; refresh and retry.");
    }

    private async currentCheckout(location: BoardLocation, fallback: RecordedRequest): Promise<{ commit: string; treeHash: string }> {
        return catalogCheckoutService.currentCheckout(this.checkoutTarget(location), fallback,
            (commit, treeHash) => this.ensureIndex(location, commit, treeHash));
    }

    private async raw(location: BoardLocation, noLazyFetch: boolean, args: string[]): Promise<string> {
        return catalogCheckoutService.raw(this.checkoutTarget(location), noLazyFetch, args);
    }

    private async rawInput(location: BoardLocation, noLazyFetch: boolean, args: string[], input: string): Promise<string> {
        return catalogCheckoutService.rawInput(this.checkoutTarget(location), noLazyFetch, args, input);
    }

    private async networkRaw(location: BoardLocation, args: string[]): Promise<string> {
        return runGit(catalogGitTarget(location), args, { noLazyFetch: true, deadlineMs: GIT_FETCH_DEADLINE_MS });
    }

    private async resolve(location: BoardLocation, ref: BoardCheckoutRef, fetchManifest = true): Promise<Resolved> {
        if (!ref || typeof ref !== "object") throw new TypeError("A Git board ref is required.");
        let commit: string;
        let version = "";
        let tag: string | undefined;
        if (ref.kind === "release") {
            const release = await boardCatalogResults.resolveRelease(location.sourceKey, location.boardId, ref.version);
            if (!release?.treeHash) throw new Error(`Release ${ref.version} is not valid in the last catalog result.`);
            ({ commit, tag } = release);
            version = ref.version;
            if (ref.expectedCommit !== undefined) {
                if (!isGitObjectId(ref.expectedCommit)) throw new TypeError("The expected release commit must be a full object id.");
                if (ref.expectedCommit.toLowerCase() !== commit.toLowerCase()) {
                    throw codedError(BOARD_TARGET_MOVED, `Release ${ref.version} moved from ${ref.expectedCommit} to ${commit}.`);
                }
            }
        } else if (ref.kind === "branch") {
            if (!isValidCatalogBranch(ref.name)) throw new TypeError("Invalid branch name.");
            commit = (await this.raw(location, true, ["rev-parse", "--verify", `${catalogBranchRef(ref.name)}^{commit}`])).trim();
        } else {
            if (!isGitObjectId(ref.commit)) throw new TypeError("A full Git object id is required.");
            commit = ref.commit;
            try { commit = (await this.raw(location, true, ["rev-parse", "--verify", `${commit}^{commit}`])).trim(); }
            catch {
                await this.networkRaw(location, ["fetch", "--no-tags", "--no-write-fetch-head", "--recurse-submodules=no", "--filter=blob:none", "origin", commit]);
                commit = (await this.raw(location, true, ["rev-parse", "--verify", `${commit}^{commit}`])).trim();
            }
        }
        if (!isGitObjectId(commit)) throw new Error("Git did not resolve a full commit id.");
        const treeHash = await catalogCheckoutService.resolveMappedTree(this.checkoutTarget(location), commit, location.path,
            ref.kind === "commit" ? () => this.networkRaw(location, ["fetch", "--no-tags", "--no-write-fetch-head", "--recurse-submodules=no", "--filter=blob:none", "origin", commit]).then((): undefined => undefined) : undefined,
            "Board");
        const entry = parseTreeEntry(await this.raw(location, true, ["ls-tree", "-z", treeHash, "--", "board-manifest.json"]));
        if (!entry || !["100644", "100755"].includes(entry.mode) || entry.type !== "blob" || !isGitObjectId(entry.object)) throw new Error("Board tree has no ordinary board-manifest.json blob.");
        const blobId = entry.object;
        const rawManifest = await catalogCheckoutService.readMappedBlob(this.checkoutTarget(location), blobId,
            MAX_BOARD_MANIFEST_BYTES, "board-manifest.json",
            fetchManifest && ref.kind !== "release"
                ? () => boardCatalogRepository.fetchObjectBlobs(location.sourceKey, [blobId], location.root.path)
                : undefined,
            "board-manifest.json exceeds the 4 MiB size limit.");
        if (rawManifest === undefined) {
            if (fetchManifest) throw new Error("board-manifest.json is unavailable locally.");
            return { commit, treeHash, version, ...(tag ? { tag } : {}) };
        }
        const manifest = parseBoardCheckoutManifest(rawManifest);
        if (version && manifest.version !== version) throw new Error(`Manifest version does not match release ${version}.`);
        if (fetchManifest) this.assertCompatible(manifest.minAppVersion);
        version = manifest.version;
        return { commit, treeHash, version, ...(tag ? { tag } : {}), ...(manifest.minAppVersion ? { minAppVersion: manifest.minAppVersion } : {}), rawManifest };
    }

    private assertCompatible(minAppVersion?: string): void {
        const compatibility = getBoardCompatibility({ minAppVersion }, { appVersion: getAppVersion() });
        if (!compatibility.compatible) throw codedError(BOARD_INCOMPATIBLE, compatibility.reason ?? "This board requires a newer Persephone version.");
    }

    private async ensureIndex(location: BoardLocation, commit: string, treeHash: string): Promise<void> {
        return catalogCheckoutService.ensureIndex(this.checkoutTarget(location), commit, treeHash, async () => {
            const resolved = await this.resolve(location, { kind: "commit", commit }, false);
            const manifestText = resolved.rawManifest
                ?? await fs.readFile(path.join(location.root.path, "board-manifest.json"), "utf8").catch(() => "");
            return { treeHash: resolved.treeHash, manifestText };
        }, (target, manifestText) => markBoardIndexOmissions(target, manifestText), "board");
    }

    private async readStatus(location: BoardLocation, commit: string, treeHash: string): Promise<BoardCheckoutStatus> {
        return catalogCheckoutService.status(this.checkoutTarget(location), commit, treeHash, refreshIndex);
    }

    private checkoutTarget(location: BoardLocation) {
        return { ...boardIndexTarget(location), sourceKey: location.sourceKey, itemId: location.boardId, itemPath: location.path };
    }
}

export const boardCheckoutService = new BoardCheckoutService();
