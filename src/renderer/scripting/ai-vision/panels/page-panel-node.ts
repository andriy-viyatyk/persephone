import type { IAiMember, IAiVisible, IAiVisionDescriptor } from "ai-vision";
import type { IPageHost } from "../../../api/pages/IPageHost";
import type { IPagePanelNode } from "../../../api/types/page-panels";
import type { EditorModelInstance as EditorModel } from "../../../editors/base/EditorModel";
import { BoardsPanelEditor } from "../../../editors/board/BoardsPanelEditorModel";
import { ClipboardPanelEditor } from "../../../editors/clipboard/ClipboardPanelEditorModel";
import { ExplorerEditor } from "../../../editors/explorer/ExplorerEditorModel";
import { GitTreeEditorModel } from "../../../editors/git-tree/GitTreeEditorModel";
import { createElementSet, PageElementNode, type ElementSet } from "../element-highlights";
import { activatePageAndWaitForLayout, pageScopeSelector } from "../page-elements";
import { panelElements } from "./panel-elements";
import { panelKind, panelState, type PanelKind, type RenderedPanel } from "./panel-records";

const PANEL_HELP = `Values are read at call time. A generic PagePanel has only id, label, ownerEditorId, expanded
and state, and no elements. A board's board-secondary:<viewId> panel content is driven through
pages[i].editor: switchTab("board-secondary:<viewId>"), then snapshot() and click(). A control repeated per row highlights every match (count: matches,
highlighted: rings drawn) and does not identify a row, path, change or ref. Git stage, unstage and
commit exist only as elements to point at.`;

const PANEL_COMMON_MEMBERS: readonly IAiMember[] = [
    { name: "id", kind: "property", summary: "Panel id." },
    { name: "label", kind: "property", summary: "Display label." },
    { name: "ownerEditorId", kind: "property", summary: "Owning editor instance id." },
    { name: "expanded", kind: "property", summary: "Whether it is expanded." },
    { name: "state", kind: "property", summary: "Copied panel-specific state." },
];

/** One sidebar panel. It keeps its panel id and resolves the record at each read. */
export class PagePanelNode extends PageElementNode implements IPagePanelNode, IAiVisible {
    constructor(
        private readonly hostProvider: () => IPageHost | null,
        private readonly resolver: () => RenderedPanel | undefined,
        assertAccess: () => void,
    ) {
        super(assertAccess);
    }

    private get record(): RenderedPanel | undefined { return this.resolver(); }
    protected get owner(): EditorModel | undefined { return this.record?.model; }
    private get kind(): PanelKind { const record = this.record; return record ? panelKind(record) : "generic"; }
    /** The member rows of this panel kind; a removed panel has none. */
    protected get kindMembers(): readonly IAiMember[] { return []; }

    get id(): string { return this.record?.id ?? ""; }
    get label(): string { return this.record?.label ?? ""; }
    get ownerEditorId(): string { return this.record?.editorId ?? ""; }
    get expanded(): boolean { return this.record?.expanded ?? false; }
    get state(): Record<string, unknown> { const record = this.record; return record ? panelState(record) : {}; }

    async close(): Promise<void> {
        const owner = this.owner;
        if (owner instanceof ExplorerEditor) {
            if (this.id === "search") owner.closeSearch();
            else owner.page?.setSecondaryViewsState({ open: false });
            return;
        }
        if (owner instanceof BoardsPanelEditor) { owner.closeBoards(); return; }
        if (owner instanceof ClipboardPanelEditor) { owner.page?.setSecondaryViewsState({ open: false }); return; }
        if (owner instanceof GitTreeEditorModel) { await owner.requestClose(); return; }
        throw new Error("Panel close unavailable: this deferred panel has no current-task close path.");
    }

    protected elementSet(): ElementSet {
        const declarations = panelElements(this.kind);
        const host = this.hostProvider();
        const record = this.record;
        const scopeSelector = host && record
            ? `${pageScopeSelector(host.id)} [data-name="secondary-views-stack"] > [data-name=${JSON.stringify(record.panelId)}]`
            : undefined;
        return createElementSet(declarations, {
            scopeSelector,
            beforeHighlight: host ? () => activatePageAndWaitForLayout(host.id) : undefined,
            highlightOptions: { all: true },
        });
    }

    get aiVision(): IAiVisionDescriptor {
        const set = this.elementSet();
        const kind = this.kind;
        return {
            kind: kind === "generic" ? "PagePanel" : `${kind[0].toUpperCase()}${kind.slice(1)}Panel`,
            summary: kind === "generic" ? "A sidebar panel with generic state only." : `The ${kind} sidebar panel.`,
            members: [...PANEL_COMMON_MEMBERS, ...(kind === "generic" ? [] : this.kindMembers), ...set.members],
            elements: set.declarations,
            help: PANEL_HELP,
            summarize: () => ({
                kind: "PagePanel", id: this.id, label: this.label, ownerEditorId: this.ownerEditorId,
                expanded: this.expanded, state: this.state,
            }),
        };
    }

    /** The Explorer behind this panel; the Boards and Clipboard panels stand beside one. */
    protected explorerOwner(): ExplorerEditor | undefined {
        const owner = this.owner;
        if (owner instanceof ExplorerEditor) return owner;
        if (owner instanceof BoardsPanelEditor || owner instanceof ClipboardPanelEditor) {
            const explorer = owner.page?.findExplorer!();
            return explorer instanceof ExplorerEditor ? explorer : undefined;
        }
        return undefined;
    }
}
