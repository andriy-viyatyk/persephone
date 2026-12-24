import type { DownloadEntry } from "../../../../ipc/api-param-types";
import { downloads, downloadsInScope } from "../../../api/downloads";
import { t } from "../../../../shared/i18n/t";
import { TComponentState } from "../../../core/state/state";
import { formatBytes } from "../../../core/utils/format";
import { ButtonView } from "../../../uikit/Button/ButtonView";
import "../../../uikit/Button/Button.css";
import { IconButtonView } from "../../../uikit/IconButton/IconButtonView";
import { PopoverView } from "../../../uikit/Popover/PopoverView";
import { createPanelElement } from "../../../uikit/Panel/panel-style";
import { SpacerView } from "../../../uikit/Spacer/SpacerView";
import { createTextElement } from "../../../uikit/Text/text-style";
import { attachTooltip, type TooltipAttachment } from "../../../uikit/Tooltip/attach-tooltip";
import { VanillaView } from "../../../uikit/shared/vanilla-view";
import color from "../../../theme/color";
import { WindowsIcon } from "../../../theme/language-icons";
import { createIconElement } from "../../../uikit/shared/slots";
import { canOpenInPersephone, openInPersephone } from "../../../content/open-in-persephone";
import { pages } from "../../../api/pages";
import { pageSourceSession, type SourceSession } from "../../../api/pages/page-source-session";
import {
    closePopper,
    showPopper,
    visiblePoppers,
} from "../../../api/dialogs/dialogs-state";
import { TPopperModel } from "../../../api/dialogs/dialog-types";
import type { DialogViewProps } from "../../../api/dialogs/dialog-view-registry";
import { registerDialogView } from "../../../api/dialogs/dialog-view-registry";

/** What a file opened from the popup inherits: the owner page's record, or an unknown route for a routed entry. */
function downloadSource(entry: DownloadEntry, privateOwnerId: string | undefined): SourceSession | undefined {
    const owner = privateOwnerId ? pageSourceSession(pages.query.findPage(privateOwnerId)) : undefined;
    if (owner) return owner;
    if (!privateOwnerId && !entry.routed) return undefined;
    return {
        ...(privateOwnerId ? { privacy: "user" as const } : {}),
        ...(entry.routed ? { route: "unknown" as const } : {}),
    };
}

// =============================================================================
// Module-private model
// =============================================================================

const defaultDownloadsPopupState = {} as Record<string, never>;
type DownloadsPopupState = typeof defaultDownloadsPopupState;

class DownloadsPopupModel extends TPopperModel<DownloadsPopupState, void> {
    /** The private browser page whose downloads this popup lists; undefined lists normal downloads. */
    privateOwnerId: string | undefined;
}

// =============================================================================
// Module-private view (registered with the vanilla Poppers registry)
// =============================================================================

const downloadsPopupId = Symbol("DownloadsPopup");
const ignoreSelector = "[data-downloads-button]";
const popupOffset: [number, number] = [0, 4];

interface DownloadItemResources {
    readonly buttons: Array<ButtonView | IconButtonView>;
    readonly tooltip: TooltipAttachment;
    /** Everything except progress; a row is rebuilt only when this changes. */
    readonly shapeKey: string;
    readonly statusText: HTMLElement;
    readonly progressFill: HTMLDivElement | undefined;
}

function rowShapeKey(entry: DownloadEntry): string {
    return JSON.stringify([entry.id, entry.filename, entry.status, entry.savePath ?? "", entry.error ?? "", entry.canSaveAgain ?? false]);
}

function downloadProgress(entry: DownloadEntry): number {
    return entry.totalBytes > 0 ? Math.min(1, entry.receivedBytes / entry.totalBytes) : 0;
}

