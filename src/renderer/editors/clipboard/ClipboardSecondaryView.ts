import { pages } from "../../api/pages";
import { ui } from "../../api/ui";
import { ClipboardHistoryModel } from "../../api/clipboard-history";
import type { ClipboardHistoryItem } from "../../../ipc/clipboard-ipc";
import { errMessage } from "../../../shared/utils";
import { t, untranslated } from "../../../shared/i18n/t";
import { getPlatformFeature } from "../../../shared/platform-features";
import { createFileIconElement, subscribeFileIconElements } from "../../components/icons/icon-elements";
import type { SecondaryViewProps } from "../base/secondary-views/secondary-view-registry";
import {
    createSideBarPanelHeader,
    type SideBarPanelHeaderHandle,
} from "../base/secondary-views/SideBarPanelHeaderView";
import { ButtonView } from "../../uikit/Button/ButtonView";
import { DialogButton, dialogButton } from "../../api/dialogs/dialog-buttons";
import { IconButtonView } from "../../uikit/IconButton/IconButtonView";
import { List, type ListItem, type ListProps } from "@persephone-ui/core";
import { addListMenu } from "../../uikit/shared/list-rows";
import { nameElement } from "../../uikit/shared/name-element";
import { NotificationView } from "../../uikit/Notification/NotificationView";
import { createPanelElement } from "../../uikit/Panel/panel-style";
import { TagView } from "../../uikit/Tag/TagView";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import { createIconElement } from "../../uikit/shared/slots";
import type { MenuItem } from "../../core/events/context-menu";
import type { ClipboardPanelEditor } from "./ClipboardPanelEditorModel";
import { clipboardTimeLabel } from "./clipboard-date";
import "./ClipboardSecondaryView.css";

interface ClipboardListItem extends ListItem {
    clipboardItem: ClipboardHistoryItem;
}

/** One reviews the captured items one key press at a time, so the arrows open an item too. */
class ClipboardList extends List<ClipboardListItem> {
    protected override handleKey(event: KeyboardEvent): boolean {
        const before = this.active;
        const isHandled = super.handleKey(event);
        if (this.active !== before) this.open(this.shown[this.active]);
        return isHandled;
    }
}

interface ClipboardRowControls {
    host: HTMLSpanElement;
    time: TagView;
    copy: IconButtonView;
}

const MAX_PREVIEW_LENGTH = 200;

export default class ClipboardSecondaryView extends VanillaView<SecondaryViewProps<ClipboardPanelEditor>> {
    private readonly historyAvailable = getPlatformFeature("clipboard.history").available;
    private model: ClipboardPanelEditor;
    private readonly clipboardHistory = new ClipboardHistoryModel();
    private header: SideBarPanelHeaderHandle | undefined;
    private headerActions: HTMLDivElement | undefined;
    private closeButton: IconButtonView | undefined;
    private clearButton: ButtonView | undefined;
    private restartButton: ButtonView | undefined;
    private healthBadge: TagView | undefined;
    private unavailableNotification: NotificationView | undefined;
    private notificationHost: HTMLDivElement | undefined;
    private openSettingsButton: ButtonView | undefined;
    private list: ClipboardList | undefined;
    private readonly rowControls = new Map<string, ClipboardRowControls>();
    private rows: ClipboardListItem[] = [];
    private lastClipboardState = this.clipboardHistory.state.get();

    public constructor(props: SecondaryViewProps<ClipboardPanelEditor>) {
        super(props, createPanelElement({
            name: "clipboard-secondary-view",
            direction: "column",
            flex: true,
            minHeight: 0,
            overflow: "hidden",
        }));
        this.model = props.model;
    }

    private get items(): ClipboardHistoryItem[] {
        return this.clipboardHistory.state.get().items;
    }

    private get status() {
        return this.clipboardHistory.state.get().status;
    }

    private get loading(): boolean {
        return this.clipboardHistory.state.get().loading;
    }

    private get restarting(): boolean {
        return this.clipboardHistory.state.get().restarting;
    }

    private get selectedId(): string | undefined {
        return this.clipboardHistory.state.get().selectedId;
    }

