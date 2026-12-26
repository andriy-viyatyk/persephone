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
import { boardCatalogRepository } from "./board-catalog-repository";
import { catalogRepositoryDirectory } from "../catalog/catalog-repository";
import { catalogSourceService } from "../catalog/catalog-source-service";
import { boardCatalogResults } from "./board-catalog-results";
import { catalogOperationQueue } from "../catalog/catalog-operation-queue";
import { catalogCheckoutService } from "../catalog/catalog-checkout";
import { getAppVersion } from "../app/version-service";
import { parseNulList, parseTreeEntry } from "../git/git-output";
import { gitTransferLimits, runGit } from "../git/git-runner";
import { boardIndexLocation, boardIndexTarget, clearBoardCreated, installIndex, markBoardCreated, markBoardIndexOmissions, readBoardCreated, refreshIndex } from "./board-index-store";
import { clearAbandonedLocks, isNotFound, resolveCatalogCheckout } from "../catalog/catalog-index-store";
import type { CatalogOperation } from "../catalog/catalog-operations";
import { CATALOG_BRANCH_FETCH_REFSPEC, CATALOG_BRANCH_NAMESPACE, catalogBranchRef } from "../catalog/catalog-branch-ref";

interface RequestBase { sourceKey: string; boardId: string; root: string; path?: string; }
interface RecordedRequest extends RequestBase { commit: string; treeHash: string; }
/** `path` is where the installed files live in the repository; `catalogPath` is what the catalog says now. */
interface BoardLocation { repo: string; root: BoardRoot; index: string; pin: string; path: string; catalogPath?: string; sourceKey: string; boardId: string; }
interface Resolved { commit: string; treeHash: string; version: string; tag?: string; minAppVersion?: string; rawManifest?: string; }

/** The catalog path kept in the install record; absent for older records and for an invalid value. */
export function recordedPath(request: { boardId: string; path?: string }): string | undefined {
    if (request.path === undefined) return undefined;
    try { return validateCatalogEntryPath(request.boardId, request.path, "board"); } catch { return undefined; }
}

export class BoardCheckoutService {
    async install(request: RequestBase & { ref: BoardCheckoutRef }, operation?: CatalogOperation): Promise<{ commit: string; treeHash: string; version: string; path: string }> {
        const location = await this.location(request);
        return catalogOperationQueue.runRootAndSource(location.root.key, request.sourceKey, async () => {
            operation?.signal.throwIfAborted();
            await catalogSourceService.requireSource(request.sourceKey, { enabled: false });
            /** True when the folder is there (and empty); throws when it holds anything. */
            const assertFree = async (): Promise<boolean> => {
                const existing = await fs.stat(location.root.path).catch((): undefined => undefined);
                if (existing && (!existing.isDirectory() || (await fs.readdir(location.root.path)).length > 0)) {
                    throw new Error("The board install folder already exists and is not empty.");
                }
                return !!existing;
            };
            await assertFree();
            await this.assertLocationCurrent(location);
            const resolved = await this.resolve(location, request.ref, true, operation?.signal);
            let version = "";
            let madeFolder = false;
            await catalogCheckoutService.materialize(this.checkoutTarget(location), {
                to: resolved.treeHash,
                mode: "install",
                operation,
                beforeApply: async () => {
                    const existed = await assertFree();
                    await fs.mkdir(location.root.path, { recursive: true });
                    madeFolder = !existed;
                    return madeFolder;
                },
                afterApply: async () => {
                    const installed = parseBoardCheckoutManifest(await fs.readFile(path.join(location.root.path, "board-manifest.json"), "utf8"));
                    if (installed.version !== resolved.version) throw new Error("Installed manifest version does not match the selected ref.");
                    version = installed.version;
                    await this.raw(location, true, ["update-ref", location.pin, resolved.commit]);
                    // Last: a failed or cancelled install leaves no mark.
                    if (madeFolder) await markBoardCreated(boardIndexTarget(location), resolved.commit);
                    else await clearBoardCreated(boardIndexTarget(location));
                },
            });
            return { commit: resolved.commit, treeHash: resolved.treeHash, version, path: location.path };
        });
    }