function downloadStatusText(entry: DownloadEntry): string {
    const { status, receivedBytes, totalBytes } = entry;
    return status === "downloading"
        ? `${formatBytes(receivedBytes)} / ${totalBytes > 0 ? formatBytes(totalBytes) : "?"}`
        : status === "awaitingPath"
            ? t("browser.downloadsWaitingForPath")
            : status === "completed"
            ? formatBytes(totalBytes)
            : status === "cancelled"
                ? t("browser.downloadsCancelled")
                : t("browser.downloadsFailed");
}

class DownloadsPopupContentView extends VanillaView<undefined> {
    private headerPanel: HTMLDivElement | undefined;
    private listPanel: HTMLDivElement | undefined;
    private clearButton: ButtonView | undefined;
    private itemResources: DownloadItemResources[] = [];

    public constructor(host: HTMLElement, private readonly privateOwnerId: string | undefined) {
        // The content view adopts the popover host so its body and list remain direct children of
        // the floating root. PopoverFloatingView owns the host's root attributes and must remain
        // the only writer of those attributes.
        super(undefined, host);
    }

    private readonly clearCompleted = (): void => { void downloads.clearCompleted(this.privateOwnerId); };

    protected onMount(): void {
        const headerPanel = createPanelElement({
            name: "downloads-popup-header",
            direction: "row",
            align: "center",
            paddingX: "lg",
            paddingY: "md",
            borderBottom: true,
        });
        const spacerView = this.child(new SpacerView({}));
        headerPanel.append(
            createTextElement(t("browser.downloadsTitle"), { size: "md", bold: true }),
            spacerView.root,
        );

        const listPanel = createPanelElement({
            name: "downloads-list",
            direction: "column",
            overflowY: "auto",
            maxHeight: 400,
        });
        const bodyPanel = createPanelElement(
            { name: "downloads-popup-body", direction: "column", width: 320 },
            [headerPanel, listPanel],
        );
        this.root.append(bodyPanel);
        spacerView.mount();

        this.headerPanel = headerPanel;
        this.listPanel = listPanel;
        this.own(() => this.disposeItemResources());
        this.bind(
            downloads.state,
            (state) => downloadsInScope(state.downloads, this.privateOwnerId),
            (downloadEntries) => this.renderDownloads(downloadEntries),
        );
    }

    private renderDownloads(downloadEntries: DownloadEntry[]): void {
        const hasCompleted = downloadEntries.some((entry) =>
            entry.status === "completed" || (entry.status === "failed" && !entry.canSaveAgain) || entry.status === "cancelled");
        this.syncClearButton(hasCompleted);
        // Progress events arrive every half second; rebuilding the rows each time replaced the
        // Cancel button under the pointer, so a click could be lost. Update progress in place.
        if (this.updateRowsInPlace(downloadEntries)) return;
        this.disposeItemResources();

        const listPanel = this.listPanel;
        if (!listPanel) return;

        if (downloadEntries.length === 0) {
            listPanel.replaceChildren(createPanelElement(
                { paddingY: "xxl", paddingX: "lg", align: "center", justify: "center" },
                [createTextElement(t("browser.downloadsEmpty"), { size: "md", color: "light" })],
            ));
            return;
        }

        downloadEntries.forEach((entry, index) => {
            const item = this.createDownloadItem(
                entry,
                index < downloadEntries.length - 1,
            );
            listPanel.append(item.element);
            this.itemResources.push(item.resources);
        });
    }

    private updateRowsInPlace(downloadEntries: DownloadEntry[]): boolean {
        const rows = this.itemResources;
        if (rows.length === 0 || rows.length !== downloadEntries.length) return false;
        if (downloadEntries.some((entry, index) => rows[index].shapeKey !== rowShapeKey(entry))) return false;
        downloadEntries.forEach((entry, index) => {
            const row = rows[index];
            row.statusText.textContent = downloadStatusText(entry);
            if (row.progressFill) row.progressFill.style.width = `${downloadProgress(entry) * 100}%`;
        });
        return true;
    }

