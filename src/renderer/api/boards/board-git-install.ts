import { api } from "../../../ipc/renderer/api";
import { BoardRoot } from "../../../shared/board/board-root";
import type { BoardCheckoutRef } from "../../../shared/board/board-checkout";
import { parseCatalogReleaseTag } from "../../../shared/board/catalog-release";
import { boardGitCatalog } from "./board-git-catalog";
import { boardInstallRegistry, type InstalledBoardEntry } from "./board-install-registry";
import { readBoardManifest } from "./board-manifest-io";
import { fpDirname } from "../../core/utils/file-path";
import { assertContained } from "./board-install-path";
import { boardRegistry } from "./board-registry";
import { customEditorRegistry } from "./custom-editor-registry";
import { invalidateBoardDisplayText } from "./board-display-text";
import { fs } from "../fs";
import { t } from "../../../shared/i18n/t";
import { errMessage } from "../../../shared/utils";
import { installedBoardConflictMessage } from "./installed-board-conflict";

function sameEntry(left: InstalledBoardEntry | undefined, right: InstalledBoardEntry): boolean {
    return !!left && left.id === right.id && BoardRoot.from(left.root).equals(right.root)
        && left.version === right.version && left.source === right.source && left.tag === right.tag
        && left.branch === right.branch && left.commit === right.commit && left.treeHash === right.treeHash;
}

export function requireGitString(value: string | undefined): string {
    if (!value) throw new Error(t("board.gitMetadataInvalid"));
    return value;
}

function releaseTag(sourceKey: string, boardId: string, version: string, commit: string): string | undefined {
    const result = boardGitCatalog.get(sourceKey)?.result;
    const taggedRelease = Object.entries(result?.tagCommits ?? {}).find(([tag, taggedCommit]) =>
        taggedCommit === commit && parseCatalogReleaseTag(tag, [boardId])?.version === version);
    if (taggedRelease) return taggedRelease[0];
    const releases = result?.boards.find((board) => board.id === boardId)?.releases;
    return releases?.find((release) => release.version === version && release.commit === commit
        && parseCatalogReleaseTag(release.tag, [boardId]))?.tag;
}

export async function installGitBoardRelease(args: {
    sourceKey: string; boardId: string; root: string; version: string; expectedCommit: string; tag?: string;
}): Promise<InstalledBoardEntry> {
    const conflict = await installedBoardConflictMessage(args.boardId);
    if (conflict) throw new Error(conflict);
    await boardInstallRegistry.load();
    assertContained(fpDirname(args.root), args.root);
    if (await fs.exists(args.root)) throw new Error(t("board.gitTargetFolderExists", { path: args.root }));
    const result = await api.installGitBoard({ sourceKey: args.sourceKey, boardId: args.boardId,
        root: args.root, ref: { kind: "release", version: args.version, expectedCommit: args.expectedCommit } });
    if (result.commit !== args.expectedCommit) throw new Error(t("board.gitInstallTargetMismatch"));
    const manifest = await readBoardManifest(args.root);
    if (!manifest || manifest.version !== result.version || result.version !== args.version) {
        throw new Error(t("board.gitManifestMismatch"));
    }
    const tag = args.tag && parseCatalogReleaseTag(args.tag, [args.boardId])?.version === result.version
        ? args.tag : releaseTag(args.sourceKey, args.boardId, result.version, result.commit);
    if (!tag) throw new Error(t("board.gitReleaseUnavailable"));
    const entry: InstalledBoardEntry = { id: args.boardId, root: args.root, version: result.version,
        installedAt: Date.now(), source: args.sourceKey, tag, commit: result.commit, treeHash: result.treeHash };
    const lateConflict = await installedBoardConflictMessage(args.boardId);
    if (lateConflict) throw new Error(lateConflict);
    await boardInstallRegistry.load();
    await boardInstallRegistry.record(entry);
    invalidateBoardDisplayText(args.root);
    await boardRegistry.reload();
    await customEditorRegistry.refresh();
    return entry;
}

export async function reconcileGitBoard(entry: InstalledBoardEntry): Promise<InstalledBoardEntry> {
    const sourceKey = requireGitString(entry.source);
    const commit = requireGitString(entry.commit);
    const treeHash = requireGitString(entry.treeHash);
    const status = await api.getGitBoardStatus({ sourceKey, boardId: entry.id, root: entry.root, commit, treeHash });
    const checkedOutCommit = requireGitString(status.commit);
    const checkedOutTree = requireGitString(status.treeHash);
    if (status.commit === entry.commit && status.treeHash === entry.treeHash) return entry;
    await boardInstallRegistry.load();
    const current = boardInstallRegistry.getById(entry.id);
    if (!sameEntry(current, entry)) throw new Error(t("board.gitBoardChangedDuringReconciliation"));
    const manifest = await readBoardManifest(entry.root);
    if (!manifest) throw new Error(t("board.gitManifestMissing"));
    const manifestVersion = requireGitString(manifest.version);
    try { await boardGitCatalog.sync(); }
    catch (error) { console.warn(`Could not refresh Git catalog metadata during reconciliation: ${errMessage(error)}`); }
    const tag = releaseTag(sourceKey, entry.id, manifestVersion, checkedOutCommit);
    const next: InstalledBoardEntry = {
        ...entry, version: manifestVersion, commit: checkedOutCommit, treeHash: checkedOutTree,
        ...(tag ? { tag, branch: undefined } : {}),
    };
    if (!tag && !entry.branch) {
        delete next.tag;
        next.branch = undefined;
    }
    await boardInstallRegistry.recordUpdate(next, entry);
    return next;
}

export async function switchGitBoardFiles(entry: InstalledBoardEntry, ref: BoardCheckoutRef): Promise<InstalledBoardEntry> {
    const reconciled = await reconcileGitBoard(entry);
    const source = requireGitString(reconciled.source);
    const commit = requireGitString(reconciled.commit);
    const treeHash = requireGitString(reconciled.treeHash);
    const result = await api.switchGitBoard({ sourceKey: source, boardId: reconciled.id,
        root: reconciled.root, commit, treeHash, ref });
    const manifest = await readBoardManifest(reconciled.root);
    if (!manifest || manifest.version !== result.version) throw new Error(t("board.gitManifestMismatch"));
    try { await boardGitCatalog.sync(); }
    catch (error) { console.warn(`Could not refresh Git catalog metadata after checkout: ${errMessage(error)}`); }
    const tag = ref.kind === "release" ? releaseTag(source, reconciled.id, result.version, result.commit) : undefined;
    const next: InstalledBoardEntry = { id: reconciled.id, root: reconciled.root, version: result.version,
        installedAt: Date.now(), source, commit: result.commit, treeHash: result.treeHash,
        ...(tag ? { tag } : ref.kind === "branch" ? { branch: ref.name } : {}) };
    await boardInstallRegistry.recordUpdate(next, reconciled);
    return next;
}

export function sameInstalledGitEntry(a: InstalledBoardEntry | undefined, b: InstalledBoardEntry): boolean {
    return sameEntry(a, b);
}
