import type { IAiMember } from "ai-vision";
import type { PageModel } from "../../../api/pages/PageModel";
import type { ITreeProviderItem } from "../../../api/types/io.tree";
import type { IExplorerPanel } from "../../../api/types/page-panels";
import type { ExplorerEditor } from "../../../editors/explorer/ExplorerEditorModel";
import { openBoardsPanel } from "../../../editors/explorer/page-explorer";
import { PagePanelNode } from "./page-panel-node";

const EXPLORER_PANEL_MEMBERS: readonly IAiMember[] = [
    { name: "rootPath", kind: "property", summary: "The tree provider's root (the workspace folder, not necessarily the shown folder), or undefined."},
    {name: "selectedHref", kind: "property", summary: "The href of the item last opened or navigated to; not the set of selected rows." },
    { name: "providerType", kind: "property", summary: "The tree provider type, or undefined."},
    {name: "items", kind: "property", summary: "Promise of copied root items; [] is a real empty folder." },
    { name: "itemCount", kind: "property", summary: "Promise of the root item count."},
    {name: "listItems", kind: "method", signature: "listItems()", summary: "List copied root items." },
    { name: "openItem", kind: "method", signature: "openItem(item)", summary: "Open an item, navigating this page."},
    {name: "revealItem", kind: "method", signature: "revealItem(href)", summary: "Reveal a loaded href while the panel is active; non-local trees reject unknown hrefs." },
    { name: "expand", kind: "method", signature: "expand(path)", summary: "Expand a path; local trees load its ancestors, other trees need it loaded." },
    { name: "collapse", kind: "method", signature: "collapse(path)", summary: "Collapse a path." },
    { name: "navigateUp", kind: "method", signature: "navigateUp()", summary: "Move the root up one folder."},
    {name: "openSearch", kind: "method", signature: "openSearch(folder?)", summary: "Open Search; local-file trees only." },
    { name: "openBoards", kind: "method", signature: "openBoards()", summary: "Open the Boards panel for this root." },
    { name: "close", kind: "method", signature: "close()", summary: "Close the Explorer sidebar." },
];

export class ExplorerPanelNode extends PagePanelNode implements IExplorerPanel {
    protected get kindMembers(): readonly IAiMember[] { return EXPLORER_PANEL_MEMBERS; }

    get rootPath(): string | undefined { return this.explorerOwner()?.rootPath || undefined; }
    get selectedHref(): string | undefined { return this.explorerOwner()?.selectionState.get().selectedHref ?? undefined; }
    get providerType(): string | undefined { return this.explorerOwner()?.treeProvider?.type; }
    get items(): Promise<readonly Record<string, unknown>[] | undefined> { return this.listItems(); }
    get itemCount(): Promise<number | undefined> { return this.listItems().then(items => items?.length); }

    listItems(): Promise<Record<string, unknown>[] | undefined> {
        const owner = this.explorerOwner();
        return owner
            ? owner.listItems().then(items => items?.map(item => ({ ...item, tags: [...item.tags] })))
            : Promise.resolve(undefined);
    }

    openItem(item: Record<string, unknown>): Promise<void> {
        return this.requireExplorer().openItem(item as unknown as ITreeProviderItem);
    }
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

    private requireExplorer(): ExplorerEditor {
        const owner = this.explorerOwner();
        if (!owner) throw new Error("Explorer action unavailable: panel owner is not Explorer.");
        return owner;
    }
}
