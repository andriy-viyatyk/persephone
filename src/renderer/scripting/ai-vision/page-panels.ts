import type { IPageHost } from "../../api/pages/IPageHost";
import type { EditorModelInstance as EditorModel } from "../../editors/base/EditorModel";
import { parseBoardSecondaryPanelId } from "../../editors/board/board-secondary";
import { ExplorerEditor } from "../../editors/explorer/ExplorerEditorModel";
import { BoardsPanelEditor } from "../../editors/board/BoardsPanelEditorModel";
import { ClipboardPanelEditor } from "../../editors/clipboard/ClipboardPanelEditorModel";
import { openBoardsPanel } from "../../editors/explorer/page-explorer";
import type { PageModel } from "../../api/pages/PageModel";
import { GitTreeEditorModel } from "../../editors/git-tree/GitTreeEditorModel";
import { createElements } from "ai-vision/dom";
import { activatePageAndWaitForLayout, pageScopeSelector } from "./page-elements";
import { ui } from "../../api/ui";
import { isCompositePanelKey, panelKey } from "../../api/pages/panel-key";
import { secondaryViewRegistry } from "../../editors/base/secondary-views/secondary-view-registry";
import type { IAiChild, IAiElementDeclaration, IAiMember, IAiVisible, IAiVisionDescriptor } from "ai-vision";
import type { IPagePanel } from "../../api/types/page-panels";
import type { ITreeProviderItem } from "../../api/types/io.tree";

interface BoardPanelDeclaration { id: string; title?: string; }
interface BoardPanelOwnerState { secondaryViewDefs?: BoardPanelDeclaration[]; }
interface RenderedPanel extends IPagePanel { model: EditorModel; panelId: string; }

const PAGE_PANELS_MEMBERS: readonly IAiMember[] = [
    { name: "items", kind: "property", summary: "Panel records in display order: id, label, owning editor, expanded." },
    { name: "isOpen", kind: "property", summary: "Whether the sidebar is open; false before the sidebar was first created." },
    { name: "width", kind: "property", writable: true, summary: "Sidebar width, or null; assign a positive number to resize it and remember the width." },
    { name: "expand", kind: "method", signature: "expand(panelId)", summary: "Expand a panel by bare id; a duplicated id picks the first owner, a composite id is rejected." },
    {
        name: "toggleSidebar", kind: "method", signature: "toggleSidebar()",
        summary: "Open or close the whole sidebar; never creates an Explorer.",
        help: "Throws when the page has no panels, and when closing is refused because a panel other than the Explorer keeps the sidebar open.",
    },
];

const PANEL_NODE_MEMBERS: readonly IAiMember[] = [
    { name: "explorer", kind: "property", node: true, summary: "The Explorer panel, when present." },
    { name: "search", kind: "property", node: true, summary: "The Search panel, when present." },
    { name: "boards", kind: "property", node: true, summary: "The Boards panel, when present." },
    { name: "git", kind: "property", node: true, summary: "The Git panel, when present." },
    { name: "rest", kind: "property", node: true, summary: "The REST panel, when present." },
    { name: "archive", kind: "property", node: true, summary: "The Archive panel, when present." },
    { name: "fileHistory", kind: "property", node: true, summary: "The File History panel, when present." },
];

const SIDEBAR_ELEMENTS: readonly IAiElementDeclaration[] = [
    { name: "page-nav-panel", purpose: "Toolbar button that opens the Explorer sidebar.", where: "far left of the page toolbar" },
    { name: "secondary-views-container", purpose: "The sidebar, while open.", where: "left side of the page area" },
    { name: "secondary-views-stack", purpose: "The stack of collapsible panels.", where: "inside the sidebar" },
    { name: "secondary-views-splitter", purpose: "Resizes the sidebar.", where: "right edge of the sidebar" },
];

