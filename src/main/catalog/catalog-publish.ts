import { validateGitIdentity, type CatalogGitIdentity, type CatalogPublishFile, type CatalogPullRequestOutcome } from "../../shared/catalog/catalog-publish";
import { errMessage } from "../../shared/utils";
import { PushMoved, retryOnceWhenMoved } from "../git/git-push";
import type { CatalogReviewLocation } from "./catalog-publish-review";
import { finishAfterPush } from "./catalog-push-rules";

export interface CatalogPublishListingPolicy<TLocation, TSource, TRequest> {
    readonly location: (request: TRequest) => TLocation;
    readonly rootKey: (location: TLocation) => string;
    readonly sourceKey: (request: TRequest) => string;
    readonly runRootAndSource: <T>(rootKey: string, sourceKey: string, operation: () => Promise<T>) => Promise<T>;
    readonly requireSource: (sourceKey: string) => Promise<TSource>;
    readonly assertLocalFolder: (location: TLocation) => Promise<void>;
    readonly prepareTip: (sourceKey: string, source: TSource) => Promise<unknown>;
    readonly review: { list(location: CatalogReviewLocation): Promise<CatalogPublishFile[]> };
}

export async function listCatalogPublishFiles<TLocation extends CatalogReviewLocation, TSource, TRequest>(
    request: TRequest,
    policy: CatalogPublishListingPolicy<TLocation, TSource, TRequest>,
): Promise<CatalogPublishFile[]> {
    const location = policy.location(request);
    const sourceKey = policy.sourceKey(request);
    return policy.runRootAndSource(policy.rootKey(location), sourceKey, async () => {
        const source = await policy.requireSource(sourceKey);
        await policy.assertLocalFolder(location);
        await policy.prepareTip(sourceKey, source);
        return policy.review.list(location);
    });
}

export async function setCatalogGitIdentity(name: string, email: string, write: (identity: CatalogGitIdentity) => Promise<void>): Promise<void> {
    await write(validateGitIdentity(name, email));
}

export async function selectCatalogPublishFiles(
    location: CatalogReviewLocation,
    include: string[],
    mandatoryManifest: string,
    review: {
        list(location: CatalogReviewLocation): Promise<CatalogPublishFile[]>;
        expandSelection(location: CatalogReviewLocation, review: CatalogPublishFile[], include: string[]): Promise<string[]>;
    },
): Promise<string[]> {
    const reviewed = await review.list(location);
    const selected = await review.expandSelection(location, reviewed, include);
    if (!selected.includes(mandatoryManifest)) throw new TypeError(`The publish selection must include ${mandatoryManifest}.`);
    return selected;
}

export interface CatalogPublishInput {
    sourceKey: string;
    id: string;
    path: string;
    include: string[];
    pullRequest?: boolean;
}

export interface CatalogPublishEntry { id: string; path: string; }
export type CatalogPublishTip = string;
export interface CatalogPublishResultDone { kind: "done"; commit: string; treeHash: string; version: string; branch: string; }
export type CatalogPublishResultPullRequest = CatalogPullRequestOutcome;
export interface CatalogPublishResultRefused { kind: "refused"; }
export type CatalogPublishResult = CatalogPublishResultDone | CatalogPublishResultPullRequest | CatalogPublishResultRefused;

export type CatalogPullRequestDetails = Pick<CatalogPullRequestOutcome, "url" | "reason" | "manifestWarning">;

