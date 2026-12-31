import type { Drop, TooltipContent, TreeItem } from "@persephone-ui/core";
import type { ITreeProviderItem } from "../../api/types/io.tree";
import { MultiTree } from "../../controls/kit-advanced";
import { createTreeProviderItemIconElement } from "../icons/icon-elements";
import { hrefKey } from "./href-utils";
import type { TreeProviderNode } from "./tree-provider-node";

export interface ProviderRow extends TreeItem {
    /** Not there in a row of the tree itself: "No items", "Couldn't be loaded". */
    node?: TreeProviderNode;
}

/** What a tree of a provider does with its rows. */
export interface ProviderTreeOwner {
    rootPath(): string;
    /** Ctrl and Shift select several rows. */
    isMulti(): boolean;
    isFolder(node: TreeProviderNode): boolean;
    click(node: TreeProviderNode): void;
    /** A double click. Returns `false` when the tree should do what it does: open and close a folder. */
    doubleClick(node: TreeProviderNode): boolean;
    changeSelected(hrefs: string[]): void;
    changeExpanded(opened: string[], closed: string[]): void;
    /** An open folder has no items yet, or the user wants to try again. */
    load(node: TreeProviderNode): void;
    /** By `hrefKey`, as `errorOf`. */
    isLoading(key: string): boolean;
    /** Why a folder couldn't be loaded, also when it still has its old items. */
    errorOf(key: string): string | undefined;
    tooltip(node: TreeProviderNode): TooltipContent | Promise<TooltipContent>;
    /** What stands at the right end. Asked again when the item is another one. */
    trailing(node: TreeProviderNode): Element | null | undefined;
    rootNote(): Node | undefined;
    canDrag(node: TreeProviderNode): boolean;
    startDrag(node: TreeProviderNode, event: DragEvent): void;
    /** Whether a drag of this kind may be dropped on a row. What is in it can be read only in `drop`. `isOwn`: it comes from this tree. */
    acceptsDrag(event: DragEvent, isOwn: boolean): boolean;
    drop(node: TreeProviderNode, event: DragEvent): void;
}

/** The same values, in any order. */
const hasSame = (values: readonly ProviderRow["value"][], others: readonly ProviderRow["value"][]): boolean => {
    const known = new Set(others);
    return values.length === known.size && values.every((value) => known.has(value));
};
const isSameList = (items: TreeItem[] | undefined, others: TreeItem[] | undefined): boolean =>
    items === others || (items !== undefined && items.length === others?.length && items.every((item, index) => item === others[index]));
const isRow = ({ node }: ProviderRow): boolean => node !== undefined;

/** The rows of a tree of a provider: the kit's tree with Persephone's nodes, icons and dragging. The model has what is loaded, open and selected. */
export class ProviderTree extends MultiTree<ProviderRow> {
    private icons = new WeakMap<ITreeProviderItem, Element>();
    /** The parts of a row that stay the same while its item does, so that a button in it isn't made again at every change. */
    private readonly parts = new WeakMap<ITreeProviderItem, Pick<ProviderRow, "tooltip" | "trailing">>();
    /** A row stays the same object while nothing in it changes. When all do, there is nothing to draw. */
    private readonly rowOfNode = new WeakMap<TreeProviderNode, { row: ProviderRow; key: string }>();
    private topRows: ProviderRow[] = [];
    private readonly rowsOfHref = new Map<string, ProviderRow[]>();
    private expandedPaths = new Set<string>();
    private readonly notePlaces = new WeakMap<Element, Element>();

    public constructor(private readonly owner: ProviderTreeOwner) {
        super({
            compact: true,
            draggable: ({ node }) => owner.canDrag(node!),
            onDragStart: ({ node }, event) => owner.startDrag(node!, event),
            // Onto a row only: the order is that of the provider.
            canDrop: ({ source, target, place, event }) =>
                target?.node !== undefined && place === "inside" && event instanceof DragEvent && owner.acceptsDrag(event, source === this),
            onDrop: ({ target, event }: Drop<ProviderRow>) => owner.drop(target!.node!, event as DragEvent),
            loadItems: ({ node }) => owner.load(node!),
            onSelectedChange: (_values, rows) => owner.changeSelected([...new Set(rows.map(({ node }) => node!.data.href))]),
        });
    }

    /** The whole tree again, after something in it has changed. */
    public show(root: TreeProviderNode, expandedPaths: readonly string[], selectedHrefs: readonly string[]): void {
        this.rowsOfHref.clear();
        const row = this.createRow(root, new Set(), "");
        if (row !== this.topRows[0]) this.topRows = [row];
        this.update({ items: this.topRows, ...this.changes(expandedPaths, selectedHrefs) });
    }

    public showExpanded(expandedPaths: readonly string[], selectedHrefs: readonly string[]): void {
        this.update(this.changes(expandedPaths, selectedHrefs));
    }

    public showSelected(hrefs: readonly string[]): void {
        const selected = this.valuesOf(hrefs);
        if (hasSame(selected, this.selected)) return;
        this.update({ selected });
        // The page has gone to another file: the arrow keys go on from there.
        const index = this.startIndex();
        if (index >= 0) this.activate(index);
    }

    public reveal(href: string): void {
        const [row] = this.rowsOfHref.get(hrefKey(href)) ?? [];
        if (row) this.scrollTo(row.value);
    }

    public expandFolder(href: string): void {
        for (const { value } of this.rowsOfHref.get(hrefKey(href)) ?? []) this.expand(value);
    }

    public collapseFolder(href: string): void {
        for (const { value } of this.rowsOfHref.get(hrefKey(href)) ?? []) this.collapse(value);
    }

