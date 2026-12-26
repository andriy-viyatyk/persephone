import type { Stats } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { isGitObjectId } from "../../shared/git-object-id";
import {
    assertNotSecretPath, isGitMetadataPath, type CatalogChangedFile, type CatalogPublishFile, type CatalogReleaseReview,
} from "../../shared/catalog/catalog-publish";
import { hasExecutableFileMode } from "../../shared/platform";
import { isPathInside } from "../core/utils";
import { parseNulList, parseTreeEntry } from "../git/git-output";
import { runGit } from "../git/git-runner";
import { withTempIndex } from "../git/git-temp-index";
import { catalogGitTarget } from "./catalog-index-store";
import { assertNoItemLinks } from "./catalog-item-links";
import type { CatalogReviewLocation } from "./catalog-publish-review";

export interface CatalogTreeLocation extends CatalogReviewLocation { pin: string; id: string; }
export interface FolderSnapshot { tree: string; local: string[]; version: string; changed: CatalogChangedFile[]; }
export interface CatalogCommitRequest { tip: string; folderPath: string; folderTree: string; catalogText?: string; message: string; }

export interface CatalogTreeBuilderPolicy {
    readonly catalogFile: string;
    readonly manifestFile: string;
    readonly maxCatalogBytes: number;
    readonly folderLabel: string;
    readonly validatePath: (id: string, value: string) => string;
    readonly readVersion: (manifestText: string) => string;
    readonly invalidCommit: () => Error;
    readonly catalogTooLarge: () => Error;
    readonly incompatibleCatalog: () => Error;
    readonly identityMissing: () => Error;
    readonly review: {
        list(location: CatalogReviewLocation): Promise<CatalogPublishFile[]>;
        expandSelection(location: CatalogReviewLocation, review: CatalogPublishFile[], requested: string[]): Promise<string[]>;
    };
    readonly fetchObjectBlobs: (sourceKey: string, objects: string[]) => Promise<void>;
}

/** Builds catalog folder trees and replacement commits using one temporary-index implementation. */
export class CatalogTreeBuilder {
    constructor(private readonly policy: CatalogTreeBuilderPolicy) {}

    /** `modeTree` is the folder tree that the result is compared with: where the disk has no executable bit, modes come from it. */
    async buildFolderTree(location: CatalogTreeLocation, files: string[], overrides: ReadonlyMap<string, string> = new Map(), preserved: ReadonlyMap<string, { mode: string; object: string }> = new Map(), modeTree?: string): Promise<string> {
        const modes = modeTree ? await this.treeModes(location, modeTree) : new Map<string, string>();
        return withTempIndex(location.index, "publish", async (index) => {
            const temporary = { ...location, index };
            const records: string[] = [];
            await this.run(temporary, ["read-tree", "--empty"]);
            const checked: { relative: string; fullPath: string; mode: string }[] = [];
            for (const relative of files) {
                assertNotSecretPath(relative);
                if (isGitMetadataPath(relative)) throw new TypeError("The .git directory cannot be published.");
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
                if (/[\r\n]/.test(fullPath)) throw new TypeError(`Unsupported publish path "${relative}".`);
                checked.push({ relative, fullPath, mode: await this.fileMode(fullPath, stat, modes.get(relative)) });
            }
            const diskFiles = checked.filter(({ relative }) => !overrides.has(relative));
            const oids = diskFiles.length
                ? (await this.run(temporary, ["hash-object", "-w", "--no-filters", "--stdin-paths"], false, `${diskFiles.map(({ fullPath }) => fullPath).join("\n")}\n`)).trim().split(/\r?\n/)
                : [];
            const overrideOids = new Map<string, string>();
            for (const [relative, content] of overrides) overrideOids.set(relative, (await this.run(temporary, ["hash-object", "-w", "--no-filters", "--stdin"], false, content)).trim());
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
            const tree = (await this.run(temporary, ["write-tree", "--missing-ok"])).trim();
            if (!isGitObjectId(tree)) throw new Error(`Git did not return a valid ${this.policy.folderLabel} tree.`);
            return tree;
        });
    }

