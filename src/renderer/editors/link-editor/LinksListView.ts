import { List, searchWords, type ListItem, type RowAlign } from "@persephone-ui/core";
import type { ILink } from "../../api/types/io.tree";
import { createTreeProviderItemIconElement } from "../../components/icons/icon-elements";
import { TraitTypeId, setTraitDragData } from "../../core/traits";
import { pointsToFolder } from "../../core/traits/linkTraits";
import { nameElement } from "../../uikit/shared/name-element";
import { createIconElement } from "../../uikit/shared/slots";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import type { IconName } from "../../theme/icon-registry";
import { linkAsItem } from "./link-collection";
import { createLinkTooltipContent } from "./LinkTooltipView";
import type { LinksListProps } from "./LinksList";
import { FaviconRowTracker } from "./FaviconRowTracker";
import { t } from "../../../shared/i18n/t";
import "./LinksList.css";

const ROW_HEIGHT = 24;

const defaultGetId = (link: ILink): string => link.id ?? link.href;

interface LinkRow extends ListItem {
    link: ILink;
    /** A row that goes up: no buttons, menu, drag or selection. */
    isParent: boolean;
    /** What its trailing part was made for. */
    trailingKey: string;
}

/** The rows. What is selected, and what a click does with it, is up to who shows them. */
class LinkRows extends List<LinkRow> {
    private readonly owner: () => LinksListProps;
    private readonly icons = new WeakMap<ILink, Element>();

    public constructor(owner: () => LinksListProps) {
        super({
            rowHeight: ROW_HEIGHT,
            draggable: (row) => !row.isParent && Boolean(owner().dragSourceId),
            onDragStart: (row, event) => this.startDrag(row, event),
        });
        this.owner = owner;
    }

    public showLinks(links: ILink[], rowOf: (link: ILink) => LinkRow): void {
        this.update({ items: links.map(rowOf) });
    }

    /** Draws the rows again, those of `links` with a new icon. */
    public refresh(links: ILink[]): void {
        for (const link of links) this.icons.delete(link);
        this.redraw();
    }

    protected override iconOf({ link }: LinkRow): Element {
        let icon = this.icons.get(link);
        if (!icon) this.icons.set(link, (icon = createTreeProviderItemIconElement(link)));
        return icon;
    }

    /** The links are filtered already, also by what isn't in the title; the words are only marked. */
    protected override wordsOf(): string[] {
        return searchWords(this.owner().searchText ?? "");
    }

    protected override find(): LinkRow[] {
        return this.props.items ?? [];
    }

    protected override pick(index: number, event?: MouseEvent | KeyboardEvent): void {
        this.owner().onSelect?.(this.shown[index].link, event instanceof MouseEvent ? event : undefined);
    }

    protected override enter(index: number): void {
        this.open(this.shown[index]);
    }

    protected override open({ link }: LinkRow): void {
        const { onDoubleClick, onEdit } = this.owner();
        if (onDoubleClick) onDoubleClick(link);
        else onEdit?.(link);
    }

    protected override showItem(element: HTMLElement, { link, isParent }: LinkRow): void {
        const { getId = defaultGetId, selectedIds, selectedId, dropTargetId } = this.owner();
        const id = getId(link);
        const isSelected = !isParent && (selectedIds ? selectedIds.has(id) : id === selectedId);
        element.dataset.name = "link-row";
        element.setAttribute("aria-selected", String(isSelected));
        element.toggleAttribute("data-folder", pointsToFolder(link));
        if (dropTargetId && id === dropTargetId) element.dataset.drop = "inside";
    }

    private startDrag({ link }: LinkRow, event: DragEvent): void {
        const { onDragStartOverride, dragSourceId } = this.owner();
        event.stopPropagation();
        if (!event.dataTransfer || onDragStartOverride?.(link, event)) return;
        event.dataTransfer.clearData("text/plain"); // a text would be put into an editor that it is dropped on
        setTraitDragData(event.dataTransfer, TraitTypeId.ILink, {
            items: [linkAsItem(link)],
            sourceId: typeof dragSourceId === "function" ? dragSourceId() : dragSourceId,
        });
    }
}

export class LinksListView extends VanillaView<LinksListProps> {
    private readonly rows: LinkRows;
    private readonly faviconTracker: FaviconRowTracker;
    private readonly rowOfLink = new WeakMap<ILink, LinkRow>();
    private trackedLinks: ILink[] | undefined;

