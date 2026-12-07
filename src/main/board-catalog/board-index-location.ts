import { createHash } from "node:crypto";
import path from "node:path";
import type { BoardRoot } from "../../shared/board/board-root";
import { runCatalogGit } from "./catalog-git-runner";

const INSTALLED_NAMESPACE = "refs/persephone/installed/";
const OBJECT_ID = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/i;

export interface BoardIndexTarget { repo: string; root: string; index: string; pin: string; }

export function boardIndexLocation(repo: string, root: BoardRoot): { index: string; pin: string } {
    const digest = createHash("sha256").update(root.key, "utf8").digest("hex");
    return { index: path.join(repo, "board-index", digest), pin: `${INSTALLED_NAMESPACE}${digest}` };
}

/** Resolve the installed pin first, then use recorded checkout metadata when no pin exists. */
export async function resolveBoardIndexPin(target: BoardIndexTarget, boardPath: string, fallback: { commit: string; treeHash: string }): Promise<{ commit: string; treeHash: string }> {
    const pinned = (await runCatalogGit(target, ["for-each-ref", "--format=%(objectname)", target.pin], { noLazyFetch: true })).trim();
    const commit = pinned || fallback.commit;
    const treeHash = pinned
        ? (await runCatalogGit(target, ["rev-parse", "--verify", `${commit}:${boardPath}`], { noLazyFetch: true })).trim()
        : fallback.treeHash;
    if (!OBJECT_ID.test(commit) || !OBJECT_ID.test(treeHash)) throw new Error("The installed board pin or recorded checkout is invalid.");
    const type = (await runCatalogGit(target, ["cat-file", "-t", treeHash], { noLazyFetch: true })).trim();
    if (type !== "tree") throw new Error("The installed board pin does not resolve to a tree.");
    return { commit, treeHash };
}
