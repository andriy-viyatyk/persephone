import type { PublishedCatalogEntry } from "../../../../shared/board/published-catalog-projection";
import { publishedBoardIdentity } from "../../../../shared/board/published-catalog-projection";
import { publishedBoards } from "../../../api/boards/published-boards";
import { boardGitCatalog } from "../../../api/boards/board-git-catalog";
import { publishedBoardDisplayText } from "../../../api/boards/published-board-display-text";
import { getActiveLocale } from "../../../../shared/i18n/active-locale";
import { t, untranslated } from "../../../../shared/i18n/t";
import { formatBytes } from "../../../core/utils/format-bytes";
import { BoardScreenshotView } from "../BoardScreenshotView";
import { ButtonView, type ButtonViewProps } from "../../../uikit/Button/ButtonView";
import { ProgressBarView } from "../../../uikit/ProgressBar/ProgressBarView";
import { createPanelElement } from "../../../uikit/Panel/panel-style";
import { createTextElement } from "../../../uikit/Text/text-style";
import { VanillaView, type IOwnedView } from "../../../uikit/shared/vanilla-view";
import type { BoardInfoEditorModel } from "../BoardInfoEditorModel";
import "../../../uikit/Button/Button.css";
import "../../../uikit/Panel/Panel.css";
import "../../../uikit/ProgressBar/ProgressBar.css";
import "../../../uikit/Text/Text.css";

interface Props { model: BoardInfoEditorModel; matches: PublishedCatalogEntry[]; }
type TileStatus =
    | { kind: "idle" }
    | { kind: "installing-git" }
    | { kind: "downloading"; received?: number; total?: number }
    | { kind: "error"; error?: string; conflict?: boolean }
    | { kind: "downloaded" | "registered"; root: string };

function panel(props: Parameters<typeof createPanelElement>[0], ...children: Node[]): HTMLDivElement {
    return createPanelElement(props, children);
}

export class BoardInfoInstallListView extends VanillaView<Props> {
    private readonly dynamicChildren: IOwnedView[] = [];
    constructor(props: Props) { super(props, createPanelElement({ direction: "column", gap: "sm", align: "stretch" })); }
    protected onMount(): void { this.render(); }
    protected onUpdate(): void { this.render(); }
    protected onDispose(): void { this.clearChildren(); }

    private render(): void {
        this.clearChildren();
        this.root.replaceChildren();
        for (const entry of this.props.matches) this.renderTile(entry);
    }

    private renderTile(entry: PublishedCatalogEntry): void {
        const offer = publishedBoards.listEntries().find((item) => publishedBoardIdentity(item.board.sourceKey, item.board.id)
            === publishedBoardIdentity(entry.sourceKey, entry.id));
        const display = publishedBoardDisplayText(entry, getActiveLocale());
        const tile = createPanelElement({ direction: "row", gap: "md", align: "start", border: true,
            borderColor: "default", rounded: "sm", padding: "md" });
        tile.dataset.boardIdentity = publishedBoardIdentity(entry.sourceKey, entry.id);
        if (entry.screenshotUrl) this.add(tile, new BoardScreenshotView({ url: entry.screenshotUrl }));
        const details = createPanelElement({ direction: "column", gap: "sm", align: "stretch", flex: 1, minWidth: 0 });
        const titleParts = [createTextElement(display.name, { bold: true }),
            createTextElement(t("board.versionLabel", { version: offer?.selectedVersion ?? entry.version }), { size: "sm", color: "light" })];
        if (boardGitCatalog.getEnabledSources().length > 1) titleParts.push(createTextElement(entry.sourceDisplayName, { size: "sm", color: "light" }));
        if (entry.archive) titleParts.push(createTextElement(formatBytes(entry.archive.size), { size: "sm", color: "light" }));
        details.append(createPanelElement({ direction: "row", align: "baseline", gap: "sm" }, titleParts));
        if (offer?.selectedMinAppVersion) details.append(createTextElement(t("tools.requiresPersephone", {
            product: untranslated("Persephone"), version: offer.selectedMinAppVersion,
        }), { size: "sm", color: offer.compatible ? "light" : "warning" }));
        if (display.description) details.append(createTextElement(display.description, { size: "sm" }));
        if ((entry.fileMasks?.length ?? 0) > 0) {
            const masks = panel({ direction: "row", align: "center", gap: "xs", wrap: true },
                createTextElement(t("board.filesLabel"), { size: "sm", color: "light" }));
            for (const mask of entry.fileMasks ?? []) masks.append(this.maskChip(mask));
            if ((entry.folderMasks?.length ?? 0) > 0) {
                masks.append(createTextElement(t("board.inLabel"), { size: "sm", color: "light" }));
                for (const mask of entry.folderMasks ?? []) masks.append(this.maskChip(mask));
            }
            details.append(masks);
        }
        if ((entry.folderEditorMasks?.length ?? 0) > 0) {
            const masks = panel({ direction: "row", align: "center", gap: "xs", wrap: true },
                createTextElement(t("dialogs.createBoardFolderLabel"), { size: "sm", color: "light" }));
            for (const mask of entry.folderEditorMasks ?? []) masks.append(this.maskChip(mask));
            details.append(masks);
        }
        this.renderStatus(details, entry);
        tile.append(details);
        this.root.append(tile);
    }

