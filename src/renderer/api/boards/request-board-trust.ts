import { boardRegistry } from "./board-registry";
import { BoardRoot } from "../../../shared/board/board-root";
import { BoardGrant } from "../../../shared/board/board-grant";
import { confirmNamespaceNotColliding } from "./board-namespace";
import { showBoardPermissionChangeDialog, showTrustBoardDialog } from "../../api/dialogs/TrustBoardDialog";
import { boardTrustDisclosure } from "../../../shared/board/board-manifest-queries";
import { readBoardManifest } from "./board-manifest-io";
import { errMessage } from "../../../shared/utils";
import { fpBasename } from "../../core/utils/file-path";
import { boardDisplayText, boardMetadataKeys, ensureBoardDisplayText } from "./board-display-text";
import { boardInstallRegistry } from "./board-install-registry";
import { boardLifecycle } from "./board-lifecycle";
import { boardGitCatalog } from "./board-git-catalog";

/** In-flight trust requests by board root, so concurrent opens/reloads of the same board share
 *  one dialog instead of stacking a copy per caller. */
const pendingRequests = new Map<string, { result: Promise<boolean>; askers: Array<() => boolean> }>();

/** Request permission for a board, returning true when its root is permitted.
 *  `isWanted` says whether the caller still needs the answer: when no caller does (a page that was
 *  closed while it started), the user is not asked and the result is false. */
export function requestBoardTrust(boardRoot: string, isWanted: () => boolean = () => true): Promise<boolean> {
    const key = BoardRoot.from(boardRoot).key;
    const pending = pendingRequests.get(key);
    if (pending) {
        pending.askers.push(isWanted);
        return pending.result;
    }
    const askers = [isWanted];
    const result = requestBoardTrustOnce(boardRoot, () => askers.some((wanted) => wanted()))
        .finally(() => pendingRequests.delete(key));
    pendingRequests.set(key, { result, askers });
    return result;
}

async function requestBoardTrustOnce(boardRoot: string, isWanted: () => boolean): Promise<boolean> {
    await boardRegistry.load();
    await Promise.all([boardInstallRegistry.load(), boardGitCatalog.load()]);
    const install = boardInstallRegistry.getByRoot(boardRoot);
    const sourceKey = boardGitCatalog.owningSourceKey(install);
    const sourceEntry = sourceKey ? boardGitCatalog.getSource(sourceKey) : undefined;
    const source = sourceKey ? {
        displayName: sourceEntry?.displayName ?? sourceKey,
        url: sourceEntry?.url ?? sourceKey,
        branch: sourceEntry?.branch ?? "",
    } : undefined;
    if (boardRegistry.isBundled(boardRoot)) return boardRegistry.isPermitted(boardRoot);

    await boardRegistry.reload();
    const trusted = boardRegistry.isTrusted(boardRoot);
    if (trusted) {
        const snapshot = boardRegistry.permissionSnapshot(boardRoot);
        if (!snapshot || !snapshot.manifestChanged) return true;
        const proposed = snapshot.manifestPermissions;
        const grant = BoardGrant.from(snapshot.permissions);
        const proposedGrant = BoardGrant.from(proposed);
        const legacyTransition = grant.isLegacy() && !proposedGrant.isLegacy();
        const changes = grant.diff(proposedGrant);
        const requiresPrompt = grant.widensTo(proposedGrant)
            || snapshot.useChanges.some(({ kind }) => kind === "added");
        if (!requiresPrompt) return true;
        const { folderGrants, fileGrants } = snapshot.fileAccess;
        const remembered = folderGrants.length || fileGrants.length ? snapshot.fileAccess : undefined;
        const manifest = await readBoardManifest(boardRoot);
        const englishName = manifest?.name?.trim() || fpBasename(boardRoot);
        if (manifest) await ensureBoardDisplayText(boardRoot, manifest).catch((): void => undefined);
        const boardName = boardDisplayText(boardRoot, boardMetadataKeys.name, englishName);
        if (!isWanted()) return false;
        for (;;) {
            const choice = await showBoardPermissionChangeDialog(boardRoot, {
                boardName,
                source,
                permissions: proposed,
                serviceDeclared: false,
                capabilities: [],
                linkHandlerSchemes: [],
                serviceInterfaces: [],
                uses: snapshot.manifestUses,
                change: { granted: snapshot.permissions, proposed, changes, legacyTransition, grantedUses: snapshot.uses, proposedUses: snapshot.manifestUses, useChanges: snapshot.useChanges, remembered },
            });
            // Closed without a decision: the board does not run, and comes off its pages. The
            // dialog appears again on the next open.
            if (choice === undefined) {
                await boardLifecycle.releasePages(boardRoot);
                return false;
            }
            if (choice === "unregister") {
                if (await removeBoard(boardRoot, boardName)) return false;
                continue;
            }
            try {
                await boardRegistry.trust(boardRoot, proposed, [...snapshot.manifestUses], remembered);
                return true;
            } catch (error) {
                if (!errMessage(error).includes("Board permissions changed while the trust dialog was open")) throw error;
                return requestBoardTrustOnce(boardRoot, isWanted);
            }
        }
    }

    const manifest = await readBoardManifest(boardRoot);
    if (manifest) await ensureBoardDisplayText(boardRoot, manifest).catch((): void => undefined);
    const disclosure = manifest
        ? boardTrustDisclosure(manifest)
        : { permissions: BoardGrant.fromManifest(undefined).toWire(), serviceDeclared: false, capabilities: [] as string[], linkHandlerSchemes: [] as string[], serviceInterfaces: [], uses: [] };
    const englishName = manifest?.name?.trim() || fpBasename(boardRoot);
    const boardName = boardDisplayText(boardRoot, boardMetadataKeys.name, englishName);
    if (!isWanted()) return false;
    const accepted = await showTrustBoardDialog(boardRoot, { ...disclosure, boardName, source });
    if (!accepted) return false;
    if (!(await confirmNamespaceNotColliding(boardRoot))) return false;

    try {
        await boardRegistry.trust(boardRoot, disclosure.permissions, [...disclosure.uses]);
        return true;
    } catch (error) {
        if (!errMessage(error).includes("Board permissions changed while the trust dialog was open")) throw error;
        return requestBoardTrustOnce(boardRoot, isWanted);
    }
}

/** "Unregister board" from the permission-change dialog: a catalog install is uninstalled (after its own
 *  confirmation, which says whether the folder is deleted); a local board is untrusted and its folder kept.
 *  Returns false when the user backs out, so the change dialog is shown again. */
async function removeBoard(boardRoot: string, boardName: string): Promise<boolean> {
    await boardInstallRegistry.load();
    const installed = boardInstallRegistry.getByRoot(boardRoot);
    if (installed) {
        return boardLifecycle.uninstall(installed.id, boardName);
    }
    return boardLifecycle.unregister(boardRoot, { consented: true });
}
