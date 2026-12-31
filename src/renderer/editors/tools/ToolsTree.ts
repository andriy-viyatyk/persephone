import { RootsTree, type RootsTreeOptions } from "../../components/RootsTree";
import { createIconElement } from "../../view/slots";

/** Toolsets in the tree of their folders. */
export class ToolsTree extends RootsTree {
    public constructor(options: RootsTreeOptions) {
        // Some rows have buttons.
        super("tools-tree", options, { rowHeight: 28 });
    }

    protected override createLeafIcon(): Element {
        return createIconElement("tools");
    }
}