    private syncClearButton(hasCompleted: boolean): void {
        const headerPanel = this.headerPanel;
        if (!headerPanel) return;

        if (hasCompleted && !this.clearButton) {
            const clearButton = this.child(new ButtonView({
                name: "downloads-clear",
                size: "sm",
                variant: "ghost",
                onClick: this.clearCompleted,
                children: t("dialogs.buttonClear"),
            }));
            clearButton.mount();
            headerPanel.append(clearButton.root);
            this.clearButton = clearButton;
            return;
        }

        if (!hasCompleted && this.clearButton) {
            const clearButton = this.clearButton;
            this.clearButton = undefined;
            this.releaseChild(clearButton);
        }
    }

    private createDownloadItem(
        entry: DownloadEntry,
        showBorder: boolean,
    ): { element: HTMLDivElement; resources: DownloadItemResources } {
        const { id, filename, status, error } = entry;
        const isDownloading = status === "downloading";

        const filenamePanel = createPanelElement({ flex: true, overflow: "hidden" });
        filenamePanel.append(createTextElement(filename, { truncate: true, size: "md" }));
        const tooltip = attachTooltip(filenamePanel, {
            content: entry.savePath || filename,
        });

        const statusText = createTextElement(downloadStatusText(entry), { size: "sm", color: "light", nowrap: true });
        const statusPanel = createPanelElement({ direction: "row", align: "center", gap: "md" }, [
            filenamePanel,
            statusText,
        ]);
        const itemPanel = createPanelElement({
            direction: "column",
            paddingY: "md",
            paddingX: "lg",
            gap: "sm",
            borderBottom: showBorder || undefined,
        }, [statusPanel]);

        let progressFill: HTMLDivElement | undefined;
        if (isDownloading) {
            const progressBar = this.createProgressBar(downloadProgress(entry));
            progressFill = progressBar.fill;
            itemPanel.append(progressBar.track);
        }
        if (error && status === "failed") {
            itemPanel.append(createTextElement(error, { size: "sm", color: "error" }));
        }

        const buttonsPanel = createPanelElement({ direction: "row", gap: "sm" });
        const buttons: Array<ButtonView | IconButtonView> = [];
        const addButton = <T extends ButtonView | IconButtonView>(button: T): void => {
            const ownedButton = this.child(button);
            ownedButton.mount();
            buttonsPanel.append(ownedButton.root);
            buttons.push(ownedButton);
        };

        if (isDownloading) {
            addButton(new ButtonView({
                name: "downloads-cancel",
                size: "sm",
                variant: "ghost",
                onClick: () => { void downloads.cancelDownload(id); },
                children: t("common.cancel"),
            }));
        }
        if (status === "completed") {
            // A file type Persephone has an editor or board for gets an "Open in Persephone" button;
            // every completed download can also be handed to the Windows default application.
            const savePath = entry.savePath;
            if (savePath && canOpenInPersephone(savePath)) {
                addButton(new ButtonView({
                    name: "downloads-open",
                    size: "sm",
                    variant: "ghost",
                    title: t("browser.downloadsOpenInPersephone"),
                    icon: createOpenIconPair(createIconElement("persephone")),
                    onClick: () => {
                        closeDownloadsPopup();
                        void openInPersephone(savePath, downloadSource(entry, this.privateOwnerId));
                    },
                }));
            }
            addButton(new ButtonView({
                name: "downloads-open-default-app",
                size: "sm",
                variant: "ghost",
                title: t("browser.downloadsOpenInDefaultApp"),
                icon: createOpenIconPair(WindowsIcon.createElement()),
                onClick: () => { void downloads.openDownload(id); },
            }));
            addButton(new IconButtonView({
                name: "downloads-show-in-folder",
                size: "sm",
                title: t("browser.downloadsShowInFolder"),
                icon: "folder-open",
                onClick: () => { void downloads.showInFolder(id); },
            }));
        }
        if (entry.canSaveAgain) {
            addButton(new ButtonView({
                name: "downloads-save-again",
                size: "sm",
                variant: "ghost",
                onClick: () => { void downloads.saveAgain(id); },
                children: t("browser.downloadsSaveAgain"),
            }));
        }
        if (status === "failed" || status === "cancelled") {
            addButton(new IconButtonView({
                name: "downloads-dismiss",
                size: "sm",
                title: t("browser.downloadsDismiss"),
                icon: "close",
                onClick: entry.canSaveAgain ? () => { void downloads.discardDownload(id); } : () => { void downloads.removeDownload(id); },
            }));
        }
        itemPanel.append(buttonsPanel);

        return {
            element: itemPanel,
            resources: { buttons, tooltip, shapeKey: rowShapeKey(entry), statusText, progressFill },
        };
    }

