import { app } from "../../api/app";
import { publishedBoards } from "../../api/boards/published-boards";
import { shell } from "../../api/shell";
import { mapUpdateResult } from "../../api/shell/map-update-result";
import { guard } from "../../core/utils/guard";
import { createLinkData } from "../../../shared/link-data";
import type { IRuntimeVersions, IUpdateInfo } from "../../api/types/shell";
import rendererEvents from "../../../ipc/renderer/renderer-events";
import type { UpdateCheckResult } from "../../../ipc/api-param-types";
import { AboutEditor } from "./AboutEditor";
import { createPanelElement } from "../../uikit/Panel/panel-style";
import { createTextElement } from "../../uikit/Text/text-style";
import { ButtonView, type ButtonViewProps } from "../../uikit/Button/ButtonView";
import { DividerView } from "../../uikit/Divider/DividerView";
import { Splitter } from "@persephone-ui/core";
import { nameElement } from "../../uikit/shared/name-element";
import { createIconElement } from "../../uikit/shared/slots";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import { t, untranslated } from "../../../shared/i18n/t";
import { AboutGuideBrowserView } from "./AboutGuideBrowserView";
import "./AboutView.css";
import "../../uikit/Divider/Divider.css";

export interface AboutEditorProps {
    model: AboutEditor;
}

const DEFAULT_LEFT_PANE_WIDTH = 400;
const MIN_LEFT_PANE_WIDTH = 280;
const MAX_LEFT_PANE_WIDTH = 600;

export class AboutEditorView extends VanillaView<AboutEditorProps> {
    private model: AboutEditor;
    private runtimeVersions: IRuntimeVersions | null = null;
    private updateResult: IUpdateInfo | null = null;
    private checking = false;
    private availableBoards = 0;
    private alive = false;

    private electronVersion: HTMLSpanElement | undefined;
    private nodeVersion: HTMLSpanElement | undefined;
    private chromeVersion: HTMLSpanElement | undefined;
    private availableBoardsText: HTMLSpanElement | undefined;
    private checkButton: ButtonView | undefined;
    private readonly statusNodes: Node[] = [];
    private readonly statusButtons: ButtonView[] = [];
    private guideBrowser: AboutGuideBrowserView | undefined;

    public constructor(props: AboutEditorProps) {
        const root = createPanelElement({
            name: "about-root",
            direction: "row",
            flex: true,
            overflow: "hidden",
        });
        root.classList.add("about-root");
        root.dataset.pageGround = "";
        super(props, root);
        this.model = props.model;
    }

    protected onMount(): void {
        this.alive = true;
        this.mountContent();

        const updateSubscription = rendererEvents["eUpdateAvailable"].subscribe(
            (result: UpdateCheckResult) => {
                if (!this.alive) return;
                this.updateResult = mapUpdateResult(result);
                this.render();
            },
        );
        this.own(updateSubscription);
        this.own(publishedBoards.subscribeCatalog(() => {
            if (!this.alive) return;
            this.availableBoards = publishedBoards.getCatalog().length;
            this.render();
        }));

        this.availableBoards = publishedBoards.getCatalog().length;
        this.render();

        void shell.version.runtimeVersions().then((versions) => {
            if (!this.alive) return;
            this.runtimeVersions = versions;
            this.render();
        });
        // Pull the cached catalog so the count shows on open (idempotent; no network unless due).
        void publishedBoards.load();
    }

    protected onUpdate(props: AboutEditorProps): void {
        this.model = props.model;
    }

    protected onDispose(): void {
        this.alive = false;
        this.statusButtons.length = 0;
        this.statusNodes.length = 0;
        this.root.replaceChildren();
        this.electronVersion = undefined;
        this.nodeVersion = undefined;
        this.chromeVersion = undefined;
        this.availableBoardsText = undefined;
        this.checkButton = undefined;
        this.statusHost = undefined;
        this.guideBrowser = undefined;
    }

