/**
 * Git Tree data model.
 *
 * Editor-owned model holding the commit list plus the load/pagination state and
 * actions for the `<GitTree>` view (model-view pattern). The component is a pure
 * renderer over `state`; all fetching lives here. Owned + disposed by the
 * owning editor — the Git Tree editor holds one; the File Diff editor holds two
 * (the from/to commit pickers). The owner controls its lifecycle, so it survives
 * view remounts / popover open-close.
 *
 * Gated by the "git.enabled" setting via the renderer git API — when off, no
 * git activity happens at all.
 */
import { GitRepoModel, type GitRead, type GitRepoState } from "./GitRepoModel";
import { git } from "../../api/git";
import type { DataGridInstance } from "../../uikit/DataGrid";
import type { GitCommit, GitRef } from "../../../ipc/git-ipc";
import type { GitCommitRow } from "./swimlane-layout";
import type { GitRefNodeKind } from "./git-refs-tree";

/** Commits loaded per page; additional pages load manually with "load more". */
export const GIT_TREE_PAGE = 200;

/** Does a commit decoration ref correspond to the clicked panel ref?
 *  The checked-out branch decorates as `head` (not `branch`), so a local-branch
 *  click matches either. Remote branches carry their full "remote/name". */
function refMatches(ref: GitRef, refName: string, kind: GitRefNodeKind): boolean {
    switch (kind) {
        case "branch":
            return (ref.kind === "branch" || ref.kind === "head") && ref.name === refName;
        case "remote-branch":
            return ref.kind === "remote" && ref.name === refName;
        case "tag":
            return ref.kind === "tag" && ref.name === refName;
    }
}

export interface GitTreeState extends GitRepoState {
    commits: GitCommit[];
    /** A "load more" / "load all" fetch is in flight. */
    loadingMore: boolean;
    hasMore: boolean;
}

const defaultGitTreeState: GitTreeState = {
    commits: [],
    loading: false,
    loadingMore: false,
    hasMore: false,
    gitOk: true,
};

export class GitTreeModel extends GitRepoModel<GitTreeState> {
    private file: string | undefined;
    private readonly pageSize: number;
    private loaded = false;
    /** How many commits the next read asks for. */
    private requested: number | "all";
    /** What the listed commits were read for. */
    private applied: { amount: number | "all"; refsKey: string } | undefined;

    /** Live grid handle, registered by the `<GitTree>` view on mount.
     *  Present only while the grid is rendered (i.e. the Git Tree is the page's
     *  main editor) — undefined otherwise, in which case `revealRef` no-ops. */
    private grid: DataGridInstance<GitCommitRow> | undefined;

    constructor(opts?: { pageSize?: number }) {
        super(defaultGitTreeState);
        this.pageSize = opts?.pageSize ?? GIT_TREE_PAGE;
        this.requested = this.pageSize;
    }

    /**
     * Point the model at a repo (and optional file-scoped history). Resets the
     * list + `loaded` flag when the target changes; a no-op when unchanged.
     */
    configure(repoRoot: string | undefined, file?: string): void {
        if (this.repoRoot === repoRoot && this.file === file) return;
        this.file = file;
        this.retarget(repoRoot);
    }

    protected retarget(repoRoot: string | undefined): void {
        this.requested = this.pageSize;
        this.loaded = false;
        super.retarget(repoRoot);
    }

    protected clear(s: GitTreeState): void {
        s.commits = [];
        s.hasMore = false;
        this.applied = undefined;
    }

    protected settle(s: GitTreeState): void {
        s.loadingMore = false;
    }

    /**
     * One request for the commits up to `requested`. A watcher read sends the key of the listed
     * history, so an unmoved repository answers `unchanged` and the list stays the same array.
     */
    protected async load(root: string, fromWatch: boolean): Promise<GitRead<GitTreeState>> {
        const amount = this.requested;
        const knownRefsKey = fromWatch && this.applied?.amount === amount ? this.applied.refsKey : undefined;
        const result = await git.log(root, {
            maxCount: amount === "all" ? 0 : amount,
            file: this.file,
            all: !this.file,
            knownRefsKey,
        });
        if (result.error) return { error: result.error };
        return {
            apply: (s) => {
                if (result.unchanged) return;
                s.commits = result.commits;
                s.hasMore = amount !== "all" && result.commits.length === amount;
                this.applied = result.refsKey ? { amount, refsKey: result.refsKey } : undefined;
            },
        };
    }

    /** Load one more page. */
    loadMore = async (): Promise<void> => {
        const { loadingMore, hasMore } = this.state.get();
        // After a failed "Load all" the list still has more to load.
        if (!this.repoRoot || loadingMore || (this.requested === "all" && !hasMore)) return;
        this.requested = this.state.get().commits.length + this.pageSize;
        this.write((s) => { s.loadingMore = true; });
        await this.reload();
    };

    /** Load the entire history (`maxCount: 0` → no `--max-count`). */
    loadAll = async (): Promise<void> => {
        if (!this.repoRoot || this.state.get().loadingMore) return;
        this.requested = "all";
        this.write((s) => { s.loadingMore = true; });
        await this.reload();
    };

    /** Lazy first load — call on first popover open (File Diff pickers). Idempotent; a failed one is retried. */
    ensureLoaded = async (): Promise<void> => {
        if (this.loaded && !this.state.get().error) return;
        this.loaded = true;
        await this.reload();
    };

    /** Register (or clear) the live grid handle. The `<GitTree>` view calls
     *  this from `onGrid` — on mount with the instance, on dispose with `undefined`. */
    setGrid(grid: DataGridInstance<GitCommitRow> | undefined): void {
        this.grid = grid;
    }

    /**
     * Focus the "Comment" (subject) cell of the commit a ref points to.
     * Matches the ref against each loaded commit's decoration refs; if found,
     * focuses + scrolls to that row's subject cell. If the ref's tip isn't among
     * the loaded commits (history is paginated), focuses the LAST row instead, so
     * the "Load more" / "Load all" footer is in view. No-op when the grid isn't
     * mounted (Git Tree not the page's main editor).
     */
    revealRef(refName: string, kind: GitRefNodeKind): void {
        const grid = this.grid;
        if (!grid) return;
        // Displayed rows, declared columns. `focusCell` indexes the *displayed* columns
        // (hidden ones filtered out, the checkbox column prepended when enabled) while
        // `getColumns()` returns the declared array — for this grid the two coincide: no column is
        // ever hidden, `selectColumn` is never set, and `revealRef` is reachable only from the
        // whole-repo editor, which has no side-select column.
        const rows = grid.getVisibleRows();
        const columns = grid.getColumns();
        if (!rows.length || !columns.length) return;
        let colIndex = columns.findIndex((c) => String(c.key) === "subject");
        if (colIndex < 0) colIndex = 0;
        const matchIdx = rows.findIndex(
            (r) => r.recordType === "commit" && r.refs.some((ref) => refMatches(ref, refName, kind)),
        );
        const rowIndex = matchIdx >= 0 ? matchIdx : rows.length - 1;
        grid.focusCell(rowIndex, colIndex, true);
    }

    dispose(): void {
        this.grid = undefined;
        super.dispose();
    }
}
