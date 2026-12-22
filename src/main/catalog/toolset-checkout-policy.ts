import { isDotEnvFileName } from "../../shared/catalog/catalog-publish";
import { runGit } from "../git/git-runner";
import type { MappedCatalogCheckout } from "./catalog-checkout";

/** Toolsets may keep a local root .env, so a release tree must never own that path. */
export async function treeTracksRootDotEnv(target: MappedCatalogCheckout, treeHash: string): Promise<boolean> {
    // Repository only: before an install the work tree (and its parent) may not exist yet, and ls-tree needs neither.
    const entries = await runGit({ repo: target.repo }, ["ls-tree", "-z", treeHash], { noLazyFetch: true });
    return entries.split("\0").filter(Boolean).some((entry) => {
        const separator = entry.indexOf("\t");
        return separator >= 0 && isDotEnvFileName(entry.slice(separator + 1));
    });
}

export async function assertToolsetCheckoutTreesSafe(
    target: MappedCatalogCheckout, selectedTree: string, currentTree?: string,
): Promise<void> {
    if (await treeTracksRootDotEnv(target, selectedTree)
        || (currentTree && await treeTracksRootDotEnv(target, currentTree))) {
        throw new Error("This release tracks .env and cannot be installed or updated.");
    }
}
