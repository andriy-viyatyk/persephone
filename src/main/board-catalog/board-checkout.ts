import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { BoardRoot } from "../../shared/board/board-root";
import { isSafeBoardId } from "../../shared/board/board-data-id";
import { isValidCatalogBranch } from "../../shared/board/catalog-source";
import { BOARD_INCOMPATIBLE, BOARD_LOCAL_CHANGES, BOARD_TARGET_MOVED, boardZipOmissionPaths, parseBoardCheckoutManifest, type BoardBranchEntry, type BoardCheckoutRef, type BoardCheckoutStatus, type BoardCommitEntry, type BoardReleaseEntry } from "../../shared/board/board-checkout";
import { codedError } from "../../shared/coded-error";
import { getBoardCompatibility, parseStrictSemVer } from "../../shared/version-utils";
import { errMessage } from "../../shared/utils";
import { catalogGit } from "../git-binary";
import { catalogRepository, catalogRepositoryDirectory } from "./catalog-repository";
import { boardCatalogService } from "./catalog-service";
import { catalogOperationQueue } from "./catalog-operation-queue";
import { getAppVersion } from "../version-service";

const OBJECT_ID = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/i;
const BRANCH_NAMESPACE = "refs/persephone/board-branches/";
const INSTALLED_NAMESPACE = "refs/persephone/installed/";
const MAX_MANIFEST_BYTES = 4 * 1024 * 1024;
const MAX_GIT_OUTPUT_BYTES = 64 * 1024 * 1024;
const NETWORK_DEADLINE_MS = 120_000;

interface RequestBase { sourceKey: string; boardId: string; root: string; }
interface RecordedRequest extends RequestBase { commit: string; treeHash: string; }
interface BoardLocation { repo: string; root: BoardRoot; index: string; pin: string; path: string; sourceKey: string; boardId: string; }
interface Resolved { commit: string; treeHash: string; version: string; tag?: string; minAppVersion?: string; rawManifest?: string; }

function validObjectId(value: string): boolean { return OBJECT_ID.test(value); }

function parseNul(output: string): string[] {
    if (!output) return [];
    const values = output.split("\0");
    if (values[values.length - 1] === "") values.pop();
    return values;
}