    private mountContent(): void {
        const content = createPanelElement({
            name: "about-content",
            direction: "column",
            align: "center",
            padding: "xxxl",
            width: "100%",
            maxWidth: 400,
            gap: "xl",
        });
        content.classList.add("about-card-content");

        content.append(createPanelElement(
            { width: 64, height: 64, align: "center", justify: "center" },
            [createIconElement("persephone", { width: 64, height: 64 })],
        ));

        content.append(createPanelElement(
            { direction: "column", align: "center", gap: "xs" },
            [
                createTextElement(untranslated("Persephone"), { size: "xxl", bold: true }),
                createTextElement(t("about.version", { version: app.version || "..." }), { color: "light" }),
            ],
        ));

        const firstDivider = this.child(new DividerView({}));
        content.append(firstDivider.root);
        firstDivider.mount();

        const versions = createPanelElement({ direction: "column", gap: "lg", width: "100%" });
        this.electronVersion = this.versionRow(versions, untranslated("Electron"));
        this.nodeVersion = this.versionRow(versions, untranslated("Node.js"));
        this.chromeVersion = this.versionRow(versions, untranslated("Chromium"));
        this.availableBoardsText = this.versionRow(versions, t("about.availableBoards"));
        content.append(versions);

        const secondDivider = this.child(new DividerView({}));
        content.append(secondDivider.root);
        secondDivider.mount();

        const updatePanel = createPanelElement({
            direction: "column",
            align: "center",
            gap: "lg",
            width: "100%",
        });
        this.checkButton = this.child(new ButtonView(this.checkButtonProps()));
        updatePanel.append(this.checkButton.root);
        this.checkButton.mount();
        content.append(updatePanel);
        this.statusHost = updatePanel;

        const thirdDivider = this.child(new DividerView({}));
        content.append(thirdDivider.root);
        thirdDivider.mount();

        const links = createPanelElement({ direction: "row", justify: "center", wrap: true, gap: "lg", width: "100%" });
        const github = this.child(new ButtonView({
            name: "about-github",
            size: "small",
            onClick: () => { void shell.openExternal("https://github.com/andriy-viyatyk/persephone"); },
            children: t("about.githubRepository", { brand: untranslated("GitHub") }),
        }));
        const reportIssue = this.child(new ButtonView({
            name: "about-report-issue",
            size: "small",
            onClick: () => { void shell.openExternal("https://github.com/andriy-viyatyk/persephone/issues"); },
            children: t("about.reportIssue"),
        }));
        links.append(github.root, reportIssue.root);
        github.mount();
        reportIssue.mount();
        content.append(links);

        const leftPane = createPanelElement({
            name: "about-card",
            surface: true,
            direction: "column",
            align: "center",
            justify: "start",
            padding: "xxl",
            flex: `0 0 ${DEFAULT_LEFT_PANE_WIDTH}px`,
            overflow: "auto",
        });
        leftPane.append(content);
        this.root.append(leftPane);

        const splitter = nameElement(this.child(new Splitter({
            size: DEFAULT_LEFT_PANE_WIDTH,
            min: MIN_LEFT_PANE_WIDTH,
            max: MAX_LEFT_PANE_WIDTH,
            minOther: MIN_LEFT_PANE_WIDTH,
        })), "splitter", "about-splitter");
        this.root.append(splitter.root);
        splitter.mount();

        this.guideBrowser = this.child(new AboutGuideBrowserView({ model: this.model }));
        this.guideBrowser.root.classList.add("about-guide-pane", "pk-panel");
        this.root.append(this.guideBrowser.root);
        this.guideBrowser.mount();
    }

    private statusHost: HTMLDivElement | undefined;

    private versionRow(parent: HTMLElement, label: string): HTMLSpanElement {
        const value = createTextElement("...", { size: "md" });
        parent.append(createPanelElement(
            { justify: "between" },
            [createTextElement(label, { size: "md", color: "light" }), value],
        ));
        return value;
    }

    private checkButtonProps(): ButtonViewProps {
        return {
            name: "about-check-updates",
            variant: "primary",
            disabled: this.checking,
            onClick: () => { void this.handleCheckForUpdates(); },
            children: this.checking ? t("about.checkingUpdates") : t("about.checkUpdates"),
        };
    }

    private render(): void {
        const { electronVersion, nodeVersion, chromeVersion, availableBoardsText, checkButton } = this;
        if (!electronVersion || !nodeVersion || !chromeVersion || !availableBoardsText || !checkButton || !this.statusHost) return;
        electronVersion.textContent = this.runtimeVersions?.electron || "...";
        nodeVersion.textContent = this.runtimeVersions?.node || "...";
        chromeVersion.textContent = this.runtimeVersions?.chrome || "...";
        availableBoardsText.textContent = String(this.availableBoards);
        checkButton.update(this.checkButtonProps());
        this.renderUpdateStatus();
    }

    private renderUpdateStatus(): void {
        for (const button of this.statusButtons.splice(0)) this.releaseChild(button);
        for (const node of this.statusNodes.splice(0)) node.parentNode?.removeChild(node);

        if (this.checking) {
            const status = createTextElement(t("about.checkingUpdates"), { size: "md", color: "light" });
            this.statusNodes.push(status);
            this.statusHost.append(status);
            return;
        }
        if (!this.updateResult) return;

        if (this.updateResult.updateAvailable && this.updateResult.releaseVersion && this.updateResult.releaseUrl) {
            const { releaseVersion, releaseUrl, downloadUrl } = this.updateResult;
            const status = createTextElement(t("about.newVersionAvailable", { version: releaseVersion }), {
                size: "md",
                color: "warning",
            });
            const actions = createPanelElement({ justify: "center", wrap: true, gap: "lg" });
            const download = this.child(new ButtonView({
                name: "about-update-download",
                size: "small",
                onClick: () => { void shell.openExternal(downloadUrl ?? releaseUrl); },
                children: downloadUrl ? t("board.download") : t("about.openReleasePage"),
            }));
            const whatsNew = this.child(new ButtonView({
                name: "about-update-whats-new",
                size: "small",
                onClick: () => {
                    void guard("Failed to open What's New", () =>
                        app.events.openRawLink.sendAsync(
                            createLinkData("persephone-guide://whats-new"),
                        ),
                    );
                },
                children: t("about.whatsNew"),
            }));
            this.statusButtons.push(download, whatsNew);
            actions.append(download.root, whatsNew.root);
            download.mount();
            whatsNew.mount();
            this.statusNodes.push(status, actions);
            this.statusHost.append(status, actions);
            return;
        }

        const status = createTextElement(t("about.upToDate"), { size: "md", color: "success" });
        this.statusNodes.push(status);
        this.statusHost.append(status);
    }

    private async handleCheckForUpdates(): Promise<void> {
        this.checking = true;
        this.render();
        try {
            const [result] = await Promise.all([
                shell.version.checkForUpdates(true),
                publishedBoards.refresh().catch(() => {}),
            ]);
            if (this.alive) {
                this.updateResult = result;
                this.render();
            }
        } finally {
            if (this.alive) {
                this.checking = false;
                this.render();
            }
        }
    }
}
