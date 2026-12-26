/**
 * Git branches/tags data model.
 *
 * Focused submodel of the Git Tree editor (model-view) — the sibling of
 * `GitTreeModel` and `GitChangesModel`. Holds the repository refs (local
 * branches, remotes + remote-tracking branches, tags, current branch) for the
 * "Branches & Tags" secondary-view panel. The panel is a pure renderer over
 * `state`; all fetching lives here. Owned + disposed by the owning editor
 * (`GitTreeEditorModel`), which composes focused submodels the same way
 * `BrowserEditor` does (webview / urlBar / bookmarks / target).
 *
 * Gated by the "git.enabled" setting via the renderer git API — when off, no
 * git activity happens at all.
 */
import { GitRepoModel, type GitRead, type GitRepoState } from "./GitRepoModel";
import { git } from "../../api/git";
import { ui } from "../../api/ui";
import type { GitRefs, GitAheadBehind, GitPullOptions } from "../../../ipc/git-ipc";
import { t } from "../../../shared/i18n/t";

export interface GitBranchesState extends GitRepoState {
    /** Repository refs (branches / remotes / tags / current). */
    refs: GitRefs;
    /** Ahead/behind counts for the current branch vs its upstream. */
    aheadBehind: GitAheadBehind;
    /** A push is in flight (drives the Push button busy state). */
    pushing: boolean;
    /** A fetch is in flight (drives the Fetch button busy state). */
    fetching: boolean;
    /** A pull is in flight (drives the Pull button busy state). */
    pulling: boolean;
}

const EMPTY_REFS: GitRefs = { localBranches: [], remotes: [], remoteBranches: [], tags: [] };
const NO_UPSTREAM: GitAheadBehind = { ahead: 0, behind: 0, hasUpstream: false };

const defaultGitBranchesState: GitBranchesState = {
    refs: EMPTY_REFS,
    loading: false,
    gitOk: true,
    aheadBehind: NO_UPSTREAM,
    pushing: false,
    fetching: false,
    pulling: false,
};

export class GitBranchesModel extends GitRepoModel<GitBranchesState> {
    /** Newest ahead/behind request, from a full read or from `reloadAheadBehind`. */
    private abTicket = 0;

    constructor() {
        super(defaultGitBranchesState);
    }

    protected clear(s: GitBranchesState): void {
        s.refs = EMPTY_REFS;
        s.aheadBehind = NO_UPSTREAM;
        this.abTicket++; // Drops counts still being read for what was just emptied.
    }

    protected async load(root: string): Promise<GitRead<GitBranchesState>> {
        const ticket = ++this.abTicket;
        const [refs, aheadBehind] = await Promise.all([git.refs(root), git.aheadBehind(root)]);
        if (refs.error) return { error: refs.error };
        return {
            apply: (s) => {
                s.refs = refs;
                if (ticket === this.abTicket) s.aheadBehind = aheadBehind;
            },
        };
    }

    /** Fetch all remotes, then reload refs and ahead/behind counts.
     *  Sets `fetching` for the duration; toasts on failure. Never throws. The
     *  `finally` guarantees the busy flag clears even if `reload()` throws, so the
     *  toolbar button can't get stuck disabled. */
    fetch = async (): Promise<void> => {
        const root = this.repoRoot;
        if (!root) return;
        this.write((s) => { s.fetching = true; });
        try {
            await this.mutate(() => git.fetch(root), "menus.failFetch");
        } finally {
            this.write((s) => { s.fetching = false; });
        }
    };

    /** Push the current branch to its upstream (main creates a missing upstream). Sets `pushing`
     *  for the duration; toasts on failure or rejection. Reloads afterward. Never throws.
     *  The `finally` guarantees the busy flag clears even if `reload()` throws. */
    push = async (): Promise<void> => {
        if (!this.repoRoot) return;
        this.write((s) => { s.pushing = true; });
        try {
            const r = await git.push(this.repoRoot);
            if (!r.ok) {
                const msg = r.rejected
                    ? t("menus.pushRejected")
                    : t("menus.failedToPush", { error: r.error ?? "unknown error" });
                void ui.notify(msg, "error");
            }
            await this.reload();
        } finally {
            this.write((s) => { s.pushing = false; });
        }
    };

    /** Pull from the current branch's upstream. Merge by default; rebase when
     *  `opts.rebase`. On success reloads refs + ahead/behind; on conflict toasts the list
     *  of conflicted files (the Changes panel then shows them with status 'U'); on other
     *  failure (no upstream, HTTPS auth, dirty tree) toasts the git error. Never throws.
     *  The `finally` guarantees the busy flag clears even if `reload()` throws. */
    pull = async (opts?: GitPullOptions): Promise<void> => {
        if (!this.repoRoot) return;
        this.write((s) => { s.pulling = true; });
        try {
            const r = await git.pull(this.repoRoot, opts);
            if (!r.ok) {
                if (r.hadConflicts && r.conflicts?.length) {
                    const list = r.conflicts.slice(0, 5).join(", ") + (r.conflicts.length > 5 ? ", …" : "");
                    void ui.notify(t("menus.pullConflicts", { conflicts: list }), "error");
                } else {
                    void ui.notify(t("menus.failPull", { error: r.error ?? "unknown error" }), "error");
                }
            } else if (r.summary) {
                void ui.notify(r.summary, "success");
            }
            await this.reload();
        } finally {
            this.write((s) => { s.pulling = false; });
        }
    };

    /** Cheap ahead/behind-only reload — used by the editor toolbar's refresh
     *  when the tree is visible but the Branches panel is collapsed (so the full refs
     *  reload is skipped). Skips while a fetch/push/pull is in flight (that flow reloads on
     *  its own — avoids a racing write that flickers the count badge). Never throws. */
    reloadAheadBehind = async (): Promise<void> => {
        if (!this.repoRoot) return;
        const s0 = this.state.get();
        if (s0.fetching || s0.pushing || s0.pulling) return;
        const ticket = ++this.abTicket;
        const ab = await git.aheadBehind(this.repoRoot);
        if (ticket !== this.abTicket) return;
        this.write((s) => { s.aheadBehind = ab; });
    };
}
