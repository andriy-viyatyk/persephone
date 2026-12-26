import { app as electronApp } from "electron";

import type { GuideIndex, GuideTreeFolder, GuideTreeNode, GuideTreePage } from "../../../shared/guides";
import { selectReleaseNotes } from "../../../shared/guides/release-notes";
import { ArgumentValidationError, IAiChild, IAiMember, IAiVisible, IAiVisionDescriptor, numberRule, stringRule, validateCallArguments } from "ai-vision";
import type { GuideEntryKindProbe } from "../../../shared/guides/mounted-source";
import { guideCallPath, guideUrl } from "../../../shared/guides/guide-links";
import { childSegment } from "../../../shared/ai-vision-path";

const NO_LAYOUT_MESSAGE = "This page is a catalogue or API/format reference rather than a screen layout, so it has no ## Layout schema. Screen and editor schemas live in the corresponding pages under guides/screens, guides/editors, or the top-level screen guides.";
const GUIDE_NOT_FOUND_EXAMPLE = 'guides["editors/grid"]';

const GUIDES_MEMBERS: readonly IAiMember[] = [
    { name: "search", kind: "method", signature: "search(query, limit = 10)", summary: "Search guide text; helpSearch searches the live object model instead." },
    { name: "tree", kind: "method", signature: "tree(folder?)", summary: "Every page as path → title, of all guides or of one folder such as \"agents/boards\"." },
    { name: "whatsNew", kind: "property", summary: "Release notes for the running version (what's new); full history: guides[\"whats-new\"]." },
];

const GUIDE_PAGE_MEMBERS: readonly IAiMember[] = [
    { name: "layout", kind: "property", summary: "The page's ## Layout schema; reference pages have none." },
];

const GUIDE_SEARCH_DESCRIPTOR: IAiVisionDescriptor = {
    kind: "GuideSearch",
    summary: "Text search over documentation pages.",
    members: [],
    help: "Hits carry \"call\" (read the page) and \"open\" (its guide URL). For object-model paths use helpSearch.",
};

const SEARCH_ARGUMENTS = [
    stringRule("query", 'guides.search("grid")'),
    numberRule("limit", 'guides.search("grid", 10)', { required: false, minimum: 1 }),
] as const;

const TREE_ARGUMENTS = [stringRule("folder", 'guides.tree("editors")', { required: false })] as const;

export class GuidesNode implements IAiVisible {
    constructor(
        private readonly index: GuideIndex,
        private readonly source: GuideEntryKindProbe,
        private readonly onGuideRead?: (path: string) => void,
    ) {}

    search(...args: unknown[]) {
        const [query, requestedLimit] = validateCallArguments("guides.search", args, SEARCH_ARGUMENTS, { maxArgs: 2 });
        if (!query.trim()) {
            throw new ArgumentValidationError(
                `Invalid argument "query" for guides.search: received ${formatArgument(query)} (string); expected a non-blank string. Example: guides.search("grid")`,
            );
        }
        const limit = requestedLimit ?? 10;
        if (!Number.isFinite(limit) || !Number.isInteger(limit)) {
            throw new ArgumentValidationError(
                `Invalid argument "limit" for guides.search: received ${formatArgument(limit)} (number); expected a finite integer at least 1. Example: guides.search("grid", 10)`,
            );
        }
        return this.index.search(query, limit).then(hits => hits.map(hit => ({
            ...hit,
            call: guideCallPath(hit.pagePath),
            open: guideUrl(hit.pagePath),
        })));
    }

    /** Every page below `folder` (all pages without it) as path → title: small enough to read in one answer. */
    async tree(...args: unknown[]): Promise<Record<string, string>> {
        const [folder] = validateCallArguments("guides.tree", args, TREE_ARGUMENTS, { maxArgs: 1 });
        let nodes = await this.index.getTree();
        if (folder !== undefined) {
            const found = findFolder(nodes, folder);
            if (!found) throw guideNotFound(folder);
            nodes = found.children;
        }
        return Object.fromEntries(pagesBelow(nodes).map(page => [page.path, page.title]));
    }

    get whatsNew(): Promise<string> {
        return this.readWhatsNew();
    }

    get aiVision(): IAiVisionDescriptor {
        return {
            kind: "Guides",
            summary: "How-to documentation tree. Reading a page returns its text for your own use; to SHOW the user a guide, open its guide URL — pages.openUrl(\"persephone-guide://editors/grid\") (Markdown tab) or pages[\"about-page\"].editor.open(\"editors/grid\") (About guide browser) — never copy its text into a new page.",
            members: GUIDES_MEMBERS,
            help: "Search hits carry \"call\" (the path that reads the page) and \"open\" (its guide URL). A tree() key is a page path: guides[\"<key>\"] reads it, persephone-guide://<key> shows it.",
            children: async () => toChildren(await this.index.getTree()),
            index: key => typeof key === "string" ? this.createNode(key) : undefined,
            provide: name => GUIDES_MEMBERS.some(member => member.name === name)
                ? undefined
                : { value: this.createNode(name) },
            summarize: async () => folderValue(undefined, await this.index.getTree()),
        };
    }

    private createNode(path: string): IAiVisible {
        return this.source.getEntryKind(path) === "directory"
            ? new GuideFolderNode(this.index, this.source, path, this.onGuideRead)
            : new GuidePageNode(this.index, path, this.onGuideRead);
    }

    private async readWhatsNew(): Promise<string> {
        const page = await this.index.getPage("whats-new");
        if (!page) return `No release notes are available for Persephone ${electronApp.getVersion()}.`;
        const version = electronApp.getVersion();
        return selectReleaseNotes(page.content, version);
    }
}

