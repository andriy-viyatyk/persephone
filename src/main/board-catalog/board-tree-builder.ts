import fs from "node:fs/promises";
import path from "node:path";
import { MAX_CATALOG_BYTES, validateCatalogBoardPath } from "../../shared/board/catalog-format";
import { parseBoardCheckoutManifest } from "../../shared/board/board-checkout";
import { BOARD_GIT_IDENTITY_MISSING, BOARD_PUBLISH_CONFLICT } from "../../shared/board/board-publish";
import { codedError } from "../../shared/coded-error";
import { isGitObjectId } from "../../shared/git-object-id";
import { isPathInside } from "../utils";
import { parseNulList, parseTreeEntry } from "../git/git-output";
import { runGit } from "../git/git-runner";
import { withTempIndex } from "../git/git-temp-index";
import { catalogRepository } from "./catalog-repository";
import { catalogGitTarget } from "./board-index-store";
import { boardPublishFileReview } from "./board-publish-review";
import type { CatalogBoardLocation } from "./board-location";

export interface FolderSnapshot { tree: string; local: string[]; version: string; }

export interface BoardCommitRequest {
    tip: string;
    boardPath: string;
    folderTree: string;
    catalogText?: string;
    message: string;
}

/** Builds the Git objects Publish, Push and Release send: the board folder tree, the replacement commit, and reads of the catalog at a tip. */
export class BoardTreeBuilder {
    async buildFolderTree(location: CatalogBoardLocation, files: string[], overrides: ReadonlyMap<string, string> = new Map(), preserved: ReadonlyMap<string, { mode: string; object: string }> = new Map()): Promise<string> {
        return withTempIndex(location.index, "publish", async (index) => {
            const temporary = { ...location, index };
            const records: string[] = [];
            await this.run(temporary, ["read-tree", "--empty"]);
            const checked: { relative: string; fullPath: string; mode: string }[] = [];
            for (const relative of files) {
                if (relative.split(/[\\/]/).includes(".git")) throw new TypeError("The .git directory cannot be published.");
                const fullPath = path.resolve(location.root.path, relative);
                if (!isPathInside(location.root.path, fullPath, { allowSame: false })) throw new TypeError(`Unsafe publish path "${relative}".`);
                let parent = location.root.path;
                const segments = relative.split(/[\\/]/);
                for (const segment of segments.slice(0, -1)) {
                    parent = path.join(parent, segment);
                    const parentInfo = await fs.lstat(parent);
                    if (!parentInfo.isDirectory() || parentInfo.isSymbolicLink()) throw new TypeError(`Path "${relative}" traverses an unsafe directory.`);
                }
                const stat = await fs.lstat(fullPath);
                if (!stat.isFile() || stat.isSymbolicLink()) throw new TypeError(`Selected path "${relative}" is no longer a regular file.`);
                // hash-object --stdin-paths has no -z: paths are newline-separated.
                if (/[\r\n]/.test(fullPath)) throw new TypeError(`Unsupported publish path "${relative}".`);
                checked.push({ relative, fullPath, mode: stat.mode & 0o111 ? "100755" : "100644" });
            }
            // One process hashes every file; --no-filters keeps the bytes as they are on disk (as --stdin did).
            const diskFiles = checked.filter(({ relative }) => !overrides.has(relative));
            const oids = diskFiles.length
                ? (await this.run(temporary, ["hash-object", "-w", "--no-filters", "--stdin-paths"], false, `${diskFiles.map(({ fullPath }) => fullPath).join("\n")}\n`)).trim().split(/\r?\n/)
                : [];
            const overrideOids = new Map<string, string>();
            for (const [relative, content] of overrides) {
                overrideOids.set(relative, (await this.run(temporary, ["hash-object", "-w", "--no-filters", "--stdin"], false, content)).trim());
            }
            const fileOids = new Map<string, string>();
            let oidIndex = 0;
            for (const { relative } of checked) fileOids.set(relative, overrideOids.get(relative) ?? oids[oidIndex++]);
            if (fileOids.size !== checked.length || [...fileOids.values()].some((oid) => !oid || !isGitObjectId(oid))) throw new Error("Git did not hash every selected file.");
            checked.forEach(({ relative, mode }) => records.push(`${mode} ${fileOids.get(relative)}\t${relative}\0`));
            for (const [relative, entry] of preserved) {
                if (files.includes(relative)) continue;
                if (!isGitObjectId(entry.object) || !/^(?:100644|100755)$/.test(entry.mode)) throw new TypeError(`Invalid preserved index entry for "${relative}".`);
                records.push(`${entry.mode} ${entry.object}\t${relative}\0`);
            }
            if (records.length) await this.run(temporary, ["update-index", "-z", "--add", "--index-info"], false, Buffer.from(records.join("")));
            // Preserved entries (files a zip install left out) may have no local blob in the blob-less clone.
            const tree = (await this.run(temporary, ["write-tree", "--missing-ok"])).trim();
            if (!isGitObjectId(tree)) throw new Error("Git did not return a valid board tree.");
            return tree;
        });
    }

