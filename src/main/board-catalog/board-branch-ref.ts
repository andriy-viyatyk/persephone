export const BOARD_BRANCH_NAMESPACE = "refs/persephone/board-branches/";
/** Fetch refspec that mirrors every remote branch into the board-branch namespace. */
export const BOARD_BRANCH_FETCH_REFSPEC = `+refs/heads/*:${BOARD_BRANCH_NAMESPACE}*`;

export function boardBranchRef(branch: string): string {
    return `${BOARD_BRANCH_NAMESPACE}${branch}`;
}