    async buildCommit(location: CatalogTreeLocation, request: CatalogCommitRequest): Promise<string> {
        const { tip, folderPath, folderTree, catalogText, message } = request;
        if (!isGitObjectId(tip) || !isGitObjectId(folderTree)) throw new TypeError("Commit tree and parent must be full Git object ids.");
        this.policy.validatePath(location.id, folderPath);
        return withTempIndex(location.index, "commit", async (index) => {
            const temporary = { ...location, index };
            await this.run(temporary, ["read-tree", tip]);
            const current = parseNulList(await this.run(temporary, ["ls-files", "-z", "--", folderPath]));
            if (current.length) await this.run(temporary, ["update-index", "--force-remove", "-z", "--stdin"], false, Buffer.from(`${current.join("\0")}\0`));
            const folderEntries = parseNulList(await this.run(temporary, ["ls-tree", "-r", "-z", folderTree])).map((record) => {
                const entry = parseTreeEntry(record);
                if (!entry || entry.type !== "blob" || !isGitObjectId(entry.object)) throw new Error(`The ${this.policy.folderLabel} folder tree has an unsupported entry.`);
                return `${entry.mode} ${entry.object}\t${folderPath}/${entry.name}\0`;
            });
            if (folderEntries.length) await this.run(temporary, ["update-index", "-z", "--add", "--index-info"], true, Buffer.from(folderEntries.join("")));
            if (catalogText !== undefined) {
                const catalogOid = (await this.run(temporary, ["hash-object", "-w", "--stdin"], false, catalogText)).trim();
                await this.run(temporary, ["update-index", "--add", "--cacheinfo", `100644,${catalogOid},${this.policy.catalogFile}`]);
            }
            const tree = (await this.run(temporary, ["write-tree", "--missing-ok"])).trim();
            const commit = (await this.run(temporary, ["commit-tree", tree, "-p", tip, "-m", message])).trim();
            if (!isGitObjectId(commit)) throw this.policy.invalidCommit();
            return commit;
        });
    }

    async snapshotFolder(location: CatalogTreeLocation, include: string[], folderPath: string, base: string, overrides = new Map<string, string>()): Promise<FolderSnapshot> {
        const { baseTree, deleted, diskTree, changed } = await this.diskSnapshot(location, include, folderPath, base, [...overrides.keys()]);
        const tree = overrides.size ? await this.withTextFiles(location, diskTree, overrides) : diskTree;
        const local = await this.treeChanges(location, baseTree, tree);
        const manifestText = overrides.get(this.policy.manifestFile) ?? await fs.readFile(path.join(location.root.path, this.policy.manifestFile), "utf8");
        return { tree, local: [...new Set([...local, ...deleted])].sort(), version: this.policy.readVersion(manifestText), changed };
    }

    /** What a Push or Release shows: the untracked files to choose from, and the tracked changes that go along. */
    async reviewFolder(location: CatalogTreeLocation, folderPath: string, base: string): Promise<CatalogReleaseReview> {
        const { rows, tracked, changed } = await this.diskSnapshot(location, [], folderPath, base, []);
        return { files: rows.filter((row) => row.kind !== "file" || !tracked.has(row.path)), changed };
    }

