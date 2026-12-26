import fs from "node:fs/promises";
import { PushMoved, retryOnceWhenMoved } from "../git/git-push";
import { runGit, type GitTarget } from "../git/git-runner";
import { CATALOG_REVIEW_STALE, unreviewedChanges, type CatalogChangedFile } from "../../shared/catalog/catalog-publish";
import { CATALOG_CHECKOUT_REFUSED } from "../../shared/catalog/catalog-error";
import { codedError, isCoded } from "../../shared/coded-error";
import { replaceExistingFile } from "../../shared/node/durable-file";
import type { CatalogPullRequestDetails } from "./catalog-publish";
import { finishAfterPush, pullRequestWarning } from "./catalog-push-rules";
import { catalogCheckoutService, type MappedCatalogCheckout } from "./catalog-checkout";

export interface CatalogReleaseSnapshot { tree: string; version: string; }
export type CatalogFolderPlan<TSnapshot extends CatalogReleaseSnapshot, TResult> =
    | { kind: "conflict"; result: TResult }
    | { kind: "same" | "ahead"; snapshot: TSnapshot; tip: string };
export interface CatalogReleaseTarget<TSource> { source: TSource; branch: string; path: string; }
/** `reviewed`: the tracked changes that the user saw; without it nothing is compared. */
export interface CatalogPlanState { base: string; rebases: number; reviewed?: CatalogChangedFile[]; }
export interface CatalogReleaseFlowRequest { id: string; pullRequest?: boolean; message?: string; version?: string; notes?: string; }
export interface CatalogFolderPlanningPolicy<TLocation, TSource, TSnapshot extends CatalogReleaseSnapshot, TResult> {
    readonly maxRebases: number;
    readonly snapshotFolder: (location: TLocation, include: string[], folderPath: string, base: string, overrides?: Map<string, string>) => Promise<TSnapshot & { local: string[]; changed: CatalogChangedFile[] }>;
    readonly prepareTip: (location: TLocation, source: TSource, branch: string) => Promise<string>;
    readonly pathTree: (location: TLocation, commit: string, folderPath: string) => Promise<string | undefined>;
    readonly pathChanges: (location: TLocation, from: string, to: string, folderPath: string) => Promise<string[]>;
    readonly updateFolderToTip: (location: TLocation, baseTree: string, tipTree: string, tip: string, remote: string[], local: string[]) => Promise<boolean>;
    readonly conflict: (remote: string[], local: string[]) => TResult;
}

/** Reconcile disjoint remote folder changes before retrying the local snapshot. */
export async function planCatalogFolderUpdate<TLocation, TSource, TSnapshot extends CatalogReleaseSnapshot, TResult>(
    location: TLocation,
    source: TSource,
    branch: string,
    folderPath: string,
    include: string[],
    state: CatalogPlanState,
    policy: CatalogFolderPlanningPolicy<TLocation, TSource, TSnapshot, TResult>,
    overrides?: Map<string, string>,
): Promise<CatalogFolderPlan<TSnapshot & { local: string[] }, TResult>> {
    for (;;) {
        const snapshot = await policy.snapshotFolder(location, include, folderPath, state.base, overrides);
        // Before the tip is fetched and before any rebase: a refusal leaves the folder as it is.
        if (state.reviewed && unreviewedChanges(snapshot.changed, state.reviewed).length) {
            throw codedError(CATALOG_REVIEW_STALE, "The files changed since they were reviewed.");
        }
        const tip = await policy.prepareTip(location, source, branch);
        const remoteTree = await policy.pathTree(location, tip, folderPath);
        if (remoteTree === snapshot.tree) return { kind: "same", snapshot, tip };
        const baseTree = await policy.pathTree(location, state.base, folderPath);
        if (remoteTree === baseTree) return { kind: "ahead", snapshot, tip };
        const remote = await policy.pathChanges(location, state.base, tip, folderPath);
        if (!baseTree || !remoteTree || state.rebases++ >= policy.maxRebases
            || !await policy.updateFolderToTip(location, baseTree, remoteTree, tip, remote, snapshot.local)) {
            return { kind: "conflict", result: policy.conflict(remote, snapshot.local) };
        }
        state.base = tip;
    }
}

/** Resolve the installed pin first, retaining recorded metadata only as a fallback. */
export function resolveCatalogBaseCommit<TTarget>(
    target: TTarget,
    folderPath: string,
    fallback: { commit: string; treeHash: string },
    resolvePin: (target: TTarget, folderPath: string, fallback: { commit: string; treeHash: string }) => Promise<{ commit: string; treeHash: string }>,
): Promise<string> {
    return resolvePin(target, folderPath, fallback).then((resolved) => resolved.commit);
}

