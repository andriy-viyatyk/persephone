import { NON_BOARD_TAG_NAMESPACES } from "../../shared/catalog/catalog-kinds";
import type { NonBoardTagNamespace } from "../../shared/catalog/catalog-kinds";

/** The ref name is stored in every clone, so it keeps "board" although every catalog kind uses it. */
export const CATALOG_BRANCH_NAMESPACE = "refs/persephone/board-branches/";
/** Fetch refspec that mirrors every remote branch into this namespace. */
export const CATALOG_BRANCH_FETCH_REFSPEC = `+refs/heads/*:${CATALOG_BRANCH_NAMESPACE}*`;

export function catalogBranchRef(branch: string): string {
    return `${CATALOG_BRANCH_NAMESPACE}${branch}`;
}

export function onDemandCatalogRef(namespace: NonBoardTagNamespace): string {
    if (!NON_BOARD_TAG_NAMESPACES.includes(namespace)) throw new TypeError("Invalid on-demand catalog namespace.");
    return `refs/persephone/on-demand/${namespace}`;
}