    /**
     * The checkout of an install that ended before its record was written: `root` carries the mark of an install
     * and is the unchanged release. Undefined for every other folder. Changes no file of the folder.
     */
    async findUnrecordedInstall(request: RequestBase & { ref: BoardCheckoutRef }): Promise<{ commit: string; treeHash: string; version: string; path: string } | undefined> {
        const location = await this.location(request);
        return catalogOperationQueue.runRootAndSource(location.root.key, request.sourceKey, async () => {
            await catalogSourceService.requireSource(request.sourceKey, { enabled: false });
            await this.assertLocationCurrent(location);
            // The cheap proofs first: most folders that are there were never made by an install.
            const folder = await fs.lstat(location.root.path).catch((): undefined => undefined);
            if (!folder?.isDirectory()) return undefined;
            try { await fs.access(location.index); }
            catch (error) {
                if (isNotFound(error)) return undefined;
                throw error;
            }
            const created = await readBoardCreated(boardIndexTarget(location));
            if (!created) return undefined;
            await clearAbandonedLocks(this.checkoutTarget(location));
            const release = await this.resolve(location, request.ref);
            const pinned = (await this.raw(location, true, ["for-each-ref", "--format=%(objectname)", location.pin])).trim();
            if (created !== release.commit || pinned !== release.commit) return undefined;
            if (await this.raw(location, true, ["diff-index", "--cached", "--name-only", "-z", release.treeHash])) return undefined;
            const changes = await this.readStatus(location, release.commit, release.treeHash);
            if (changes.modified.length || changes.deleted.length || changes.untracked.length) return undefined;
            const skipped = parseNulList(await this.raw(location, true, ["ls-files", "-v", "-z"]));
            if (skipped.some((record) => record.startsWith("S "))) return undefined;
            let version: string;
            try {
                version = parseBoardCheckoutManifest(await fs.readFile(path.join(location.root.path, "board-manifest.json"), "utf8")).version;
            } catch { return undefined; }
            if (version !== release.version) return undefined;
            return { commit: release.commit, treeHash: release.treeHash, version, path: location.path };
        });
    }

    async status(request: RecordedRequest): Promise<BoardCheckoutStatus> {
        const location = await this.location(request);
        return catalogOperationQueue.runRootAndSource(location.root.key, request.sourceKey, async () => {
            await catalogSourceService.requireSource(request.sourceKey, { enabled: false });
            await this.assertLocationCurrent(location);
            const installed = await this.currentCheckout(location, request);
            return { ...await this.readStatus(installed.location, installed.commit, installed.treeHash), path: installed.location.path };
        });
    }

    async switch(request: RecordedRequest & { ref: BoardCheckoutRef }, operation?: CatalogOperation): Promise<{ commit: string; treeHash: string; version: string; path: string }> {
        const location = await this.location(request);
        return catalogOperationQueue.runRootAndSource(location.root.key, request.sourceKey, async () => {
            await catalogSourceService.requireSource(request.sourceKey, { enabled: false });
            operation?.signal.throwIfAborted();
            await this.assertLocationCurrent(location);
            const installed = await this.currentCheckout(location, request);
            // The target follows the catalog; a board that left it stays where its files come from.
            const next = { ...location, path: location.catalogPath ?? installed.location.path };
            const target = await this.resolve(next, request.ref, true, operation?.signal);
            const changes = await this.readStatus(installed.location, installed.commit, installed.treeHash);
            if (hasTrackedCatalogChanges(changes)) {
                throw codedError(BOARD_LOCAL_CHANGES, "Tracked board files have local changes. Discard them before switching.");
            }
            await catalogCheckoutService.switch(this.checkoutTarget(next), installed, target, changes, { operation });
            return { commit: target.commit, treeHash: target.treeHash, version: target.version, path: next.path };
        });
    }

    async discard(request: RecordedRequest): Promise<BoardCheckoutStatus> {
        const location = await this.location(request);
        return catalogOperationQueue.runRootAndSource(location.root.key, request.sourceKey, async () => {
            await catalogSourceService.requireSource(request.sourceKey, { enabled: false });
            await this.assertLocationCurrent(location);
            const installed = await this.currentCheckout(location, request);
            await catalogCheckoutService.materialize(this.checkoutTarget(installed.location), {
                to: installed.treeHash,
                mode: "restore",
                beforeApply: async () => {
                    const skipped = parseNulList(await this.raw(location, true, ["ls-files", "-v", "-z"]))
                        .filter((record) => record.startsWith("S ")).map((record) => record.slice(2));
                    if (skipped.length) await this.rawInput(location, true, ["update-index", "--no-skip-worktree", "-z", "--stdin"], `${skipped.join("\0")}\0`);
                },
            });
            return { ...await this.readStatus(installed.location, installed.commit, installed.treeHash), path: installed.location.path };
        });
    }