/** Refresh a mapped index, merge two trees, and advance its pin as one neutral rebase operation. */
export async function updateCatalogFolderToTip<TLocation>(
    location: TLocation,
    baseTree: string,
    tipTree: string,
    tip: string,
    remote: string[],
    local: string[],
    policy: {
        target(location: TLocation): MappedCatalogCheckout;
        refresh(target: Required<GitTarget>): Promise<void>;
    },
): Promise<boolean> {
    const localFiles = new Set(local);
    if (remote.some((file) => file === "." || localFiles.has(file))) return false;
    const target = policy.target(location);
    await policy.refresh({ repo: target.repo, root: target.root, index: target.index });
    try {
        await catalogCheckoutService.materialize(target, {
            from: baseTree,
            to: tipTree,
            mode: "switch",
            afterApply: async () => { await runGit(target, ["update-ref", target.pin, tip], { noLazyFetch: true }); },
        });
    } catch (error) {
        // Local files in the way are a conflict; any other failure is an error.
        if (isCoded(error) && error.code === CATALOG_CHECKOUT_REFUSED) return false;
        throw error;
    }
    return true;
}

export function runCatalogGit(target: GitTarget, args: string[], options: { deadlineMs?: number; noLazyFetch?: boolean } = {}): Promise<string> {
    return runGit(target, args, { noLazyFetch: options.noLazyFetch ?? true, ...(options.deadlineMs === undefined ? {} : { deadlineMs: options.deadlineMs }) });
}
export interface CatalogReleaseFlowPolicy<TLocation, TSource, TSnapshot extends CatalogReleaseSnapshot, TResult> {
    readonly requireIdentity: (location: TLocation) => Promise<void>;
    readonly buildCommit: (location: TLocation, request: { tip: string; path: string; tree: string; message: string }) => Promise<string>;
    readonly pullRequestBranch: (id: string, commit: string) => string;
    readonly push: (location: TLocation, refspecs: string[], options: { atomic?: boolean; movedAgain: string; didLand?: () => Promise<boolean> }) => Promise<TResult | PushMoved | undefined>;
    readonly createPullRequest: (location: TLocation, source: TSource, branch: string, base: string, version: string) => Promise<{ url?: string; reason?: string }>;
    readonly pullRequestResult: (branch: string, details: CatalogPullRequestDetails) => TResult;
    readonly link: (location: TLocation, source: TSource, branch: string, commit: string, tree: string, version: string, checkBranchTip: boolean) => Promise<{ commit: string; treeHash: string; version: string }>;
    readonly done: (linked: { commit: string; treeHash: string; version: string }, branch: string) => TResult;
    readonly releaseDone: (linked: { commit: string; treeHash: string; version: string }, tag: string) => TResult;
    readonly planFolderUpdate: (location: TLocation, source: TSource, branch: string, path: string, include: string[], state: CatalogPlanState, overrides?: Map<string, string>) => Promise<CatalogFolderPlan<TSnapshot, TResult>>;
    readonly remoteTag: (location: TLocation, tag: string) => Promise<string | undefined>;
    readonly remoteBranchContains: (location: TLocation, branch: string, commit: string) => Promise<boolean>;
    readonly snapshotTree: (location: TLocation, path: string, include: string[], base: string, overrides: Map<string, string>) => Promise<string>;
    /** The item's tree at a published tag's commit. */
    readonly taggedTree: (location: TLocation, tag: string, commit: string, path: string) => Promise<string | undefined>;
    readonly createTag: (location: TLocation, tag: string, commit: string, message: string) => Promise<void>;
    readonly formatTag: (id: string, version: string) => string;
    readonly writeManifest: (location: TLocation, original: string, updated: string) => Promise<void>;
    readonly pushMovedAgain: string;
    readonly releaseMovedAgain: string;
    readonly releaseTagConflict: (version: string) => Error;
    readonly pushRequestMessage: (request: CatalogReleaseFlowRequest) => string;
    readonly releaseRequestMessage: (request: CatalogReleaseFlowRequest, version: string) => string;
    readonly tagMessage: (request: CatalogReleaseFlowRequest, version: string) => string;
}

/** Shared push orchestration over the injected catalog folder and remote policies. */
export async function pushCatalogFolderUpdate<TLocation, TSource, TSnapshot extends CatalogReleaseSnapshot, TResult>(
    location: TLocation,
    target: CatalogReleaseTarget<TSource>,
    request: CatalogReleaseFlowRequest,
    include: string[],
    state: CatalogPlanState,
    policy: CatalogReleaseFlowPolicy<TLocation, TSource, TSnapshot, TResult>,
): Promise<TResult> {
    const { source, branch, path: folderPath } = target;
    return retryOnceWhenMoved<TResult>(async () => {
        const plan = await policy.planFolderUpdate(location, source, branch, folderPath, include, state);
        if (plan.kind === "conflict") return plan.result;
        const { snapshot, tip } = plan;
        const linkPushed = (commit: string) => finishAfterPush("Push",
            async () => policy.done(await policy.link(location, source, branch, commit, snapshot.tree, snapshot.version, true), branch));
        if (plan.kind === "same") return linkPushed(tip);
        await policy.requireIdentity(location);
        const commit = await policy.buildCommit(location, { tip, path: folderPath, tree: snapshot.tree, message: policy.pushRequestMessage(request) });
        const prBranch = request.pullRequest ? policy.pullRequestBranch(request.id, commit) : undefined;
        const stopped = await policy.push(location, [`${commit}:refs/heads/${prBranch ?? branch}`], { movedAgain: policy.pushMovedAgain });
        if (stopped) return stopped;
        if (prBranch) {
            const pull = await policy.createPullRequest(location, source, prBranch, branch, snapshot.version);
            return policy.pullRequestResult(prBranch, pull);
        }
        return linkPushed(commit);
    });
}

