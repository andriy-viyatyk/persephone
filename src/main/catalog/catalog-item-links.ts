import type { Stats } from "node:fs";
import path from "node:path";
import { CATALOG_LINKED_PATH } from "../../shared/catalog/catalog-install";
import { codedError } from "../../shared/coded-error";
import { isPathInside } from "../core/utils";
import { parseNulList, parseTreeEntry } from "../git/git-output";
import { runGit } from "../git/git-runner";
import { originalFs } from "../os/original-fs";

/*
 * Git follows a junction inside a work tree: it writes, overwrites and deletes the files outside. So the app looks
 * for links itself, and only here.
 */

export interface ItemPath {
    /** Relative to the item folder, "/"-separated. */
    path: string;
    /** The release has a symbolic link there. */
    symlink: boolean;
}

export type ItemLookUp =
    | { kind: "missing" | "blocked" }
    /** `link` is reached through: the relative path of the folder that is a link. */
    | { kind: "link"; link: string }
    | { kind: "present"; path: string; stats: Stats };

type Seen = Map<string, Stats | undefined>;

async function statsOf(filePath: string, seen: Seen): Promise<Stats | undefined> {
    if (seen.has(filePath)) return seen.get(filePath);
    let stats: Stats | undefined;
    try { stats = await originalFs.promises.lstat(filePath); }
    catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
    }
    seen.set(filePath, stats);
    return stats;
}

/**
 * The entry at `relative` in `root`, reached through real folders only: never through a link. The entry itself may
 * be one. The root is not looked at. Throws when a folder on the way cannot be read.
 */
export async function lookUpItemPath(root: string, relative: string, seen: Seen = new Map()): Promise<ItemLookUp> {
    const parts = relative.split("/");
    let current = root;
    for (let index = 0; index < parts.length; index += 1) {
        current = path.join(current, parts[index]);
        if (!isPathInside(root, current, { allowSame: false })) return { kind: "blocked" };
        const stats = await statsOf(current, seen);
        if (!stats) return { kind: "missing" };
        if (index === parts.length - 1) return { kind: "present", path: current, stats };
        if (stats.isSymbolicLink()) return { kind: "link", link: parts.slice(0, index + 1).join("/") };
        if (!stats.isDirectory()) return { kind: "blocked" };
    }
    return { kind: "blocked" };
}

/** The first path of `paths` that is reached through a link, or is one that the release does not have. */
export async function findItemLink(root: string, paths: Iterable<ItemPath>): Promise<string | undefined> {
    const seen: Seen = new Map();
    for (const item of paths) {
        const found = await lookUpItemPath(root, item.path, seen);
        if (found.kind === "link") return found.link;
        if (found.kind === "present" && found.stats.isSymbolicLink() && !item.symlink) return item.path;
    }
    return undefined;
}

/** Every path of these trees; `symlink` is true when every tree that has the path has a link there. */
export async function treeItemPaths(repo: string, trees: readonly string[]): Promise<ItemPath[]> {
    const paths = new Map<string, boolean>();
    for (const tree of trees) {
        for (const record of parseNulList(await runGit({ repo }, ["ls-tree", "-r", "-z", tree], { noLazyFetch: true }))) {
            const entry = parseTreeEntry(record);
            if (entry) paths.set(entry.name, entry.mode === "120000" && paths.get(entry.name) !== false);
        }
    }
    return [...paths].map(([itemPath, symlink]) => ({ path: itemPath, symlink }));
}

/** Refuse a change of the item when a path of these trees is behind a link, or is one. */
export async function assertNoItemLinks(root: string, repo: string, trees: readonly string[]): Promise<void> {
    const link = await findItemLink(root, await treeItemPaths(repo, trees));
    if (link !== undefined) throw codedError(CATALOG_LINKED_PATH, link);
}
