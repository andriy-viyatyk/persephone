/**
 * Git changes (status) data model.
 *
 * Focused submodel of the Git Tree editor (model-view) — the sibling of
 * `GitTreeModel`. Holds the working-tree status (staged + unstaged file lists)
 * for the "Changes" secondary-view panel and the load state. The panel is a
 * pure renderer over `state`; all fetching lives here. Owned + disposed by the
 * owning editor (`GitTreeEditorModel`), which composes focused submodels the
 * same way `BrowserEditor` does (webview / urlBar / bookmarks / target).
 *
 * Gated by the "git.enabled" setting via the renderer git API — when off, no
 * git activity happens at all.
 */
import { GitRepoModel, type GitRead, type GitRepoState } from "./GitRepoModel";
import { git } from "../../api/git";
import { ui } from "../../api/ui";
import type { GitFileChange, GitIdentity } from "../../../ipc/git-ipc";
import { t } from "../../../shared/i18n/t";
import { changePaths, resetDeletes } from "./git-change-paths";

export interface GitChangesState extends GitRepoState {
    /** Working-tree (unstaged) changes, incl. untracked. */
    unstaged: GitFileChange[];
    /** Index (staged) changes. */
    staged: GitFileChange[];
    /** Current branch, also before the first commit; undefined when detached. */
    branch?: string;
}

const defaultGitChangesState: GitChangesState = {
    unstaged: [],
    staged: [],
    loading: false,
    gitOk: true,
};

export class GitChangesModel extends GitRepoModel<GitChangesState> {

    constructor() {
        super(defaultGitChangesState);
    }

    protected clear(s: GitChangesState): void {
        s.unstaged = [];
        s.staged = [];
        s.branch = undefined;
    }

    protected async load(root: string): Promise<GitRead<GitChangesState>> {
        const result = await git.status(root);
        if (result.error) return { error: result.error };
        return {
            apply: (s) => {
                s.unstaged = result.unstaged;
                s.staged = result.staged;
                s.branch = result.branch;
            },
        };
    }

    /** Stage paths (working tree → index), then reload the lists. The
     *   watcher also fires, but reload immediately for feedback. On
     *  failure, surface a toast and still reload (shows the true, unchanged
     *  state). `paths` come from `changePaths`. */
    stagePaths = async (paths: string[]): Promise<void> => {
        const root = this.repoRoot;
        if (!root || !paths.length) return;
        await this.mutate(() => git.stage(root, paths), "menus.failStage");
    };

    /** Unstage paths (index → working tree), then reload. Symmetric to
     *  `stagePaths`. */
    unstagePaths = async (paths: string[]): Promise<void> => {
        const root = this.repoRoot;
        if (!root || !paths.length) return;
        await this.mutate(() => git.unstage(root, paths), "menus.failUnstage");
    };

    /** Discard working-tree changes for the given Unstaged files — "Reset"
     *. Tracked files restore to their staged/HEAD version; files that
     *  `resetDeletes` names are deleted from disk. DESTRUCTIVE — the caller confirms
     *  first. Toasts on failure, then reloads. */
    resetChanges = async (changes: GitFileChange[]): Promise<void> => {
        const root = this.repoRoot;
        if (!root || !changes.length) return;
        const untracked = changes.filter(resetDeletes).map((c) => c.path);
        const tracked = changePaths(changes.filter((c) => !resetDeletes(c)), "reset");
        await this.mutate(() => git.discard(root, tracked, untracked), "menus.failReset");
    };

    /** Effective git author identity (config user.name/email) for prepopulating the
     *  commit dialog. Empty strings when unset or no repo. */
    getIdentity = (): Promise<GitIdentity> => {
        return this.repoRoot ? git.getIdentity(this.repoRoot) : Promise.resolve({ name: "", email: "" });
    };

    /**
     * Commit the staged index with the dialog's (possibly edited) identity, applied as a per-commit
     * override. `branch` is the dialog's branch field, `openedBranch` the branch it opened on
     * (undefined when HEAD was detached).
     *
     * When the field differs from the branch checked out now, the named branch is created and checked
     * out first (`git switch -c` carries the staged index). When the field was not touched and HEAD
     * moved under the dialog, nothing is committed. A failed create or a moved HEAD returns false, so
     * the dialog stays open for a retry.
     */
    commit = async (
        message: string,
        identity: GitIdentity | undefined,
        branch: string,
        openedBranch: string | undefined,
    ): Promise<boolean> => {
        const root = this.repoRoot;
        if (!root || !message.trim()) return false;
        const now = await git.status(root);
        if (now.error) {
            this.report({ ok: false, error: now.error }, "menus.failCommit");
            await this.reload();
            return false;
        }
        const wanted = branch.trim();
        if (wanted !== (now.branch ?? "")) {
            if (wanted === (openedBranch ?? "")) {
                void ui.notify(t("git.branchChanged", { branch: now.branch ?? "detached HEAD" }), "error");
                await this.reload();
                return false;
            }
            const created = await git.createBranch(root, wanted, undefined, true);
            if (!this.report(created, "menus.failCreateBranch")) {
                await this.reload();
                return false;
            }
        }
        return this.mutate(() => git.commit(root, message, identity), "menus.failCommit");
    };
}
