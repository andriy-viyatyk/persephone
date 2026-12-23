/**
 * Renderer-side git API.
 *
 * Thin wrapper the text-file host calls to detect repo membership, plus the
 * settings-page availability probe. Owns the **per-directory detection cache**
 * The first file opened in a folder spawns Git; every
 * sibling is a cache hit. Negative results are cached too, so files outside any
 * repo never re-spawn git.
 *
 * Honors the "git.enabled" setting — when off, no git activity happens at all.
 */
import { fpDirname } from "../core/utils/file-path";
import { errMessage } from "../../shared/utils";
import { api } from "../../ipc/renderer/api";
import { settings } from "./settings/settings";
import type { GitRepoInfo, GitProbeResult, GitBinaryPreference, GitLogOptions, GitLogResult, GitCommitFilesResult, GitStatusResult, GitMutationResult, GitIdentity, GitRefs, GitSwitchTarget, GitFetchOptions, GitAheadBehind, GitPushOptions, GitPushResult, GitPullOptions, GitPullResult } from "../../ipc/git-ipc";

const EMPTY_STATUS: GitStatusResult = { staged: [], unstaged: [] };
const EMPTY_IDENTITY: GitIdentity = { name: "", email: "" };
const EMPTY_REFS: GitRefs = { localBranches: [], remotes: [], remoteBranches: [], tags: [] };
const NO_UPSTREAM: GitAheadBehind = { ahead: 0, behind: 0, hasUpstream: false };
/** A change that did not run is not a success. */
const NOT_RUN = { ok: false, error: "Git is disabled or no repository is open." };

// dir → resolved repo info (or null). Stores the in-flight promise so
// concurrent opens in the same directory collapse to a single git spawn.
// Lives for the process lifetime (v1 — no invalidation; Concern E).
const repoCache = new Map<string, Promise<GitRepoInfo | null>>();
let binaryPreferenceQueue: Promise<void> = Promise.resolve();
let latestBinaryPreferencePush: Promise<void> = Promise.resolve();

