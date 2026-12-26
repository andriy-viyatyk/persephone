import type { BoardRoot } from "../../shared/board/board-root";
import { isSafeBoardId } from "../../shared/board/board-data-id";
import { isCatalogSourceKey } from "../../shared/catalog/catalog-source";
import { validateBoardPublishIdentity } from "../../shared/board/board-publish";
import { isGitObjectId } from "../../shared/git-object-id";
import { catalogRepositoryDirectory } from "../catalog/catalog-repository";
import { boardIndexLocation } from "./board-index-store";

/** A local board folder mapped onto its catalog clone: where Git runs for Publish, Push and Release. */
export interface CatalogBoardLocation { repo: string; root: BoardRoot; index: string; pin: string; sourceKey: string; boardId: string; }

interface LocationRequest { sourceKey: string; root: string; boardId: string; commit?: string; treeHash?: string; }

/**
 * Validate a Publish / Push / Release request into a location. `requireCommit: false` is the Publish family;
 * `true` is the Push/Release family (also needs the recorded commit and tree ids). `validateFields` runs after the
 * base check and before the board identity check.
 */
export function catalogBoardLocation<R extends LocationRequest>(request: R, options: { requireCommit: boolean; validateFields?: (request: R) => void }): CatalogBoardLocation {
    const invalid = options.requireCommit ? "Invalid board push request." : "Invalid board publish request.";
    if (!request || !isCatalogSourceKey(request.sourceKey) || !isSafeBoardId(request.boardId)
        || (options.requireCommit && (!isGitObjectId(request.commit) || !isGitObjectId(request.treeHash)))) throw new TypeError(invalid);
    options.validateFields?.(request);
    const root = validateBoardPublishIdentity(request.root, request.boardId);
    const repo = catalogRepositoryDirectory(request.sourceKey);
    const { index, pin } = boardIndexLocation(repo, root);
    return { repo, root, index, pin, sourceKey: request.sourceKey, boardId: request.boardId };
}
