import { EditorFacadeBase } from "./EditorFacadeBase";
import type {
    IGitAheadBehindSnapshot,
    IGitChangeList,
    IGitChangesSnapshot,
    IGitCommitSnapshot,
    IGitFileChangeSnapshot,
    IGitRefNodeKind,
    IGitRefsSnapshot,
    IGitTreeEditor,
} from "../../api/types/git-tree-editor";
import type { IAiMember, IAiVisible, IAiVisionDescriptor } from "ai-vision";
import type { GitTreeEditorModel } from "../../editors/git-tree/GitTreeEditorModel";

const GIT_TREE_ELEMENTS = [
    { name: "git-history-error", purpose: "Read error line.", where: "under the Git toolbar, when a read failed" },
    { name: "git-tree-refresh", purpose: "Refresh.", where: "Git toolbar, right" },
    { name: "git-tree-bottom-tab-select", purpose: "Commit / Diff detail tabs.", where: "top of the bottom panel" },
    { name: "git-tree-pull", purpose: "Pull/Fetch (UI only).", where: "Git toolbar, after the repository tag" },
    { name: "git-tree-push", purpose: "Push (UI only).", where: "Git toolbar, after Pull" },
] as const;

const GIT_TREE_MEMBERS: readonly IAiMember[] = [
    { name: "repoRoot", kind: "property", summary: "Repository root folder." },
    { name: "currentRef", kind: "property", summary: "Current branch; undefined for a detached HEAD." },
    { name: "commits", kind: "property", summary: "Loaded commits, at most the first 200 even after loadMore." },
    { name: "loadedCommitCount", kind: "property", summary: "Number of all loaded commits." },
    { name: "hasMore", kind: "property", summary: "Whether loadMore can load another page." },
    { name: "selectedCommitHash", kind: "property", summary: "Selected commit hash, or undefined." },
    { name: "selectedCommit", kind: "property", summary: "Selected commit, or undefined." },
    { name: "changes", kind: "property", summary: "{ staged, unstaged } changed files." },
    { name: "refs", kind: "property", summary: "Local branches, remotes, remote branches and tags." },
    { name: "aheadBehind", kind: "property", summary: "Ahead/behind counts against the upstream." },
    { name: "refresh", kind: "method", signature: "refresh()", summary: "Reload history, status and refs." },
    { name: "loadMore", kind: "method", signature: "loadMore()", summary: "Load the next 200 commits." },
    { name: "openChange", kind: "method", signature: "openChange(path, list?: \"unstaged\" | \"staged\")", summary: "Open a changed file in File Diff; navigates this page." },
    { name: "revealRef", kind: "method", signature: "revealRef(name, kind: \"branch\" | \"remote-branch\" | \"tag\")", summary: "Reveal a ref in the tree." },
];

// Kept: agents looked for commit rows in snapshots (feedback log, EPIC-188 / US-2074).
const GIT_TREE_HELP = `Read-only: no member commits, checks out, stages, pulls or pushes.
Commit rows are drawn grid cells, absent from interactive snapshots; click one with window.screen.click('text="<subject>"').`;

function copyCommit(commit: { hash: string; shortHash: string; parents: string[]; subject: string; authorName: string; authorEmail: string; authorDate: number; refs: Array<{ name: string; kind: "head" | "branch" | "remote" | "tag" }> }): IGitCommitSnapshot {
    return {
        hash: commit.hash,
        shortHash: commit.shortHash,
        parents: [...commit.parents],
        subject: commit.subject,
        authorName: commit.authorName,
        authorEmail: commit.authorEmail,
        authorDate: commit.authorDate,
        refs: commit.refs.map(ref => ({ ...ref })),
    };
}

function copyChange(change: { path: string; status: string; oldPath?: string }): IGitFileChangeSnapshot {
    return { path: change.path, status: change.status, ...(change.oldPath !== undefined ? { oldPath: change.oldPath } : {}) };
}

export class GitTreeEditorFacade extends EditorFacadeBase<GitTreeEditorModel> implements IAiVisible, IGitTreeEditor {
    constructor(
        private readonly editor: GitTreeEditorModel,
        readonly id: "git-tree",
        readonly name: string,
    ) {
        super(id, name);
        this.setEditor(editor);
    }

