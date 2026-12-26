/** Which paths a stage, unstage or reset of the listed changes touches. */
import type { GitFileChange } from "../../../ipc/git-ipc";

export type GitChangeAction = "stage" | "unstage" | "reset";

/** Repo-relative paths a change touches, without duplicates. */
export function changePaths(changes: readonly GitFileChange[], action: GitChangeAction): string[] {
    const paths = new Set<string>();
    for (const change of changes) {
        paths.add(change.path);
        // Only the unstage of a rename needs the old path: the source of a copy has its own entry.
        if (action === "unstage" && change.status === "R" && change.oldPath) paths.add(change.oldPath);
    }
    return [...paths];
}

/** A reset removes the file: untracked ('?') or intent-to-add (unstaged 'A'). Unstaged entries only. */
export function resetDeletes(change: GitFileChange): boolean {
    return change.status === "?" || change.status === "A";
}
