import { MAX_CATALOG_BYTES, validateCatalogBoardPath } from "../../shared/board/catalog-format";
import { parseBoardCheckoutManifest } from "../../shared/board/board-checkout";
import { BOARD_GIT_IDENTITY_MISSING, BOARD_PUBLISH_CONFLICT } from "../../shared/board/board-publish";
import { boardCatalogKind } from "../../shared/board/catalog-kind";
import type { CatalogReleaseReview } from "../../shared/catalog/catalog-publish";
import { codedError } from "../../shared/coded-error";
import { boardCatalogRepository } from "./board-catalog-repository";
import { boardPublishFileReview } from "./board-publish-review";
import type { CatalogBoardLocation } from "./board-location";
import { CatalogTreeBuilder, type CatalogCommitRequest, type CatalogTreeLocation, type FolderSnapshot } from "../catalog/catalog-tree-builder";

export type { FolderSnapshot } from "../catalog/catalog-tree-builder";
export interface BoardCommitRequest extends Omit<CatalogCommitRequest, "folderPath"> { boardPath: string; }

const catalogTreeBuilder = new CatalogTreeBuilder({
    catalogFile: boardCatalogKind.catalogFile,
    manifestFile: boardCatalogKind.manifestFile,
    maxCatalogBytes: MAX_CATALOG_BYTES,
    folderLabel: "board",
    validatePath: validateCatalogBoardPath,
    readVersion: (text) => parseBoardCheckoutManifest(text).version,
    invalidCommit: () => new Error("Git did not return a valid board tree."),
    catalogTooLarge: () => new Error("catalog.json exceeds the 1 MiB size limit."),
    incompatibleCatalog: () => codedError(BOARD_PUBLISH_CONFLICT, "The branch has an incompatible catalog.json entry."),
    identityMissing: () => codedError(BOARD_GIT_IDENTITY_MISSING, "Git user.name and user.email must be configured before publishing."),
    review: boardPublishFileReview,
    fetchObjectBlobs: (sourceKey, objects) => boardCatalogRepository.fetchObjectBlobs(sourceKey, objects),
});

function neutralLocation(location: CatalogBoardLocation): CatalogTreeLocation {
    return { ...location, id: location.boardId };
}

/** Board path, manifest, catalog and error policy adapter for the neutral Git tree builder. */
export class BoardTreeBuilder {
    buildFolderTree(location: CatalogBoardLocation, files: string[], overrides?: ReadonlyMap<string, string>, preserved?: ReadonlyMap<string, { mode: string; object: string }>, modeTree?: string): Promise<string> {
        return catalogTreeBuilder.buildFolderTree(neutralLocation(location), files, overrides, preserved, modeTree);
    }

    reviewFolder(location: CatalogBoardLocation, boardPath: string, base: string): Promise<CatalogReleaseReview> {
        return catalogTreeBuilder.reviewFolder(neutralLocation(location), boardPath, base);
    }

    buildCommit(location: CatalogBoardLocation, request: BoardCommitRequest): Promise<string> {
        return catalogTreeBuilder.buildCommit(neutralLocation(location), { ...request, folderPath: request.boardPath });
    }

    snapshotFolder(location: CatalogBoardLocation, include: string[], boardPath: string, base: string, overrides?: Map<string, string>): Promise<FolderSnapshot> {
        return catalogTreeBuilder.snapshotFolder(neutralLocation(location), include, boardPath, base, overrides);
    }

    pathTree(location: CatalogBoardLocation, commit: string, boardPath: string): Promise<string | undefined> {
        return catalogTreeBuilder.pathTree(neutralLocation(location), commit, boardPath);
    }

    treeChanges(location: CatalogBoardLocation, from: string, to: string): Promise<string[]> {
        return catalogTreeBuilder.treeChanges(neutralLocation(location), from, to);
    }

    pathChanges(location: CatalogBoardLocation, from: string, to: string, prefix: string): Promise<string[]> {
        return catalogTreeBuilder.pathChanges(neutralLocation(location), from, to, prefix);
    }

    readCatalogAtTip(location: CatalogBoardLocation, tip: string): Promise<string | undefined> {
        return catalogTreeBuilder.readCatalogAtTip(neutralLocation(location), tip);
    }

    pathObstruction(location: CatalogBoardLocation, tip: string, catalogPath: string): Promise<string | undefined> {
        return catalogTreeBuilder.pathObstruction(neutralLocation(location), tip, catalogPath);
    }

    requireIdentity(location: CatalogBoardLocation): Promise<void> {
        return catalogTreeBuilder.requireIdentity(neutralLocation(location));
    }
}

export const boardTreeBuilder = new BoardTreeBuilder();
