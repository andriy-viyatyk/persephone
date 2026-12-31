import { app } from "../../api/app";
import { shell } from "../../api/shell";
import { getGuideIndex, getGuidePage } from "../../guides";
import type { GuideTreeNode } from "../../../shared/guides";
import { selectReleaseNotes } from "../../../shared/guides/release-notes";
import { guard } from "../../core/utils/guard";
import { ButtonView } from "../../uikit/Button/ButtonView";
import { CheckboxView } from "../../uikit/Checkbox/CheckboxView";
import { createPanelElement } from "../../uikit/Panel/panel-style";
import { createTextElement } from "../../uikit/Text/text-style";
import { Tree, type TreeItem } from "@persephone-ui/core";
import { nameElement } from "../../uikit/shared/name-element";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import { AboutEditor, type AboutGuideLocation } from "./AboutEditor";
import { AboutGuidePageView } from "./AboutGuidePageView";
import { t, untranslated } from "../../../shared/i18n/t";
import "./AboutView.css";

interface AboutGuideBrowserProps {
    model: AboutEditor;
}

interface GuideRow extends TreeItem {
    node: GuideTreeNode;
}

/** A row of a guide is selected with a click; its title is a link that opens it, as Enter and a double click do. */
class GuideTree extends Tree<GuideRow> {
    protected override pick(index: number, event: MouseEvent | KeyboardEvent): void {
        super.pick(index, event);
        const isOnTitle = event instanceof MouseEvent && event.target instanceof Element && event.target.closest(".pk-list-label");
        const row = this.shown[index];
        if (isOnTitle && row.node.kind === "page") this.open(row);
    }

    protected override showItem(element: HTMLElement, row: GuideRow): void {
        super.showItem(element, row);
        element.toggleAttribute("data-page", row.node.kind === "page");
    }
}

