import type { IContentPipe } from "../../api/types/io.pipe";
import type { PageModel } from "../../api/pages/PageModel";
import { IconButtonView } from "../../uikit/IconButton/IconButtonView";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import { PipeStageListView } from "./PipeStageListView";
import "./PageLoadingShellView.css";
import { t } from "../../../shared/i18n/t";
import { pageLoadState, subscribePageLoadState } from "../../api/pages/page-load-state";

export interface PageLoadingShellViewProps {
    page: PageModel;
    onClose: () => void;
    onRetry: () => void;
}

export class PageLoadingShellView extends VanillaView<PageLoadingShellViewProps> {
    private stageList: PipeStageListView | undefined;
    private boundPipe: IContentPipe | null = null;
    private releasePage: (() => void) | undefined;
    private releasePipe: (() => void) | undefined;
    private tile: HTMLElement | undefined;
    private message: HTMLElement | undefined;
    private closeButton: IconButtonView | undefined;
    private actions: HTMLElement | undefined;
    private retryButton: HTMLButtonElement | undefined;

    public constructor(props: PageLoadingShellViewProps) {
        super(props, document.createElement("section"));
        this.root.dataset.type = "page-loading-shell";
        this.root.dataset.name = "page-loading-shell";
        this.root.setAttribute("aria-busy", "true");
    }

    protected onMount(): void {
        this.message = document.createElement("p");
        this.message.dataset.part = "message";
        this.message.setAttribute("aria-live", "polite");
        this.closeButton = this.child(new IconButtonView({
            name: "page-loading-close",
            size: "small",
            icon: "close",
            title: t("menus.closePage"),
            "data-part": "close",
            onClick: () => this.props.onClose(),
        }));
        const actions = document.createElement("div");
        actions.dataset.part = "actions";
        this.actions = actions;
        this.retryButton = document.createElement("button");
        this.retryButton.type = "button";
        this.retryButton.dataset.name = "page-loading-retry";
        this.retryButton.textContent = t("menus.retry");
        this.listen(this.retryButton, "click", () => this.props.onRetry());
        actions.append(this.retryButton);
        this.tile = document.createElement("div");
        this.tile.dataset.part = "tile";
        this.tile.append(this.closeButton.root, this.message, actions);
        this.root.append(this.tile);
        this.closeButton.mount();
        this.releasePage = subscribePageLoadState(this.props.page, () => this.refresh());
        this.refresh();
    }

    protected onUpdate(props: PageLoadingShellViewProps): void {
        this.releasePage?.();
        this.releasePipe?.();
        this.boundPipe = null;
        this.releasePage = subscribePageLoadState(props.page, () => this.refresh());
        this.refresh();
    }

    protected onDispose(): void {
        this.releasePage?.();
        this.releasePipe?.();
        this.releasePage = undefined;
        this.releasePipe = undefined;
    }

    private refresh(): void {
        const state = pageLoadState(this.props.page);
        const editor = this.props.page.mainEditor;
        const host = editor?.contentHost as unknown as { pipe?: IContentPipe } | null | undefined;
        const pipe = host?.pipe ?? editor?.pipe ?? null;
        if (pipe !== this.boundPipe) {
            this.releasePipe?.();
            this.boundPipe = pipe;
            this.releasePipe = pipe?.onStatusChange(() => this.refresh()) ?? undefined;
        }
        if (!this.tile || !this.message || !this.retryButton) return;
        const failed = state.status === "waiting" || state.status === "error" ? state : undefined;
        this.root.dataset.state = failed?.status ?? "loading";
        this.root.setAttribute("aria-busy", String(!failed));
        this.message.textContent = failed
            ? failed.message ?? t("menus.unableToLoadContentPeriod")
            : t("common.loading");
        this.retryButton.hidden = !failed;
        if (this.actions) this.actions.hidden = !failed;
        const stages = pipe?.stages ?? [];
        if (!this.stageList) {
            this.stageList = this.child(new PipeStageListView({ stages, density: "expanded" }));
            this.tile.append(this.stageList.root);
            this.stageList.mount();
        } else {
            this.stageList.update({ stages, density: "expanded" });
        }
    }
}