    /** Build a tree-replacement commit; callers hold the source and board-root operation locks. */
    async buildCommit(location: CatalogBoardLocation, request: BoardCommitRequest): Promise<string> {
        const { tip, boardPath, folderTree, catalogText, message } = request;
        if (!isGitObjectId(tip) || !isGitObjectId(folderTree)) throw new TypeError("Commit tree and parent must be full Git object ids.");
        validateCatalogBoardPath(location.boardId, boardPath);
        return withTempIndex(location.index, "commit", async (index) => {
            const temporary = { ...location, index };
            await this.run(temporary, ["read-tree", tip]);
            const current = parseNulList(await this.run(temporary, ["ls-files", "-z", "--", boardPath]));
            if (current.length) await this.run(temporary, ["update-index", "--force-remove", "-z", "--stdin"], false, Buffer.from(`${current.join("\0")}\0`));
            // Not `read-tree --prefix`: it reads every blob already in the index, which a blob-less clone does not hold.
            const folderEntries = parseNulList(await this.run(temporary, ["ls-tree", "-r", "-z", folderTree])).map((record) => {
                const entry = parseTreeEntry(record);
                if (!entry || entry.type !== "blob" || !isGitObjectId(entry.object)) throw new Error("The board folder tree has an unsupported entry.");
                return `${entry.mode} ${entry.object}\t${boardPath}/${entry.name}\0`;
            });
            if (folderEntries.length) await this.run(temporary, ["update-index", "-z", "--add", "--index-info"], true, Buffer.from(folderEntries.join("")));
            if (catalogText !== undefined) {
                const catalogOid = (await this.run(temporary, ["hash-object", "-w", "--stdin"], false, catalogText)).trim();
                await this.run(temporary, ["update-index", "--add", "--cacheinfo", `100644,${catalogOid},catalog.json`]);
            }
            // The tip's other blobs are not in the blob-less clone; the remote has them, so skip git's existence check.
            const tree = (await this.run(temporary, ["write-tree", "--missing-ok"])).trim();
            const commit = (await this.run(temporary, ["commit-tree", tree, "-p", tip, "-m", message])).trim();
            if (!isGitObjectId(commit)) throw new Error("Git did not return a valid commit.");
            return commit;
        });
    }