export interface CatalogPublishPolicy<TLocation, TSource, TResult extends CatalogPublishResult> {
    readonly prepareTip: (sourceKey: string, source: TSource) => Promise<CatalogPublishTip>;
    readonly readCatalog: (location: TLocation, tip: CatalogPublishTip) => Promise<string | undefined>;
    readonly entryAt: (catalogText: string | undefined, id: string) => CatalogPublishEntry | undefined;
    readonly pathTree: (location: TLocation, tip: CatalogPublishTip, path: string) => Promise<string | undefined>;
    readonly pathObstruction: (location: TLocation, tip: CatalogPublishTip, path: string) => Promise<string | undefined>;
    readonly insertEntry: (catalogText: string | undefined, id: string, path: string) => string;
    readonly manifestOverride?: { file: string; text: string };
    readonly requireIdentity: (location: TLocation) => Promise<void>;
    readonly buildFolderTree: (location: TLocation, files: string[], overrides?: Map<string, string>, modeTree?: string) => Promise<string>;
    readonly buildCommit: (location: TLocation, request: { tip: CatalogPublishTip; path: string; tree: string; catalogText: string; message: string }) => Promise<string>;
    readonly sourceBranch: (source: TSource) => string;
    readonly publishBranch: (location: TLocation, source: TSource, commit: string, input: CatalogPublishInput) => string;
    readonly push: (location: TLocation, refspec: string) => Promise<TResult | PushMoved | undefined>;
    readonly link: (location: TLocation, source: TSource, target: { branch: string; commit: string; tree: string; version: string; path: string }, identical: boolean) => Promise<TResult>;
    readonly pullRequest: (location: TLocation, source: TSource, branch: string, commit: string, version: string) => Promise<CatalogPullRequestDetails>;
    readonly resultPullRequest: (branch: string, details: CatalogPullRequestDetails) => TResult;
    readonly sameIdAtOtherPath: (id: string, path: string) => Error;
    readonly occupiedPath: (path: string) => Error;
    readonly obstructedPath: (path: string, obstruction: string) => Error;
    readonly pullRequestFailure: (branch: string, detail: string) => Error;
}

/** Shared publish orchestration. The caller holds the root/source lock and injects kind policy. */
export async function publishCatalog<TLocation, TSource, TResult extends CatalogPublishResult>(
    location: TLocation,
    source: TSource,
    input: CatalogPublishInput,
    files: string[],
    version: string,
    policy: CatalogPublishPolicy<TLocation, TSource, TResult>,
): Promise<TResult> {
    const overrides = policy.manifestOverride ? new Map([[policy.manifestOverride.file, policy.manifestOverride.text]]) : undefined;
    const folderTree = await policy.buildFolderTree(location, files, overrides);
    return retryOnceWhenMoved<TResult>(async () => {
        const tip = await policy.prepareTip(input.sourceKey, source);
        const catalogText = await policy.readCatalog(location, tip);
        const existing = policy.entryAt(catalogText, input.id);
        if (existing && existing.path !== input.path) throw policy.sameIdAtOtherPath(input.id, existing.path);
        const currentTree = await policy.pathTree(location, tip, input.path);
        // A published folder keeps the file modes of the repository where the disk has none.
        const tree = existing && currentTree && currentTree !== folderTree
            ? await policy.buildFolderTree(location, files, overrides, currentTree) : folderTree;
        if (existing && currentTree === tree) return finishAfterPush("Publish", () => policy.link(location, source,
            { branch: policy.sourceBranch(source), commit: tip, tree, version, path: input.path }, true));
        if (existing || currentTree) throw policy.occupiedPath(input.path);
        const obstruction = await policy.pathObstruction(location, tip, input.path);
        if (obstruction) throw policy.obstructedPath(input.path, obstruction);
        const nextCatalog = policy.insertEntry(catalogText, input.id, input.path);
        await policy.requireIdentity(location);
        const commit = await policy.buildCommit(location, { tip, path: input.path, tree: folderTree, catalogText: nextCatalog, message: `Publish ${input.id} ${version}` });
        const targetBranch = policy.publishBranch(location, source, commit, input);
        const stopped = await policy.push(location, `${commit}:refs/heads/${targetBranch}`);
        if (stopped) return stopped;
        if (!input.pullRequest) return finishAfterPush("Publish", () => policy.link(location, source,
            { branch: targetBranch, commit, tree: folderTree, version, path: input.path }, false));
        try {
            return policy.resultPullRequest(targetBranch, await policy.pullRequest(location, source, targetBranch, commit, version));
        } catch (error) { throw policy.pullRequestFailure(targetBranch, errMessage(error)); }
    });
}
