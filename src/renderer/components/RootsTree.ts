import { Tree, type TreeItem } from "@persephone-ui/core";
import type { MenuItem } from "../core/events/context-menu";
import { addListMenu } from "../controls/list-rows";
import { nameElement } from "../view/name-element";
import { createFolderIconElement } from "./icons/icon-elements";
import { buildRootsTree, type RootsTreeNode } from "./roots-tree-build";

export interface RootsTreeRow extends TreeItem {
    /** Not in a row of a folder. */
    root?: string;
}

export interface RootsTreeOptions {
    name?: string;
    roots: { root: string; label: string }[];
    /** The rows show the folders from here on; without it the whole paths. */
    baseRoot?: string;
    onOpen: (root: string) => void;
    menuOf?: (root: string) => MenuItem[] | undefined;
    trailingOf?: (root: string) => Element | undefined;
    tooltipOf?: (root: string) => string | undefined;
    /** For agents and tests. */
    nameOf?: (root: string) => string;
    empty?: string | Element;
}

/** Folders with a manifest, such as boards and toolsets, in the tree of the folders that they are in. One click opens. */
export abstract class RootsTree extends Tree<RootsTreeRow> {
    private options: RootsTreeOptions;
    private readonly icons = new Map<RootsTreeRow["value"], Element>();

    protected constructor(type: string, options: RootsTreeOptions, height: { compact: true } | { rowHeight: number }) {
        super({
            ...height,
            selectable: false,
            expanded: "all",
            onOpenItem: ({ value, root }) => {
                if (!root) return;
                this.update({ value });
                this.options.onOpen(root);
            },
        });
        this.options = options;
        nameElement(this, type, options.name);
    }

    protected abstract createLeafIcon(root: string): Element;

    protected override onMount(): void {
        super.onMount();
        this.own(addListMenu(this, (row) => (row?.root ? this.options.menuOf?.(row.root) : undefined)));
        this.show(this.options);
    }

    public show(options: RootsTreeOptions): void {
        this.options = options;
        this.update({ items: buildRootsTree(options.roots, options.baseRoot, { leafKind: "leaf", leafIdPrefix: "root:" }).map((node) => this.createRow(node)), empty: options.empty });
    }

    private createRow({ value, label, root, items }: RootsTreeNode<"leaf">): RootsTreeRow {
        const { trailingOf, nameOf } = this.options;
        return {
            value,
            name: root && nameOf?.(root),
            label,
            root,
            tooltip: root ? this.options.tooltipOf?.(root) : undefined,
            items: items?.map((item) => this.createRow(item)),
            trailing: root && trailingOf ? () => trailingOf(root) ?? "" : undefined,
        };
    }

    protected override iconOf({ value, root }: RootsTreeRow): Element {
        let icon = this.icons.get(value);
        if (!icon) this.icons.set(value, (icon = root ? this.createLeafIcon(root) : createFolderIconElement()));
        return icon;
    }

    /** They may look different now. */
    protected refreshIcons(): void {
        this.icons.clear();
        this.redraw();
    }
}