    private renderStatus(details: HTMLElement, entry: PublishedCatalogEntry): void {
        const status = this.tileStatus(entry);
        if (status.kind === "idle") this.add(details, new ButtonView({ name: "board-info-download", variant: "link",
            children: t("board.download"), onClick: () => void this.props.model.installModel.download(entry) }));
        else if (status.kind === "installing-git") {
            this.add(details, new ProgressBarView({ name: "board-info-git-progress", value: undefined }));
            const selected = publishedBoards.listEntries().find((item) => publishedBoardIdentity(item.board.sourceKey, item.board.id)
                === publishedBoardIdentity(entry.sourceKey, entry.id));
            details.append(createTextElement(t("board.installingGitBoard", { version: selected?.selectedVersion ?? entry.version }), { size: "sm", color: "light" }));
        } else if (status.kind === "downloading") {
            const total = status.total ?? entry.archive?.size;
            const downloading = createPanelElement({ direction: "column", gap: "xs", align: "stretch" });
            this.add(downloading, new ProgressBarView({ name: "board-info-progress", value: status.received,
                ...(total !== undefined ? { max: total } : {}) }));
            const progress = panel({ direction: "row", align: "center", gap: "sm" }, createTextElement(
                total !== undefined ? `${formatBytes(status.received ?? 0)} / ${formatBytes(total)}` : formatBytes(status.received ?? 0),
                { size: "sm", color: "light" }));
            this.addButton(progress, { name: "board-info-cancel", size: "sm", variant: "link", children: t("common.cancel"),
                onClick: () => this.props.model.installModel.cancelDownload(entry) });
            downloading.append(progress); details.append(downloading);
        } else if (status.kind === "error") {
            const error = panel({ direction: "column", gap: "xs", align: "stretch" }, createTextElement(
                status.error ?? t("board.downloadFailed"), { size: "sm", color: "danger" }));
            if (!status.conflict) this.addButton(error, { name: "board-info-retry", variant: "link", children: t("menus.retry"),
                onClick: () => void this.props.model.installModel.download(entry) });
            details.append(error);
        } else if (status.kind === "downloaded") {
            const downloaded = panel({ direction: "column", gap: "sm", align: "stretch" },
                createTextElement(t("board.downloadedNotRegistered"), { size: "sm", color: "warning" }),
                createTextElement(status.root, { size: "sm", color: "light" }),
                createTextElement(t("board.askAgentReviewBoard"), { size: "sm", color: "light" }));
            const actions = createPanelElement({ direction: "row", gap: "sm" });
            this.addButton(actions, { name: "board-info-register", variant: "link", children: t("board.registerBoard"), onClick: () => void this.props.model.register(entry) });
            this.addButton(actions, { name: "board-info-delete", variant: "danger", children: t("board.deleteDownload"), onClick: () => void this.props.model.installModel.deleteDownload(entry) });
            downloaded.append(actions); details.append(downloaded);
        } else details.append(createTextElement(t("board.installed"), { size: "sm", color: "success" }));
    }

    private tileStatus(entry: PublishedCatalogEntry): TileStatus {
        const status = this.props.model.installModel.installStateOf(entry);
        if (status.installState === "installing-git") return { kind: "installing-git" };
        if (status.installState === "downloading") return { kind: "downloading", received: status.received, total: status.total };
        if (status.installState === "error") return { kind: "error", error: status.error, conflict: status.conflict };
        if ((status.installState === "registered" || status.installState === "downloaded") && status.root) return { kind: status.installState, root: status.root };
        return { kind: "idle" };
    }

    private maskChip(mask: string): HTMLDivElement {
        return panel({ name: "board-info-mask", direction: "row", align: "center", background: "light",
            border: true, borderColor: "default", rounded: "sm", paddingX: "sm", paddingY: "xs" },
        createTextElement(mask, { size: "sm" }));
    }
    private addButton(parent: HTMLElement, props: ButtonViewProps): ButtonView { return this.add(parent, new ButtonView(props)); }
    private add<T extends IOwnedView & { mount(): HTMLElement }>(parent: HTMLElement, view: T): T {
        const child = this.child(view); this.dynamicChildren.push(child); parent.append(child.root); child.mount(); return child;
    }
    private clearChildren(): void { for (const child of this.dynamicChildren.splice(0)) this.releaseChild(child); }
}
