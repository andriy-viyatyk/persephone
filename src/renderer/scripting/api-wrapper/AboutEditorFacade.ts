import { ElementEditorFacade } from "./ElementEditorFacade";
import type { IAboutEditor } from "../../api/types/about-editor";
import type { AboutEditor, AboutGuideLocation } from "../../editors/about/AboutEditor";
import { getGuideIndex } from "../../guides";
import type { IAiElementDeclaration, IAiMember, IAiVisible, IAiVisionDescriptor } from "ai-vision";
import type { GuidePage, GuideTreeFolder, GuideTreeNode } from "../../../shared/guides";
import { parseGuideUrl, PERSEPHONE_GUIDE_PREFIX } from "../../../shared/guides/guide-links";
import { errMessage } from "../../../shared/utils";
import { activatePageAndWaitForLayout } from "../ai-vision/page-elements";

export const ABOUT_ELEMENTS: readonly IAiElementDeclaration[] = [
    { name: "about-root", purpose: "Whole About page.", where: "whole page" },
    { name: "about-content", purpose: "Card content: version, runtime, links.", where: "left card" },
    { name: "about-card", purpose: "Left card pane.", where: "left pane" },
    { name: "about-check-updates", purpose: "Check for updates.", where: "lower card" },
    { name: "about-github", purpose: "Open the GitHub repository.", where: "card bottom" },
    { name: "about-report-issue", purpose: "Open the issue tracker.", where: "card bottom, beside GitHub" },
    { name: "about-update-download", purpose: "Download the available update.", where: "update status area" },
    { name: "about-update-whats-new", purpose: "What's New for the update.", where: "update status area" },
    { name: "about-splitter", purpose: "Resize card and guide panes.", where: "between the panes" },
    { name: "about-guide-browser", purpose: "Guide browser: contents or a guide.", where: "right pane" },
    { name: "about-whats-new", purpose: "Inline What's New summary.", where: "contents pane" },
    { name: "about-whats-new-open", purpose: "Open the full What's New guide.", where: "contents pane, beside What's New" },
    { name: "about-resources", purpose: "Resources row.", where: "contents pane, above the tree" },
    { name: "about-resource-repository", purpose: "Repository link.", where: "Resources row" },
    { name: "about-resource-issues", purpose: "Issues link.", where: "Resources row" },
    { name: "about-resource-boards", purpose: "Boards catalogue guide.", where: "Resources row" },
    { name: "about-resource-mcp-setup", purpose: "MCP setup guide.", where: "Resources row, last" },
    { name: "about-show-agent-guides", purpose: "Show agent guides toggle.", where: "contents pane, above the tree" },
    { name: "about-guide-tree", purpose: "Guide tree; a page opens from its title link, not the row.", where: "contents pane" },
    { name: "about-guide-page", purpose: "Selected guide view.", where: "right pane, in guide state" },
    { name: "about-guide-breadcrumbs", purpose: "Guide breadcrumbs.", where: "guide pane top" },
    { name: "about-guide-back", purpose: "Back to the previous location.", where: "guide pane top-left" },
    { name: "about-guide-open-in-tab", purpose: "Open the guide as a Markdown tab.", where: "guide pane top-right" },
    { name: "about-guide-body", purpose: "Rendered guide body.", where: "below the guide header" },
];

const ABOUT_MEMBERS: readonly IAiMember[] = [
    {
        name: "open", kind: "method", signature: "open(path)",
        summary: "Show a guide to the user here, e.g. open(\"editors/grid\"); no tab is created.",
        help: "path: \"editors/grid\", \"editors/grid#filtering\" or a persephone-guide:// URL; find paths under guides. "
            + "A folder path opens its index page (an error lists the folder's pages when it has none). "
            + "Opening an agent-audience guide turns on the Show agent guides toggle, which stays on.",
    },
    { name: "back", kind: "method", signature: "back()", summary: "Go to the previous guide-browser location; throws when history is empty." },
    { name: "current", kind: "property", summary: "Location: { kind: \"contents\" } or { kind: \"guide\", path, fragment? }." },
];

const GUIDE_OPEN_EXAMPLE = 'pages[i].editor.open("editors/grid")';
const GUIDE_INPUT_FORMS = 'Accepted forms are "editors/grid", "editors/grid#filtering", or a canonical guide URL with an optional fragment.';
const GUIDE_DISCOVERY = "Use guides to discover valid guide identities.";
const GUIDE_EXAMPLE = `Example: ${GUIDE_OPEN_EXAMPLE}.`;

const ABOUT_HELP = `To show a guide as an ordinary Markdown tab instead, use pages.openUrl("persephone-guide://<path>").
Guide-state elements (guide page, breadcrumbs, back, open in tab, body) are hidden on the contents pane until open().`;

function displayInput(value: unknown): string {
    if (typeof value === "string") return JSON.stringify(value);
    if (value === null) return "null";
    if (value === undefined) return "undefined";
    return `${typeof value} ${String(value)}`;
}

function invalidGuideInput(value: unknown): Error {
    return new Error(
        `Invalid About guide location ${displayInput(value)}. ${GUIDE_INPUT_FORMS} ${GUIDE_DISCOVERY} ${GUIDE_EXAMPLE}`,
    );
}