    protected onMount(): void {
        this.closeButton = this.child(new IconButtonView({
            name: "clipboard-close",
            size: "small",
            title: t("explorer.closeClipboard"),
            icon: "close",
            onClick: (event) => {
                event.stopPropagation();
                this.model.closeClipboard();
            },
        }));
        this.clearButton = this.child(new ButtonView({
            name: "clipboard-clear",
            size: "small",
            variant: "quiet",
            children: t("menus.clear"),
            onClick: () => { void this.clearHistory(); },
        }));
        this.restartButton = this.child(new ButtonView({
            name: "clipboard-restart",
            size: "small",
            variant: "quiet",
            children: t("explorer.restartClipboard"),
            onClick: () => { void this.restart(); },
        }));
        this.healthBadge = this.child(new TagView({
            name: "clipboard-health",
            label: t("explorer.unavailable"),
            tone: "warning",
        }));
        // Column, not row: the sidebar is narrow, and putting the message beside the
        // button squeezed the notification into a few words per line and pushed the
        // button past the panel edge.
        this.notificationHost = createPanelElement({
            name: "clipboard-notification",
            direction: "column",
            align: "stretch",
            gap: "xs",
            paddingX: "sm",
            paddingY: "xs",
            shrink: false,
        });
        this.openSettingsButton = this.child(new ButtonView({
            name: "clipboard-open-settings",
            size: "small",
            children: t("shell.openQuickSettings"),
            onClick: () => { void pages.standalonePages.show("settings-page").then((): undefined => undefined); },
        }));

        this.list = nameElement(this.child(new ClipboardList({
            compact: true,
            selectable: false, // a click opens; the item that the page shows is marked
            empty: t("explorer.noClipboardHistory"),
            onOpen: this.handleSelection,
        })), "list", "clipboard-history");
        this.own(addListMenu(this.list, (row) => row && this.getContextMenu(row)));
        this.list.root.hidden = !this.historyAvailable;
        this.own(subscribeFileIconElements(() => {
            if (this.isDisposed) return;
            this.rebuildRows();
            this.list?.update(this.listProps());
        }));
        this.root.append(this.notificationHost, this.list.root);
        this.closeButton.mount();
        this.clearButton.mount();
        this.restartButton.mount();
        this.healthBadge.mount();
        this.openSettingsButton.mount();
        this.list.mount();

        this.headerActions = createPanelElement({
            name: "clipboard-header-actions",
            direction: "row",
            align: "center",
            gap: "xs",
            shrink: false,
        });
        this.header = createSideBarPanelHeader({
            headerHost: this.props.headerHost,
            icon: this.props.iconElement,
            title: t("shell.clipboard"),
            actions: this.headerActions,
        });
        this.own(() => this.header?.dispose());

        this.own(this.clipboardHistory.state.subscribe(() => {
            if (this.isDisposed) return;
            const state = this.clipboardHistory.state.get();
            const previous = this.lastClipboardState;
            this.lastClipboardState = state;
            if (state.items !== previous.items) this.rebuildRows();
            if (
                state.items !== previous.items
                || state.status !== previous.status
                || state.historyLoaded !== previous.historyLoaded
                || (!state.loading && state.loading !== previous.loading)
            ) {
                this.updatePresentation();
                return;
            }
            if (state.loading !== previous.loading) {
                this.list?.update(this.listProps());
                return;
            }
            if (state.restarting !== previous.restarting && state.restarting) {
                this.updateHeader(this.props);
                return;
            }
            if (state.selectedId !== previous.selectedId) this.list?.update(this.listProps());
        }));
        this.updatePresentation();
        if (this.historyAvailable) void this.clipboardHistory.startMonitoring();
    }

    protected onUpdate(props: SecondaryViewProps<ClipboardPanelEditor>): void {
        const model = props.model;
        if (model !== this.model) this.model = model;
        this.updatePresentation();
    }

    protected onDispose(): void {
        this.clipboardHistory.stopMonitoring();
        this.header = undefined;
        this.headerActions = undefined;
        this.closeButton = undefined;
        this.clearButton = undefined;
        this.restartButton = undefined;
        this.healthBadge = undefined;
        this.unavailableNotification = undefined;
        this.notificationHost = undefined;
        this.openSettingsButton = undefined;
        this.list = undefined;
        this.rowControls.clear();
    }

    /** Copying an item puts its content back on the clipboard, so the watcher captures it and
     *  the item returns at the top under a NEW id — the old row is gone and selection would be
     *  left pointing at nothing. Follow the content to its new row instead. Only a capture can
     *  honour the request; any other refresh means the copy produced no capture (an excluded
     *  write, a failed one) and the request is dropped rather than left armed for later. */
    private rebuildRows(): void {
        const nextIds = new Set(this.items.map((item) => item.id));
        for (const [id, controls] of this.rowControls) {
            if (nextIds.has(id)) continue;
            this.releaseChild(controls.time);
            this.releaseChild(controls.copy);
            controls.host.remove();
            this.rowControls.delete(id);
        }

        this.rows = this.items.map((item) => {
            const time = clipboardTimeLabel(item.capturedAt);
            let controls = this.rowControls.get(item.id);
            if (!controls) {
                controls = this.createRowControls(item, time);
                this.rowControls.set(item.id, controls);
            } else {
                controls.time.update({
                    name: `clipboard-time-${item.id}`,
                    label: time.badge,
                    title: time.tooltip,
                });
            }
            return {
                value: item.id,
                label: previewLabel(item),
                icon: createFileIconElement({
                    path: iconPathFor(item),
                    width: 16,
                    height: 16,
                }),
                trailing: controls.host,
                clipboardItem: item,
            };
        });
        this.reconcileSelection();
    }