    public get shownNodes(): TreeProviderNode[] {
        return this.shown.filter(isRow).map(({ node }) => node!);
    }

    public get markedNode(): TreeProviderNode | undefined {
        return this.keyItem?.node;
    }

    /** Asks for the icons and the parts at the right end again. */
    public refreshIcons(): void {
        this.icons = new WeakMap();
        this.redraw();
    }

    // Rows

    /** An item may be in several folders of links, so its href alone isn't enough for the tree. */
    private createRow(node: TreeProviderNode, used: Set<string>, parent: string): ProviderRow {
        const { data } = node;
        let value = data.href;
        for (let count = 1; used.has(value); count++) value = `${parent}\n${data.href}\n${count}`;
        used.add(value);
        const before = this.rowOfNode.get(node);
        const key = before?.key ?? hrefKey(data.href);
        const isFolder = this.owner.isFolder(node);
        const error = isFolder ? this.owner.errorOf(key) : undefined;
        // Folders are read again whenever something changes in them. That is seen only where there is nothing else to see, or it had failed.
        const loading = isFolder && (!node.items || error !== undefined) && this.owner.isLoading(key);
        const items = isFolder ? node.items?.map((child) => this.createRow(child, used, value)) : undefined;
        let row = before?.row;
        if (!row || row.value !== value || row.loading !== loading || row.error !== error || !isSameList(row.items, items)) {
            row = { ...this.partsOf(node), value, label: data.title, node, hasItems: isFolder, items, loading, error };
            this.rowOfNode.set(node, { row, key });
        }
        const rows = this.rowsOfHref.get(key);
        if (rows) rows.push(row);
        else this.rowsOfHref.set(key, [row]);
        return row;
    }

    private partsOf(node: TreeProviderNode): Pick<ProviderRow, "tooltip" | "trailing"> {
        let parts = this.parts.get(node.data);
        if (!parts) {
            parts = { tooltip: () => this.owner.tooltip(node), trailing: () => this.owner.trailing(node) ?? "" };
            this.parts.set(node.data, parts);
        }
        return parts;
    }

    private valuesOf(hrefs: readonly string[]): ProviderRow["value"][] {
        return hrefs.flatMap((href) => (this.rowsOfHref.get(hrefKey(href)) ?? []).map(({ value }) => value));
    }

    /** What is open and selected, as far as the tree doesn't have it already: mostly the user has just done it there. */
    private changes(expandedPaths: readonly string[], selectedHrefs: readonly string[]): { expanded?: ProviderRow["value"][]; selected?: ProviderRow["value"][] } {
        this.expandedPaths = new Set(expandedPaths.map(hrefKey));
        const expanded = this.valuesOf(expandedPaths);
        const selected = this.valuesOf(selectedHrefs);
        return { ...(!hasSame(expanded, this.expanded) && { expanded }), ...(!hasSame(selected, this.selected) && { selected }) };
    }

    protected override iconOf({ node }: ProviderRow): Element | undefined {
        if (!node) return undefined;
        let icon = this.icons.get(node.data);
        if (!icon) this.icons.set(node.data, (icon = createTreeProviderItemIconElement(node.data)));
        return icon;
    }

    protected override showItem(element: HTMLElement, row: ProviderRow): void {
        super.showItem(element, row);
        element.dataset.name = "tree-row";
        const note = row.node && this.staysOpen(row) ? this.owner.rootNote() : undefined;
        const before = this.notePlaces.get(element);
        if (!note) {
            before?.remove();
            return;
        }
        const place = before ?? document.createElement("span");
        place.className = "tree-row-note";
        place.replaceChildren(note);
        this.notePlaces.set(element, place);
        element.querySelector(".pk-list-label")!.after(place);
    }

    // Opening

    protected override staysOpen({ node }: ProviderRow): boolean {
        return node !== undefined && hrefKey(node.data.href) === hrefKey(this.owner.rootPath());
    }

    protected override expandedChanged(): void {
        const open = this.expanded.map((value) => this.itemWith(value)?.node?.data.href).filter((href) => href !== undefined);
        const keys = new Set(open.map(hrefKey));
        const opened = open.filter((href) => !this.expandedPaths.has(hrefKey(href)));
        const closed = [...this.rowsOfHref].filter(([key, [row]]) => this.expandedPaths.has(key) && !keys.has(key) && row.hasItems).map(([, [row]]) => row.node!.data.href);
        if (opened.length + closed.length > 0) this.owner.changeExpanded(opened, closed);
    }

    // Choosing

    /** Also when it is selected already: the page may show something else by now. */
    protected override pick(index: number, event: MouseEvent | KeyboardEvent): void {
        const row = this.shown[index];
        const adds = event.ctrlKey || event.metaKey || event.shiftKey || event instanceof KeyboardEvent;
        if (this.owner.isMulti() && adds) super.pick(index, event);
        else this.choose(row);
    }

    protected override enter(index: number): void {
        const row = this.shown[index];
        this.choose(row);
        if (this.isBranch(row)) super.open(row);
    }

    private choose(row: ProviderRow): void {
        this.goTo(row);
        this.owner.click(row.node!);
    }

    protected override open(row: ProviderRow): void {
        if (!this.owner.doubleClick(row.node!)) super.open(row);
    }

    protected override selectUpTo(index: number): void {
        if (this.owner.isMulti()) super.selectUpTo(index);
    }

    public override selectAll(): void {
        if (this.owner.isMulti()) super.selectAll();
    }

    protected override startIndex(): number {
        const { selected } = this;
        return this.shown.findLastIndex(({ value }) => selected.includes(value));
    }
}