Object.defineProperty(GuidesNode.prototype.search, "aiVision", { value: GUIDE_SEARCH_DESCRIPTOR });

class GuideFolderNode implements IAiVisible {
    constructor(
        private readonly index: GuideIndex,
        private readonly source: GuideEntryKindProbe,
        private readonly path: string,
        private readonly onGuideRead?: (path: string) => void,
    ) {}

    get aiVision(): IAiVisionDescriptor {
        return {
            kind: "GuideFolder",
            summary: `Guide folder "${this.path}".`,
            members: [],
            childrenLimit: 30,
            children: async () => toChildren(await this.getChildren()),
            index: key => typeof key === "string" ? this.createNode(joinPath(this.path, key)) : undefined,
            provide: name => ({ value: this.createNode(joinPath(this.path, name)) }),
            summarize: async () => folderValue(this.path, await this.getChildren()),
        };
    }

    private async getChildren(): Promise<readonly GuideTreeNode[]> {
        const tree = await this.index.getTree();
        const folder = findFolder(tree, this.path);
        if (!folder) throw guideNotFound(this.path);
        return folder.children;
    }

    private createNode(path: string): IAiVisible {
        return this.source.getEntryKind(path) === "directory"
            ? new GuideFolderNode(this.index, this.source, path, this.onGuideRead)
            : new GuidePageNode(this.index, path, this.onGuideRead);
    }
}

class GuidePageNode implements IAiVisible {
    constructor(
        private readonly index: GuideIndex,
        private readonly path: string,
        private readonly onGuideRead?: (path: string) => void,
    ) {}

    get layout(): Promise<string> {
        return this.readLayout();
    }

    get aiVision(): IAiVisionDescriptor {
        return {
            kind: "GuidePage",
            summary: `Guide page "${this.path}"; reading it returns its text.`,
            help: `To show it to the user: pages.openUrl("${guideUrl(this.path)}") or pages["about-page"].editor.open("${this.path}"), never a copy of its text.`,
            members: GUIDE_PAGE_MEMBERS,
            summarize: async () => {
                const page = await this.index.getPage(this.path);
                if (!page) throw guideNotFound(this.path);
                this.onGuideRead?.(this.path);
                return page.content;
            },
        };
    }

    private async readLayout(): Promise<string> {
        const page = await this.index.getPage(this.path);
        if (!page) throw guideNotFound(this.path);
        const layout = await this.index.getLayout(this.path);
        return layout ?? NO_LAYOUT_MESSAGE;
    }
}

function toChildren(nodes: readonly GuideTreeNode[]): readonly IAiChild[] {
    return nodes.map(node => ({
        segment: childSegment(node.name),
        kind: node.kind === "folder" ? "GuideFolder" : "GuidePage",
        summary: `${node.kind === "folder" ? `${node.children.length} entries` : `${node.title}: ${node.summary}`}${formatDiagnostics(node)}`,
    }));
}

function formatDiagnostics(node: GuideTreeNode): string {
    const diagnostics = node.kind === "page"
        ? node.editorIdDiagnostics ?? []
        : collectDiagnostics(node.children);
    const uniqueDiagnostics = [...new Set(diagnostics)];
    return uniqueDiagnostics.length ? ` [${uniqueDiagnostics.join(" ")}]` : "";
}

function collectDiagnostics(nodes: readonly GuideTreeNode[]): readonly string[] {
    return nodes.flatMap(node => node.kind === "page"
        ? node.editorIdDiagnostics ?? []
        : collectDiagnostics(node.children));
}

function pagesBelow(nodes: readonly GuideTreeNode[]): readonly GuideTreePage[] {
    return nodes.flatMap(node => node.kind === "page" ? [node] : pagesBelow(node.children));
}

/** The value of `guides` (no path) and of a folder: names only; titles and summaries are in the hint. */
function folderValue(path: string | undefined, nodes: readonly GuideTreeNode[]) {
    const names = (kind: GuideTreeNode["kind"]) => nodes.filter(node => node.kind === kind).map(node => node.name);
    const folders = names("folder");
    return {
        kind: path === undefined ? "Guides" : "GuideFolder",
        ...(path === undefined ? {} : { path }),
        ...(folders.length ? { folders } : {}),
        pages: names("page"),
        read: path === undefined
            ? 'guides["<folder>/<page>"] or guides["<page>"] reads a page. guides.search(query) finds by text; guides.tree() lists every page with its title.'
            : `guides["${path}/<name>"] reads one. guides.tree(${JSON.stringify(path)}) lists every page below with its title.`,
    };
}

function findFolder(nodes: readonly GuideTreeNode[], path: string): GuideTreeFolder | undefined {
    for (const node of nodes) {
        if (node.kind === "folder") {
            if (node.path === path) return node;
            const nested = findFolder(node.children, path);
            if (nested) return nested;
        }
    }
    return undefined;
}

function joinPath(parent: string, child: string): string {
    return `${parent}/${child}`;
}

function guideNotFound(path: string): Error {
    return new Error(`Guide path "${path}" was not found in the current Markdown corpus. Use "guides" to inspect available guides or "${GUIDE_NOT_FOUND_EXAMPLE}".`);
}

function formatArgument(value: unknown): string {
    if (typeof value === "string") return JSON.stringify(value);
    if (typeof value === "number") return String(value);
    try {
        return JSON.stringify(value) ?? String(value);
    } catch {
        return String(value);
    }
}