function stripInlineMarkdown(value: string): string {
    return value
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
        .replace(/\[([^\]]+)\]\[[^\]]*\]/g, "$1")
        .replace(/`([^`]+)`/g, "$1")
        .replace(/\*\*(.*?)\*\*/g, "$1")
        .replace(/__(.*?)__/g, "$1")
        .replace(/~~(.*?)~~/g, "$1")
        .replace(/\*([^*]+)\*/g, "$1")
        .replace(/_([^_]+)_/g, "$1")
        .trim();
}

function projectReleaseNotes(notes: string): Node[] {
    const lines = notes.split(/\r?\n/);
    const projected: Node[] = [];
    let subsectionActive = false;
    let bulletCount = 0;

    const flushSubsection = (): void => {
        subsectionActive = false;
        bulletCount = 0;
    };

    for (const line of lines) {
        if (/^## Version\s/.test(line)) {
            flushSubsection();
            projected.push(createTextElement(stripInlineMarkdown(line.replace(/^##\s+/, "")), {
                size: "md",
                bold: true,
            }));
            continue;
        }
        if (/^###\s+/.test(line)) {
            flushSubsection();
            projected.push(createTextElement(stripInlineMarkdown(line.replace(/^###\s+/, "")), {
                size: "sm",
                bold: true,
            }));
            subsectionActive = true;
            continue;
        }
        if (subsectionActive && /^\s*[-*+]\s+/.test(line) && bulletCount < 3) {
            const bullet = createTextElement(`• ${stripInlineMarkdown(line.replace(/^\s*[-*+]\s+/, ""))}`, {
                size: "sm",
                color: "light",
                preWrap: true,
            });
            bullet.classList.add("about-release-bullet");
            projected.push(bullet);
            bulletCount += 1;
        }
    }
    flushSubsection();

    if (projected.length === 0 && notes.trim()) {
        projected.push(createTextElement(stripInlineMarkdown(notes), { size: "sm", color: "light" }));
    }
    return projected;
}

function createGuideRows(nodes: readonly GuideTreeNode[]): GuideRow[] {
    return nodes.map((node) => node.kind === "folder"
        ? { value: node.path, label: node.name, node, items: createGuideRows(node.children) }
        : { value: node.path, label: node.title, node, tooltip: node.summary, trailing: node.summary });
}

export class AboutGuideBrowserView extends VanillaView<AboutGuideBrowserProps> {
    private readonly model: AboutEditor;
    private alive = false;
    private loading = false;
    private loadGeneration = 0;
    private loadedShowAgentGuides: boolean | undefined;
    private guideItems: GuideRow[] = [];
    private releaseNotes = "";

    private contentsHost: HTMLDivElement | undefined;
    private guidePageMount: HTMLDivElement | undefined;
    private releaseNotesText: HTMLDivElement | undefined;
    private tree: GuideTree | undefined;
    private showAgentGuidesToggle: CheckboxView | undefined;
    private guidePage: AboutGuidePageView | undefined;

    public constructor(props: AboutGuideBrowserProps) {
        super(props, createPanelElement({
            name: "about-guide-browser",
            direction: "column",
            flex: true,
            minWidth: 0,
            minHeight: 0,
            overflow: "auto",
        }));
        this.model = props.model;
        this.root.classList.add("about-guide-browser-root");
    }

    public get currentLocation(): AboutGuideLocation {
        return this.model.guideBrowser.currentLocation;
    }

    public get canGoBack(): boolean {
        return this.model.guideBrowser.canGoBack;
    }

    public get guidePageHost(): HTMLDivElement {
        if (!this.guidePageMount) {
            throw new Error("The About guide page mount is not available before mount().");
        }
        return this.guidePageMount;
    }

    public back(): void {
        this.model.guideBrowser.back();
    }

    public async openGuide(path: string, fragment?: string): Promise<void> {
        const filter = this.model.guideBrowser.showAgentGuides ? "all" : "user";
        const page = await guard("Failed to open guide", () => getGuideIndex().getPage(path, filter));
        if (!page || !this.alive) return;
        this.model.guideBrowser.openGuide({
            kind: "guide",
            path,
            ...(fragment ? { fragment } : {}),
        });
    }

    protected onMount(): void {
        this.alive = true;
        this.mountContents();
        this.guidePageMount = createPanelElement({
            name: "about-guide-page",
            direction: "column",
            flex: true,
            minWidth: 0,
            minHeight: 0,
        });
        this.guidePageMount.classList.add("about-guide-page");
        this.root.append(this.guidePageMount);
        this.guidePage = this.child(new AboutGuidePageView({
            browser: this.model.guideBrowser,
            openGuide: (path, fragment) => this.openGuide(path, fragment),
            back: () => this.back(),
        }));
        this.guidePageMount.append(this.guidePage.root);
        this.guidePage.mount();

        this.ownSubscription(this.model.guideBrowser.subscribe(this.handleBrowserStateChange));
        this.applyLocation();
        void this.loadContents();
    }

    protected onDispose(): void {
        this.alive = false;
        this.loadGeneration += 1;
        this.root.replaceChildren();
        this.contentsHost = undefined;
        this.guidePageMount = undefined;
        this.releaseNotesText = undefined;
        this.tree = undefined;
        this.showAgentGuidesToggle = undefined;
        this.guidePage = undefined;
    }

    private mountContents(): void {
        this.contentsHost = createPanelElement({
            direction: "column",
            flex: true,
            minWidth: 0,
            minHeight: 0,
            padding: "xxl",
            gap: "xl",
        });
        this.contentsHost.classList.add("about-guide-contents");

        const whatsNew = createPanelElement({
            name: "about-whats-new",
            direction: "column",
            gap: "md",
            shrink: false,
        });
        whatsNew.append(createTextElement(t("about.whatsNew"), { size: "lg", bold: true }));
        this.releaseNotesText = document.createElement("div");
        this.releaseNotesText.classList.add("about-release-notes");
        whatsNew.append(this.releaseNotesText);
        const openWhatsNew = this.child(new ButtonView({
            name: "about-whats-new-open",
            size: "small",
            onClick: () => { void this.openGuide("whats-new"); },
            children: t("about.viewFullWhatsNew"),
        }));
        whatsNew.append(openWhatsNew.root);
        openWhatsNew.mount();

        const resources = createPanelElement({
            name: "about-resources",
            direction: "row",
            align: "center",
            gap: "md",
            wrap: true,
            shrink: false,
        });
        resources.append(createTextElement(t("about.resources"), { size: "lg", bold: true }));
        const resourceActions = createPanelElement({
            direction: "row",
            wrap: true,
            gap: "lg",
            align: "center",
            minWidth: 0,
        });
        this.appendResourceButton(resourceActions, "about-resource-repository", t("about.repository"), () => {
            void guard("Failed to open repository", () => shell.openExternal("https://github.com/andriy-viyatyk/persephone"));
        });
        this.appendResourceButton(resourceActions, "about-resource-issues", t("about.issues"), () => {
            void guard("Failed to open issues", () => shell.openExternal("https://github.com/andriy-viyatyk/persephone/issues"));
        });
        this.appendResourceButton(resourceActions, "about-resource-boards", t("about.boardsCatalogue"), () => {
            void this.openGuide("boards/index");
        });
        this.appendResourceButton(resourceActions, "about-resource-mcp-setup", t("about.mcpSetup", { protocol: untranslated("MCP") }), () => {
            void this.openGuide("mcp-setup/index");
        });
        resources.append(resourceActions);

        const treeSection = createPanelElement({
            direction: "column",
            flex: true,
            minWidth: 0,
            minHeight: 0,
            gap: "md",
        });
        this.showAgentGuidesToggle = this.child(new CheckboxView({
            name: "about-show-agent-guides",
            checked: this.model.guideBrowser.showAgentGuides,
            onChange: (checked) => { this.model.guideBrowser.setShowAgentGuides(checked); },
            children: t("about.showAgentGuides"),
        }));
        treeSection.append(this.showAgentGuidesToggle.root);
        this.showAgentGuidesToggle.mount();

        this.tree = nameElement(this.child(new GuideTree({
            empty: t("about.noGuides"),
            onOpen: ({ node }) => { void this.openGuide(node.path); },
        })), "tree", "about-guide-tree");
        treeSection.append(this.tree.mount());

        this.contentsHost.append(whatsNew, resources, treeSection);
        this.root.append(this.contentsHost);
    }

    private appendResourceButton(
        parent: HTMLElement,
        name: string,
        label: string,
        onClick: () => void,
    ): void {
        const button = this.child(new ButtonView({
            name,
            size: "small",
            onClick,
            children: label,
        }));
        parent.append(button.root);
        button.mount();
    }

    private readonly handleBrowserStateChange = (): void => {
        if (!this.alive) return;
        this.showAgentGuidesToggle?.update({
            name: "about-show-agent-guides",
            checked: this.model.guideBrowser.showAgentGuides,
            onChange: (checked) => { this.model.guideBrowser.setShowAgentGuides(checked); },
            children: t("about.showAgentGuides"),
        });
        this.applyLocation();
        if (this.loadedShowAgentGuides !== this.model.guideBrowser.showAgentGuides) {
            void this.loadContents();
        }
    };

    private applyLocation(): void {
        const isGuide = this.model.guideBrowser.currentLocation.kind === "guide";
        if (this.contentsHost) this.contentsHost.hidden = isGuide;
        if (this.guidePageMount) this.guidePageMount.hidden = !isGuide;
    }

    private async loadContents(): Promise<void> {
        const showAgentGuides = this.model.guideBrowser.showAgentGuides;
        const generation = ++this.loadGeneration;
        this.loadedShowAgentGuides = showAgentGuides;
        this.loading = true;
        this.guideItems = [];
        this.releaseNotes = "";
        this.updateContentsProjection();

        const filter = showAgentGuides ? "all" : "user";
        const result = await guard("Failed to load guide browser", async () => {
            const [nodes, whatsNew] = await Promise.all([
                getGuideIndex().getTree(filter),
                getGuidePage("whats-new"),
            ]);
            return { nodes, whatsNew };
        });
        if (this.alive && generation === this.loadGeneration && result) {
            this.guideItems = createGuideRows(result.nodes);
            this.releaseNotes = selectReleaseNotes(
                result.whatsNew?.content ?? "",
                app.version || "...",
                { includeUpcoming: import.meta.env.DEV || showAgentGuides },
            );
        }
        if (!this.alive || generation !== this.loadGeneration) return;
        this.loading = false;
        this.updateContentsProjection();
    }

    private updateContentsProjection(): void {
        this.releaseNotesText?.replaceChildren(...projectReleaseNotes(this.releaseNotes));
        this.tree?.update({ items: this.guideItems, loading: this.loading });
    }
}