export class BoardCheckoutService {
    async install(request: RequestBase & { ref: BoardCheckoutRef }): Promise<{ commit: string; treeHash: string; version: string }> {
        const location = await this.location(request);
        return catalogOperationQueue.runRootAndSource(location.root.key, request.sourceKey, async () => {
            await boardCatalogService.assertSourceAvailable(request.sourceKey);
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
                return { commit: resolved.commit, treeHash: resolved.treeHash, version: installed.version };
            } catch (error) {
                const failures: string[] = [];
                try { await this.cleanupCreatedInstall(location, !existing); } catch (cleanupError) { failures.push(errMessage(cleanupError)); }
                try { await fs.rm(location.index, { force: true }); } catch (cleanupError) { failures.push(errMessage(cleanupError)); }
                if (failures.length) throw new Error(`${errMessage(error)} Cleanup also failed: ${failures.join("; ")}`, { cause: error });
                throw error;
            }
        });
    }

    async status(request: RecordedRequest): Promise<BoardCheckoutStatus> {
        const location = await this.location(request);
        return catalogOperationQueue.runRootAndSource(location.root.key, request.sourceKey, async () => {
            await boardCatalogService.assertSourceAvailable(request.sourceKey);
            await this.assertLocationCurrent(location);
            const installed = await this.currentCheckout(location, request);
            return this.readStatus(location, installed.commit, installed.treeHash);
        });
    }

    async switch(request: RecordedRequest & { ref: BoardCheckoutRef }): Promise<{ commit: string; treeHash: string; version: string }> {
        const location = await this.location(request);
        return catalogOperationQueue.runRootAndSource(location.root.key, request.sourceKey, async () => {
            await boardCatalogService.assertSourceAvailable(request.sourceKey);
            await this.assertLocationCurrent(location);
            const target = await this.resolve(location, request.ref);
            const installed = await this.currentCheckout(location, request);
            const changes = await this.readStatus(location, installed.commit, installed.treeHash);
            if (changes.modified.length || changes.deleted.length) {
                throw codedError(BOARD_LOCAL_CHANGES, "Tracked board files have local changes. Discard them before switching.");
            }
            try {
                await this.raw(location, false, ["read-tree", "-u", "-m", installed.treeHash, target.treeHash]);
            } catch (error) {
                try { await this.raw(location, false, ["read-tree", "-u", "--reset", installed.treeHash]); }
                catch (rollbackError) {
                    throw new Error(`Switch failed: ${errMessage(error)} Rollback failed: ${errMessage(rollbackError)}`, { cause: rollbackError });
                }
                throw error;
            }
            try {
                await this.raw(location, true, ["update-ref", location.pin, target.commit]);
            } catch (error) {
                const failures: string[] = [];
                try { await this.raw(location, false, ["read-tree", "-u", "--reset", installed.treeHash]); } catch (rollbackError) { failures.push(`tree rollback: ${errMessage(rollbackError)}`); }
                try { await this.raw(location, true, ["update-ref", location.pin, installed.commit]); } catch (pinError) { failures.push(`pin restore: ${errMessage(pinError)}`); }
                throw new Error(`Could not pin selected commit: ${errMessage(error)}${failures.length ? `; ${failures.join("; ")}` : ""}`, { cause: error });
            }
            return { commit: target.commit, treeHash: target.treeHash, version: target.version };
        });
    }

    async discard(request: RecordedRequest): Promise<BoardCheckoutStatus> {
        const location = await this.location(request);
        return catalogOperationQueue.runRootAndSource(location.root.key, request.sourceKey, async () => {
            await boardCatalogService.assertSourceAvailable(request.sourceKey);
            await this.assertLocationCurrent(location);
            const installed = await this.currentCheckout(location, request);
            const skipped = parseNul(await this.raw(location, true, ["ls-files", "-v", "-z"]))
                .filter((record) => record.startsWith("S ")).map((record) => record.slice(2));
            if (skipped.length) await this.rawInput(location, true, ["update-index", "--no-skip-worktree", "-z", "--stdin"], `${skipped.join("\0")}\0`);
            await this.raw(location, false, ["read-tree", "-u", "--reset", installed.treeHash]);
            return this.readStatus(location, installed.commit, installed.treeHash);
        });
    }

    async adopt(request: RequestBase & { version: string }): Promise<{ kind: "adopted"; tag: string; commit: string; treeHash: string; changes: BoardCheckoutStatus } | { kind: "no-release" }> {
        const location = await this.location(request);
        return catalogOperationQueue.runRootAndSource(location.root.key, request.sourceKey, async () => {
            await boardCatalogService.assertSourceAvailable(request.sourceKey);
            await this.assertLocationCurrent(location);
            const release = await boardCatalogService.resolveRelease(request.sourceKey, request.boardId, request.version);
            if (!release?.treeHash) return { kind: "no-release" };
            const target = await this.resolve(location, { kind: "release", version: request.version });
            const indexExists = await fs.access(location.index).then(() => true, () => false);
            const pinnedCommit = (await this.raw(location, true, ["for-each-ref", "--format=%(objectname)", location.pin])).trim();
            if (indexExists && pinnedCommit.toLowerCase() === target.commit.toLowerCase()) {
                const changes = await this.readStatus(location, target.commit, target.treeHash);
                return { kind: "adopted", tag: target.tag ?? release.tag, commit: target.commit, treeHash: target.treeHash, changes };
            }
            const tempIndex = `${location.index}.${process.pid}.${Date.now()}.tmp`;
            const temporary = { ...location, index: tempIndex };
            let indexInstalled = false;
            try {
                await fs.mkdir(path.dirname(location.index), { recursive: true });
                await this.raw(temporary, true, ["read-tree", target.treeHash]);
                await this.markOmissions(temporary, target.rawManifest ?? "");
                await this.refreshIndex(temporary);
                const changes = await this.readStatus(temporary, target.commit, target.treeHash);
                await fs.rename(tempIndex, location.index);
                indexInstalled = true;
                await this.raw(location, true, ["update-ref", location.pin, target.commit]);
                return { kind: "adopted", tag: target.tag ?? release.tag, commit: target.commit, treeHash: target.treeHash, changes };
            } catch (error) {
                await fs.rm(tempIndex, { force: true }).catch((): undefined => undefined);
                if (indexInstalled) await fs.rm(location.index, { force: true }).catch((): undefined => undefined);
                throw error;
            }
        });
    }

    async dropIndex(request: RequestBase): Promise<void> {
        const location = await this.location(request);
        return catalogOperationQueue.runRootAndSource(location.root.key, request.sourceKey, async () => {
            await boardCatalogService.assertSourceAvailable(request.sourceKey);
            await this.assertLocationCurrent(location);
            await fs.rm(location.index, { force: true });
            try { await fs.access(location.repo); } catch { return; }
            await this.raw(location, true, ["update-ref", "-d", location.pin]).catch((error: unknown) => {
                if (!/could not lock|not found|cannot lock ref|reference does not exist/i.test(errMessage(error))) throw error;
            });
        });
    }

    async listReleases(sourceKey: string | undefined, boardId: string): Promise<BoardReleaseEntry[]> {
        const state = await boardCatalogService.getLastResult(sourceKey);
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
            await boardCatalogService.assertSourceAvailable(request.sourceKey);
            await this.assertLocationCurrent(location);
            const result = await boardCatalogService.getLastResult(request.sourceKey);
            const branchCommit = result.result?.branchCommit;
            if (!branchCommit) return [];
            const output = await this.raw(location, true, ["log", "-n", "200", "--format=%H%x00%aI%x00%s%x00%an%x00", branchCommit, "--", location.path]);
            const fields = output.split("\0");
            const entries = [];
            for (let i = 0; i + 3 < fields.length; i += 4) {
                const commit = fields[i].replace(/^\r?\n/, "");
                if (!validObjectId(commit)) continue;
                entries.push({ commit, date: fields[i + 1], subject: fields[i + 2], author: fields[i + 3].replace(/\r?\n$/, "") });
            }
            return entries;
        });
    }

    async listBranches(request: RequestBase): Promise<BoardBranchEntry[]> {
        const location = await this.location(request);
        return catalogOperationQueue.runRootAndSource(location.root.key, request.sourceKey, async () => {
            await boardCatalogService.assertSourceAvailable(request.sourceKey);
            await this.assertLocationCurrent(location);
            await this.networkRaw(location, ["fetch", "--no-tags", "--no-write-fetch-head", "--recurse-submodules=no", "--prune", "--filter=blob:none", "origin", "+refs/heads/*:refs/persephone/board-branches/*"]);
            const output = await this.raw(location, true, ["for-each-ref", "--format=%(refname)%00%(objectname)%00", BRANCH_NAMESPACE]);
            const values = output.split("\0");
            const candidates: BoardBranchEntry[] = [];
            for (let index = 0; index + 1 < values.length; index += 2) {
                const ref = values[index].replace(/^\r?\n/, "");
                const commit = values[index + 1].replace(/\r?\n$/, "");
                if (ref.startsWith(BRANCH_NAMESPACE) && validObjectId(commit)) candidates.push({ name: ref.slice(BRANCH_NAMESPACE.length), commit });
            }
            if (!candidates.length) return [];
            const checks = await this.rawInput(location, true, ["cat-file", "--batch-check=%(objectname) %(objecttype)"], `${candidates.map(({ commit }) => `${commit}:${location.path}`).join("\n")}\n`);
            const lines = checks.trim().split(/\r?\n/);
            return candidates.filter((_entry, index) => lines[index]?.endsWith(" tree"));
        });
    }

    private async location(request: RequestBase): Promise<BoardLocation> {
        if (!request || !/^[a-f0-9]{16}$/.test(request.sourceKey) || !isSafeBoardId(request.boardId)) throw new TypeError("Invalid board checkout request.");
        const root = BoardRoot.from(request.root);
        const state = await boardCatalogService.getLastResult(request.sourceKey);
        const board = state.result?.boards.find((entry) => entry.id === request.boardId);
        if (!board) throw new Error("This board is not present in the last successful catalog result.");
        const repo = catalogRepositoryDirectory(request.sourceKey);
        const digest = createHash("sha256").update(root.key, "utf8").digest("hex");
        return { repo, root, index: path.join(repo, "board-index", digest), pin: `${INSTALLED_NAMESPACE}${digest}`, path: board.path, sourceKey: request.sourceKey, boardId: request.boardId };
    }

    private async assertLocationCurrent(location: BoardLocation): Promise<void> {
        const state = await boardCatalogService.getLastResult(location.sourceKey);
        const board = state.result?.boards.find((entry) => entry.id === location.boardId);
        if (!board || board.path !== location.path) throw new Error("The board path changed in the catalog; refresh and retry.");
    }

    private async currentCheckout(location: BoardLocation, fallback: RecordedRequest): Promise<{ commit: string; treeHash: string }> {
        const pinnedCommit = (await this.raw(location, true, ["for-each-ref", "--format=%(objectname)", location.pin])).trim();
        const commit = pinnedCommit || fallback.commit;
        const treeHash = pinnedCommit
            ? (await this.raw(location, true, ["rev-parse", "--verify", `${commit}:${location.path}`])).trim()
            : fallback.treeHash;
        if (!validObjectId(commit) || !validObjectId(treeHash)) throw new Error("The installed board pin or recorded checkout is invalid.");
        if ((await this.raw(location, true, ["cat-file", "-t", treeHash])).trim() !== "tree") {
            throw new Error("The installed board pin does not resolve to a tree.");
        }
        await this.ensureIndex(location, commit, treeHash);
        return { commit, treeHash };
    }

    private async raw(location: BoardLocation, noLazyFetch: boolean, args: string[]): Promise<string> {
        return this.runBounded(location, noLazyFetch, args);
    }

    private async rawInput(location: BoardLocation, noLazyFetch: boolean, args: string[], input: string): Promise<string> {
        return this.runBounded(location, noLazyFetch, args, input);
    }

    private async runBounded(location: BoardLocation, noLazyFetch: boolean, args: string[], input?: string): Promise<string> {
        const controller = new AbortController();
        let outputBytes = 0;
        let exceeded = false;
        const git = await catalogGit(location.repo, {
            indexFile: location.index,
            noLazyFetch,
            abort: controller.signal,
            ...(input === undefined ? {} : { input: () => input }),
        });
        git.outputHandler((_command, stdout, stderr) => {
            const count = (chunk: Buffer | string): void => {
                outputBytes += Buffer.byteLength(chunk);
                if (outputBytes > MAX_GIT_OUTPUT_BYTES && !exceeded) {
                    exceeded = true;
                    controller.abort();
                }
            };
            stdout.on("data", count);
            stderr.on("data", count);
        });
        try {
            return await git.raw([`--git-dir=${location.repo}`, `--work-tree=${location.root.path}`, ...args]);
        } catch (error) {
            if (exceeded) throw new Error(`Git output exceeded the ${MAX_GIT_OUTPUT_BYTES} byte limit.`, { cause: error });
            throw error;
        }
    }

    private async networkRaw(location: BoardLocation, args: string[]): Promise<string> {
        const controller = new AbortController();
        const deadline = setTimeout(() => controller.abort(), NETWORK_DEADLINE_MS);
        let outputBytes = 0;
        let exceeded = false;
        try {
            const git = await catalogGit(location.repo, { indexFile: location.index, noLazyFetch: true, abort: controller.signal });
            git.outputHandler((_command, stdout, stderr) => {
                const count = (chunk: Buffer | string): void => {
                    outputBytes += Buffer.byteLength(chunk);
                    if (outputBytes > MAX_GIT_OUTPUT_BYTES && !exceeded) {
                        exceeded = true;
                        controller.abort();
                    }
                };
                stdout.on("data", count);
                stderr.on("data", count);
            });
            try { return await git.raw([`--git-dir=${location.repo}`, `--work-tree=${location.root.path}`, ...args]); }
            catch (error) {
                if (exceeded) throw new Error(`Git output exceeded the ${MAX_GIT_OUTPUT_BYTES} byte limit.`, { cause: error });
                throw error;
            }
        } finally { clearTimeout(deadline); }
    }

    private async resolve(location: BoardLocation, ref: BoardCheckoutRef, fetchManifest = true): Promise<Resolved> {
        if (!ref || typeof ref !== "object") throw new TypeError("A Git board ref is required.");
        let commit: string;
        let version = "";
        let tag: string | undefined;
        if (ref.kind === "release") {
            const release = await boardCatalogService.resolveRelease(location.sourceKey, location.boardId, ref.version);
            if (!release?.treeHash) throw new Error(`Release ${ref.version} is not valid in the last catalog result.`);
            ({ commit, tag } = release);
            version = ref.version;
            if (ref.expectedCommit !== undefined) {
                if (!validObjectId(ref.expectedCommit)) throw new TypeError("The expected release commit must be a full object id.");
                if (ref.expectedCommit.toLowerCase() !== commit.toLowerCase()) {
                    throw codedError(BOARD_TARGET_MOVED, `Release ${ref.version} moved from ${ref.expectedCommit} to ${commit}.`);
                }
            }
        } else if (ref.kind === "branch") {
            if (!isValidCatalogBranch(ref.name)) throw new TypeError("Invalid branch name.");
            commit = (await this.raw(location, true, ["rev-parse", "--verify", `${BRANCH_NAMESPACE}${ref.name}^{commit}`])).trim();
        } else {
            if (!validObjectId(ref.commit)) throw new TypeError("A full Git object id is required.");
            commit = ref.commit;
            try { commit = (await this.raw(location, true, ["rev-parse", "--verify", `${commit}^{commit}`])).trim(); }
            catch {
                await this.networkRaw(location, ["fetch", "--no-tags", "--no-write-fetch-head", "--recurse-submodules=no", "--filter=blob:none", "origin", commit]);
                commit = (await this.raw(location, true, ["rev-parse", "--verify", `${commit}^{commit}`])).trim();
            }
        }
        if (!validObjectId(commit)) throw new Error("Git did not resolve a full commit id.");
        let treeHash: string;
        try {
            treeHash = (await this.raw(location, true, ["rev-parse", "--verify", `${commit}:${location.path}`])).trim();
            if (!validObjectId(treeHash) || (await this.raw(location, true, ["cat-file", "-t", treeHash])).trim() !== "tree") throw new Error("Board path does not resolve to a tree.");
        } catch (error) {
            if (ref.kind !== "commit") throw error;
            await this.networkRaw(location, ["fetch", "--no-tags", "--no-write-fetch-head", "--recurse-submodules=no", "--filter=blob:none", "origin", commit]);
            treeHash = (await this.raw(location, true, ["rev-parse", "--verify", `${commit}:${location.path}`])).trim();
            if (!validObjectId(treeHash) || (await this.raw(location, true, ["cat-file", "-t", treeHash])).trim() !== "tree") throw error;
        }
        const manifestLine = await this.raw(location, true, ["ls-tree", "-z", treeHash, "--", "board-manifest.json"]);
        const tab = manifestLine.indexOf("\t");
        const [mode, type, blobId] = manifestLine.slice(0, tab).split(" ");
        if (tab < 0 || !["100644", "100755"].includes(mode) || type !== "blob" || !validObjectId(blobId)) throw new Error("Board tree has no ordinary board-manifest.json blob.");
        let sizeText = await this.rawInput(location, true, ["cat-file", "--batch-check"], `${blobId}\n`);
        let sizeMatch = /^\S+ blob (\d+)\s*$/.exec(sizeText);
        if (!sizeMatch && fetchManifest && ref.kind !== "release") {
            await catalogRepository.fetchObjectBlobs(location.sourceKey, [blobId], location.root.path);
            sizeText = await this.rawInput(location, true, ["cat-file", "--batch-check"], `${blobId}\n`);
            sizeMatch = /^\S+ blob (\d+)\s*$/.exec(sizeText);
        }
        if (!sizeMatch) {
            if (fetchManifest) throw new Error("board-manifest.json is unavailable locally.");
            return { commit, treeHash, version, ...(tag ? { tag } : {}) };
        }
        if (Number(sizeMatch[1]) > MAX_MANIFEST_BYTES) throw new Error("board-manifest.json exceeds the 4 MiB size limit.");
        const rawManifest = await this.raw(location, true, ["cat-file", "blob", blobId]);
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
        if (!validObjectId(commit) || !validObjectId(treeHash)) throw new TypeError("Invalid recorded commit or tree hash.");
        let indexExists = true;
        try { await fs.access(location.index); } catch { indexExists = false; }
        if (indexExists) {
            const localCommit = (await this.raw(location, true, ["rev-parse", "--verify", `${commit}^{commit}`])).trim();
            const localTree = (await this.raw(location, true, ["rev-parse", "--verify", `${localCommit}:${location.path}`])).trim();
            if (localTree !== treeHash) throw new Error("Recorded commit no longer resolves to the recorded board tree.");
        } else {
            const resolved = await this.resolve(location, { kind: "commit", commit }, false);
            if (resolved.treeHash !== treeHash) throw new Error("Recorded commit no longer resolves to the recorded board tree.");
            const tempIndex = `${location.index}.${process.pid}.${Date.now()}.tmp`;
            const temporary = { ...location, index: tempIndex };
            await fs.mkdir(path.dirname(location.index), { recursive: true });
            try {
                await this.raw(temporary, true, ["read-tree", treeHash]);
                const omissionManifest = resolved.rawManifest
                    ?? await fs.readFile(path.join(location.root.path, "board-manifest.json"), "utf8").catch(() => "");
                await this.markOmissions(temporary, omissionManifest);
                await this.refreshIndex(temporary);
                await fs.rename(tempIndex, location.index);
            } catch (error) { await fs.rm(tempIndex, { force: true }).catch((): undefined => undefined); throw error; }
        }
        await this.raw(location, true, ["update-ref", location.pin, commit]);
    }

    private async markOmissions(location: BoardLocation, rawManifest: string): Promise<void> {
        const paths = boardZipOmissionPaths(rawManifest);
        const present = parseNul(await this.raw(location, true, ["ls-files", "-z", "--", ...paths]));
        const missing: string[] = [];
        for (const relative of present) {
            try { await fs.access(path.join(location.root.path, relative)); } catch { missing.push(relative); }
        }
        if (missing.length) await this.raw(location, true, ["update-index", "--skip-worktree", "--", ...missing]);
    }

    private async cleanupCreatedInstall(location: BoardLocation, removeRoot: boolean): Promise<void> {
        const records = parseNul(await this.raw(location, true, ["ls-files", "--stage", "-z"]));
        const directories = new Set<string>(removeRoot ? [location.root.path] : []);
        for (const record of records) {
            const tab = record.indexOf("\t");
            if (tab < 0) continue;
            const relativePath = record.slice(tab + 1);
            const target = path.resolve(location.root.path, relativePath);
            const relative = path.relative(location.root.path, target);
            if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) continue;
            const status = await fs.lstat(target).catch((): undefined => undefined);
            if (!status) continue;
            const [mode, objectId] = record.slice(0, tab).split(" ");
            let content: Buffer;
            if (status.isSymbolicLink()) content = Buffer.from(await fs.readlink(target), "utf8");
            else if (status.isFile()) content = await fs.readFile(target);
            else continue;
            const algorithm = objectId.length === 64 ? "sha256" : "sha1";
            const actualObjectId = createHash(algorithm).update(`blob ${content.length}\0`).update(content).digest("hex");
            if (actualObjectId !== objectId || !/^(100644|100755|120000)$/.test(mode)) continue;
            await fs.rm(target, { force: true });
            let parent = path.dirname(target);
            while (parent.startsWith(location.root.path) && parent !== location.root.path) {
                directories.add(parent);
                parent = path.dirname(parent);
            }
        }
        for (const directory of [...directories].sort((left, right) => right.length - left.length)) {
            await fs.rmdir(directory).catch((): undefined => undefined);
        }
    }

    private async refreshIndex(location: BoardLocation): Promise<void> {
        try { await this.raw(location, true, ["update-index", "-q", "--refresh"]); }
        catch (error) {
            if (!/needs update|needs merge/i.test(errMessage(error))) throw error;
        }
    }

    private async readStatus(location: BoardLocation, commit: string, treeHash: string): Promise<BoardCheckoutStatus> {
        await this.refreshIndex(location);
        const diff = parseNul(await this.raw(location, true, ["diff-files", "--name-status", "-z"]));
        const modified: string[] = [];
        const deleted: string[] = [];
        for (let index = 0; index < diff.length;) {
            const status = diff[index++];
            const filePath = diff[index++];
            if (status === "D") deleted.push(filePath);
            else if (status.startsWith("T") || status.startsWith("M") || status.startsWith("A") || status.startsWith("R")) modified.push(filePath);
        }
        const untracked = parseNul(await this.raw(location, true, ["ls-files", "--others", "--directory", "--no-empty-directory", "-z"]));
        return { commit, treeHash, modified, deleted, untracked };
    }
}

export const boardCheckoutService = new BoardCheckoutService();
