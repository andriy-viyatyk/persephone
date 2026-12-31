import { PopoverView } from "../../../uikit/Popover/PopoverView";
import { createPanelElement } from "../../../uikit/Panel/panel-style";
import { createTextElement } from "../../../uikit/Text/text-style";
import { VanillaView } from "../../../uikit/shared/vanilla-view";
import { ButtonView } from "../../../uikit/Button/ButtonView";
import { List, searchWords } from "@persephone-ui/core";
import { nameElement } from "../../../uikit/shared/name-element";
import { t } from "../../../../shared/i18n/t";
import "../../../uikit/Panel/Panel.css";
import "../../../uikit/Text/Text.css";

export type SuggestionsMode = "search" | "navigation";
export interface UrlSuggestionsDropdownProps { anchorEl: Element | null; open: boolean; items: string[]; mode: SuggestionsMode; searchText?: string; hoveredIndex: number; onSelect: (value: string) => void; onClearVisible?: () => void; /** The user has closed it. */ onClose: () => void; }

/** The URL field has the keyboard and filters the entries; the list shows both. */
class UrlList extends List {
    private searched: string[] = [];

    show(urls: string[], searchText: string, index: number): void {
        this.searched = searchWords(searchText);
        this.update({ items: urls.map((url, value) => ({ value, label: url })) });
        if (index === this.active) return;
        this.root.toggleAttribute("data-keys", index >= 0);
        this.activate(index);
        this.scrollTo(index);
    }

    protected override wordsOf(): string[] {
        return this.searched;
    }
}

class SuggestionsContentView extends VanillaView<UrlSuggestionsDropdownProps> {
    private readonly header: HTMLDivElement;
    private readonly headerLabel: HTMLSpanElement;
    private readonly headerSpacer: HTMLDivElement;
    private readonly list: UrlList;
    private clear: ButtonView | undefined;
    public constructor(props: UrlSuggestionsDropdownProps, host: HTMLElement) {
        super(props, host); this.root.dataset.type = "url-suggestions-content";
        this.header = createPanelElement({ name: "url-suggestions-header", direction: "row", align: "center", paddingY: "sm", paddingX: "md" });
        this.headerLabel = createTextElement("", { size: "xs", color: "light" });
        this.headerSpacer = createPanelElement({ flex: true });
        this.header.append(this.headerLabel, this.headerSpacer);
        this.list = nameElement(this.child(new UrlList({
            selectable: false, scrollbar: "always", maxRows: 16, onOpen: (item) => this.props.onSelect(item.label),
        })), "list", "url-suggestions-list");
    }
    protected onMount(): void { this.root.append(this.header, this.list.root); this.list.mount(); this.sync(this.props); }
    protected onUpdate(props: UrlSuggestionsDropdownProps): void { this.sync(props); }
    protected onDispose(): void { if (this.clear) this.releaseChild(this.clear); this.clear = undefined; }
    private sync(props: UrlSuggestionsDropdownProps): void {
        this.list.show(props.items, props.mode === "search" ? props.searchText ?? "" : "", props.hoveredIndex);
        this.headerLabel.textContent = props.mode === "search" ? "Search History" : "Navigation History";
        if (props.mode === "search" && props.onClearVisible) { if (!this.clear) { this.clear = this.child(new ButtonView({ name: "url-suggestions-clear", size: "small", variant: "quiet", children: t("menus.clear"), onClick: props.onClearVisible })); this.header.append(this.clear.root); this.clear.mount(); } else this.clear.update({ name: "url-suggestions-clear", size: "small", variant: "quiet", children: t("menus.clear"), onClick: props.onClearVisible }); } else if (this.clear) { this.releaseChild(this.clear); this.clear = undefined; }
    }
}

export class UrlSuggestionsDropdownView extends VanillaView<UrlSuggestionsDropdownProps> {
    private readonly popover: PopoverView;
    private content: SuggestionsContentView | undefined;
    public constructor(props: UrlSuggestionsDropdownProps) {
        super(props, document.createElement("span"));
        this.root.dataset.type = "url-suggestions";
        this.root.style.display = "contents";
        this.popover = this.child(new PopoverView({
            name: "url-suggestions",
            matchWidth: true,
            takesFocus: false,
            onClose: () => this.props.onClose(),
            view: (host) => this.content = new SuggestionsContentView(this.props, host),
        }));
    }
    protected onMount(): void {
        // A press on it leaves the focus in the URL field.
        this.listen(this.popover.root, "mousedown", (event) => event.preventDefault());
        this.sync(this.props);
    }
    protected onUpdate(props: UrlSuggestionsDropdownProps): void { this.sync(props); }
    protected onDispose(): void { this.content = undefined; }
    private sync(props: UrlSuggestionsDropdownProps): void {
        const { anchorEl } = props;
        if (this.popover.isOpen) this.content?.update(props);
        this.popover.setOpen(props.open && anchorEl !== null && props.items.length > 0, anchorEl ?? undefined);
    }
}
