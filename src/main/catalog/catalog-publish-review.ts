import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
    DEFAULT_CATALOG_PUBLISH_EXCLUDES, assertNotSecretPath, isDefaultCatalogPublishExcluded, isGitMetadataPath, isSecretPath,
    type CatalogPublishFile,
} from "../../shared/catalog/catalog-publish";
import { parseNulList } from "../git/git-output";
import { runGit, runGitInDirectory } from "../git/git-runner";
import { isPathInside } from "../core/utils";
import { findItemLink } from "./catalog-item-links";

export interface CatalogReviewLocation { repo: string; sourceKey: string; index: string; root: { path: string }; }
/** Reviews untracked files and safely expands selected directories for a catalog folder. */
export class CatalogPublishFileReview {
    constructor(private readonly folderLabel: string) {}

    async list(location: CatalogReviewLocation): Promise<CatalogPublishFile[]> {
        const temporary = await fs.mkdtemp(path.join(os.tmpdir(), "persephone-catalog-review-"));
        const index = path.join(temporary, "index");
        try {
            const output = await this.readReviewRows(location, index, temporary);
            const rows = parseNulList(output).flatMap((value): CatalogPublishFile[] => {
                const directory = value.endsWith("/");
                const relativePath = directory ? value.slice(0, -1) : value;
                if (!relativePath || isGitMetadataPath(relativePath)) return [];
                return [{ path: relativePath, kind: directory ? "directory" : "file", included: !isDefaultCatalogPublishExcluded(relativePath) }];
            });
            // Git lists what a junction points to as files of the folder: those are never offered.
            const offered: CatalogPublishFile[] = [];
            for (const row of rows) {
                if (await findItemLink(location.root.path, [{ path: row.path, symlink: false }]) === undefined) offered.push(row);
            }
            return offered.sort((left, right) => left.path.localeCompare(right.path));
        } finally { await fs.rm(temporary, { recursive: true, force: true }); }
    }

    async expandSelection(location: CatalogReviewLocation, review: CatalogPublishFile[], requested: string[]): Promise<string[]> {
        const byPath = new Map(review.map((entry) => [entry.path, entry]));
        const selected = new Set<string>();
        for (const relative of requested) {
            assertNotSecretPath(relative);
            const entry = byPath.get(relative);
            if (!entry) throw new TypeError(`Selected path "${relative}" is not in the current publish review.`);
            if (entry.kind === "file") selected.add(relative);
            else await this.walkSelectedDirectory(location.root.path, relative, selected, !isDefaultCatalogPublishExcluded(relative));
        }
        const candidates = [...selected].sort((left, right) => left.localeCompare(right));
        const temporary = await fs.mkdtemp(path.join(os.tmpdir(), "persephone-catalog-ignore-"));
        try {
            const ignored = await this.gitIgnoredPaths(location, candidates, temporary);
            return candidates.filter((relative) => !ignored.has(relative));
        } finally { await fs.rm(temporary, { recursive: true, force: true }); }
    }

    private async readReviewRows(location: CatalogReviewLocation, index: string, temporary: string): Promise<string> {
        const common = ["ls-files", "--others", "--exclude-per-directory=.gitignore", "-z"];
        const excluded = DEFAULT_CATALOG_PUBLISH_EXCLUDES.flatMap((pattern) => ["--exclude", pattern]);
        const target = { repo: location.repo, root: location.root.path, index };
        const visible = await runGit(target, [...common, ...excluded], { noLazyFetch: true });
        const ignored = await runGit(target, [...common, "--ignored", "--directory", ...excluded], { noLazyFetch: true });
        const candidates = [...new Set([...parseNulList(visible), ...parseNulList(ignored)])];
        const ignoredByGit = await this.gitIgnoredPaths(location, candidates.map((entry) => entry.replace(/\/$/, "")), temporary);
        return `${candidates.filter((entry) => !ignoredByGit.has(entry.replace(/\/$/, ""))).join("\0")}\0`;
    }

    private async gitIgnoredPaths(location: CatalogReviewLocation, paths: string[], temporary: string): Promise<Set<string>> {
        if (!paths.length) return new Set();
        const gitDirectory = path.join(temporary, "catalog.git");
        const index = path.join(temporary, "index");
        await fs.mkdir(gitDirectory, { recursive: true });
        await fs.writeFile(path.join(temporary, "empty-excludes"), "", "utf8");
        await runGitInDirectory(gitDirectory, ["init", "--bare", gitDirectory], { noLazyFetch: true });
        const output = await runGit({ repo: gitDirectory, root: location.root.path, index }, [
            "-c", `core.excludesFile=${path.join(temporary, "empty-excludes")}`,
            "check-ignore", "--no-index", "-z", "--stdin",
        ], { noLazyFetch: true, input: Buffer.from(`${paths.join("\0")}\0`) }); // Exit 1 (nothing ignored) writes no stderr, so the run resolves.
        return new Set(parseNulList(output));
    }

    private async walkSelectedDirectory(root: string, directory: string, selected: Set<string>, skipExcluded: boolean): Promise<void> {
        const absolute = path.resolve(root, directory);
        if (!isPathInside(root, absolute, { allowSame: false })) throw new TypeError(`Selected path escapes the ${this.folderLabel} root.`);
        const directoryInfo = await fs.lstat(absolute);
        if (!directoryInfo.isDirectory() || directoryInfo.isSymbolicLink()) throw new TypeError(`Selected directory "${directory}" is no longer a safe folder.`);
        const entries = await fs.readdir(absolute, { withFileTypes: true });
        for (const entry of entries) {
            const relative = `${directory}/${entry.name}`;
            // Secrets and git metadata never go in. A folder that is not itself excluded also leaves out excluded content;
            // ticking an excluded folder (node_modules, data) takes the rest of it.
            if (isSecretPath(entry.name) || isGitMetadataPath(entry.name)
                || (skipExcluded && isDefaultCatalogPublishExcluded(entry.name))) continue;
            const fullPath = path.join(absolute, entry.name);
            const info = await fs.lstat(fullPath);
            if (info.isSymbolicLink()) throw new TypeError(`Symbolic link "${relative}" cannot be published.`);
            if (entry.isDirectory()) await this.walkSelectedDirectory(root, relative, selected, skipExcluded);
            else if (entry.isFile()) selected.add(relative);
        }
    }
}