    private createRowControls(
        item: ClipboardHistoryItem,
        time: ReturnType<typeof clipboardTimeLabel>,
    ): ClipboardRowControls {
        const host = document.createElement("span");
        host.dataset.clipboardTrailing = "";
        const timeBadge = this.child(new TagView({
            name: `clipboard-time-${item.id}`,
            label: time.badge,
            title: time.tooltip,
        }));
        const copyButton = this.child(new IconButtonView({
            name: `clipboard-copy-${item.id}`,
            size: "small",
            title: t("menus.copy"),
            icon: "copy",
            onClick: (event) => {
                event.stopPropagation();
                void this.copyItem(item.id);
            },
        }));
        timeBadge.mount();
        copyButton.mount();
        timeBadge.root.dataset.clipboardTime = "";
        copyButton.root.dataset.clipboardCopy = "";
        host.append(timeBadge.root, copyButton.root);
        return { host, time: timeBadge, copy: copyButton };
    }

    private reconcileSelection(): void {
        const selectedIndex = this.rows.findIndex((row) => row.value === this.selectedId);
        if (this.selectedId !== undefined && selectedIndex === -1) {
            this.clipboardHistory.select(undefined);
        }
    }

    private listProps(): ListProps<ClipboardListItem> {
        return {
            items: this.historyAvailable ? this.rows : [],
            value: this.selectedId ?? null,
            loading: this.loading,
        };
    }

    private readonly handleSelection = (row: ClipboardListItem): void => {
        this.clipboardHistory.select(row.clipboardItem.id);
        this.takeListFocus();
        void this.clipboardHistory.open(row.clipboardItem, this.model.page?.id, () => this.takeListFocus());
    };

    /** The list is the keyboard target for as long as the user is browsing it, so every open the
     *  panel itself starts ends with focus back on the list: opening the first item creates the
     *  page's editor, which takes the focus for itself. */
    private takeListFocus(): void {
        if (!this.list || this.isDisposed || this.list.root.contains(document.activeElement)) return;
        this.list.focus();
    }
    private readonly getContextMenu = (row: ClipboardListItem): MenuItem[] => [{
        id: "remove-clipboard-item",
        label: t("common.remove"),
        icon: createIconElement("delete", { width: 14, height: 14 }),
        onClick: () => { void this.removeItem(row.clipboardItem.id); },
    }];

    private async copyItem(id: string): Promise<void> {
        try {
            const copied = await this.clipboardHistory.copy(id);
            if (!copied && !this.isDisposed) {
                void ui.notify(t("explorer.clipboardItemUnavailable"), "error");
            }
        } catch (error: unknown) {
            this.clipboardHistory.clearCopyFollow();
            if (!this.isDisposed) {
                void ui.notify(t("explorer.failedCopyClipboardItem", { error: errMessage(error) }), "error");
            }
        }
    }

    private async removeItem(id: string): Promise<void> {
        const { showConfirmationDialog } = await import("../../api/dialogs/ConfirmationDialog");
        const confirmed = await showConfirmationDialog({
            title: t("explorer.removeClipboardItemTitle"),
            message: t("explorer.removeClipboardItemConfirmation"),
            buttons: [dialogButton(DialogButton.remove), dialogButton(DialogButton.cancel)],
        });
        if (confirmed === DialogButton.cancel || !confirmed) return;
        try {
            await this.clipboardHistory.remove(id);
        } catch (error: unknown) {
            if (!this.isDisposed) {
                void ui.notify(t("explorer.failedRemoveClipboardItem", { error: errMessage(error) }), "error");
            }
        }
    }

    private async clearHistory(): Promise<void> {
        if (this.items.length === 0) return;
        const { showConfirmationDialog } = await import("../../api/dialogs/ConfirmationDialog");
        const confirmed = await showConfirmationDialog({
            title: t("explorer.clearClipboardHistoryTitle"),
            message: t("explorer.clearClipboardHistoryConfirmation"),
            buttons: [dialogButton(DialogButton.clear), dialogButton(DialogButton.cancel)],
        });
        if (confirmed !== DialogButton.clear) return;
        try {
            await this.clipboardHistory.clear();
        } catch (error: unknown) {
            if (!this.isDisposed) {
                void ui.notify(t("explorer.failedClearClipboardHistory", { error: errMessage(error) }), "error");
            }
        }
    }

    private async restart(): Promise<void> {
        if (this.restarting) return;
        const restart = this.clipboardHistory.restart();
        try {
            await restart;
        } catch (error: unknown) {
            if (!this.isDisposed) {
                void ui.notify(errMessage(error, t("explorer.failedRestartClipboardListener")), "error");
            }
        } finally {
            if (!this.isDisposed) this.updateHeader(this.props);
        }
    }