const ALIAS_TO_PANEL_ID: Readonly<Record<string, string>> = {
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

function panelState(record: RenderedPanel): Record<string, unknown> {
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

function panelKind(record: RenderedPanel): "explorer" | "search" | "boards" | "git" | "generic" {
    if (record.model instanceof BoardsPanelEditor && record.panelId === "boards") return "boards";
    if (record.model instanceof ExplorerEditor) {
        if (record.panelId === "search") return "search";
        if (record.panelId === "boards") return "boards";
        if (record.panelId === "explorer") return "explorer";
    }
    if (record.model instanceof GitTreeEditorModel && record.panelId === "git-changes") return "git";
    return "generic";
}

function panelElements(kind: ReturnType<typeof panelKind>): readonly IAiElementDeclaration[] {
    const explorer: readonly (readonly [string, string, string?, string?])[] = [
        ["explorer-secondary-view", "The Explorer panel body.", undefined, "Explorer panel body"], ["explorer-header-actions", "The Explorer header actions.", undefined, "right side of the Explorer header"],
        ["explorer-up", "Move the root up.", undefined, "Explorer header actions, first"], ["explorer-search", "Open Search for the root.", undefined, "Explorer header actions, after Up"],
        ["explorer-boards", "Open Boards for the root.", undefined, "Explorer header actions, after Search"], ["explorer-collapse-all", "Collapse all (location only).", undefined, "Explorer header actions, after Boards"],
        ["explorer-close", "Close the Explorer sidebar.", undefined, "right edge of the Explorer header"], ["explorer-open-board", "Open a board; one per board row.", undefined, "on board rows in the Explorer body"],
        ["explorer-open-toolset", "Open a toolset; one per toolset row.", undefined, "on toolset rows in the Explorer body"], ["explorer-open-git", "Open a Git Tree entry; one per Git row.", undefined, "on Git rows in the Explorer body"],
        ["explorer-open-mneme", "Open a Mneme root; one per Mneme row.", undefined, "on Mneme rows in the Explorer body"],
    ] as const;
    const search: readonly (readonly [string, string, string?, string?])[] = [["search-secondary-view", "The Search panel body.", undefined, "Search panel body"], ["search-secondary-close", "Close Search.", undefined, "right edge of the Search header"]];
    const boards: readonly (readonly [string, string, string?, string?])[] = [
        ["boards-empty", "The Boards empty state.", undefined, "Boards panel body, when there are no boards"], ["boards-empty-actions", "The empty-state actions.", undefined, "below the empty-state message"],
        ["boards-create-empty", "Create board, empty state (location only).", undefined, "empty state, first action"], ["boards-create-demo-empty", "Create Demo board, empty state (location only).", undefined, "empty state, after Create board"],
        ["boards-secondary-view", "The Boards panel body.", undefined, "Boards panel body"], ["boards-tools-switch-bar", "The Boards/Tools switch bar.", undefined, "top of the Boards panel body"], ["boards-close", "Close Boards.", undefined, "right edge of the Boards header"],
        ["boards-tools-switch", "Switch Boards/Tools.", undefined, "top of the Boards panel body"], ["boards-create", "Create board (location only).", undefined, "beside the Boards/Tools switch"],
        ["explorer-boards", "The board list; read the boards and boardEntries members for data.", undefined, "Boards panel body"],
        ["boards-board", "A permitted board leaf; repeats once per permitted board.", '[data-name="explorer-boards"]', "on permitted board rows"],
        ["boards-board-untrusted", "An untrusted discovered board leaf; repeats once per untrusted board.", '[data-name="explorer-boards"]', "on untrusted board rows"],
        ["explorer-tools", "The toolset list; read the tools member for data.", undefined, "Tools panel body"],
    ] as const;
    const git: readonly (readonly [string, string, string?, string?])[] = [
        ["git-panel", "The Git panel body.", undefined, "Git panel body"], ["git-panel-toolbar", "The Git panel toolbar.", undefined, "top of the Git panel body"], ["git-panel-tabs", "Changes/Branches/Tags tabs.", undefined, "left side of the Git toolbar"],
        ["git-branches-sort-alpha", "Ref ordering switch.", undefined, "right side of the Git toolbar, on Branches or Tags"], ["git-panel-header-actions", "The Git header actions.", undefined, "right side of the Git header"], ["git-panel-refresh", "Refresh.", undefined, "Git header actions, first"],
        ["git-panel-close", "Close the Git panel.", undefined, "far right of the Git header actions"], ["git-panel-repo-name", "The repository name.", undefined, "Git header, beside the title"], ["git-changes", "The Changes view.", undefined, "Git Changes body"],
        ["git-changes-unstaged", "The unstaged changes list.", undefined, "Git Changes body"], ["git-changes-staged", "The staged changes list.", undefined, "Git Changes body"], ["git-changes-toolbar", "The Changes toolbar.", undefined, "top of the Git Changes body"],
        ["git-changes-file", "A changed-file row; one per file.", '[data-name="git-changes-unstaged"], [data-name="git-changes-staged"]', "on each changed-file row"], ["git-commit", "Commit (location only).", undefined, "Git Changes toolbar"],
        ["git-stage", "Stage (location only).", undefined, "on each unstaged file row"], ["git-unstage", "Unstage (location only).", undefined, "on each staged file row"], ["git-changes-splitter", "Splitter between the change lists.", undefined, "between the Git change lists"],
        ["git-branches-tree", "The branch tree.", undefined, "Git Branches body"], ["git-tags-tree", "The tag tree.", undefined, "Git Tags body"],
        ["git-changes-error", "Read error line.", undefined, "top of the Git Changes body, when a read failed"], ["git-refs-error", "Read error line.", undefined, "top of the Git Branches or Tags body, when a read failed"],
    ] as const;
    const source: readonly (readonly [string, string, string?, string?])[] = kind === "explorer" ? explorer : kind === "search" ? search : kind === "boards" ? boards : kind === "git" ? git : [];
    return source.map(([name, purpose, selector, where]) => ({ name, purpose, ...(selector ? { selector } : {}), ...(where ? { where } : {}) }));
}

function panelSpecificMembers(kind: ReturnType<typeof panelKind>): readonly IAiMember[] {
    if (kind === "explorer") return [
        { name: "rootPath", kind: "property", summary: "The tree provider's root (the workspace folder, not necessarily the shown folder), or undefined." }, { name: "selectedHref", kind: "property", summary: "The href of the item last opened or navigated to; not the set of selected rows." },
        { name: "providerType", kind: "property", summary: "The tree provider type, or undefined." }, { name: "items", kind: "property", summary: "Promise of copied root items; [] is a real empty folder." },
        { name: "itemCount", kind: "property", summary: "Promise of the root item count." }, { name: "listItems", kind: "method", signature: "listItems()", summary: "List copied root items." },
        { name: "openItem", kind: "method", signature: "openItem(item)", summary: "Open an item, navigating this page." }, { name: "revealItem", kind: "method", signature: "revealItem(href)", summary: "Reveal a loaded href while the panel is active; non-local trees reject unknown hrefs." },
        { name: "expand", kind: "method", signature: "expand(path)", summary: "Expand a path; local trees load its ancestors, other trees need it loaded." },
        { name: "collapse", kind: "method", signature: "collapse(path)", summary: "Collapse a path." },
        { name: "navigateUp", kind: "method", signature: "navigateUp()", summary: "Move the root up one folder." }, { name: "openSearch", kind: "method", signature: "openSearch(folder?)", summary: "Open Search; local-file trees only." },
        { name: "openBoards", kind: "method", signature: "openBoards()", summary: "Open the Boards panel for this root." },
        { name: "close", kind: "method", signature: "close()", summary: "Close the Explorer sidebar." },
    ];
    if (kind === "search") return [
        { name: "query", kind: "property", summary: "Search query." }, { name: "includePattern", kind: "property", summary: "Include pattern." }, { name: "excludePattern", kind: "property", summary: "Exclude pattern." },
        { name: "searchFolder", kind: "property", summary: "Search folder." }, { name: "results", kind: "property", summary: "Copied result rows (first 200), or undefined before a search." },
        { name: "totalMatches", kind: "property", summary: "Total matches." }, { name: "totalFiles", kind: "property", summary: "Total files with matches." },
        { name: "unreadableCount", kind: "property", summary: "Files and folders the last search could not read." },
        { name: "openSearchResult", kind: "method", signature: "openSearchResult(path, lineNumber?)", summary: "Open a result, navigating this page." }, { name: "close", kind: "method", signature: "close()", summary: "Close Search." },
    ];
    if (kind === "boards") return [
        { name: "rootPath", kind: "property", summary: "The Boards root, or undefined without a usable Explorer root." }, { name: "tab", kind: "property", summary: "\"boards\" or \"tools\"." },
        { name: "boards", kind: "property", summary: "Board roots under the Explorer root." }, { name: "tools", kind: "property", summary: "Registered toolsets under it, as { root, name }." },
        { name: "boardEntries", kind: "property", summary: "Board roots with trust-view state as { root, trusted }; trusted means permitted by the board registry. Discovery does not grant permission." },
        { name: "boardCount", kind: "property", summary: "Board count." }, { name: "toolsetCount", kind: "property", summary: "Toolset count." },
        { name: "setTab", kind: "method", signature: 'setTab(tab: "boards" | "tools")', summary: "Switch the Boards/Tools tab." }, { name: "openBoard", kind: "method", signature: "openBoard(root)", summary: "Open a board, navigating this page." },
        { name: "openToolset", kind: "method", signature: "openToolset(root)", summary: "Open a toolset, navigating this page." }, { name: "close", kind: "method", signature: "close()", summary: "Close Boards." },
    ];
    if (kind === "git") return [
        { name: "activeTab", kind: "property", summary: "\"changes\", \"branches\" or \"tags\"." }, { name: "branch", kind: "property", summary: "Current branch, or undefined (detached or no repository)." },
        { name: "staged", kind: "property", summary: "Staged changes, or undefined without a repository." }, { name: "unstaged", kind: "property", summary: "Unstaged changes, or undefined without a repository." },
        { name: "refs", kind: "property", summary: "Full ref lists (state holds a capped sample), or undefined without a repository." }, { name: "aheadBehind", kind: "property", summary: "Ahead/behind counts." }, { name: "fileCount", kind: "property", summary: "Number of distinct changed paths." },
        { name: "refresh", kind: "method", signature: "refresh()", summary: "Reload the Git state." }, { name: "selectTab", kind: "method", signature: 'selectTab(tab: "changes" | "branches" | "tags")', summary: "Select a Git panel tab." }, { name: "setAlphabetical", kind: "method", signature: "setAlphabetical(value)", summary: "Sort refs alphabetically, or not." },
        { name: "openChange", kind: "method", signature: 'openChange(path, list?: "unstaged" | "staged")', summary: "Open a change's diff, navigating this page." }, { name: "revealRef", kind: "method", signature: 'revealRef(name, kind: "branch" | "remote-branch" | "tag")', summary: "Reveal a loaded ref in the Git tree." }, { name: "close", kind: "method", signature: "close()", summary: "Close the Git panel." },
    ];
    return [];
}

const PANEL_HELP = `Values are read at call time. A generic PagePanel has only id, label, ownerEditorId, expanded
and state, and no elements. A board's board-secondary:<viewId> panel content is driven through
pages[i].editor: switchTab("board-secondary:<viewId>"), then snapshot() and click(). A control repeated per row highlights every match (count: matches,
highlighted: rings drawn) and does not identify a row, path, change or ref. Git stage, unstage and
commit exist only as elements to point at.`;

export class PagePanelNode implements IAiVisible {
    constructor(private readonly hostProvider: () => IPageHost | null, private readonly resolver: () => RenderedPanel | undefined) {}
    private get record(): RenderedPanel | undefined { return this.resolver(); }
    private get owner(): EditorModel | undefined { return this.record?.model; }
    private get kind(): ReturnType<typeof panelKind> { const record = this.record; return record ? panelKind(record) : "generic"; }
    get id(): string { return this.record?.id ?? ""; }
    get label(): string { return this.record?.label ?? ""; }
    get ownerEditorId(): string { return this.record?.editorId ?? ""; }
    get expanded(): boolean { return this.record?.expanded ?? false; }
    get state(): Record<string, unknown> { const record = this.record; return record ? panelState(record) : {}; }

    get rootPath(): string | undefined { const owner = this.owner; if (owner instanceof BoardsPanelEditor) return owner.rootPath || undefined; return this.explorerOwner()?.rootPath || undefined; }
    get selectedHref(): string | undefined { return this.explorerOwner()?.selectionState.get().selectedHref ?? undefined; }
    get providerType(): string | undefined { return this.explorerOwner()?.treeProvider?.type; }
    get items(): Promise<readonly Record<string, unknown>[] | undefined> { return this.listItems(); }
    get itemCount(): Promise<number | undefined> { return this.listItems().then(items => items?.length); }
    listItems(): Promise<Record<string, unknown>[] | undefined> { const owner = this.explorerOwner(); return owner ? owner.listItems().then(items => items?.map(item => ({ ...item, tags: [...item.tags] }))) : Promise.resolve(undefined); }
    openItem(item: Record<string, unknown>): Promise<void> { const owner = this.requireExplorer(); return owner.openItem(item as unknown as ITreeProviderItem); }
    revealItem(href: string): void { this.requireExplorer().revealItem(href); }
    expand(path: string): Promise<void> { return this.requireExplorer().expandPath(path); }
    collapse(path: string): Promise<void> { return this.requireExplorer().collapsePath(path); }
    navigateUp(): void { this.requireExplorer().navigateUp(); }
    openSearch(folder?: string): void { this.requireExplorer().openSearch(folder); }
    openBoards(): void {
        const page = this.requireExplorer().page;
        if (!page) throw new Error("Explorer action unavailable: no page host attached.");
        openBoardsPanel(page as PageModel);
    }

    private searchState() { const owner = this.owner; return owner instanceof ExplorerEditor && this.id === "search" ? owner.searchState : undefined; }
    get query(): string | undefined { return this.searchState()?.query; }
    get includePattern(): string | undefined { return this.searchState()?.includePattern; }
    get excludePattern(): string | undefined { return this.searchState()?.excludePattern; }
    get searchFolder(): string | undefined { return this.searchState()?.searchFolder; }
    get results(): readonly Record<string, unknown>[] | undefined { return this.searchState()?.results.slice(0, 200).map(result => ({ ...result })); }
    get totalMatches(): number | undefined { return this.searchState()?.totalMatches; }
    get totalFiles(): number | undefined { return this.searchState()?.totalFiles; }
    get unreadableCount(): number | undefined { return this.searchState()?.unreadableCount; }
    openSearchResult(path: string, lineNumber?: number): Promise<void> { return this.requireExplorer().openSearchResult(path, lineNumber); }

    get tab(): "boards" | "tools" | undefined { const owner = this.owner; return owner instanceof BoardsPanelEditor && owner.rootPath ? owner.boardsTab : undefined; }
    get boards(): string[] | undefined { const owner = this.owner; return owner instanceof BoardsPanelEditor && owner.rootPath ? owner.listBoards() : undefined; }
    get boardEntries(): readonly { readonly root: string; readonly trusted: boolean }[] | undefined {
        const owner = this.owner;
        return owner instanceof BoardsPanelEditor && owner.rootPath
            ? owner.listBoardEntries().map(entry => ({ ...entry }))
            : undefined;
    }
    get tools(): Array<{ root: string; name: string }> | undefined { const owner = this.owner; return owner instanceof BoardsPanelEditor && owner.rootPath ? owner.listToolsets() : undefined; }
    get boardCount(): number | undefined { return this.boards?.length; }
    get toolsetCount(): number | undefined { return this.tools?.length; }
    setTab(tab: "boards" | "tools"): void { this.requireBoards().setBoardsTab(tab); }
    openBoard(root: string): void { this.requireBoards().openBoard(root); }
    openToolset(root: string): Promise<void> { return this.requireBoards().openToolset(root); }

    private gitOwner(): GitTreeEditorModel | undefined { const owner = this.owner; return owner instanceof GitTreeEditorModel && this.id === "git-changes" ? owner : undefined; }
    get activeTab(): "changes" | "branches" | "tags" | undefined { return this.gitOwner()?.state.get().gitPanelTab ?? "changes"; }
    get branch(): string | undefined { return this.gitOwner()?.changes.state.get().branch; }
    private gitChanges(list: "staged" | "unstaged"): Array<Record<string, unknown>> | undefined { const owner = this.gitOwner(); return owner?.state.get().repoRoot ? owner.changes.state.get()[list].map(change => ({ ...change })) : undefined; }
    get staged(): Array<Record<string, unknown>> | undefined { return this.gitChanges("staged"); }
    get unstaged(): Array<Record<string, unknown>> | undefined { return this.gitChanges("unstaged"); }
    get refs(): Record<string, unknown> | undefined { const owner = this.gitOwner(); if (!owner?.state.get().repoRoot) return undefined; const refs = owner.branches.state.get().refs; return { current: refs.current, localBranches: [...refs.localBranches], remotes: [...refs.remotes], remoteBranches: [...refs.remoteBranches], tags: [...refs.tags] }; }
    get aheadBehind(): Record<string, unknown> | undefined { const owner = this.gitOwner(); return owner?.state.get().repoRoot ? { ...owner.branches.state.get().aheadBehind } : undefined; }
    get fileCount(): number | undefined { const paths = [...(this.staged ?? []), ...(this.unstaged ?? [])]; return paths.length ? new Set(paths.map(change => change.path)).size : (this.staged && this.unstaged ? 0 : undefined); }
    refresh(): void { this.requireGit().refresh(); }
    selectTab(tab: "changes" | "branches" | "tags"): void { this.requireGit().setGitPanelTab(tab); }
    setAlphabetical(value: boolean): void { this.requireGit().setBranchesAlphabetical(value); }
    openChange(path: string, list: "unstaged" | "staged" = "unstaged"): void { const owner = this.requireGit(); const changes = list === "staged" ? owner.changes.state.get().staged : owner.changes.state.get().unstaged; const change = changes.find(item => item.path === path); if (!change) throw new Error(`Git action unavailable: no ${list} change with path ${JSON.stringify(path)}.`); owner.openChangeDiff({ ...change }, list); }
    revealRef(name: string, kind: "branch" | "remote-branch" | "tag"): void { this.requireGit().revealRefForFacade(name, kind); }
    async close(): Promise<void> { const owner = this.owner; if (owner instanceof ExplorerEditor) { if (this.id === "search") owner.closeSearch(); else owner.page?.setSecondaryViewsState({ open: false }); return; } if (owner instanceof BoardsPanelEditor) { owner.closeBoards(); return; } if (owner instanceof ClipboardPanelEditor) { owner.page?.setSecondaryViewsState({ open: false }); return; } if (owner instanceof GitTreeEditorModel) { await owner.requestClose(); return; } throw new Error("Panel close unavailable: this deferred panel has no current-task close path."); }

    get aiVision(): IAiVisionDescriptor {
        const declarations = panelElements(this.kind);
        const host = this.hostProvider(); const record = this.record;
        const scopeSelector = host && record ? `${pageScopeSelector(host.id)} [data-type="collapsible-panel"][data-name=${JSON.stringify(record.panelId)}]` : undefined;
        const elements = createElements(declarations, ui.highlightElement.bind(ui), { scopeSelector, beforeHighlight: host ? () => activatePageAndWaitForLayout(host.id) : undefined, highlightOptions: { all: true } });
        return { kind: this.kind === "generic" ? "PagePanel" : `${this.kind[0].toUpperCase()}${this.kind.slice(1)}Panel`, summary: this.kind === "generic" ? "A sidebar panel with generic state only." : `The ${this.kind} sidebar panel.`, members: [...PANEL_COMMON_MEMBERS, ...panelSpecificMembers(this.kind), ...elements.members], elements: declarations, provide: elements.provide, help: PANEL_HELP, summarize: () => ({ kind: "PagePanel", id: this.id, label: this.label, ownerEditorId: this.ownerEditorId, expanded: this.expanded, state: this.state }) };
    }
    private explorerOwner(): ExplorerEditor | undefined { const owner = this.owner; if (owner instanceof ExplorerEditor) return owner; if (owner instanceof BoardsPanelEditor || owner instanceof ClipboardPanelEditor) { const explorer = owner.page?.findExplorer!(); return explorer instanceof ExplorerEditor ? explorer : undefined; } return undefined; }
    private requireExplorer(): ExplorerEditor { const owner = this.explorerOwner(); if (!owner) throw new Error("Explorer action unavailable: panel owner is not Explorer."); return owner; }
    private requireBoards(): BoardsPanelEditor { const owner = this.owner; if (!(owner instanceof BoardsPanelEditor)) throw new Error("Explorer action unavailable: panel owner is not Explorer."); return owner; }
    private requireGit(): GitTreeEditorModel { const owner = this.gitOwner(); if (!owner || !owner.state.get().repoRoot) throw new Error("Git action unavailable: no repository is loaded."); return owner; }
}

const PANEL_COMMON_MEMBERS: readonly IAiMember[] = [
    { name: "id", kind: "property", summary: "Panel id." }, { name: "label", kind: "property", summary: "Display label." },
    { name: "ownerEditorId", kind: "property", summary: "Owning editor instance id." }, { name: "expanded", kind: "property", summary: "Whether it is expanded." },
    { name: "state", kind: "property", summary: "Copied panel-specific state." },
];

export class PagePanelsNode implements IAiVisible {
    constructor(private readonly hostProvider: () => IPageHost | null) {}
    private projectItems(host: IPageHost): RenderedPanel[] { const activePanel = host.activePanel; const activeIsComposite = isCompositePanelKey(activePanel); let bareActiveResolved = false; const items: RenderedPanel[] = []; for (const model of host.panelEditors) { const panelIds = (model.state.get() as { secondaryView?: string[] }).secondaryView ?? []; for (const panelId of panelIds) { if (!secondaryViewRegistry.has(panelId)) continue; const expanded = activeIsComposite ? activePanel === panelKey(model.id, panelId) : !bareActiveResolved && panelId === activePanel; if (expanded && !activeIsComposite) bareActiveResolved = true; items.push({ id: panelId, label: panelLabel(model, panelId), editorId: model.id, editorKind: model.editorId, expanded, model, panelId }); } } return items; }
    get items(): readonly IPagePanel[] { const host = this.hostProvider(); return host ? this.projectItems(host).map(({ model: _model, panelId: _panelId, ...item }) => item) : []; }
    get isOpen(): boolean { return this.hostProvider()?.secondaryViewsModel?.state.get().open ?? false; }
    get width(): number | null { return this.hostProvider()?.secondaryViewsModel?.state.get().width ?? null; }
    set width(value: number | null) {
        if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) throw new Error("Sidebar width must be a positive finite number.");
        const host = this.hostProvider();
        if (!host) throw new Error("Page is no longer attached.");
        host.setSecondaryViewsState({ width: value });
        host.rememberSecondaryViewsWidth?.(value);
    }
    expand(panelId: string): void { if (isCompositePanelKey(panelId)) throw new Error("Page panel expansion accepts bare panel ids, not composite panel keys."); const host = this.hostProvider(); if (!host) throw new Error("Page is no longer attached."); host.expandPanel(panelId); }
    toggleSidebar(): void {
        const host = this.hostProvider();
        if (!host || this.projectItems(host).length === 0) {
            throw new Error("Page has no sidebar panels to show.");
        }
        // Stay consistent with `isOpen`, which reports false before the lazy model exists. Reading
        // a freshly-ensured model instead would see its `open: true` default and CLOSE the sidebar
        // for an agent that read `isOpen: false` and called this to open it.
        const sidebar = host.secondaryViewsModel;
        const open = sidebar ? sidebar.state.get().open : false;
        // PageModel.setSecondaryViewsState silently rewrites `open: false` to `true` while the
        // sidebar is mandatory (its "mandatory-open clamp"; see `PageModel.sidebarMandatory`). Reporting success for a
        // close that cannot happen is the silent failure this surface exists to eliminate.
        if (open && host.sidebarMandatory) {
            throw new Error(
                "This page's panels keep the sidebar open — it cannot be closed while they are"
                + " present. Only a page whose sole panel is the file Explorer can be closed.",
            );
        }
        host.setSecondaryViewsState({ open: !open });
    }
    children(): readonly IAiChild[] { const host = this.hostProvider(); if (!host) return []; const records = this.projectItems(host); const children: IAiChild[] = []; const aliases = new Set<string>(); for (const record of records) { const alias = Object.keys(ALIAS_TO_PANEL_ID).find(key => ALIAS_TO_PANEL_ID[key] === record.panelId); if (alias && !aliases.has(alias)) { aliases.add(alias); children.push({ segment: `.${alias}`, kind: `${panelKind(record)}Panel`, summary: `${record.label} panel` }); } children.push({ segment: `[${JSON.stringify(record.panelId)}]`, kind: `${panelKind(record)}Panel`, summary: `${record.label} panel owned by ${record.editorId}` }); } return children; }
    index(key: string | number): PagePanelNode | undefined { if (typeof key !== "string") return undefined; const panelId = ALIAS_TO_PANEL_ID[key] ?? key; const host = this.hostProvider(); if (!host || !this.projectItems(host).some(item => item.panelId === panelId)) return undefined; return new PagePanelNode(this.hostProvider, () => this.resolveRecord(panelId)); }
    provide(name: string): { value: unknown } | undefined { if (name === "elements" || name === "highlight") return this.sidebarElements().provide(name); const panelId = ALIAS_TO_PANEL_ID[name]; if (!panelId) return undefined; const host = this.hostProvider(); if (!host || !this.projectItems(host).some(item => item.panelId === panelId)) return undefined; return { value: new PagePanelNode(this.hostProvider, () => this.resolveRecord(panelId)) }; }
    get aiVision(): IAiVisionDescriptor { const elements = this.sidebarElements(); return { kind: "PagePanels", summary: "The page's sidebar: its panels, open state, width and controls.", members: [...PAGE_PANELS_MEMBERS, ...PANEL_NODE_MEMBERS, ...elements.members], children: () => this.children(), index: key => this.index(key), provide: name => this.provide(name), elements: SIDEBAR_ELEMENTS, help: `Aliases (explorer, git, …) resolve only while the panel is present; any panel id in items is indexable as page.panels["<id>"]. With duplicate owners an alias or index picks the first one. Close a panel with its own close().`, summarize: () => ({ kind: "PagePanels", items: this.items, isOpen: this.isOpen, width: this.width }) }; }
    private sidebarElements() { const host = this.hostProvider(); return createElements(SIDEBAR_ELEMENTS, ui.highlightElement.bind(ui), { scopeSelector: host ? pageScopeSelector(host.id) : undefined, beforeHighlight: host ? () => activatePageAndWaitForLayout(host.id) : undefined }); }
    private resolveRecord(panelId: string): RenderedPanel | undefined { const host = this.hostProvider(); return host ? this.projectItems(host).find(item => item.panelId === panelId) : undefined; }
}
