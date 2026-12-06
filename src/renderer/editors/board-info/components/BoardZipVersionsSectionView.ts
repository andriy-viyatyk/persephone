import type { PublishedBoardVersion } from "../../../../ipc/api-param-types";
import { compareVersions } from "../../../../shared/version-utils";
import { publishedBoards } from "../../../api/boards/published-boards";
import { ButtonView } from "../../../uikit/Button/ButtonView";
import { ProgressBarView } from "../../../uikit/ProgressBar/ProgressBarView";
import { createPanelElement, type PanelStyleProps } from "../../../uikit/Panel/panel-style";
import { createTextElement as text } from "../../../uikit/Text/text-style";
import { VanillaView } from "../../../uikit/shared/vanilla-view";
import { t, untranslated } from "../../../../shared/i18n/t";
import type { BoardInfoEditorModel, BoardPropsInfo } from "../BoardInfoEditorModel";
import "../../../uikit/Button/Button.css";
import "../../../uikit/Panel/Panel.css";
import "../../../uikit/ProgressBar/ProgressBar.css";
import "../../../uikit/Text/Text.css";

function panel(props: PanelStyleProps, ...children: Node[]): HTMLDivElement {
    return createPanelElement(props, children);
}

export interface BoardZipVersionsSectionProps {
    model: BoardInfoEditorModel;
    info: BoardPropsInfo;
    versions?: PublishedBoardVersion[];
    versionsState?: "idle" | "loading" | "error";
}

export class BoardZipVersionsSectionView extends VanillaView<BoardZipVersionsSectionProps> {
    private readonly dynamicChildren: VanillaView<unknown>[] = [];
    public constructor(props: BoardZipVersionsSectionProps) {
        super(props, panel({ direction: "column", gap: "sm", align: "stretch" }));
    }

    protected onMount(): void { this.render(); }
    protected onUpdate(): void { this.render(); }

    private render(): void {
        for (const child of this.dynamicChildren.splice(0)) this.releaseChild(child);
        this.root.replaceChildren(text(t("board.versions"), { bold: true }));
        if (this.props.versionsState === "loading") {
            const loading = panel({ direction: "column", gap: "xs", align: "stretch" });
            const progress = this.addChild(new ProgressBarView({ name: "board-info-versions-loading" }));
            loading.append(progress.root);
            progress.mount();
            loading.append(text(t("board.loadingVersions"), { size: "sm", color: "light" }));
            this.root.append(loading);
        }
        if (this.props.versionsState === "error") {
            const error = panel({ direction: "row", gap: "sm", align: "center" },
                text(t("board.versionsLoadFailed"), { size: "sm", color: "danger" }));
            const retry = this.addChild(new ButtonView({ name: "board-info-versions-retry", size: "sm", variant: "link",
                children: t("menus.retry"), onClick: () => {
                    const id = this.props.model.state.get().props?.catalogId;
                    if (id) void this.props.model.loadVersions(id);
                } }));
            error.append(retry.root);
            retry.mount();
            this.root.append(error);
        }
        if (this.props.versionsState === "idle" && (this.props.versions?.length ?? 0) === 0) {
            this.root.append(text(t("board.noPublishedVersions"), { size: "sm", color: "light" }));
        }
        if (this.props.versionsState === "idle" && (this.props.versions?.length ?? 0) > 0) {
            const rows = panel({ direction: "column", gap: "xs", align: "stretch" });
            for (const version of this.props.versions ?? []) rows.append(this.renderVersionRow(version));
            this.root.append(rows);
        }
    }

    private renderVersionRow(version: PublishedBoardVersion): HTMLElement {
        const installedVersion = this.props.info.installedVersion;
        const comparison = installedVersion ? compareVersions(installedVersion, version.version) : 1;
        const current = comparison === 0;
        const newer = comparison > 0;
        const compatible = publishedBoards.isCompatible(version.minAppVersion);
        const row = panel({ direction: "row", align: "center", gap: "sm", border: true,
            borderColor: newer && compatible ? "active" : "default", rounded: "sm", paddingX: "md", paddingY: "sm" });
        const details = panel({ direction: "column", flex: 1, minWidth: 0, gap: "xs" });
        const heading = panel({ direction: "row", align: "baseline", gap: "sm", wrap: true },
            text(`${untranslated("v")}${version.version}`, { bold: true }));
        if (version.date) heading.append(text(version.date, { size: "sm", color: "light" }));
        if (current) heading.append(text(t("board.currentVersion"), { size: "sm", color: "success" }));
        details.append(heading);
        if (version.notes) details.append(text(version.notes, { size: "sm" }));
        if (!compatible) details.append(text(t("api.boardVersionRequiresApp", { version: untranslated(version.minAppVersion) }),
            { size: "sm", color: "warning" }));
        row.append(details);
        if (!current) {
            const install = this.addChild(new ButtonView({ name: "board-info-version-install", size: "sm", variant: "link",
                disabled: !compatible, children: newer ? t("shell.update") : t("board.installVersion"),
                onClick: () => void this.props.model.installBoardVersion(version) }));
            row.append(install.root);
            install.mount();
        }
        return row;
    }

    private addChild<T extends VanillaView<unknown>>(view: T): T {
        const child = this.child(view);
        this.dynamicChildren.push(child);
        return child;
    }
}