    /** The local board folder as a tree: tracked files that still exist, the selected extras and the overrides. */
    async snapshotFolder(location: CatalogBoardLocation, include: string[], boardPath: string, base: string, overrides = new Map<string, string>()): Promise<FolderSnapshot> {
        const reviewed = await boardPublishFileReview.list(location);
        const selected = await boardPublishFileReview.expandSelection(location.root.path, reviewed, include);
        const baseTree = await this.pathTree(location, base, boardPath);
        if (!baseTree) throw new Error("The installed board path is missing from its pinned commit.");
        const trackedEntries = parseNulList(await this.run(location, ["ls-tree", "-r", "-z", baseTree])).map(parseTreeEntry)
            .filter((entry): entry is NonNullable<typeof entry> => !!entry && entry.type === "blob");
        const skipWorktree = new Set(parseNulList(await this.run(location, ["ls-files", "-t", "-z"]))
            .filter((record) => record.startsWith("S ")).map((record) => record.slice(2)));
        const files = new Set<string>();
        const deleted: string[] = [];
        const preserved = new Map<string, { mode: string; object: string }>();
        for (const entry of trackedEntries) {
            const relative = entry.name;
            if (relative.split(/[\\/]/).includes(".git")) continue;
            try {
                const stat = await fs.lstat(path.resolve(location.root.path, relative));
                if (!stat.isFile() || stat.isSymbolicLink()) throw new TypeError(`Tracked path "${relative}" is not a regular file.`);
                files.add(relative);
            } catch (error) {
                if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
                    if (skipWorktree.has(relative)) preserved.set(relative, { mode: entry.mode, object: entry.object });
                    else deleted.push(relative);
                }
                else throw error;
            }
        }
        for (const relative of selected) files.add(relative);
        for (const key of overrides.keys()) files.add(key);
        const present = [...files].filter((file) => !deleted.includes(file));
        const tree = await this.buildFolderTree(location, present, overrides, preserved);
        const currentBaseTree = await this.pathTree(location, base, boardPath).catch((_error: unknown): undefined => undefined);
        const local = currentBaseTree ? await this.treeChanges(location, currentBaseTree, tree) : [...present, ...deleted];
        const manifestText = overrides.get("board-manifest.json") ?? await fs.readFile(path.join(location.root.path, "board-manifest.json"), "utf8");
        const version = parseBoardCheckoutManifest(manifestText).version;
        return { tree, local: [...new Set([...local, ...deleted])].sort(), version };
    }

    async pathTree(location: CatalogBoardLocation, commit: string, boardPath: string): Promise<string | undefined> {
        const entry = parseTreeEntry(await this.run(location, ["ls-tree", "-d", "-z", commit, "--", boardPath]));
        return entry?.type === "tree" && entry.name === boardPath ? entry.object : undefined;
    }

    async treeChanges(location: CatalogBoardLocation, from: string, to: string): Promise<string[]> {
        if (!from || !to) return [];
        return parseNulList(await this.run(location, ["diff-tree", "--no-commit-id", "-r", "--name-only", "-z", from, to])).sort();
    }

    async pathChanges(location: CatalogBoardLocation, from: string, to: string, prefix: string): Promise<string[]> {
        const paths = parseNulList(await this.run(location, ["diff-tree", "--no-commit-id", "-r", "--name-only", "-z", from, to, "--", prefix]));
        const relative = paths.map((file) => file === prefix ? "." : file.startsWith(`${prefix}/`) ? file.slice(prefix.length + 1) : file).sort();
        return relative.length ? relative : ["."];
    }

    async readCatalogAtTip(location: CatalogBoardLocation, tip: string): Promise<string | undefined> {
        const entry = parseTreeEntry(await this.run(location, ["ls-tree", "-z", tip, "--", "catalog.json"]));
        if (!entry) return undefined;
        if (entry.name !== "catalog.json" || entry.type !== "blob") throw codedError(BOARD_PUBLISH_CONFLICT, "The branch has an incompatible catalog.json entry.");
        await catalogRepository.fetchObjectBlobs(location.sourceKey, [entry.object]);
        const check = (await this.run(location, ["cat-file", "-s", entry.object])).trim();
        if (!/^\d+$/.test(check) || Number(check) > MAX_CATALOG_BYTES) throw new Error("catalog.json exceeds the 1 MiB size limit.");
        return this.run(location, ["cat-file", "blob", entry.object]);
    }

    /** A parent folder that is not a tree, or anything at the path itself, blocks publishing there. */
    async pathObstruction(location: CatalogBoardLocation, tip: string, catalogPath: string): Promise<string | undefined> {
        const segments = catalogPath.split("/");
        for (let length = 1; length <= segments.length; length++) {
            const prefix = segments.slice(0, length).join("/");
            const entry = parseTreeEntry(await this.run(location, ["ls-tree", "-z", tip, "--", prefix]));
            if (!entry || entry.name !== prefix) continue;
            if (length === segments.length || entry.type !== "tree") return prefix;
        }
        return undefined;
    }

    /** Paths of every file tracked in `treeHash`. */
    async trackedPaths(location: CatalogBoardLocation, treeHash: string): Promise<string[]> {
        return parseNulList(await this.run(location, ["ls-tree", "-r", "-z", "--name-only", treeHash]));
    }

    async requireIdentity(location: CatalogBoardLocation): Promise<void> {
        const output = await this.run(location, ["config", "--get", "user.name"]).catch(() => "");
        const email = await this.run(location, ["config", "--get", "user.email"]).catch(() => "");
        if (!output.trim() || !email.trim()) throw codedError(BOARD_GIT_IDENTITY_MISSING, "Git user.name and user.email must be configured before publishing.");
    }

    private run(location: CatalogBoardLocation, args: string[], noLazyFetch = true, input?: string | Buffer): Promise<string> {
        return runGit(catalogGitTarget(location), args, { noLazyFetch, ...(input === undefined ? {} : { input }) });
    }
}

export const boardTreeBuilder = new BoardTreeBuilder();