/** Shared release orchestration, including atomic branch/tag updates and post-push manifest recovery. */
export async function releaseCatalogFolder<TLocation, TSource, TSnapshot extends CatalogReleaseSnapshot, TResult>(
    location: TLocation,
    target: CatalogReleaseTarget<TSource>,
    request: CatalogReleaseFlowRequest,
    include: string[],
    state: CatalogPlanState,
    /** `manifestFile` is the manifest's path relative to the folder: the key its updated text replaces in the snapshot. */
    release: { version: string; originalManifest: string; updatedManifest: string; manifestFile: string },
    policy: CatalogReleaseFlowPolicy<TLocation, TSource, TSnapshot, TResult>,
): Promise<TResult> {
    const { source, branch, path: folderPath } = target;
    const { version } = release;
    const tag = policy.formatTag(request.id, version);
    const overrides = new Map([[release.manifestFile, release.updatedManifest]]);
    /** What is left once the tag is in the repository. */
    const linkReleased = (commit: string, tree: string) => finishAfterPush("Release", async () => {
        await policy.writeManifest(location, release.originalManifest, release.updatedManifest);
        return policy.releaseDone(await policy.link(location, source, branch, commit, tree, version, false), tag);
    });
    return retryOnceWhenMoved<TResult>(async () => {
        // Before planning: a later change of the item on the branch must not be merged into an already released folder.
        const published = await policy.remoteTag(location, tag);
        if (published) {
            const tree = await policy.snapshotTree(location, folderPath, include, state.base, overrides);
            // The same tree under this tag means an earlier release landed and only the steps after the push are left.
            if (await policy.taggedTree(location, tag, published, folderPath) === tree) return linkReleased(published, tree);
        }
        const plan = await policy.planFolderUpdate(location, source, branch, folderPath, include, state, overrides);
        if (plan.kind === "conflict") return plan.result;
        const { snapshot } = plan;
        const tagOnly = plan.kind === "same";
        let commit = plan.tip;
        if (!tagOnly) {
            await policy.requireIdentity(location);
            commit = await policy.buildCommit(location, { tip: plan.tip, path: folderPath, tree: snapshot.tree,
                message: policy.releaseRequestMessage(request, version) });
            if (request.pullRequest) {
                const prBranch = policy.pullRequestBranch(request.id, commit);
                const stopped = await policy.push(location, [`${commit}:refs/heads/${prBranch}`], { movedAgain: policy.pushMovedAgain });
                if (stopped) return stopped;
                const pull = await policy.createPullRequest(location, source, prBranch, branch, version);
                const manifestWarning = await pullRequestWarning(() => policy.writeManifest(location, release.originalManifest, release.updatedManifest));
                return policy.pullRequestResult(prBranch, { ...pull, ...(manifestWarning ? { manifestWarning } : {}) });
            }
        }
        await policy.requireIdentity(location);
        const existingTag = await policy.remoteTag(location, tag);
        if (existingTag && existingTag !== commit) throw policy.releaseTagConflict(version);
        await policy.createTag(location, tag, commit, policy.tagMessage(request, version));
        const stopped = await policy.push(location, tagOnly ? [`refs/tags/${tag}`] : [`${commit}:refs/heads/${branch}`, `refs/tags/${tag}`], {
            atomic: !tagOnly,
            movedAgain: policy.releaseMovedAgain,
            didLand: async () => {
                const after = await policy.remoteTag(location, tag).catch((_error: unknown): undefined => undefined);
                const branchContainsCommit = tagOnly || await policy.remoteBranchContains(location, branch, commit);
                return after === commit && branchContainsCommit;
            },
        });
        if (stopped) return stopped;
        return linkReleased(commit, snapshot.tree);
    });
}

export async function writeCatalogManifestIfUnchanged(filePath: string, original: string, updated: string, label: string): Promise<void> {
    await replaceExistingFile(filePath, Buffer.from(updated, "utf8"), async () => {
        if (await fs.readFile(filePath, "utf8") !== original) throw new Error(`${label} changed while this was running and was not overwritten.`);
    });
}
