import type { IPageHost } from "../../api/pages/IPageHost";
import { isCompositePanelKey } from "../../api/pages/panel-key";
import type { IAiChild, IAiElementDeclaration, IAiMember, IAiVisible, IAiVisionDescriptor } from "ai-vision";
import type { IPagePanel, IPagePanels } from "../../api/types/page-panels";
import { createElementSet, PageElementNode, type ElementSet } from "./element-highlights";
import { activatePageAndWaitForLayout, pageScopeSelector } from "./page-elements";
import { assertValueType } from "../../../shared/value-type";
import type { BoardsPanelNode } from "./panels/boards-panel-node";
import { createPanelNode } from "./panels/create-panel-node";
import type { ExplorerPanelNode } from "./panels/explorer-panel-node";
import type { GitPanelNode } from "./panels/git-panel-node";
import type { PagePanelNode } from "./panels/page-panel-node";
import { ALIAS_TO_PANEL_ID, panelKind, projectPanels, type RenderedPanel } from "./panels/panel-records";
import type { SearchPanelNode } from "./panels/search-panel-node";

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
    { name: "archive", kind: "property", node: true, summary: "The Archive panel, when present." },
    { name: "fileHistory", kind: "property", node: true, summary: "The File History panel, when present." },
];

const SIDEBAR_ELEMENTS: readonly IAiElementDeclaration[] = [
    { name: "page-nav-panel", purpose: "Toolbar button that opens the Explorer sidebar.", where: "far left of the page toolbar" },
    { name: "secondary-views-container", purpose: "The sidebar, while open.", where: "left side of the page area" },
    { name: "secondary-views-stack", purpose: "The stack of collapsible panels.", where: "inside the sidebar" },
    { name: "secondary-views-splitter", purpose: "Resizes the sidebar.", where: "right edge of the sidebar" },
];

export class PagePanelsNode extends PageElementNode implements IPagePanels, IAiVisible {
    constructor(private readonly hostProvider: () => IPageHost | null, assertAccess: () => void) {
        super(assertAccess);
    }

    get items(): readonly IPagePanel[] {
        const host = this.hostProvider();
        return host ? projectPanels(host).map(({ model: _model, panelId: _panelId, ...item }) => item) : [];
    }

    get isOpen(): boolean { return this.hostProvider()?.secondaryViewsModel?.state.get().open ?? false; }
    get width(): number | null { return this.hostProvider()?.secondaryViewsModel?.state.get().width ?? null; }
    set width(value: number | null) {
        assertValueType("width", value, "number");
        if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) throw new Error("Sidebar width must be a positive finite number.");
        const host = this.hostProvider();
        if (!host) throw new Error("Page is no longer attached.");
        host.setSecondaryViewsState({ width: value });
        host.rememberSecondaryViewsWidth?.(value);
    }
    expand(panelId: string): void {
        if (isCompositePanelKey(panelId)) throw new Error("Page panel expansion accepts bare panel ids, not composite panel keys.");
        const host = this.hostProvider();
        if (!host) throw new Error("Page is no longer attached.");
        host.expandPanel(panelId);
    }
    toggleSidebar(): void {
        const host = this.hostProvider();
        if (!host || projectPanels(host).length === 0) {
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
    get explorer(): ExplorerPanelNode | undefined { return this.panel("explorer") as ExplorerPanelNode | undefined; }
    get search(): SearchPanelNode | undefined { return this.panel("search") as SearchPanelNode | undefined; }
    get boards(): BoardsPanelNode | undefined { return this.panel("boards") as BoardsPanelNode | undefined; }
    get git(): GitPanelNode | undefined { return this.panel("git") as GitPanelNode | undefined; }
    get archive(): PagePanelNode | undefined { return this.panel("archive"); }
    get fileHistory(): PagePanelNode | undefined { return this.panel("fileHistory"); }
    get clipboard(): PagePanelNode | undefined { return this.panel("clipboard"); }
    get "link-category"(): PagePanelNode | undefined { return this.panel("link-category"); }
    get "link-tags"(): PagePanelNode | undefined { return this.panel("link-tags"); }
    get "link-hostnames"(): PagePanelNode | undefined { return this.panel("link-hostnames"); }
    get "mneme-tree"(): PagePanelNode | undefined { return this.panel("mneme-tree"); }

    children(): readonly IAiChild[] {
        const host = this.hostProvider();
        if (!host) return [];
        const children: IAiChild[] = [];
        const aliases = new Set<string>();
        for (const record of projectPanels(host)) {
            const alias = Object.keys(ALIAS_TO_PANEL_ID).find(key => ALIAS_TO_PANEL_ID[key] === record.panelId);
            if (alias && !aliases.has(alias)) {
                aliases.add(alias);
                children.push({ segment: `.${alias}`, kind: `${panelKind(record)}Panel`, summary: `${record.label} panel` });
            }
            children.push({
                segment: `[${JSON.stringify(record.panelId)}]`,
                kind: `${panelKind(record)}Panel`,
                summary: `${record.label} panel owned by ${record.editorId}`,
            });
        }
        return children;
    }

    index(key: string | number): PagePanelNode | undefined {
        return typeof key === "string" ? this.panel(key) : undefined;
    }

    get aiVision(): IAiVisionDescriptor {
        const set = this.elementSet();
        return {
            kind: "PagePanels",
            summary: "The page's sidebar: its panels, open state, width and controls.",
            members: [...PAGE_PANELS_MEMBERS, ...PANEL_NODE_MEMBERS, ...set.members],
            children: () => this.children(),
            index: key => this.index(key),
            elements: set.declarations,
            help: `Aliases (explorer, git, …) resolve only while the panel is present; any panel id in items is indexable as page.panels["<id>"]. With duplicate owners an alias or index picks the first one. Close a panel with its own close().`,
            summarize: () => ({ kind: "PagePanels", items: this.items, isOpen: this.isOpen, width: this.width }),
        };
    }

    protected elementSet(): ElementSet {
        const host = this.hostProvider();
        return createElementSet(SIDEBAR_ELEMENTS, {
            scopeSelector: host ? pageScopeSelector(host.id) : undefined,
            beforeHighlight: host ? () => activatePageAndWaitForLayout(host.id) : undefined,
        });
    }

    /** The node of a present panel, by its name or id. The caller is checked also when the panel is absent. */
    private panel(name: string): PagePanelNode | undefined {
        this.assertAccess();
        const panelId = ALIAS_TO_PANEL_ID[name] ?? name;
        const record = this.resolveRecord(panelId);
        if (!record) return undefined;
        return createPanelNode(record, this.hostProvider, () => {
            this.assertAccess();
            return this.resolveRecord(panelId);
        }, () => this.assertAccess());
    }

    private resolveRecord(panelId: string): RenderedPanel | undefined {
        const host = this.hostProvider();
        return host ? projectPanels(host).find(item => item.panelId === panelId) : undefined;
    }
}
