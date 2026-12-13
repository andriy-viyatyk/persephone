import { NON_BOARD_TAG_NAMESPACES } from "../../shared/catalog/catalog-kinds";
import type { NonBoardTagNamespace } from "../../shared/catalog/catalog-kinds";

export const BOARD_BRANCH_NAMESPACE = "refs/persephone/board-branches/";
/** Fetch refspec that mirrors every remote branch into the board-branch namespace. */
export const BOARD_BRANCH_FETCH_REFSPEC = `+refs/heads/*:${BOARD_BRANCH_NAMESPACE}*`;

export function boardBranchRef(branch: string): string {
    return `${BOARD_BRANCH_NAMESPACE}${branch}`;
}

export function onDemandCatalogRef(namespace: NonBoardTagNamespace): string {
    if (!NON_BOARD_TAG_NAMESPACES.includes(namespace)) throw new TypeError("Invalid on-demand catalog namespace.");
    return `refs/persephone/on-demand/${namespace}`;
}