export const git = {
    /** Publish working-copy preference updates in order; failed pushes do not block later ones. */
    setBinaryPreference(preference: GitBinaryPreference): Promise<void> {
        const push = binaryPreferenceQueue
            .then(() => api.gitSetBinaryPreference(preference))
            .then(() => this.clearRepoCache());
        latestBinaryPreferencePush = push;
        binaryPreferenceQueue = push.catch(() => {});
        return push;
    },
    /** Clear cached positive and negative repo detections after binary preference changes. */
    clearRepoCache(): void {
        repoCache.clear();
    },
    /**
     * Detect repo membership for a file path. Returns `null` (no git spawn)
     * when the "git.enabled" setting is off, for untitled buffers, or for
     * archive entries (paths containing "!" are not real on-disk files).
     */
    detectRepoForFile(filePath: string | undefined): Promise<GitRepoInfo | null> {
        if (!settings.get("git.enabled") || !filePath || filePath.includes("!")) {
            return Promise.resolve(null);
        }
        const dir = fpDirname(filePath);
        if (!dir) return Promise.resolve(null);

        let p = repoCache.get(dir);
        if (!p) {
            p = api.gitDetectRepo(dir).catch((): GitRepoInfo | null => null);
            repoCache.set(dir, p);
        }
        return p;
    },

    /** Settings-page availability probe (`git --version`). Waits for the latest preference push. */
    async probe(): Promise<GitProbeResult> {
        const preferencePush = latestBinaryPreferencePush;
        await preferencePush;
        return api.gitProbe();
    },

    /**
     * Commit history for a repo root (optionally scoped to one file). No commits
     * (no git spawn) when the "git.enabled" setting is off or no root is given;
     * a failure carries `error`. Not cached — history changes between calls.
     */
    log(repoRoot: string, opts: GitLogOptions = {}): Promise<GitLogResult> {
        if (!settings.get("git.enabled") || !repoRoot) return Promise.resolve({ commits: [] });
        return api.gitLog(repoRoot, opts).catch((e): GitLogResult => ({ commits: [], error: errMessage(e) }));
    },

    /**
     * Blob content of `relPath` at a revision. `rev` is ""
     * (the index — staged blob if staged, else HEAD), "HEAD", or a commit hash.
     * `relPath` is repo-relative (forward slashes). Returns "" when git is off,
     * no root/path, or the path is absent at that revision. Never throws.
     */
    show(repoRoot: string, rev: string, relPath: string): Promise<string> {
        if (!settings.get("git.enabled") || !repoRoot || !relPath) return Promise.resolve("");
        return api.gitShow(repoRoot, rev, relPath).catch((): string => "");
    },

    /**
     * Working-tree status for a repo root, split into staged / unstaged
     *. Untracked files arrive under `unstaged` ('?');
     * ignored files are omitted. Returns empty arrays (no git spawn) when the
     * "git.enabled" setting is off or no root is given. Never throws.
     */
    status(repoRoot: string): Promise<GitStatusResult> {
        if (!settings.get("git.enabled") || !repoRoot) return Promise.resolve(EMPTY_STATUS);
        return api.gitStatus(repoRoot).catch((e): GitStatusResult => ({ ...EMPTY_STATUS, error: errMessage(e) }));
    },

    /**
     * Full commit message (subject + body) for one commit.
     * Fetched lazily by the Git Tree "Commit" panel for the selected commit.
     * Returns "" when git is off, no root/hash, or the commit is absent. Never throws.
     */
    commitMessage(repoRoot: string, hash: string): Promise<string> {
        if (!settings.get("git.enabled") || !repoRoot || !hash) return Promise.resolve("");
        return api.gitCommitMessage(repoRoot, hash).catch((): string => "");
    },

    /**
     * Files changed by one commit (vs its first parent) for the Git Tree "Diff"
     * tab. Same `GitFileChange` DTO as `status()`. No files
     * (no git spawn) when git is off or no root/hash is given; a failure carries `error`. Never throws.
     */
    commitFiles(repoRoot: string, hash: string): Promise<GitCommitFilesResult> {
        if (!settings.get("git.enabled") || !repoRoot || !hash) return Promise.resolve({ files: [] });
        return api.gitCommitFiles(repoRoot, hash).catch((e): GitCommitFilesResult => ({ files: [], error: errMessage(e) }));
    },

    /**
     * Stage paths (move working-tree → index) for the "Changes" panel
     *. The first mutating git op. An empty list is `{ ok:true }`; git off, no root
     * or an IPC failure resolves to `{ ok:false, error }` — never throws.
     */
    stage(repoRoot: string, paths: string[]): Promise<GitMutationResult> {
        if (!paths.length) return Promise.resolve({ ok: true });
        if (!settings.get("git.enabled") || !repoRoot) return Promise.resolve(NOT_RUN);
        return api.gitStage(repoRoot, paths).catch((e): GitMutationResult => ({ ok: false, error: errMessage(e) }));
    },

    /** Unstage paths (move index → working-tree) for the "Changes" panel
     *. Symmetric to `stage`. Never throws. */
    unstage(repoRoot: string, paths: string[]): Promise<GitMutationResult> {
        if (!paths.length) return Promise.resolve({ ok: true });
        if (!settings.get("git.enabled") || !repoRoot) return Promise.resolve(NOT_RUN);
        return api.gitUnstage(repoRoot, paths).catch((e): GitMutationResult => ({ ok: false, error: errMessage(e) }));
    },

    /**
 * Discard working-tree changes — "Reset" for the Unstaged list.
     * ). Tracked paths restore to staged/HEAD; untracked paths are deleted.
     * DESTRUCTIVE — the caller confirms first. Nothing to do is `{ ok:true }`; git off
     * or no root is `{ ok:false, error }`. Never throws.
     */
    discard(repoRoot: string, trackedPaths: string[], untrackedPaths: string[]): Promise<GitMutationResult> {
        if (!trackedPaths.length && !untrackedPaths.length) return Promise.resolve({ ok: true });
        if (!settings.get("git.enabled") || !repoRoot) return Promise.resolve(NOT_RUN);
        return api.gitDiscard(repoRoot, trackedPaths, untrackedPaths).catch((e): GitMutationResult => ({ ok: false, error: errMessage(e) }));
    },

    /**
 * Effective Git author identity for prepopulating the commit dialog.
     * ). Returns empty strings (no git spawn) when git is off or no root is given.
     * Never throws.
     */
    getIdentity(repoRoot: string): Promise<GitIdentity> {
        if (!settings.get("git.enabled") || !repoRoot) return Promise.resolve(EMPTY_IDENTITY);
        return api.gitIdentity(repoRoot).catch((): GitIdentity => EMPTY_IDENTITY);
    },

    /**
     * Commit the staged index. `identity` (from the dialog) is applied
     * as a per-commit override — no config file is written. Git off, no root, an empty
     * message or an IPC failure resolves to `{ ok:false, error }` — never throws.
     */
    commit(repoRoot: string, message: string, identity?: GitIdentity): Promise<GitMutationResult> {
        if (!settings.get("git.enabled") || !repoRoot) return Promise.resolve(NOT_RUN);
        if (!message.trim()) return Promise.resolve({ ok: false, error: "Empty commit message" });
        return api.gitCommit(repoRoot, message, identity).catch((e): GitMutationResult => ({ ok: false, error: errMessage(e) }));
    },

    /**
     * Repository refs (local branches, remotes + remote-tracking branches, tags,
     * current branch) for the "Branches & Tags" panel. Returns
     * an empty set (no git spawn) when git is off or no root is given. Never throws.
     */
    refs(repoRoot: string): Promise<GitRefs> {
        if (!settings.get("git.enabled") || !repoRoot) return Promise.resolve(EMPTY_REFS);
        return api.gitRefs(repoRoot).catch((e): GitRefs => ({ ...EMPTY_REFS, error: errMessage(e) }));
    },

    /**
     * Switch HEAD to a branch / remote branch / commit / tag.
     * When git is off, there is no root or the switch fails, resolves
     * to `{ ok:false, error }` so the model can toast. Never throws.
     */
    switchTo(repoRoot: string, target: GitSwitchTarget): Promise<GitMutationResult> {
        if (!settings.get("git.enabled") || !repoRoot) return Promise.resolve(NOT_RUN);
        return api.gitSwitch(repoRoot, target).catch((e): GitMutationResult => ({ ok: false, error: errMessage(e) }));
    },

    /**
     * Create a branch. `startPoint` is a commit hash / ref
     * (omitted → HEAD); `checkout` true creates + checks out (`git switch -c`,
     * carrying the staged index), false creates only (`git branch`). Returns
     * On failure (git off, invalid /
     * duplicate name, dirty-tree checkout) resolves to `{ ok:false, error }` so
     * the caller can toast. Never throws.
     */
    createBranch(repoRoot: string, name: string, startPoint?: string, checkout?: boolean): Promise<GitMutationResult> {
        if (!settings.get("git.enabled") || !repoRoot) return Promise.resolve(NOT_RUN);
        if (!name.trim()) return Promise.resolve({ ok: false, error: "Empty branch name" });
        return api.gitCreateBranch(repoRoot, name, startPoint, checkout).catch((e): GitMutationResult => ({ ok: false, error: errMessage(e) }));
    },

    /**
     * Fetch remote-tracking branches. Fetches all remotes when `opts.remote`
     * is omitted. Returns `{ ok:false, error }` when git is off or no root given.
     * Never throws.
     */
    fetch(repoRoot: string, opts?: GitFetchOptions): Promise<GitMutationResult> {
        if (!settings.get("git.enabled") || !repoRoot) return Promise.resolve(NOT_RUN);
        return api.gitFetch(repoRoot, opts).catch((e): GitMutationResult => ({ ok: false, error: errMessage(e) }));
    },

    /**
     * Ahead/behind count for the current branch vs its upstream. Returns
     * `{ hasUpstream: false }` (no-op) when git is off, no root, or the branch has no
     * upstream. Never throws.
     */
    aheadBehind(repoRoot: string): Promise<GitAheadBehind> {
        if (!settings.get("git.enabled") || !repoRoot) return Promise.resolve(NO_UPSTREAM);
        return api.gitAheadBehind(repoRoot).catch((): GitAheadBehind => NO_UPSTREAM);
    },

    /**
     * Push the current branch to its upstream remote; a branch without an upstream
     * gets one. Never force-pushes. Returns `{ ok:false }` when git is off or no root
     * given. Never throws.
     */
    push(repoRoot: string, opts?: GitPushOptions): Promise<GitPushResult> {
        if (!settings.get("git.enabled") || !repoRoot) return Promise.resolve(NOT_RUN);
        return api.gitPush(repoRoot, opts).catch((e): GitPushResult => ({ ok: false, error: errMessage(e) }));
    },

    /**
     * Pull from the current branch's upstream. Returns `{ ok:false }` (no-op)
     * when git is off or no root given. On conflict, `hadConflicts` is true and
     * `conflicts[]` lists the affected paths. Never throws.
     */
    pull(repoRoot: string, opts?: GitPullOptions): Promise<GitPullResult> {
        if (!settings.get("git.enabled") || !repoRoot) return Promise.resolve(NOT_RUN);
        return api.gitPull(repoRoot, opts).catch((e): GitPullResult => ({ ok: false, error: errMessage(e) }));
    },

    /**
 * Configured URL of a remote, shown by "Copy Remote URL" in the Git Tree tab
     * menu). Returns "" (no git spawn) when git is off, no root/remote, or the
     * remote has no URL. Never throws.
     */
    getRemoteUrl(repoRoot: string, remote: string): Promise<string> {
        if (!settings.get("git.enabled") || !repoRoot || !remote) return Promise.resolve("");
        return api.gitRemoteUrl(repoRoot, remote).catch((): string => "");
    },
};