    public constructor(props: LinksListProps) {
        const holder: { view?: LinksListView } = {};
        const rows = new LinkRows(() => holder.view?.props ?? props);
        super(props, rows.root);
        holder.view = this;
        this.rows = nameElement(this.child(rows), "list", "links-list");
        this.faviconTracker = new FaviconRowTracker((indexes) => {
            if (!this.isDisposed) this.rows.refresh(indexes.map((index) => this.props.links[index]).filter(Boolean));
        });
        this.own(() => this.faviconTracker.dispose());
        this.own(() => this.props.onGridModel?.(null));
    }

    protected onMount(): void {
        this.rows.mount();
        this.listen(this.root, "contextmenu", (event) => {
            const row = this.rows.itemOf(event);
            if (row && !row.isParent) this.props.onContextMenu?.(event, row.link);
        });
        this.listen(this.root, "dragenter", (event) => this.forwardDrag(this.props.onItemDragEnter, event));
        this.listen(this.root, "dragover", (event) => this.forwardDrag(this.props.onItemDragOver, event));
        this.listen(this.root, "dragleave", (event) => this.forwardDrag(this.props.onItemDragLeave, event));
        this.listen(this.root, "drop", (event) => this.forwardDrag(this.props.onItemDrop, event));
        this.sync(this.props);
        this.props.onGridModel?.({
            update: () => this.rows.refresh([]),
            scrollToRow: async (index: number, align?: RowAlign) => this.scrollToIndex(index, align),
        });
    }

    protected onUpdate(props: LinksListProps): void {
        this.sync(props);
    }

    private sync(props: LinksListProps): void {
        if (props.links !== this.trackedLinks) {
            this.faviconTracker.track(props.links, (index) => index);
            this.trackedLinks = props.links;
        }
        this.rows.showLinks(props.links, (link) => this.rowOf(link));
    }

    private scrollToIndex(index: number, align?: RowAlign): void {
        const link = this.props.links[index];
        if (link) this.rows.scrollTo(this.rowOf(link).value, align);
    }

    /** The same one for the same link, so that a row keeps its buttons while something else changes. */
    private rowOf(link: ILink): LinkRow {
        const { parentRow, getId = defaultGetId, getAdditionalIcon, onEdit, onDelete } = this.props;
        const isParent = link === parentRow;
        const additionalIcon = getAdditionalIcon?.(link);
        const trailingKey = [additionalIcon, !isParent && onEdit && "edit", !isParent && onDelete && "delete"].join();
        const known = this.rowOfLink.get(link);
        if (known?.trailingKey === trailingKey && known.isParent === isParent) return known;
        const row: LinkRow = {
            // The folder above may also be a row of its own.
            value: isParent ? `..${getId(link)}` : getId(link),
            label: link.title || t("links.untitled"),
            tooltip: () => createLinkTooltipContent({
                link,
                allTags: this.props.allTags,
                onToggleTag: this.props.onToggleTag,
                imageProxy: this.props.imageProxy,
            }),
            trailing: () => this.trailingOf(link, isParent, additionalIcon),
            link,
            isParent,
            trailingKey,
        };
        this.rowOfLink.set(link, row);
        return row;
    }

    private trailingOf(link: ILink, isParent: boolean, additionalIcon: IconName | undefined): Element | string {
        const { onEdit, onDelete } = this.props;
        const parts: Element[] = [];
        if (onEdit && !isParent) {
            parts.push(this.button("link-row-edit", "rename", t("links.edit"), link, () => this.props.onEdit?.(link)));
        }
        if (onDelete && !isParent) {
            parts.push(this.button("link-row-delete", "delete", t("menus.delete"), link, (event) => this.props.onDelete?.(link, event.ctrlKey)));
        }
        if (additionalIcon) parts.push(createIconElement(additionalIcon)); // last: it stands at the edge, also while the buttons are hidden
        if (parts.length === 0) return "";
        const actions = document.createElement("span");
        actions.className = "link-row-actions";
        actions.append(...parts);
        return actions;
    }

    private button(name: string, icon: IconName, title: string, link: ILink, onClick: (event: MouseEvent) => void): HTMLButtonElement {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "pk-icon-button";
        button.dataset.name = name;
        button.title = title;
        button.setAttribute("aria-label", title);
        button.append(createIconElement(icon));
        button.addEventListener("click", (event) => {
            event.stopPropagation();
            this.props.onSelect?.(link);
            onClick(event);
        });
        return button;
    }

    private forwardDrag(handler: LinksListProps["onItemDrop"], event: DragEvent): void {
        const row = handler && this.rows.itemOf(event);
        if (row) handler(row.link, event);
    }
}
