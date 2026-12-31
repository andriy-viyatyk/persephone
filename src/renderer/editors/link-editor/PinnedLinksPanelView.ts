import { List, type ListItem } from "@persephone-ui/core";
import color from "../../theme/color";
import { createTreeProviderItemIconElement } from "../../components/icons/icon-elements";
import { createPanelElement } from "../../uikit/Panel/panel-style";
import { createIconElement } from "../../uikit/shared/slots";
import { indexAfterDrop } from "../../uikit/shared/list-rows";
import { nameElement } from "../../uikit/shared/name-element";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import { createTextElement } from "../../uikit/Text/text-style";
import { t } from "../../../shared/i18n/t";
import type { LinkItem, LinkSource } from "./linkTypes";
import { FaviconRowTracker } from "./FaviconRowTracker";
import { buildLinkContextMenu, openLinkItem } from "./link-item-actions";
import { createLinkTooltipContent } from "./LinkTooltipView";
import "../../uikit/Panel/Panel.css";
import "../../uikit/Text/Text.css";

interface PinnedRow extends ListItem {
    link: LinkItem;
}

export interface PinnedLinksPanelProps {
    pinnedLinks: LinkItem[];
    model: LinkSource;
    selectedLinkId?: string;
    width?: number;
}

export class PinnedLinksPanelView extends VanillaView<PinnedLinksPanelProps> {
    private readonly list: List<PinnedRow>;
    private readonly faviconTracker: FaviconRowTracker;
    private shownLinks: LinkItem[] | undefined;

    public constructor(props: PinnedLinksPanelProps) {
        const root = createPanelElement({
            name: "pinned-links-panel",
            direction: "column",
            overflow: "hidden",
            minWidth: 100,
            maxWidth: "40%",
            width: props.width,
        });
        super(props, root);
        this.faviconTracker = new FaviconRowTracker(() => {
            if (!this.isDisposed) this.showLinks(this.props.pinnedLinks);
        });

        const header = createPanelElement({
            name: "pinned-links-header",
            align: "center",
            gap: "xs",
            paddingX: "md",
            paddingY: "sm",
            borderBottom: true,
            shrink: false,
        });
        const pin = createIconElement("pin-filled", { width: 14, height: 14 });
        pin.style.color = color.misc.blue;
        header.append(pin, createTextElement(t("links.pinned"), { size: "xs", color: "light" }));

        this.list = nameElement(this.child(new List<PinnedRow>({
            compact: true,
            label: t("links.pinned"),
            onChange: (_id, { link }) => this.props.model.selectLink(link.id),
            onOpen: ({ link }) => openLinkItem(this.props.model, link),
            draggable: true,
            onDrop: ({ item, target, place }) => {
                const from = this.indexOf(item);
                const to = target ? indexAfterDrop(from, this.indexOf(target), place) : this.props.pinnedLinks.length - 1;
                if (from >= 0 && to >= 0 && from !== to) this.props.model.reorderPinnedLink(from, to);
            },
        })), "list", "pinned-links-list");
        root.append(header, this.list.root);
    }

    protected onMount(): void {
        this.list.mount();
        this.listen(this.list.root, "contextmenu", (event) => {
            const link = this.list.itemOf(event)?.link;
            if (link) buildLinkContextMenu(this.props.model, link, { pinned: true })(event);
        });
        this.own(() => this.faviconTracker.dispose());
        this.sync(this.props);
    }

    protected onUpdate(props: PinnedLinksPanelProps): void {
        this.root.style.width = props.width === undefined ? "" : `${props.width}px`;
        this.sync(props);
    }

    private sync({ pinnedLinks, selectedLinkId }: PinnedLinksPanelProps): void {
        this.list.update({ value: selectedLinkId ?? null });
        // A new array comes with every change of the editor, also when its links are the same.
        if (pinnedLinks.length === this.shownLinks?.length && pinnedLinks.every((link, index) => link === this.shownLinks?.[index])) return;
        this.shownLinks = pinnedLinks;
        this.faviconTracker.track(pinnedLinks, () => 0);
        this.showLinks(pinnedLinks);
    }

    private showLinks(links: LinkItem[]): void {
        this.list.update({
            items: links.map((link) => ({
                value: link.id,
                label: link.title || t("links.untitled"),
                icon: createTreeProviderItemIconElement(link),
                tooltip: () => createLinkTooltipContent({ link, imageProxy: this.props.model.imageProxy }),
                link,
            })),
        });
    }

    private indexOf(row: PinnedRow | undefined): number {
        return this.props.pinnedLinks.findIndex((link) => link.id === row?.value);
    }
}
