import { api } from "../../../ipc/renderer/api";
import { boardDataIdFromRoot } from "../../../shared/board/board-data-id";
import { BoardRoot } from "../../../shared/board/board-root";
import type { BoardPushRequest, BoardPushResult, BoardReleaseRequest, BoardReleaseResult, ListBoardPushFilesRequest, PublishGitBoardRequest, PublishGitBoardResult } from "../../../shared/board/board-publish";
import { boardGitCatalog } from "./board-git-catalog";
import { boardInstallRegistry, type InstalledBoardEntry } from "./board-install-registry";
import { readBoardManifest } from "./board-manifest-io";
import { boardRegistry } from "./board-registry";
import { customEditorRegistry } from "./custom-editor-registry";
import { invalidateBoardDisplayText } from "./board-display-text";
import { sameInstalledGitEntry } from "./board-git-install";

function samePublishEntry(left: InstalledBoardEntry | undefined, right: InstalledBoardEntry): boolean {
    return !!left && left.id === right.id && BoardRoot.from(left.root).equals(right.root)
        && left.version === right.version && left.source === right.source && left.branch === right.branch
        && left.commit === right.commit && left.treeHash === right.treeHash;
}

/** Publish a local board and record its Git source without changing its trust or folder. */
export async function publishLocalGitBoard(args: Omit<PublishGitBoardRequest, "boardId">): Promise<PublishGitBoardResult> {
    const root = BoardRoot.from(args.root);
    const manifest = await readBoardManifest(root.path);
    if (!manifest) throw new Error("Publish requires a readable board manifest.");
    const boardId = boardDataIdFromRoot(root);
    if (!boardId) throw new Error("The board folder name is not a valid board id.");

    await boardInstallRegistry.load();
    const before = boardInstallRegistry.getById(boardId);
    if (before && !BoardRoot.from(before.root).equals(root)) {
        const error = new Error(`Board id "${boardId}" is already installed from another folder.`) as Error & { code: string };
        error.code = "BOARD_ID_TAKEN";
        throw error;
    }
    if (before) throw new Error("This folder is already installed from a catalog and is not an eligible Publish target.");

    const result = await api.publishGitBoard({
        ...args, sourceKey: args.sourceKey, boardId, root: root.path,
    });
    if (result.kind !== "done") return result;
    const publishedManifest = await readBoardManifest(root.path);
    if (!publishedManifest || publishedManifest.version !== result.version || result.version !== manifest.version) {
        throw new Error("The local board manifest changed while it was being published.");
    }

    await boardInstallRegistry.load();
    const current = boardInstallRegistry.getById(boardId);
    if (current) {
        if (samePublishEntry(current, { id: boardId, root: root.path, version: result.version,
            installedAt: current.installedAt, source: args.sourceKey, branch: result.branch,
            commit: result.commit, treeHash: result.treeHash })) return result;
        throw new Error("The board install registry changed while publication was in progress; the published commit needs registry reconciliation.");
    }

    const entry: InstalledBoardEntry = {
        id: boardId,
        root: root.path,
        version: result.version,
        installedAt: Date.now(),
        source: args.sourceKey,
        branch: result.branch,
        commit: result.commit,
        treeHash: result.treeHash,
    };
    await boardInstallRegistry.record(entry);
    await boardGitCatalog.sync();
    invalidateBoardDisplayText(root.path);
    await boardRegistry.reload();
    await customEditorRegistry.refresh();
    return result;
}

export async function listInstalledGitBoardPushFiles(args: ListBoardPushFilesRequest) {
    await requireInstalledGitBoard(args);
    return api.listBoardPushFiles(args);
}

export async function pushInstalledGitBoard(args: BoardPushRequest): Promise<BoardPushResult> {
    const before = await requireInstalledGitBoard(args);
    const result = await api.pushGitBoard({ ...args, sourceKey: requireGitEntryField(before.source), boardId: before.id,
        root: before.root, commit: requireGitEntryField(before.commit), treeHash: requireGitEntryField(before.treeHash), branch: args.branch ?? before.branch });
    if (result.kind !== "done") return result;
    await recordUpdatedGitBoard(before, { commit: result.commit, treeHash: result.treeHash, version: result.version, branch: result.branch });
    return result;
}

export async function releaseInstalledGitBoard(args: BoardReleaseRequest): Promise<BoardReleaseResult> {
    const before = await requireInstalledGitBoard(args);
    const result = await api.releaseGitBoard({ ...args, sourceKey: requireGitEntryField(before.source), boardId: before.id,
        root: before.root, commit: requireGitEntryField(before.commit), treeHash: requireGitEntryField(before.treeHash), branch: args.branch ?? before.branch });
    if (result.kind !== "done") return result;
    await recordUpdatedGitBoard(before, { commit: result.commit, treeHash: result.treeHash, version: result.version, tag: result.tag });
    return result;
}

async function requireInstalledGitBoard(args: { sourceKey: string; boardId: string; root: string; commit: string; treeHash: string }): Promise<InstalledBoardEntry> {
    await boardInstallRegistry.load();
    const entry = boardInstallRegistry.getById(args.boardId);
    if (!entry || !BoardRoot.from(entry.root).equals(BoardRoot.from(args.root)) || entry.source !== args.sourceKey
        || entry.commit !== args.commit || entry.treeHash !== args.treeHash) {
        throw new Error("The selected Git board changed; reload Board Info before continuing.");
    }
    return entry;
}

async function recordUpdatedGitBoard(before: InstalledBoardEntry, update: {
    commit: string; treeHash: string; version: string; branch?: string; tag?: string;
}): Promise<void> {
    await boardInstallRegistry.load();
    const current = boardInstallRegistry.getById(before.id);
    if (!sameInstalledGitEntry(current, before)) {
        throw new Error("The remote operation succeeded, but the board registry changed concurrently; reconcile its commit and tree manually.");
    }
    const manifest = await readBoardManifest(before.root);
    if (!manifest || manifest.version !== update.version) {
        throw new Error("The remote operation succeeded, but the local manifest does not match; reconcile the board manually.");
    }
    const next: InstalledBoardEntry = { ...before, version: update.version, commit: update.commit, treeHash: update.treeHash,
        branch: update.branch, tag: update.tag };
    await boardInstallRegistry.recordUpdate(next, before);
    await boardGitCatalog.sync();
    invalidateBoardDisplayText(before.root);
    await boardRegistry.reload();
    await customEditorRegistry.refresh();
}

function requireGitEntryField(value: string | undefined): string {
    if (!value) throw new Error("The selected board has incomplete Git metadata; reconcile it before continuing.");
    return value;
}
