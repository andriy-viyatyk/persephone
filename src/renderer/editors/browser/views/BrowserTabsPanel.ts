import { ContextMenuEvent } from "../../../api/events/events";
import { nameElement } from "../../../uikit/shared/name-element";
import { VanillaView } from "../../../uikit/shared/vanilla-view";
import { TabList, type TabItem } from "../../../uikit/kit-advanced";
import type { BrowserEditor } from "../BrowserEditor";
import type { BrowserTabData } from "../browser-state";
import { t } from "../../../../shared/i18n/t";

export interface BrowserTabsPanelProps {
    model: BrowserEditor;
    tabs: BrowserTabData[];
    activeTabId: string;
}

/** The inner tabs of a browser page: a panel of the kit with its list of tabs. */
export class BrowserTabsPanelView extends VanillaView<BrowserTabsPanelProps> {
    private readonly list: TabList;

    public constructor(props: BrowserTabsPanelProps) {
        super(props, document.createElement("section"));
        this.root.className = "pk-panel";
        nameElement(this, "panel", "browser-tabs-root");
        this.list = nameElement(this.child(new TabList({
            onChange: (id) => this.props.model.tabs.switchTab(String(id)),
            onClose: ({ value }) => this.props.model.tabs.closeTab(String(value)),
            onMove: (items, { value }) => this.move(String(value), items.findIndex((item) => item.value === value)),
            onAdd: () => { this.props.model.addTab(); },
            addLabel: t("browser.toolbarNewTab"),
            label: t("browser.tabs"),
        })), "tab-list", "browser-tabs-list");
    }

    protected onMount(): void {
        this.show(this.props);
        this.root.append(this.list.root);
        this.list.mount();
        this.listen(this.root, "contextmenu", (event) => this.addMenu(event));
    }

    protected onUpdate(props: BrowserTabsPanelProps): void {
        this.show(props);
    }

    private show({ tabs, activeTabId, model }: BrowserTabsPanelProps): void {
        this.list.update({ items: tabs.map((tab) => toItem(tab, model)), value: activeTabId });
    }

    /** `index` is where the user has dropped it. The tab that is there now is the one that it replaces. */
    private move(id: string, index: number): void {
        const { model, tabs } = this.props;
        const target = tabs[index];
        if (target) model.tabs.moveTab(id, target.id);
    }

    private addMenu(event: MouseEvent): void {
        const id = this.list.itemOf(event)?.value;
        if (id === undefined) return;
        const { model, tabs } = this.props;
        const tabId = String(id);
        const index = tabs.findIndex((tab) => tab.id === tabId);
        ContextMenuEvent.fromNativeEvent(event, "browser-tab").items.push(
            { id: "close-tab", label: t("shell.closeTab"), onClick: () => model.tabs.closeTab(tabId), disabled: tabs.length <= 1 },
            { id: "close-other-tabs", label: t("shell.closeOtherTabs"), onClick: () => model.tabs.closeOtherTabs(tabId), disabled: tabs.length <= 1 },
            { id: "close-tabs-below", label: t("browser.browserTabCloseBelow"), onClick: () => model.tabs.closeTabsBelow(tabId), disabled: index >= tabs.length - 1 },
        );
    }
}

function toItem(tab: BrowserTabData, model: BrowserEditor): TabItem {
    const hasSound = tab.audible || tab.muted;
    return {
        value: tab.id,
        label: tab.pageTitle || tab.url || t("browser.toolbarNewTab"),
        icon: "globe",
        // The picture is drawn by the host renderer, outside the page's session, so a Tor or proxied page must fetch it through
        // that session.
        image: model.network.routeSrc(tab.favicon) ?? undefined,
        group: tab.groupId,
        buttons: hasSound
            ? [{
                icon: tab.muted ? "volume-muted" : "volume",
                label: tab.muted ? t("browser.toolbarUnmuteTab") : t("browser.toolbarMuteTab"),
                onClick: () => model.tabs.toggleMute(tab.id),
            }]
            : undefined,
    };
}
