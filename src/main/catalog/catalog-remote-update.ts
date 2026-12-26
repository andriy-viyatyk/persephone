import { isGitObjectId } from "../../shared/git-object-id";
import { pushRefspecs } from "../git/git-push";
import { GIT_PUSH_DEADLINE_MS, gitTransferLimits, runGit } from "../git/git-runner";
import type { CatalogTreeLocation } from "./catalog-tree-builder";
import { catalogGitTarget } from "./catalog-index-store";

export interface CatalogRemotePushOptions { atomic?: boolean; didLand?: () => Promise<boolean>; }
/** `checkBranchTip`: on another branch link what its tip holds (Push). Without it `commit` is linked (a release's tag). */
export interface CatalogLinkTarget { branch: string; commit: string; tree: string; version: string; expectedPath?: string; checkBranchTip?: boolean; }
export interface CatalogLinkSource { key: string; branch: string; }
export interface CatalogLinkErrors {
    refreshFailed(detail: string | undefined): Error;
    itemAbsent(): Error;
    treeChanged(onDefaultBranch: boolean): Error;
    installFailed?(error: unknown): Error;
}
export interface CatalogLinkPolicy<TState> {
    refresh(source: CatalogLinkSource): Promise<TState>;
    refreshed(state: TState): boolean;
    refreshError(state: TState): string | undefined;
    itemPath(state: TState, id: string): string | undefined;
    branchTip(source: CatalogLinkSource, branch: string): Promise<string>;
    pathTree(location: CatalogTreeLocation, commit: string, itemPath: string): Promise<string | undefined>;
    install(location: CatalogTreeLocation, options: { commit: string; tree: string; version: string }): Promise<void>;
}

export async function pushCatalogRefspecs(location: CatalogTreeLocation, refspecs: string[], options: CatalogRemotePushOptions) {
    return pushRefspecs(catalogGitTarget({ repo: location.repo, root: location.root.path, index: location.index }), refspecs, options);
}

export async function readCatalogRemoteTag(location: CatalogTreeLocation, tag: string): Promise<string | undefined> {
    const output = await runGit(catalogGitTarget({ repo: location.repo, root: location.root.path, index: location.index }),
        ["ls-remote", "--tags", "origin", `refs/tags/${tag}`, `refs/tags/${tag}^{}`], { noLazyFetch: false, deadlineMs: GIT_PUSH_DEADLINE_MS });
    const rows = output.trim().split(/\r?\n/).filter(Boolean);
    const peeled = rows.find((row) => row.endsWith(`refs/tags/${tag}^{}`));
    const object = peeled ?? rows.find((row) => row.endsWith(`refs/tags/${tag}`));
    return object?.split(/\s+/)[0];
}

/** Make a remote tag's commit and trees available locally. */
export async function fetchCatalogRemoteTag(location: CatalogTreeLocation, tag: string): Promise<void> {
    await runGit(catalogGitTarget({ repo: location.repo, root: location.root.path, index: location.index }),
        ["fetch", "--progress", "--no-tags", "--no-write-fetch-head", "--filter=blob:none", "origin", `+refs/tags/${tag}:refs/tags/${tag}`],
        { noLazyFetch: false, ...gitTransferLimits(location.repo, true) });
}

export async function catalogRemoteBranchContains(location: CatalogTreeLocation, branch: string, commit: string): Promise<boolean> {
    const target = catalogGitTarget({ repo: location.repo, root: location.root.path, index: location.index });
    const output = await runGit(target, ["ls-remote", "origin", `refs/heads/${branch}`], { noLazyFetch: false, deadlineMs: GIT_PUSH_DEADLINE_MS });
    const remote = output.trim().split(/\s+/)[0];
    if (!isGitObjectId(remote ?? "")) return false;
    return runGit(target, ["merge-base", "--is-ancestor", commit, remote], { noLazyFetch: true }).then(() => true, () => false);
}

/** Refresh the source, verify the catalog tree, then install the local index/pin through the kind adapter. */
export async function linkCatalogCheckout<TState>(
    location: CatalogTreeLocation,
    source: CatalogLinkSource,
    target: CatalogLinkTarget,
    errors: CatalogLinkErrors,
    policy: CatalogLinkPolicy<TState>,
): Promise<{ commit: string; treeHash: string; version: string }> {
    const state = await policy.refresh(source);
    const refreshError = policy.refreshError(state);
    if (!policy.refreshed(state) || refreshError !== undefined) throw errors.refreshFailed(refreshError);
    const itemPath = policy.itemPath(state, location.id);
    if (!itemPath || (target.expectedPath !== undefined && itemPath !== target.expectedPath)) throw errors.itemAbsent();
    const onDefaultBranch = target.branch === source.branch;
    const commit = target.checkBranchTip && !onDefaultBranch ? await policy.branchTip(source, target.branch) : target.commit;
    if (await policy.pathTree(location, commit, itemPath) !== target.tree) throw errors.treeChanged(onDefaultBranch);
    try { await policy.install(location, { commit, tree: target.tree, version: target.version }); }
    catch (error) { throw errors.installFailed ? errors.installFailed(error) : error; }
    return { commit, treeHash: target.tree, version: target.version };
}