    async adopt(request: RequestBase & { version: string }): Promise<BoardAdoptionResult> {
        const location = await this.location(request);
        return catalogOperationQueue.runRootAndSource(location.root.key, request.sourceKey, async () => {
            await catalogSourceService.requireSource(request.sourceKey, { enabled: true });
            await this.assertLocationCurrent(location);
            await clearAbandonedLocks(this.checkoutTarget(location));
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
            const target = boardIndexTarget({ repo, root, ...boardIndexLocation(repo, root) });
            await catalogCheckoutService.dropIndex({ ...target, sourceKey: request.sourceKey, itemId: request.boardId, itemPath: "" });
            try { await fs.access(repo); } catch { return; }
            await clearBoardCreated(target);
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
            await this.networkRaw(location, ["fetch", "--progress", "--no-tags", "--no-write-fetch-head", "--recurse-submodules=no", "--prune", "--filter=blob:none", "origin", CATALOG_BRANCH_FETCH_REFSPEC]);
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

    /** The installed checkout and where its files come from: a switch that was not recorded may have moved them. */
    private async currentCheckout(location: BoardLocation, recorded: RecordedRequest): Promise<{ location: BoardLocation; commit: string; treeHash: string }> {
        const target = this.checkoutTarget(location);
        await clearAbandonedLocks(target);
        const { commit, treeHash, path: itemPath } = await resolveCatalogCheckout(target, location.boardId,
            { commit: recorded.commit, treeHash: recorded.treeHash, path: location.path });
        const current = { ...location, path: itemPath };
        await this.ensureIndex(current, commit, treeHash);
        return { location: current, commit, treeHash };
    }

    private async raw(location: BoardLocation, noLazyFetch: boolean, args: string[]): Promise<string> {
        return catalogCheckoutService.raw(this.checkoutTarget(location), noLazyFetch, args);
    }

    private async rawInput(location: BoardLocation, noLazyFetch: boolean, args: string[], input: string): Promise<string> {
        return catalogCheckoutService.rawInput(this.checkoutTarget(location), noLazyFetch, args, input);
    }

    private async networkRaw(location: BoardLocation, args: string[], signal?: AbortSignal): Promise<string> {
        return runGit({ repo: location.repo }, args, { noLazyFetch: true, ...gitTransferLimits(location.repo, true), signal });
    }

    /** Reads objects only, so without the work tree: the board folder and its parents may not exist. */
    private async resolve(location: BoardLocation, ref: BoardCheckoutRef, fetchManifest = true, signal?: AbortSignal): Promise<Resolved> {
        const read = (args: string[]) => runGit({ repo: location.repo }, args, { noLazyFetch: true });
        const fetchCommit = (commit: string) => this.networkRaw(location,
            ["fetch", "--progress", "--no-tags", "--no-write-fetch-head", "--recurse-submodules=no", "--filter=blob:none", "origin", commit], signal);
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
            commit = (await read(["rev-parse", "--verify", `${catalogBranchRef(ref.name)}^{commit}`])).trim();
        } else {
            if (!isGitObjectId(ref.commit)) throw new TypeError("A full Git object id is required.");
            commit = ref.commit;
            try { commit = (await read(["rev-parse", "--verify", `${commit}^{commit}`])).trim(); }
            catch {
                await fetchCommit(commit);
                commit = (await read(["rev-parse", "--verify", `${commit}^{commit}`])).trim();
            }
        }
        if (!isGitObjectId(commit)) throw new Error("Git did not resolve a full commit id.");
        const treeHash = await catalogCheckoutService.resolveMappedTree(this.checkoutTarget(location), commit, location.path,
            ref.kind === "commit" ? () => fetchCommit(commit).then((): undefined => undefined) : undefined,
            "Board");
        const entry = parseTreeEntry(await read(["ls-tree", "-z", treeHash, "--", "board-manifest.json"]));
        if (!entry || !["100644", "100755"].includes(entry.mode) || entry.type !== "blob" || !isGitObjectId(entry.object)) throw new Error("Board tree has no ordinary board-manifest.json blob.");
        const blobId = entry.object;
        const rawManifest = await catalogCheckoutService.readMappedBlob(this.checkoutTarget(location), blobId,
            MAX_BOARD_MANIFEST_BYTES, "board-manifest.json",
            fetchManifest && ref.kind !== "release"
                ? () => boardCatalogRepository.fetchObjectBlobs(location.sourceKey, [blobId], signal)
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