    get aiVision(): IAiVisionDescriptor {
        return this.describeEditor({
            kind: "GitTreeEditor",
            summary: "Git Tree: commit history, changes and refs of a repository.",
            members: GIT_TREE_MEMBERS,
            identitySummaries: { id: "Editor id: git-tree.", name: "Editor display name." },
            identityIndex: 0,
            help: GIT_TREE_HELP,
            elements: GIT_TREE_ELEMENTS,
            highlightOptions: { all: true },
            summarize: () => ({
                kind: "GitTreeEditor",
                id: this.id,
                name: this.name,
                repoRoot: this.repoRoot,
                currentRef: this.currentRef,
                loadedCommitCount: this.loadedCommitCount,
                selectedCommitHash: this.selectedCommitHash,
            }),
        });
    }

    private get attachedRepository(): string | undefined {
        return this.editor.page && this.editor.state.get().repoRoot
            ? this.editor.state.get().repoRoot
            : undefined;
    }

    get repoRoot(): string | undefined { return this.attachedRepository; }
    get currentRef(): string | undefined {
        return this.attachedRepository ? this.editor.branches.state.get().refs.current : undefined;
    }
    get commits(): readonly IGitCommitSnapshot[] | undefined {
        if (!this.attachedRepository) return undefined;
        return this.editor.gitTree.state.get().commits.slice(0, 200).map(copyCommit);
    }
    get loadedCommitCount(): number | undefined {
        return this.attachedRepository ? this.editor.gitTree.state.get().commits.length : undefined;
    }
    get hasMore(): boolean | undefined {
        return this.attachedRepository ? this.editor.gitTree.state.get().hasMore : undefined;
    }
    get selectedCommitHash(): string | undefined {
        return this.attachedRepository ? this.editor.selectedCommitHash : undefined;
    }
    get selectedCommit(): IGitCommitSnapshot | undefined {
        const commit = this.attachedRepository ? this.editor.selectedCommit : undefined;
        return commit ? copyCommit(commit) : undefined;
    }
    get changes(): IGitChangesSnapshot | undefined {
        if (!this.attachedRepository) return undefined;
        const state = this.editor.changes.state.get();
        return { staged: state.staged.map(copyChange), unstaged: state.unstaged.map(copyChange) };
    }
    get refs(): IGitRefsSnapshot | undefined {
        if (!this.attachedRepository) return undefined;
        const refs = this.editor.branches.state.get().refs;
        return {
            current: refs.current,
            localBranches: [...refs.localBranches],
            remotes: [...refs.remotes],
            remoteBranches: [...refs.remoteBranches],
            tags: [...refs.tags],
        };
    }
    get aheadBehind(): IGitAheadBehindSnapshot | undefined {
        if (!this.attachedRepository) return undefined;
        const aheadBehind = this.editor.branches.state.get().aheadBehind;
        return { ...aheadBehind, upstream: aheadBehind.upstream };
    }

    refresh(): void {
        this.requireRepository("refresh");
        this.editor.refresh();
    }

    loadMore(): Promise<void> {
        this.requireRepository("loadMore");
        return this.editor.loadMoreForFacade();
    }

    openChange(path: string, list: IGitChangeList = "unstaged"): void {
        this.requireRepository("openChange");
        const changes = list === "staged"
            ? this.editor.changes.state.get().staged
            : this.editor.changes.state.get().unstaged;
        const change = changes.find(item => item.path === path);
        if (!change) throw new Error(`Git action unavailable: no ${list} change with path ${JSON.stringify(path)}.`);
        this.editor.openChangeDiff({ ...change }, list);
    }

    revealRef(name: string, kind: IGitRefNodeKind): void {
        this.requireRepository("revealRef");
        this.editor.revealRefForFacade(name, kind);
    }

    private requireRepository(action: string): void {
        this.requireAttached(action, value => `Git ${value} unavailable: no page host attached.`);
        if (!this.attachedRepository) throw new Error(`Git ${action} unavailable: no repository is loaded.`);
    }
}
