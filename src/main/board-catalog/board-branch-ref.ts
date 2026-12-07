export const BOARD_BRANCH_NAMESPACE = "refs/persephone/board-branches/";

export function boardBranchRef(branch: string): string {
    return `${BOARD_BRANCH_NAMESPACE}${branch}`;
}
