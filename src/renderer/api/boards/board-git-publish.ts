import { api } from "../../../ipc/renderer/api";
import { boardDataIdFromRoot } from "../../../shared/board/board-data-id";
import { BoardRoot } from "../../../shared/board/board-root";
import { BOARD_ID_TAKEN, type BoardPushRequest, type BoardPushResult, type BoardReleaseRequest, type BoardReleaseResult, type ListBoardPushFilesRequest, type PublishGitBoardRequest, type PublishGitBoardResult } from "../../../shared/board/board-publish";
import { boardGitCatalog } from "./board-git-catalog";
import { boardInstallRegistry, requireGitCheckout, sameInstalledBoardEntry, type InstalledBoardEntry } from "./board-install-registry";
import { readBoardManifest } from "./board-manifest-io";
import { afterInstalledBoardChanged } from "./installed-board-refresh";
import { codedError } from "../../../shared/coded-error";
import { t } from "../../../shared/i18n/t";
import { errMessage } from "../../../shared/utils";

/** Publish a local board and record its Git source without changing its trust or folder. */
export async function publishLocalGitBoard(args: Omit<PublishGitBoardRequest, "boardId">): Promise<PublishGitBoardResult> {
    const root = BoardRoot.from(args.root);
    const manifest = await readBoardManifest(root.path);
    if (!manifest) throw new Error(t("board.publishManifestUnreadable"));
    const boardId = boardDataIdFromRoot(root);
    if (!boardId) throw new Error(t("board.publishInvalidId"));

    await boardInstallRegistry.load();
    const before = boardInstallRegistry.getById(boardId);
    if (before && !BoardRoot.from(before.root).equals(root)) {
        throw codedError(BOARD_ID_TAKEN, t("board.publishBoardIdInstalledElsewhere", { id: boardId }));
    }
    if (before) throw new Error(t("board.publishAlreadyInstalledFromCatalog"));

    const result = await api.publishGitBoard({
        ...args, sourceKey: args.sourceKey, boardId, root: root.path,
    });
    if (result.kind !== "done") return result;
    const publishedManifest = await readBoardManifest(root.path);
    if (!publishedManifest || publishedManifest.version !== result.version || result.version !== manifest.version) {
        throw new Error(t("board.publishManifestChanged"));
    }

    await boardInstallRegistry.load();
    const current = boardInstallRegistry.getById(boardId);
    if (current) {
        if (sameInstalledBoardEntry(current, { id: boardId, root: root.path, version: result.version,
            installedAt: current.installedAt, source: args.sourceKey, branch: result.branch,
            commit: result.commit, treeHash: result.treeHash, origin: "published" },
            { ignoreInstalledAt: true, ignoreTag: true })) return result;
        throw new Error(t("board.publishRegistryChanged"));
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
        path: result.path,
        origin: "published",
    };
    await recordPushed(() => boardInstallRegistry.record(entry));
    await boardGitCatalog.sync();
    await afterInstalledBoardChanged(root.path);
    return result;
}

export async function reviewInstalledGitBoardPush(args: ListBoardPushFilesRequest) {
    const { path } = await requireInstalledGitBoard(args);
    return api.reviewBoardPush({ ...args, path });
}

export async function pushInstalledGitBoard(args: BoardPushRequest): Promise<BoardPushResult> {
    const before = await requireInstalledGitBoard(args);
    const checkout = requireGitCheckout(before);
    const result = await api.pushGitBoard({ ...args, sourceKey: checkout.source, boardId: before.id,
        root: before.root, path: before.path, commit: checkout.commit, treeHash: checkout.treeHash, branch: args.branch ?? before.branch });
    if (result.kind !== "done") return result;
    await recordUpdatedGitBoard(before, { commit: result.commit, treeHash: result.treeHash, version: result.version, path: result.path, branch: result.branch });
    return result;
}

export async function releaseInstalledGitBoard(args: BoardReleaseRequest): Promise<BoardReleaseResult> {
    const before = await requireInstalledGitBoard(args);
    const checkout = requireGitCheckout(before);
    const result = await api.releaseGitBoard({ ...args, sourceKey: checkout.source, boardId: before.id,
        root: before.root, path: before.path, commit: checkout.commit, treeHash: checkout.treeHash, branch: args.branch ?? before.branch });
    if (result.kind !== "done") return result;
    // A release from another branch keeps following it: the next Push must not go to the default branch. A record
    // holds a branch or a tag, not both.
    await boardGitCatalog.load();
    const onOtherBranch = before.branch !== undefined && before.branch !== boardGitCatalog.getSource(checkout.source)?.branch;
    await recordUpdatedGitBoard(before, { commit: result.commit, treeHash: result.treeHash, version: result.version, path: result.path,
        ...(onOtherBranch ? { branch: before.branch } : { tag: result.tag }) });
    return result;
}

/** The repository already has the change; say so when the local record cannot be written. */
async function recordPushed(write: () => Promise<unknown>): Promise<void> {
    try { await write(); }
    catch (error) { throw new Error(t("board.gitRemoteDoneRecordFailed", { detail: errMessage(error) }), { cause: error }); }
}

async function requireInstalledGitBoard(args: { sourceKey: string; boardId: string; root: string; commit: string; treeHash: string }): Promise<InstalledBoardEntry> {
    await boardInstallRegistry.load();
    const entry = boardInstallRegistry.getById(args.boardId);
    if (!entry || !BoardRoot.from(entry.root).equals(BoardRoot.from(args.root)) || entry.source !== args.sourceKey
        || entry.commit !== args.commit || entry.treeHash !== args.treeHash) {
        throw new Error(t("board.gitSelectedBoardChanged"));
    }
    return entry;
}

async function recordUpdatedGitBoard(before: InstalledBoardEntry, update: {
    commit: string; treeHash: string; version: string; path: string; branch?: string; tag?: string;
}): Promise<void> {
    await boardInstallRegistry.load();
    const current = boardInstallRegistry.getById(before.id);
    if (!sameInstalledBoardEntry(current, before, { ignoreInstalledAt: true })) {
        throw new Error(t("board.gitRemoteDoneRegistryChanged"));
    }
    const manifest = await readBoardManifest(before.root);
    if (!manifest || manifest.version !== update.version) {
        throw new Error(t("board.gitRemoteDoneManifestMismatch"));
    }
    const next: InstalledBoardEntry = { ...before, version: update.version, commit: update.commit, treeHash: update.treeHash,
        path: update.path, branch: update.branch, tag: update.tag };
    await recordPushed(() => boardInstallRegistry.recordUpdate(next, before));
    await boardGitCatalog.sync();
    await afterInstalledBoardChanged(before.root);
}