function parseAboutGuideInput(value: unknown): { path: string; fragment?: string } {
    if (typeof value !== "string") throw invalidGuideInput(value);

    const normalized = value.startsWith(PERSEPHONE_GUIDE_PREFIX)
        ? value
        : `${PERSEPHONE_GUIDE_PREFIX}${value}`;
    const parsed = parseGuideUrl(normalized);
    if (!parsed || value.includes("?")) throw invalidGuideInput(value);
    return parsed;
}

function findGuideFolder(nodes: readonly GuideTreeNode[], path: string): GuideTreeFolder | undefined {
    for (const node of nodes) {
        if (node.kind !== "folder") continue;
        if (node.path === path) return node;
        const nested = findGuideFolder(node.children, path);
        if (nested) return nested;
    }
    return undefined;
}

function folderPagePaths(folder: GuideTreeFolder): string[] {
    return folder.children.flatMap((node) =>
        node.kind === "page" ? [node.path] : folderPagePaths(node));
}

function unknownGuideError(path: string): Error {
    return new Error(`Unknown About guide ${JSON.stringify(path)}. ${GUIDE_DISCOVERY} ${GUIDE_EXAMPLE}`);
}

function folderWithoutIndexError(path: string, folder: GuideTreeFolder): Error {
    const pages = folderPagePaths(folder);
    return new Error(
        `About guide folder ${JSON.stringify(path)} has no index page. `
        + `Pages in this folder: ${pages.join(", ") || "(none)"}. ${GUIDE_DISCOVERY} ${GUIDE_EXAMPLE}`,
    );
}

export class AboutEditorFacade extends ElementEditorFacade<AboutEditor> implements IAiVisible, IAboutEditor {
    constructor(private readonly editor: AboutEditor, readonly id: "about-view", readonly name: string) {
        super(id, name, ABOUT_ELEMENTS);
        this.setEditor(editor);
    }

    get aiVision(): IAiVisionDescriptor {
        return this.describeEditor({
            kind: "AboutEditor",
            summary: "About page: version card and a guide browser for showing guides to the user.",
            members: ABOUT_MEMBERS,
            identitySummaries: { id: "Editor id: about-view.", name: "Editor display name." },
            identityIndex: 0,
            help: ABOUT_HELP,
            summarize: () => ({
                kind: "AboutEditor",
                id: this.id,
                name: this.name,
                current: this.current,
            }),
        });
    }

    async open(path: string): Promise<void> {
        const parsed = parseAboutGuideInput(path);
        let page: GuidePage | undefined;
        try {
            page = await getGuideIndex().getPage(parsed.path, "all");
        } catch (error) {
            throw new Error(
                `Unable to validate About guide ${JSON.stringify(parsed.path)}: ${errMessage(error)}. `
                + `${GUIDE_DISCOVERY} ${GUIDE_EXAMPLE}`,
                { cause: error },
            );
        }
        if (!page) {
            let tree: readonly GuideTreeNode[];
            try {
                tree = await getGuideIndex().getTree("all");
            } catch (error) {
                throw new Error(
                    `Unable to inspect About guide folder ${JSON.stringify(parsed.path)}: ${errMessage(error)}. `
                    + `${GUIDE_DISCOVERY} ${GUIDE_EXAMPLE}`,
                    { cause: error },
                );
            }
            const folder = findGuideFolder(tree, parsed.path);
            if (!folder) throw unknownGuideError(parsed.path);

            const indexPath = `${parsed.path}/index`;
            try {
                page = await getGuideIndex().getPage(indexPath, "all");
            } catch (error) {
                throw new Error(
                    `Unable to validate About guide folder index ${JSON.stringify(indexPath)}: ${errMessage(error)}. `
                    + `${GUIDE_DISCOVERY} ${GUIDE_EXAMPLE}`,
                    { cause: error },
                );
            }
            if (!page) throw folderWithoutIndexError(parsed.path, folder);
            parsed.path = page.path;
        }

        const pageId = this.requireAttached("open", action =>
            `About action unavailable: cannot ${action} without an About page host.`);
        await activatePageAndWaitForLayout(pageId);
        if (page.audience === "agent" && !this.editor.guideBrowser.showAgentGuides) {
            this.editor.guideBrowser.setShowAgentGuides(true);
        }
        this.editor.guideBrowser.openGuide({
            kind: "guide",
            path: parsed.path,
            ...(parsed.fragment ? { fragment: parsed.fragment } : {}),
        });
    }

    async back(): Promise<void> {
        if (!this.editor.guideBrowser.canGoBack) {
            throw new Error("About guide history is empty; open a guide before calling back().");
        }
        const pageId = this.requireAttached("back", action =>
            `About action unavailable: cannot ${action} without an About page host.`);
        await activatePageAndWaitForLayout(pageId);
        this.editor.guideBrowser.back();
    }

    get current(): AboutGuideLocation {
        const location = this.editor.guideBrowser.currentLocation;
        if (location.kind === "contents") return { kind: "contents" };
        return {
            kind: "guide",
            path: location.path,
            ...(location.fragment ? { fragment: location.fragment } : {}),
        };
    }

}
