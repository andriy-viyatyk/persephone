import type { IAiMember } from "ai-vision";
import type { IGitPanel } from "../../../api/types/page-panels";
import { GitTreeEditorModel } from "../../../editors/git-tree/GitTreeEditorModel";
import { PagePanelNode } from "./page-panel-node";

const GIT_PANEL_MEMBERS: readonly IAiMember[] = [
    { name: "activeTab", kind: "property", summary: "\"changes\", \"branches\" or \"tags\"."},
    {name: "branch", kind: "property", summary: "Current branch, or undefined (detached or no repository)." },
    { name: "staged", kind: "property", summary: "Staged changes, or undefined without a repository."},
    {name: "unstaged", kind: "property", summary: "Unstaged changes, or undefined without a repository." },
    { name: "refs", kind: "property", summary: "Full ref lists (state holds a capped sample), or undefined without a repository."},
    {name: "aheadBehind", kind: "property", summary: "Ahead/behind counts."},
    {name: "fileCount", kind: "property", summary: "Number of distinct changed paths." },
    { name: "refresh", kind: "method", signature: "refresh()", summary: "Reload the Git state."},
    {name: "selectTab", kind: "method", signature: 'selectTab(tab: "changes" | "branches" | "tags")', summary: "Select a Git panel tab."},
    {name: "setAlphabetical", kind: "method", signature: "setAlphabetical(value)", summary: "Sort refs alphabetically, or not." },
    { name: "openChange", kind: "method", signature: 'openChange(path, list?: "unstaged" | "staged")', summary: "Open a change's diff, navigating this page."},
    {name: "revealRef", kind: "method", signature: 'revealRef(name, kind: "branch" | "remote-branch" | "tag")', summary: "Reveal a loaded ref in the Git tree."},
    {name: "close", kind: "method", signature: "close()", summary: "Close the Git panel." },
];

export class GitPanelNode extends PagePanelNode implements IGitPanel {
    protected get kindMembers(): readonly IAiMember[] { return GIT_PANEL_MEMBERS; }

    private gitOwner(): GitTreeEditorModel | undefined {
        const owner = this.owner;
        return owner instanceof GitTreeEditorModel && this.id === "git-changes" ? owner : undefined;
    }

    get activeTab(): "changes" | "branches" | "tags" | undefined { return this.gitOwner()?.state.get().gitPanelTab ?? "changes"; }
    get branch(): string | undefined { return this.gitOwner()?.changes.state.get().branch; }

    private gitChanges(list: "staged" | "unstaged"): Array<Record<string, unknown>> | undefined {
        const owner = this.gitOwner();
        return owner?.state.get().repoRoot ? owner.changes.state.get()[list].map(change => ({ ...change })) : undefined;
    }

    get staged(): Array<Record<string, unknown>> | undefined { return this.gitChanges("staged"); }
    get unstaged(): Array<Record<string, unknown>> | undefined { return this.gitChanges("unstaged"); }

    get refs(): Record<string, unknown> | undefined {
        const owner = this.gitOwner();
        if (!owner?.state.get().repoRoot) return undefined;
        const refs = owner.branches.state.get().refs;
        return {
            current: refs.current, localBranches: [...refs.localBranches], remotes: [...refs.remotes],
            remoteBranches: [...refs.remoteBranches], tags: [...refs.tags],
        };
    }

    get aheadBehind(): Record<string, unknown> | undefined {
        const owner = this.gitOwner();
        return owner?.state.get().repoRoot ? { ...owner.branches.state.get().aheadBehind } : undefined;
    }

    get fileCount(): number | undefined {
        const paths = [...(this.staged ?? []), ...(this.unstaged ?? [])];
        if (paths.length) return new Set(paths.map(change => change.path)).size;
        return this.staged && this.unstaged ? 0 : undefined;
    }

    refresh(): void { this.requireGit().refresh(); }
    selectTab(tab: "changes" | "branches" | "tags"): void { this.requireGit().setGitPanelTab(tab); }
    setAlphabetical(value: boolean): void { this.requireGit().setBranchesAlphabetical(value); }

    openChange(path: string, list: "unstaged" | "staged" = "unstaged"): void {
        const owner = this.requireGit();
        const changes = list === "staged" ? owner.changes.state.get().staged : owner.changes.state.get().unstaged;
        const change = changes.find(item => item.path === path);
        if (!change) throw new Error(`Git action unavailable: no ${list} change with path ${JSON.stringify(path)}.`);
        owner.openChangeDiff({ ...change }, list);
    }

    revealRef(name: string, kind: "branch" | "remote-branch" | "tag"): void { this.requireGit().revealRefForFacade(name, kind); }

    private requireGit(): GitTreeEditorModel {
        const owner = this.gitOwner();
        if (!owner || !owner.state.get().repoRoot) throw new Error("Git action unavailable: no repository is loaded.");
        return owner;
    }
}