    private createProgressBar(progress: number): { track: HTMLDivElement; fill: HTMLDivElement } {
        const track = document.createElement("div");
        track.style.height = "3px";
        track.style.borderRadius = "2px";
        track.style.backgroundColor = color.border.light;
        track.style.overflow = "hidden";

        const fill = document.createElement("div");
        fill.style.height = "100%";
        fill.style.width = `${progress * 100}%`;
        fill.style.backgroundColor = color.border.active;
        fill.style.borderRadius = "2px";
        fill.style.transition = "width 0.3s ease";
        track.append(fill);
        return { track, fill };
    }

    private disposeItemResources(): void {
        const resources = this.itemResources;
        this.itemResources = [];
        this.listPanel?.replaceChildren();
        resources.forEach(({ buttons, tooltip }) => {
            tooltip.dispose();
            buttons.forEach((button) => this.releaseChild(button));
        });
    }
}

class DownloadsPopupView extends VanillaView<DialogViewProps> {
    private readonly model: DownloadsPopupModel;

    public constructor(props: DialogViewProps) {
        super(props, document.createElement("div"));
        this.root.style.display = "contents";
        this.model = props.model as DownloadsPopupModel;
    }

    protected onMount(): void {
        const popoverView = this.child(new PopoverView({
            name: "downloads-popup",
            open: true,
            ...this.model.position,
            outsideClickIgnoreSelector: ignoreSelector,
            onClose: () => { void this.model.close(); },
            contentView: (host) => new DownloadsPopupContentView(host, this.model.privateOwnerId),
        }));
        popoverView.mount();
    }
}

registerDialogView(downloadsPopupId, DownloadsPopupView);

// =============================================================================
// Public imperative API
// =============================================================================

/**
 * Open the downloads popup anchored to the given element. Resolves when the popup
 * closes (click-outside, Escape, or explicit `closeDownloadsPopup()`). No-op if
 * the popup is already open. `privateOwnerId` (an incognito or Tor page's id) lists
 * only that page's downloads; without it the popup lists normal downloads.
 */
export const showDownloadsPopup = async (anchor: Element, privateOwnerId?: string): Promise<void> => {
    if (isDownloadsPopupOpen()) return;
    const state = new TComponentState(defaultDownloadsPopupState);
    const model = new DownloadsPopupModel(state);
    model.privateOwnerId = privateOwnerId;
    model.position = {
        elementRef: anchor,
        placement: "bottom-end",
        offset: popupOffset,
    };
    await showPopper<void>({ viewId: downloadsPopupId, model });
};

/** Close the downloads popup if it is currently open. */
export const closeDownloadsPopup = (): void => {
    closePopper(downloadsPopupId);
};

/** Whether the downloads popup is currently open. */
export const isDownloadsPopupOpen = (): boolean =>
    visiblePoppers().some((p) => p.viewId === downloadsPopupId);

// =============================================================================
// Module-private helpers
// =============================================================================

/** A target icon followed by the "open" arrow, packed tighter than the button's own icon/label
 *  gap so the pair reads as one glyph. Built fresh per button: a DOM icon node is single-use. */
function createOpenIconPair(targetIcon: Element): HTMLSpanElement {
    const pair = document.createElement("span");
    pair.style.display = "inline-flex";
    pair.style.alignItems = "center";
    pair.style.gap = "1px";
    pair.append(targetIcon, createIconElement("open-link"));
    return pair;
}
