import fs from "node:fs/promises";
import path from "node:path";
import { BOARD_PUSH_REJECTED, type BoardPushRefused } from "../../shared/board/board-publish";
import { codedError } from "../../shared/coded-error";
import { PushMoved } from "../git/git-push";
import { boardCatalogResults } from "./board-catalog-results";
import { boardCatalogRepository } from "./board-catalog-repository";
import { boardIndexTarget, installIndex } from "./board-index-store";
import { boardTreeBuilder } from "./board-tree-builder";
import type { CatalogBoardLocation } from "./board-location";
import type { RegisteredCatalogSource } from "../catalog/catalog-source-registry";
import {
    catalogRemoteBranchContains, linkCatalogCheckout, pushCatalogRefspecs, readCatalogRemoteTag, fetchCatalogRemoteTag,
    type CatalogLinkTarget,
} from "../catalog/catalog-remote-update";

export interface RemotePushOptions {
    /** Text of the `BOARD_PUSH_REJECTED` error when the branch moves a second time. */
    movedAgain: string;
    atomic?: boolean;
    didLand?: () => Promise<boolean>;
}

export interface LinkErrors {
    refreshFailed(detail: string | undefined): Error;
    boardAbsent(): Error;
    treeChanged(onDefaultBranch: boolean): Error;
    installFailed?(error: unknown): Error;
}
export interface LinkTarget extends CatalogLinkTarget {}

/** Board error and index policy adapter for neutral remote update mechanics. */
export class BoardRemoteUpdate {
    async push(location: CatalogBoardLocation, refspecs: string[], options: RemotePushOptions): Promise<BoardPushRefused | PushMoved | undefined> {
        const target = { ...location, id: location.boardId };
        const outcome = await pushCatalogRefspecs(target, refspecs, { atomic: options.atomic, didLand: options.didLand });
        if (outcome === "refused") return { kind: "refused" };
        if (outcome === "moved") return new PushMoved(() => codedError(BOARD_PUSH_REJECTED, options.movedAgain));
        return undefined;
    }

    remoteTag(location: CatalogBoardLocation, tag: string): Promise<string | undefined> {
        return readCatalogRemoteTag({ ...location, id: location.boardId }, tag);
    }

    fetchTag(location: CatalogBoardLocation, tag: string): Promise<void> {
        return fetchCatalogRemoteTag({ ...location, id: location.boardId }, tag);
    }

    remoteBranchContains(location: CatalogBoardLocation, branch: string, commit: string): Promise<boolean> {
        return catalogRemoteBranchContains({ ...location, id: location.boardId }, branch, commit);
    }

    link(location: CatalogBoardLocation, source: RegisteredCatalogSource, target: LinkTarget, errors: LinkErrors): Promise<{ commit: string; treeHash: string; version: string }> {
        return linkCatalogCheckout({ ...location, id: location.boardId }, source, target, {
            refreshFailed: errors.refreshFailed,
            itemAbsent: errors.boardAbsent,
            treeChanged: errors.treeChanged,
            installFailed: errors.installFailed,
        }, {
            refresh: (catalogSource) => boardCatalogResults.refreshWhileSourceLocked(catalogSource.key, source, { relink: true }),
            refreshed: (state) => !!state.result,
            refreshError: (state) => state.lastError?.message,
            itemPath: (state, id) => state.result?.boards.find((entry) => entry.id === id)?.path,
            branchTip: (catalogSource, branch) => boardCatalogRepository.prepareBranchTip(catalogSource.key, source, branch),
            pathTree: (catalogLocation, commit, itemPath) => boardTreeBuilder.pathTree(location, commit, itemPath),
            install: async (catalogLocation, options) => {
                const manifestText = await fs.readFile(path.join(catalogLocation.root.path, "board-manifest.json"), "utf8");
                await installIndex(boardIndexTarget(location), { commit: options.commit, tree: options.tree, manifestText });
            },
        });
    }
}

export const boardRemoteUpdate = new BoardRemoteUpdate();