    /** The folder as it is on disk: every tracked file of the base, plus the selected and the overridden ones. */
    private async diskSnapshot(location: CatalogTreeLocation, include: string[], folderPath: string, base: string, overrideKeys: string[]) {
        const rows = await this.policy.review.list(location);
        const selected = await this.policy.review.expandSelection(location, rows, include);
        const baseTree = await this.pathTree(location, base, folderPath);
        if (!baseTree) throw new Error(`The installed ${this.policy.folderLabel} path is missing from its pinned commit.`);
        // A file behind a link would look deleted, or changed by what lies outside the folder.
        await assertNoItemLinks(location.root.path, location.repo, [baseTree]);
        const trackedEntries = parseNulList(await this.run(location, ["ls-tree", "-r", "-z", baseTree])).map(parseTreeEntry)
            .filter((entry): entry is NonNullable<typeof entry> => !!entry && entry.type === "blob");
        const skipWorktree = new Set(parseNulList(await this.run(location, ["ls-files", "-t", "-z"]))
            .filter((record) => record.startsWith("S ")).map((record) => record.slice(2)));
        const files = new Set<string>();
        const deleted: string[] = [];
        const preserved = new Map<string, { mode: string; object: string }>();
        for (const entry of trackedEntries) {
            const relative = entry.name;
            if (isGitMetadataPath(relative)) continue;
            try {
                const stat = await fs.lstat(path.resolve(location.root.path, relative));
                if (!stat.isFile() || stat.isSymbolicLink()) throw new TypeError(`Tracked path "${relative}" is not a regular file.`);
                files.add(relative);
            } catch (error) {
                if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
                    if (skipWorktree.has(relative)) preserved.set(relative, { mode: entry.mode, object: entry.object });
                    else deleted.push(relative);
                } else throw error;
            }
        }
        for (const relative of selected) files.add(relative);
        for (const key of overrideKeys) files.add(key);
        const present = [...files].filter((file) => !deleted.includes(file));
        const diskTree = await this.buildFolderTree(location, present, new Map(), preserved, baseTree);
        const changed: CatalogChangedFile[] = [...preserved.keys()].map((file) => ({ path: file, change: "kept" }));
        const diff = parseNulList(await this.run(location, ["diff-tree", "-r", "--no-renames", "--name-status", "-z", baseTree, diskTree]));
        for (let index = 0; index + 1 < diff.length; index += 2) {
            // "A" is a ticked untracked file.
            if (diff[index] === "M" || diff[index] === "T") changed.push({ path: diff[index + 1], change: "modified" });
            else if (diff[index] === "D") changed.push({ path: diff[index + 1], change: "deleted" });
        }
        changed.sort((left, right) => left.path.localeCompare(right.path));
        return { rows, tracked: new Set(trackedEntries.map((entry) => entry.name)), baseTree, deleted, diskTree, changed };
    }

    /** A copy of `tree` in which each named file holds the given text and keeps its mode. */
    private async withTextFiles(location: CatalogTreeLocation, tree: string, texts: ReadonlyMap<string, string>): Promise<string> {
        const modes = await this.treeModes(location, tree);
        return withTempIndex(location.index, "publish", async (index) => {
            const temporary = { ...location, index };
            await this.run(temporary, ["read-tree", tree]);
            for (const [relative, text] of texts) {
                const oid = (await this.run(temporary, ["hash-object", "-w", "--no-filters", "--stdin"], false, text)).trim();
                await this.run(temporary, ["update-index", "--add", "--cacheinfo", `${modes.get(relative) ?? "100644"},${oid},${relative}`]);
            }
            const result = (await this.run(temporary, ["write-tree", "--missing-ok"])).trim();
            if (!isGitObjectId(result)) throw new Error(`Git did not return a valid ${this.policy.folderLabel} tree.`);
            return result;
        });
    }

    private async treeModes(location: CatalogTreeLocation, tree: string): Promise<Map<string, string>> {
        const modes = new Map<string, string>();
        for (const record of parseNulList(await this.run(location, ["ls-tree", "-r", "-z", tree]))) {
            const entry = parseTreeEntry(record);
            if (entry) modes.set(entry.name, entry.mode);
        }
        return modes;
    }

    /** Without an executable bit on disk, a known file keeps its mode and a new script (`#!`) is executable. */
    private async fileMode(fullPath: string, stat: Stats, treeMode: string | undefined): Promise<string> {
        if (hasExecutableFileMode) return stat.mode & 0o111 ? "100755" : "100644";
        if (treeMode === "100755" || treeMode === "100644") return treeMode;
        const handle = await fs.open(fullPath, "r");
        try {
            const { bytesRead, buffer } = await handle.read(Buffer.alloc(2), 0, 2, 0);
            return bytesRead === 2 && buffer.toString("latin1") === "#!" ? "100755" : "100644";
        } finally { await handle.close(); }
    }

    async pathTree(location: CatalogTreeLocation, commit: string, folderPath: string): Promise<string | undefined> {
        const entry = parseTreeEntry(await this.run(location, ["ls-tree", "-d", "-z", commit, "--", folderPath]));
        return entry?.type === "tree" && entry.name === folderPath ? entry.object : undefined;
    }

    async treeChanges(location: CatalogTreeLocation, from: string, to: string): Promise<string[]> {
        if (!from || !to) return [];
        return parseNulList(await this.run(location, ["diff-tree", "--no-commit-id", "-r", "--name-only", "-z", from, to])).sort();
    }

    async pathChanges(location: CatalogTreeLocation, from: string, to: string, prefix: string): Promise<string[]> {
        const paths = parseNulList(await this.run(location, ["diff-tree", "--no-commit-id", "-r", "--name-only", "-z", from, to, "--", prefix]));
        const relative = paths.map((file) => file === prefix ? "." : file.startsWith(`${prefix}/`) ? file.slice(prefix.length + 1) : file).sort();
        return relative.length ? relative : ["."];
    }

    async readCatalogAtTip(location: CatalogTreeLocation, tip: string): Promise<string | undefined> {
        const entry = parseTreeEntry(await this.run(location, ["ls-tree", "-z", tip, "--", this.policy.catalogFile]));
        if (!entry) return undefined;
        if (entry.name !== this.policy.catalogFile || entry.type !== "blob") throw this.policy.incompatibleCatalog();
        await this.policy.fetchObjectBlobs(location.sourceKey, [entry.object]);
        const check = (await this.run(location, ["cat-file", "-s", entry.object])).trim();
        if (!/^\d+$/.test(check) || Number(check) > this.policy.maxCatalogBytes) throw this.policy.catalogTooLarge();
        return this.run(location, ["cat-file", "blob", entry.object]);
    }

    async pathObstruction(location: CatalogTreeLocation, tip: string, catalogPath: string): Promise<string | undefined> {
        const segments = catalogPath.split("/");
        for (let length = 1; length <= segments.length; length++) {
            const prefix = segments.slice(0, length).join("/");
            const entry = parseTreeEntry(await this.run(location, ["ls-tree", "-z", tip, "--", prefix]));
            if (!entry || entry.name !== prefix) continue;
            if (length === segments.length || entry.type !== "tree") return prefix;
        }
        return undefined;
    }

    async requireIdentity(location: CatalogTreeLocation): Promise<void> {
        const output = await this.run(location, ["config", "--get", "user.name"]).catch(() => "");
        const email = await this.run(location, ["config", "--get", "user.email"]).catch(() => "");
        if (!output.trim() || !email.trim()) throw this.policy.identityMissing();
    }

    private run(location: CatalogTreeLocation, args: string[], noLazyFetch = true, input?: string | Buffer): Promise<string> {
        return runGit(catalogGitTarget({ repo: location.repo, root: location.root.path, index: location.index }), args,
            { noLazyFetch, ...(input === undefined ? {} : { input }) });
    }
}
