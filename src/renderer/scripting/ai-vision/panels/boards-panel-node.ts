import type { IAiMember } from "ai-vision";
import type { IBoardsPanel } from "../../../api/types/page-panels";
import { BoardsPanelEditor } from "../../../editors/board/BoardsPanelEditorModel";
import { PagePanelNode } from "./page-panel-node";

const BOARDS_PANEL_MEMBERS: readonly IAiMember[] = [
    { name: "rootPath", kind: "property", summary: "The Boards root, or undefined without a usable Explorer root."},
    {name: "tab", kind: "property", summary: "\"boards\" or \"tools\"." },
    { name: "boards", kind: "property", summary: "Board roots under the Explorer root."},
    {name: "tools", kind: "property", summary: "Registered toolsets under it, as { root, name }." },
    { name: "boardEntries", kind: "property", summary: "Board roots with trust-view state as { root, trusted }; trusted means permitted by the board registry. Discovery does not grant permission." },
    { name: "boardCount", kind: "property", summary: "Board count."},
    {name: "toolsetCount", kind: "property", summary: "Toolset count." },
    { name: "setTab", kind: "method", signature: 'setTab(tab: "boards" | "tools")', summary: "Switch the Boards/Tools tab."},
    {name: "openBoard", kind: "method", signature: "openBoard(root)", summary: "Open a board, navigating this page." },
    { name: "openToolset", kind: "method", signature: "openToolset(root)", summary: "Open a toolset, navigating this page."},
    {name: "close", kind: "method", signature: "close()", summary: "Close Boards." },
];

export class BoardsPanelNode extends PagePanelNode implements IBoardsPanel {
    protected get kindMembers(): readonly IAiMember[] { return BOARDS_PANEL_MEMBERS; }

    /** The Boards panel, once it has a root; its values are undefined without one. */
    private rooted(): BoardsPanelEditor | undefined {
        const owner = this.owner;
        return owner instanceof BoardsPanelEditor && owner.rootPath ? owner : undefined;
    }

    get rootPath(): string | undefined {
        const owner = this.owner;
        if (owner instanceof BoardsPanelEditor) return owner.rootPath || undefined;
        return this.explorerOwner()?.rootPath || undefined;
    }
    get tab(): "boards" | "tools" | undefined { return this.rooted()?.boardsTab; }
    get boards(): string[] | undefined { return this.rooted()?.listBoards(); }
    get boardEntries(): readonly { readonly root: string; readonly trusted: boolean }[] | undefined {
        return this.rooted()?.listBoardEntries().map(entry => ({ ...entry }));
    }
    get tools(): Array<{ root: string; name: string }> | undefined { return this.rooted()?.listToolsets(); }
    get boardCount(): number | undefined { return this.boards?.length; }
    get toolsetCount(): number | undefined { return this.tools?.length; }

    setTab(tab: "boards" | "tools"): void { this.requireBoards().setBoardsTab(tab); }
    openBoard(root: string): void { this.requireBoards().openBoard(root); }
    openToolset(root: string): Promise<void> { return this.requireBoards().openToolset(root); }

    private requireBoards(): BoardsPanelEditor {
        const owner = this.owner;
        if (!(owner instanceof BoardsPanelEditor)) throw new Error("Explorer action unavailable: panel owner is not Explorer.");
        return owner;
    }
}
