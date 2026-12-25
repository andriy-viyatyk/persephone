import type { IPageHost } from "../../../api/pages/IPageHost";
import type { EditorModelInstance as EditorModel } from "../../../editors/base/EditorModel";
import { parseBoardSecondaryPanelId } from "../../../editors/board/board-secondary";
import { ExplorerEditor } from "../../../editors/explorer/ExplorerEditorModel";
import { BoardsPanelEditor } from "../../../editors/board/BoardsPanelEditorModel";
import { ClipboardPanelEditor } from "../../../editors/clipboard/ClipboardPanelEditorModel";
import { GitTreeEditorModel } from "../../../editors/git-tree/GitTreeEditorModel";
import { isCompositePanelKey, panelKey } from "../../../api/pages/panel-key";
import { secondaryViewRegistry } from "../../../editors/base/secondary-views/secondary-view-registry";
import type { IPagePanel } from "../../../api/types/page-panels";

interface BoardPanelDeclaration { id: string; title?: string; }
interface BoardPanelOwnerState { secondaryViewDefs?: BoardPanelDeclaration[]; }
export interface RenderedPanel extends IPagePanel { model: EditorModel; panelId: string; }

/** Panel names that differ from the registered panel id; a getter of PagePanelsNode passes its name through this. */
export const ALIAS_TO_PANEL_ID: Readonly<Record<string, string>> = {
    explorer: "explorer", search: "search", boards: "boards", git: "git-changes",
    archive: "archive-tree", fileHistory: "git-diff-revisions",
};

function panelLabel(model: EditorModel, panelId: string): string {
    const boardViewId = parseBoardSecondaryPanelId(panelId);
    if (boardViewId !== null) {
        const state = model.state.get() as BoardPanelOwnerState;
        const declaration = state.secondaryViewDefs?.find(view => view.id === boardViewId);
        return declaration?.title ?? (boardViewId || "View");
    }
    return secondaryViewRegistry.get(panelId)?.label ?? panelId;
}

/**
 * How many refs of each kind `summarize()` shows before falling back to a count.
 *
 * `summarize()` is what an agent receives merely for navigating to the git panel, and a real
 * repository has hundreds of branches and tags — this repo answered with about 170 of them before
 * the cap, on every read. The full lists stay on the node's `refs` member for a caller that wants
 * them; this is the at-a-glance view.
 */
const REF_SAMPLE_LIMIT = 15;

function sampleRefs(values: readonly string[]): Record<string, unknown> {
    return values.length > REF_SAMPLE_LIMIT
        ? { count: values.length, sample: values.slice(0, REF_SAMPLE_LIMIT), truncated: true }
        : { count: values.length, sample: [...values], truncated: false };
}

function summarizeRefs(refs: {
    /** Optional in `GitRefs` — a detached or freshly initialised repo may have no current ref. */
    current?: string;
    localBranches: readonly string[];
    remotes: readonly string[];
    remoteBranches: readonly string[];
    tags: readonly string[];
}): Record<string, unknown> {
    return {
        current: refs.current,
        remotes: [...refs.remotes],
        localBranches: sampleRefs(refs.localBranches),
        remoteBranches: sampleRefs(refs.remoteBranches),
        tags: sampleRefs(refs.tags),
        note: "Counts with a capped sample; read the panel's refs member for the full lists.",
    };
}

export function panelState(record: RenderedPanel): Record<string, unknown> {
    if (record.model instanceof BoardsPanelEditor) {
        return {
            kind: "boards", rootPath: record.model.rootPath || undefined,
            tab: record.model.boardsTab, boards: record.model.listBoards(),
            boardEntries: record.model.listBoardEntries().map(entry => ({ ...entry })),
            tools: record.model.listToolsets(),
        };
    }
    if (record.model instanceof ExplorerEditor) {
        if (record.panelId === "search") {
            const search = record.model.searchState;
            return search ? {
                kind: "search", query: search.query, includePattern: search.includePattern,
                excludePattern: search.excludePattern, searchFolder: search.searchFolder,
                results: search.results.slice(0, 200).map(result => ({ ...result })),
                totalMatches: search.totalMatches, totalFiles: search.totalFiles,
                unreadableCount: search.unreadableCount,
            } : { kind: "search" };
        }
        return {
            kind: "explorer", rootPath: record.model.rootPath || undefined,
            selectedHref: record.model.selectionState.get().selectedHref ?? undefined,
            providerType: record.model.treeProvider?.type,
        };
    }
    if (record.model instanceof ClipboardPanelEditor) {
        const explorer = record.model.page?.findExplorer!();
        if (explorer instanceof ExplorerEditor) {
            return {
                kind: "explorer", rootPath: explorer.rootPath || undefined,
                selectedHref: explorer.selectionState.get().selectedHref ?? undefined,
                providerType: explorer.treeProvider?.type,
            };
        }
        return { kind: "explorer" };
    }
    if (record.model instanceof GitTreeEditorModel && record.panelId === "git-changes") {
        const state = record.model.state.get();
        if (!state.repoRoot) return { kind: "git" };
        const changes = record.model.changes.state.get();
        const refs = record.model.branches.state.get().refs;
        return {
            kind: "git", activeTab: state.gitPanelTab ?? "changes", branch: changes.branch,
            staged: changes.staged.map(change => ({ ...change })), unstaged: changes.unstaged.map(change => ({ ...change })),
            // Counts plus a capped sample, not the whole ref database. summarize() is what an agent
            // gets merely for *navigating* to this node, and a real repository has hundreds of
            // branches and tags — this one answered with ~170 before the cap. The full lists stay
            // available on the `refs` member for a caller that actually wants them.
            refs: summarizeRefs(refs),
            aheadBehind: { ...record.model.branches.state.get().aheadBehind },
        };
    }
    return { kind: record.editorKind, panelId: record.panelId };
}

export function panelKind(record: RenderedPanel): "explorer" | "search" | "boards" | "git" | "generic" {
    if (record.model instanceof BoardsPanelEditor && record.panelId === "boards") return "boards";
    if (record.model instanceof ExplorerEditor) {
        if (record.panelId === "search") return "search";
        if (record.panelId === "boards") return "boards";
        if (record.panelId === "explorer") return "explorer";
    }
    if (record.model instanceof GitTreeEditorModel && record.panelId === "git-changes") return "git";
    return "generic";
}

export type PanelKind = ReturnType<typeof panelKind>;

/** The panels the sidebar renders, in display order. */
export function projectPanels(host: IPageHost): RenderedPanel[] {
    const activePanel = host.activePanel;
    const activeIsComposite = isCompositePanelKey(activePanel);
    let bareActiveResolved = false;
    const items: RenderedPanel[] = [];
    for (const model of host.panelEditors) {
        const panelIds = (model.state.get() as { secondaryView?: string[] }).secondaryView ?? [];
        for (const panelId of panelIds) {
            if (!secondaryViewRegistry.has(panelId)) continue;
            const expanded = activeIsComposite
                ? activePanel === panelKey(model.id, panelId)
                : !bareActiveResolved && panelId === activePanel;
            if (expanded && !activeIsComposite) bareActiveResolved = true;
            items.push({
                id: panelId, label: panelLabel(model, panelId), editorId: model.id, editorKind: model.editorId,
                expanded, model, panelId,
            });
        }
    }
    return items;
}
