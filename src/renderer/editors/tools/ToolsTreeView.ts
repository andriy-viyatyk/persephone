import type { MenuItem } from "../../core/events/context-menu";
import type { SlotContent } from "../../uikit/shared/fill-slot";
import type { SlotText } from "../../uikit/shared/slots";
import { TreeView } from "../../uikit/Tree/TreeView";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import { createFolderIconElement } from "../../components/icons/icon-elements";
import { createIconElement } from "../../uikit/shared/slots";
import { buildRootsTree, type RootsTreeNode } from "../../components/roots-tree-build";

export interface ToolsetTreeInput {
    root: string;
    name: string;
}

export interface ToolsTreeViewProps {
    name?: string;
    toolsets: ToolsetTreeInput[];
    baseRoot?: string;
    onOpenToolset: (root: string) => void;
    getContextMenu?: (root: string) => MenuItem[] | undefined;
    emptyMessage?: SlotText | Node;
    renderTrailing?: (root: string) => SlotContent;
}

export class ToolsTreeView extends VanillaView<ToolsTreeViewProps> {
    private readonly iconElements = new Map<string, Node>();
    private readonly handleChange = (node: RootsTreeNode<"toolset">): void => {
        if (node.kind === "toolset" && node.root) this.props.onOpenToolset(node.root);
    };
    private readonly handleActiveChange = (index: number | null): void => {
        this.activeIndex = index;
        this.tree?.update(this.treeProps());
    };
    private readonly getContextMenu = (node: RootsTreeNode<"toolset">): MenuItem[] | undefined =>
        node.kind === "toolset" && node.root
            ? this.props.getContextMenu?.(node.root)
            : undefined;
    private readonly getIconElement = (node: RootsTreeNode<"toolset">): Node => {
        const cached = this.iconElements.get(node.value);
        if (cached) return cached;

        const icon = node.kind === "toolset"
            ? createIconElement("tools", { width: 16, height: 16 })
            : createFolderIconElement();
        this.iconElements.set(node.value, icon);
        return icon;
    };
    private readonly renderTrailing = (node: RootsTreeNode<"toolset">): SlotContent | undefined =>
        node.kind === "toolset" && node.root
            ? this.props.renderTrailing?.(node.root)
            : undefined;

    private tree: TreeView<RootsTreeNode<"toolset">> | undefined;
    private activeIndex: number | null = null;
    private nodes: RootsTreeNode<"toolset">[] = [];
    private nodesToolsets: ToolsetTreeInput[] | undefined;
    private nodesBaseRoot: string | undefined;

    public constructor(props: ToolsTreeViewProps) {
        super(props, document.createElement("div"));
        this.root.dataset.type = "tools-tree";
        this.root.style.display = "contents";
        this.own(() => this.iconElements.clear());
    }

    protected onMount(): void {
        const tree = this.child(new TreeView<RootsTreeNode<"toolset">>(this.treeProps()));
        this.tree = tree;
        this.root.append(tree.root);
        tree.mount();
    }

    protected onUpdate(): void {
        this.tree?.update(this.treeProps());
        this.tree?.refreshRows();
    }

    private treeProps() {
        return {
            name: this.props.name,
            items: this.projectNodes(),
            defaultExpandAll: true,
            rowHeight: 28,
            activeIndex: this.activeIndex,
            onActiveChange: this.handleActiveChange,
            onChange: this.handleChange,
            getContextMenu: this.getContextMenu,
            getIconElement: this.getIconElement,
            renderTrailing: this.renderTrailing,
            emptyMessage: this.props.emptyMessage,
        };
    }

    private projectNodes(): RootsTreeNode<"toolset">[] {
        if (this.nodesToolsets === this.props.toolsets && this.nodesBaseRoot === this.props.baseRoot) {
            return this.nodes;
        }
        this.nodesToolsets = this.props.toolsets;
        this.nodesBaseRoot = this.props.baseRoot;
        this.nodes = buildRootsTree(
            this.props.toolsets.map(({ root, name }) => ({ root, label: name })),
            this.props.baseRoot,
            { leafKind: "toolset", leafIdPrefix: "toolset:" },
        );
        return this.nodes;
    }
}
