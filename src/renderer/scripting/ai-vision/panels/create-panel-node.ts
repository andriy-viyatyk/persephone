import type { IPageHost } from "../../../api/pages/IPageHost";
import { BoardsPanelNode } from "./boards-panel-node";
import { ExplorerPanelNode } from "./explorer-panel-node";
import { GitPanelNode } from "./git-panel-node";
import { PagePanelNode } from "./page-panel-node";
import { panelKind, type RenderedPanel } from "./panel-records";
import { SearchPanelNode } from "./search-panel-node";

const PANEL_NODES = {
    explorer: ExplorerPanelNode,
    search: SearchPanelNode,
    boards: BoardsPanelNode,
    git: GitPanelNode,
    generic: PagePanelNode,
};

/** The class is picked by the record's kind when the node is made; a panel id keeps its kind. */
export function createPanelNode(
    record: RenderedPanel,
    hostProvider: () => IPageHost | null,
    resolver: () => RenderedPanel | undefined,
    assertAccess: () => void,
): PagePanelNode {
    return new PANEL_NODES[panelKind(record)](hostProvider, resolver, assertAccess);
}
