import { PopoverView } from "../../../uikit/Popover/PopoverView";
import { createPanelElement } from "../../../uikit/Panel/panel-style";
import { createTextElement } from "../../../uikit/Text/text-style";
import { VanillaView } from "../../../uikit/shared/vanilla-view";
import { ButtonView } from "../../../uikit/Button/ButtonView";
import { ListBoxView } from "../../../uikit/ListBox/ListBoxView";
import type { IListBoxItem } from "../../../uikit/ListBox/types";
import { t } from "../../../../shared/i18n/t";
import "../../../uikit/Panel/Panel.css";
import "../../../uikit/Text/Text.css";

export type SuggestionsMode = "search" | "navigation";
export interface UrlSuggestionsDropdownProps { anchorEl: Element | null; open: boolean; items: string[]; mode: SuggestionsMode; searchText?: string; hoveredIndex: number; onHoveredIndexChange: (index: number) => void; onSelect: (value: string) => void; onClearVisible?: () => void; /** The user has closed it. */ onClose: () => void; }

class SuggestionsContentView extends VanillaView<UrlSuggestionsDropdownProps> {
    private readonly header: HTMLDivElement;
    private readonly headerLabel: HTMLSpanElement;
    private readonly headerSpacer: HTMLDivElement;
    private readonly list: ListBoxView<IListBoxItem>;
    private clear: ButtonView | undefined;
    public constructor(props: UrlSuggestionsDropdownProps, host: HTMLElement) {
        super(props, host); this.root.dataset.type = "url-suggestions-content";
        this.header = createPanelElement({ name: "url-suggestions-header", direction: "row", align: "center", paddingY: "sm", paddingX: "md" });
        this.headerLabel = createTextElement("", { size: "xs", color: "light" });
        this.headerSpacer = createPanelElement({ flex: true });
        this.header.append(this.headerLabel, this.headerSpacer);
        this.list = this.child(new ListBoxView<IListBoxItem>(this.listProps(props)));
    }
    protected onMount(): void { this.root.append(this.header, this.list.root); this.list.mount(); this.sync(this.props); }
    protected onUpdate(props: UrlSuggestionsDropdownProps): void { this.sync(props); this.list.update(this.listProps(props)); if (props.hoveredIndex >= 0) this.list.model.scrollToIndex(props.hoveredIndex); }
    protected onDispose(): void { if (this.clear) this.releaseChild(this.clear); this.clear = undefined; }
    private sync(props: UrlSuggestionsDropdownProps): void {
        this.headerLabel.textContent = props.mode === "search" ? "Search History" : "Navigation History";
        if (props.mode === "search" && props.onClearVisible) { if (!this.clear) { this.clear = this.child(new ButtonView({ name: "url-suggestions-clear", size: "small", variant: "quiet", children: t("menus.clear"), onClick: props.onClearVisible })); this.header.append(this.clear.root); this.clear.mount(); } else this.clear.update({ name: "url-suggestions-clear", size: "small", variant: "quiet", children: t("menus.clear"), onClick: props.onClearVisible }); } else if (this.clear) { this.releaseChild(this.clear); this.clear = undefined; }
    }
    private listProps(props: UrlSuggestionsDropdownProps) { return { name: "url-suggestions-list", items: props.items.map((value) => ({ value, label: value })), activeIndex: props.hoveredIndex, onActiveChange: props.onHoveredIndexChange, onChange: (item: IListBoxItem) => props.onSelect(item.value as string), searchText: props.mode === "search" ? props.searchText : undefined, keyboardNav: false, growToHeight: 400 }; }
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
