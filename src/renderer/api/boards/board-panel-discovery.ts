import { fs } from "../fs";
import { fpJoin } from "../../core/utils/file-path";
import { BoardRoot } from "../../../shared/board/board-root";
import { isBoardFolder } from "./board-manifest-io";
import { boardRegistry } from "./board-registry";

export interface BoardPanelEntry {
    readonly root: string;
    readonly trusted: boolean;
}

/** One named containment rule for panel membership, using BoardRoot's platform-aware keys. */
export function isBoardPanelRootInside(root: string, candidate: string): boolean {
    const rootKey = BoardRoot.tryFrom(root)?.key;
    const candidateKey = BoardRoot.tryFrom(candidate)?.key;
    if (!rootKey || !candidateKey) return false;
    const boundary = rootKey.endsWith("/") ? rootKey : `${rootKey}/`;
    return candidateKey === rootKey || candidateKey.startsWith(boundary);
}

/**
 * Match the .boards folder and descendants, and the root or a folder that holds .boards (a deletion of one of them
 * takes the boards with it), honoring path separator boundaries.
 */
export function isBoardPanelWatchPath(root: string, candidate: string): boolean {
    const boardsPath = fpJoin(root, ".boards");
    return isBoardPanelRootInside(boardsPath, candidate) || isBoardPanelRootInside(candidate, boardsPath);
}

export async function discoverBoardPanelRoots(root: string): Promise<string[]> {
    const boardsFolder = fpJoin(root, ".boards");
    let entries;
    try {
        entries = await fs.listDirWithTypes(boardsFolder);
    } catch (error: unknown) {
        const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
        if (code === "ENOENT" || code === "ENOTDIR") return [];
        throw error;
    }
    const discovered = await Promise.all(entries.filter(entry => entry.isDirectory).map(async entry => {
        const boardRoot = fpJoin(boardsFolder, entry.name);
        try {
            return await isBoardFolder(boardRoot) ? boardRoot : undefined;
        } catch {
            return undefined;
        }
    }));
    return discovered.filter((candidate): candidate is string => candidate !== undefined);
}

export function mergeBoardPanelEntries(root: string, discovered: readonly string[]): BoardPanelEntry[] {
    const entries = new Map<string, BoardPanelEntry>();
    for (const trustedRoot of boardRegistry.roots("trusted")) {
        if (!isBoardPanelRootInside(root, trustedRoot)) continue;
        const key = BoardRoot.tryFrom(trustedRoot)?.key;
        if (key) entries.set(key, { root: trustedRoot, trusted: boardRegistry.isPermitted(trustedRoot) });
    }
    for (const discoveredRoot of discovered) {
        if (!isBoardPanelRootInside(root, discoveredRoot)) continue;
        const identity = BoardRoot.tryFrom(discoveredRoot);
        if (!identity || entries.has(identity.key)) continue;
        entries.set(identity.key, { root: discoveredRoot, trusted: boardRegistry.isPermitted(discoveredRoot) });
    }
    return [...entries.values()].sort((left, right) => {
        const leftKey = BoardRoot.tryFrom(left.root)?.key ?? left.root;
        const rightKey = BoardRoot.tryFrom(right.root)?.key ?? right.root;
        return leftKey < rightKey ? -1 : leftKey > rightKey ? 1
            : left.root < right.root ? -1 : left.root > right.root ? 1 : 0;
    });
}