    private updatePresentation(): void {
        this.updateUnavailableNotification();
        this.list?.update(this.listProps());
        this.updateHeader(this.props);
    }

    private updateUnavailableNotification(): void {
        const unavailablePlatform = !this.historyAvailable;
        const disabled = this.historyAvailable && !this.loading && this.isDisabled();
        const unavailable = this.historyAvailable && !disabled && !this.loading && this.items.length === 0 && this.isUnavailable();
        if (!unavailablePlatform && !disabled && !unavailable) {
            this.notificationHost?.replaceChildren();
            return;
        }

        const status = this.status;
        const message = unavailablePlatform
            ? t("explorer.clipboardHistoryUnavailablePlatform")
            : disabled
            ? t("explorer.clipboardHistoryDisabled")
            : status?.error
            ? t("explorer.clipboardListenerUnavailableWithError", { error: status.error })
            : t("explorer.clipboardListenerUnavailableNewItems");
        const type = unavailablePlatform || disabled || status?.health !== "error" ? "warning" : "error";
        if (!this.unavailableNotification) {
            this.unavailableNotification = this.child(new NotificationView({
                name: "clipboard-unavailable",
                type,
                message,
            }));
            this.unavailableNotification.mount();
        } else {
            this.unavailableNotification.update({
                name: "clipboard-unavailable",
                type,
                message,
            });
        }
        this.notificationHost?.replaceChildren(
            this.unavailableNotification.root,
            ...(disabled && this.openSettingsButton ? [this.openSettingsButton.root] : []),
        );
    }

    private updateHeader(props: SecondaryViewProps<ClipboardPanelEditor>): void {
        if (!this.historyAvailable) {
            this.headerActions?.replaceChildren(...(this.closeButton ? [this.closeButton.root] : []));
            this.header?.update({
                headerHost: props.headerHost,
                icon: props.iconElement,
                badge: undefined,
                title: t("shell.clipboard"),
                actions: this.headerActions,
            });
            return;
        }
        const disabled = this.isDisabled();
        const unavailable = !disabled && this.isUnavailable();
        const showHealth = disabled || unavailable;
        const badge = this.healthBadge;
        const status = this.status;
        if (badge) {
            const tone = disabled ? undefined : status?.health === "error" ? "danger" : "warning";
            badge.update({
                name: "clipboard-health",
                label: disabled ? t("explorer.clipboardDisabled") : status?.health === "deaf" ? t("explorer.clipboardDeaf") : t("explorer.clipboardError"),
                tone,
                title: disabled
            ? t("explorer.clipboardHistoryDisabled")
            : status?.error ?? t("explorer.clipboardListenerUnavailable"),
            });
        }
        this.clearButton?.update({
            name: "clipboard-clear",
            size: "small",
            variant: "quiet",
            children: t("menus.clear"),
            disabled: this.items.length === 0,
            onClick: () => { void this.clearHistory(); },
        });
        this.restartButton?.update({
            name: "clipboard-restart",
            size: "small",
            variant: "quiet",
            children: t("explorer.restartClipboard"),
            disabled: this.restarting,
            onClick: () => { void this.restart(); },
        });

        this.headerActions?.replaceChildren(
            ...(props.expanded !== false && this.items.length > 0 && this.clearButton
                ? [this.clearButton.root]
                : []),
            ...(unavailable && this.restartButton ? [this.restartButton.root] : []),
            ...(this.closeButton ? [this.closeButton.root] : []),
        );
        this.header?.update({
            headerHost: props.headerHost,
            icon: props.iconElement,
            badge: showHealth ? this.healthBadge?.root : undefined,
            title: t("shell.clipboard"),
            actions: this.headerActions,
        });
    }

    private isUnavailable(): boolean {
        return this.status?.health === "deaf" || this.status?.health === "error";
    }

    private isDisabled(): boolean {
        return this.status?.enabled === false || this.status?.health === "disabled";
    }

}

function iconPathFor(item: ClipboardHistoryItem): string {
    switch (item.primary) {
        case "image":
            return "clipboard.png";
        case "html":
            return "clipboard.html";
        case "files":
            return "clipboard";
        case "text":
            return "clipboard.txt";
    }
}

function previewLabel(item: ClipboardHistoryItem): string {
    switch (item.primary) {
        case "image":
            return t("explorer.clipboardImage");
        case "html":
            return untranslated("HTML");
        case "files":
            return item.preview;
        case "text": {
            const normalized = item.preview.replace(/\s+/g, " ").trim();
            if (normalized.length <= MAX_PREVIEW_LENGTH) return normalized || t("explorer.clipboardText");
            return `${normalized.slice(0, MAX_PREVIEW_LENGTH - 1)}…`;
        }
    }
}
