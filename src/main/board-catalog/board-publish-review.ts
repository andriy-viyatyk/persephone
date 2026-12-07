import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { BOARD_PUBLISH_EXCLUDES, isDefaultBoardPublishExcluded, type BoardPublishFile } from "../../shared/board/board-publish";
import { errMessage } from "../../shared/utils";
import { catalogGit } from "../git-binary";
import { runCatalogGit } from "./catalog-git-runner";
import type { PublishLocation } from "./board-publish";

function nulValues(output: string): string[] {
    const values = output ? output.split("\0") : [];
    if (values.at(-1) === "") values.pop();
    return values;
}

/** Isolated untracked-file review and safe opt-in expansion shared by Publish and Push. */
export class BoardPublishFileReview {
    async list(location: PublishLocation): Promise<BoardPublishFile[]> {
        const temporary = await fs.mkdtemp(path.join(os.tmpdir(), "persephone-board-review-"));
        const index = path.join(temporary, "index");
        try {
            const output = await this.readReviewRows(location.repo, location.root.path, index, temporary);
            return nulValues(output).flatMap((value): BoardPublishFile[] => {
                const directory = value.endsWith("/");
                const relativePath = directory ? value.slice(0, -1) : value;
                if (!relativePath || relativePath === ".git" || relativePath.startsWith(".git/")) return [];
                return [{ path: relativePath, kind: directory ? "directory" : "file", included: !isDefaultBoardPublishExcluded(relativePath) }];
            }).sort((left, right) => left.path.localeCompare(right.path));
        } finally { await fs.rm(temporary, { recursive: true, force: true }); }
    }

    async expandSelection(root: string, review: BoardPublishFile[], requested: string[]): Promise<string[]> {
        const byPath = new Map(review.map((entry) => [entry.path, entry]));
        const selected = new Set<string>();
        for (const relative of requested) {
            const entry = byPath.get(relative);
            if (!entry) throw new TypeError(`Selected path "${relative}" is not in the current publish review.`);
            if (entry.kind === "file") selected.add(relative);
            else await this.walkSelectedDirectory(root, relative, selected);
        }
        const candidates = [...selected].sort((left, right) => left.localeCompare(right));
        const temporary = await fs.mkdtemp(path.join(os.tmpdir(), "persephone-board-ignore-"));
        try {
            const ignored = await this.gitIgnoredPaths(root, candidates, temporary);
            return candidates.filter((relative) => !ignored.has(relative));
        } finally { await fs.rm(temporary, { recursive: true, force: true }); }
    }

    private async readReviewRows(repo: string, root: string, index: string, temporary: string): Promise<string> {
        const common = ["ls-files", "--others", "--exclude-per-directory=.gitignore", "-z"];
        const excluded = BOARD_PUBLISH_EXCLUDES.flatMap((pattern) => ["--exclude", pattern]);
        const target = { repo, root, index };
        const visible = await runCatalogGit(target, [...common, ...excluded], { noLazyFetch: true });
        const ignored = await runCatalogGit(target, [...common, "--ignored", "--directory", ...excluded], { noLazyFetch: true });
        const candidates = [...new Set([...nulValues(visible), ...nulValues(ignored)])];
        const ignoredByBoard = await this.gitIgnoredPaths(root, candidates.map((entry) => entry.replace(/\/$/, "")), temporary);
        return `${candidates.filter((entry) => !ignoredByBoard.has(entry.replace(/\/$/, ""))).join("\0")}\0`;
    }

    private async gitIgnoredPaths(root: string, paths: string[], temporary: string): Promise<Set<string>> {
        if (!paths.length) return new Set();
        const gitDirectory = path.join(temporary, "catalog.git");
        const index = path.join(temporary, "index");
        await fs.mkdir(gitDirectory, { recursive: true });
        await fs.writeFile(path.join(temporary, "empty-excludes"), "", "utf8");
        const git = await catalogGit(gitDirectory, { indexFile: index, noLazyFetch: true });
        await git.raw(["init", "--bare", gitDirectory]);
        const output = await runCatalogGit({ repo: gitDirectory, root, index }, [
            "-c", `core.excludesFile=${path.join(temporary, "empty-excludes")}`,
            "check-ignore", "--no-index", "-z", "--stdin",
        ], { noLazyFetch: true, input: Buffer.from(`${paths.join("\0")}\0`) }).catch((error: unknown) => {
            if (/exit code 1|code 1/i.test(errMessage(error))) return "";
            throw error;
        });
        return new Set(nulValues(output));
    }

    private async walkSelectedDirectory(root: string, directory: string, selected: Set<string>): Promise<void> {
        const absolute = path.resolve(root, directory);
        const contained = path.relative(root, absolute);
        if (!contained || contained === ".." || contained.startsWith(`..${path.sep}`) || path.isAbsolute(contained)) throw new TypeError("Selected path escapes the board root.");
        const directoryInfo = await fs.lstat(absolute);
        if (!directoryInfo.isDirectory() || directoryInfo.isSymbolicLink()) throw new TypeError(`Selected directory "${directory}" is no longer a safe folder.`);
        const entries = await fs.readdir(absolute, { withFileTypes: true });
        for (const entry of entries) {
            const relative = `${directory}/${entry.name}`;
            if (relative.split("/").includes(".git")) continue;
            const fullPath = path.join(absolute, entry.name);
            const info = await fs.lstat(fullPath);
            if (info.isSymbolicLink()) throw new TypeError(`Symbolic link "${relative}" cannot be published.`);
            if (entry.isDirectory()) await this.walkSelectedDirectory(root, relative, selected);
            else if (entry.isFile()) selected.add(relative);
        }
    }
}

export const boardPublishFileReview = new BoardPublishFileReview();
