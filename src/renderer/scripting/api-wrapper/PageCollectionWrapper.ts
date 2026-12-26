import type { PagesModel } from "../../api/pages/PagesModel";
import type { PageModel } from "../../api/pages/PageModel";
import { PageWrapper } from "./PageWrapper";
import { EditorView } from "../../../shared/types";
import type { ILink } from "../../api/types/io.tree";
import type { IAiChild, IAiMember, IAiVisible, IAiVisionDescriptor } from "ai-vision";
import { CompareModeNode } from "../ai-vision/page-compare";
import { markPageAttended, withAgentNavigation } from "../ai-vision/page-attention";
import { LogViewEditorFacade } from "./LogViewEditorFacade";
import { getMcpLogViewEditor, getOrCreateMcpLogViewEditor } from "../../api/mcp/log-view-access";
import type { HubTabInput } from "../../api/types/tools-hub-editor";
import {
    validateBrowserOpenInput,
    validatePipelineOpenInput,
} from "../../api/pages/open-url-validation";
import { choiceRule, validateCallArguments } from "ai-vision";
import type { IAiCallContext, IScriptCallContext } from "../ai-vision/root";
import { isAgentCaller, originOpensAgentPages } from "../script-origin";
import { FileTreeProvider } from "../../content/tree-providers/FileTreeProvider";
import { fpDirname } from "../../core/utils/file-path";
import { pageSourceSession, type SourceSessionRequest } from "../../api/pages/page-source-session";
import { assertValueType } from "../../../shared/value-type";

// AiVision: the kind-level description of this wrapper. Kept next to the members it
// describes so a new method and its descriptor entry land in the same diff.
const PAGES_MEMBERS: readonly IAiMember[] = [
    { name: "all", kind: "property", summary: "Every open page, as an array." },
    { name: "activePage", kind: "property", summary: "The page the user works on, or undefined when no page is open." },
    { name: "popoverPage", kind: "property", summary: "The right-pinned page open in its popover, or undefined. While it is open, page and activePage stay the active work page." },
    { name: "groupedPage", kind: "property", summary: "The page grouped beside the active one, or undefined; reading it creates nothing." },
    { name: "findPage", kind: "method", signature: "findPage(pageId)", summary: "A page by id." },
    { name: "getGroupedPage", kind: "method", signature: "getGroupedPage(withPageId)", summary: "The page grouped with the given page, if any." },
    { name: "isGrouped", kind: "method", signature: "isGrouped(pageId)", summary: "Whether the page is in a side-by-side group." },
    { name: "isLastPage", kind: "method", signature: "isLastPage(pageId?)", summary: "Whether the page is the only one open." },
    {
        name: "openFile", kind: "method", signature: "openFile(filePath) -> page summary",
        summary: "Open a file, or focus it if open. A folder opens a workspace page: an editorless page whose Explorer is rooted there.",
        help: "A workspace page is Persephone's equivalent of a VS Code workspace; there are no workspace files, workspace settings or multi-root workspaces. Several may be open, one folder each; find them by workspaceFolder across pages. To read a folder's entries yourself, use fs.listDir or fs.listDirWithTypes; to open a folder the way an Explorer row does, use openFolder.",
    },
    {
        name: "openFolder", kind: "method", signature: "openFolder(folderPath) -> page summary",
        summary: "Open a folder the way an Explorer row does (Folder View, Git Tree, Mneme, trusted board claims).",
        help: "Throws for a path that is not a directory; use openFile for files.",
    },
    {
        name: "closePage", kind: "method", signature: "closePage(pageId) -> boolean",
        summary: "Close a page; false when closing is refused or the unsaved-changes dialog is cancelled.",
        caution: "a discarded page's changes are lost",
        help: "A modified page, or a private browser page with unsaved downloads, raises a dialog, and the call returns dialog attention while it is open. Answer it with dialogs[i].click(button) or dialogs[i].cancel().",
    },
    { name: "openFileWithDialog", kind: "method", signature: "openFileWithDialog()", summary: "Show the open dialog to the user; returns the chosen page, or nothing when cancelled." },
    { name: "navigatePageTo", kind: "method", signature: "navigatePageTo(pageId, newFilePath, options?: { revealLine, highlightText, forceTextEditor })", summary: "Point an existing page, editorless ones included, at another file. false when cancelled, closed or replaced by a newer navigation." },
    { name: "addEmptyPage", kind: "method", signature: "addEmptyPage()", summary: "New empty text page; returns its page summary." },
    {
        name: "addEditorPage", kind: "method", signature: "addEditorPage(editor, language, title, content?) -> page summary",
        summary: "Create a page with an editor and string content, e.g. (\"grid-json\", \"json\", title, content) for a table; other editors' language and title suffix: addEditorPage.$help.",
        help: "A non-monaco editor needs its language; a structured editor may also need the title suffix its switch button depends on. The editors registry and the pages guide list editor, language and suffix.",
    },
    { name: "addDrawPage", kind: "method", signature: "addDrawPage(dataUrl, title?)", summary: "New drawing page from an image data URL." },
    { name: "openLinks", kind: "method", signature: "openLinks(links: (string | { title, href })[], title?)", summary: "New links page listing the given URLs/paths." },
    { name: "openDiff", kind: "method", signature: "openDiff({ firstPath, secondPath })", summary: "Open two files side by side in compare mode; returns the left page." },
    { name: "compare", kind: "property", node: true, summary: "Compare pairs; enter or exit compare mode." },
    { name: "logView", kind: "property", node: true, summary: "The agent's output channel: show the user text, Markdown, grids, diagrams or progress, or ask a question, with pages.logView.push(...). Use it instead of building a page." },
    { name: "showAboutPage", kind: "method", signature: "showAboutPage()", summary: "Show the About page." },
    { name: "showSettingsPage", kind: "method", signature: "showSettingsPage()", summary: "Show Settings." },
    { name: "showMcpInspectorPage", kind: "method", signature: "showMcpInspectorPage(options?: { url, name, autoConnect })", summary: "Show the MCP inspector page." },
    { name: "showMnemeConfigPage", kind: "method", signature: "showMnemeConfigPage()", summary: "Open the Mneme configuration page." },
    { name: "showToolsHubPage", kind: "method", signature: "showToolsHubPage(options?: { tab: 'editors' | 'search' | 'tools' | 'site-extensions' })", summary: "Show the Tools & Editors hub, optionally on a tab." },
    {
        name: "showBrowserPage", kind: "method", signature: "showBrowserPage(options?: { profileName, incognito, tor, url }) -> page summary",
        summary: "Open a new browser page.",
        help: "profileName comes from settings.browserProfiles; an empty one selects the built-in default. Incognito and Tor pages you open this way are yours to read and drive; the user's own private pages stay blocked. The page is returned before the url loads: wait with pages[\"<id>\"].editor.waitFor(…) before you act. Read its members before you open one: editors[\"browser-view\"].$help.",
    },
    {
        name: "openUrlInBrowserTab", kind: "method", signature: "openUrlInBrowserTab(url, options?: { incognito, profileName, external }) -> string | null",
        summary: "Open a web page or search text in the built-in browser, reusing the active browser page as a new tab; returns the page id BEFORE the document loads.",
        help: "With a browser page active, the URL opens as a new inner tab of that page. An action taken straight away can land on the old document and still report success: first await pages[pageId].editor.waitFor({ selector }) or ({ text }) for content you expect; waitForNavigation() counts only a load that has not finished, so it can time out when the new document loaded before the call. Read pages[pageId].title after the wait. For a URL naming a file, use pages.openUrl.",
    },
    {
        name: "openUrl", kind: "method", signature: "openUrl(url, options?: { editor }) -> page summary",
        summary: "Open a file-like URL through the content pipeline.",
        help: "Rejects empty, malformed, unsupported and non-string hrefs; the pipeline chooses the editor unless options.editor names one. A plain web page or search text goes to openUrlInBrowserTab. Returns nothing when the link opened no page here (the OS browser, a board's link handler): then look in pages.",
    },
    { name: "showPage", kind: "method", signature: "showPage(pageId)", summary: "Activate a page; a right-pinned page opens its popover instead." },
    { name: "openPopover", kind: "method", signature: "openPopover(pageId)", summary: "Show a right-pinned page in its popover." },
    { name: "closePopover", kind: "method", signature: "closePopover()", summary: "Close the popover." },
    { name: "showNext", kind: "method", signature: "showNext()", summary: "Activate the next tab." },
    { name: "showPrevious", kind: "method", signature: "showPrevious()", summary: "Activate the previous tab." },
    { name: "moveTab", kind: "method", signature: "moveTab(fromId, toId)", summary: "Reorder tabs; the locked launch-board tab stays first." },
    { name: "pinTab", kind: "method", signature: 'pinTab(pageId, side?: "left" | "right")', summary: "Pin a tab, on the left by default; not the locked launch-board tab." },
    { name: "unpinTab", kind: "method", signature: "unpinTab(pageId)", summary: "Unpin a tab; not the locked launch-board tab." },
    { name: "group", kind: "method", signature: "group(leftPageId, rightPageId)", summary: "Show two pages side by side." },
    { name: "ungroup", kind: "method", signature: "ungroup(pageId)", summary: "Dissolve a page's side-by-side group." },
];

const PAGES_HELP = `
Index by position (pages[0]) or id (pages["<id>"]); ids are stable while a page is open, positions
change when tabs move.

Page summary: { kind, id, title, editor, language, filePath, modified, pinSide, pinned, active }; when they
apply also workspaceFolder, note (a tab with no editor), loadError, routed (content of a Tor or proxied page:
loads nothing remote by itself) and, on a browser page, profileName, isIncognito, isTor, openedByAgent, url
(not on a page private to the user). A user's session-only page gives kind, id, title, pinSide, pinned and
active only. A method that opens a page, or one of Persephone's own pages (show...Page), returns this
summary, or nothing when no page opened; openUrlInBrowserTab returns the page id. Address the page
afterwards as pages["<id>"].

pages.logView: push("text") adds one log.info line; push([...]) renders Markdown, Mermaid, grids,
code and progress and raises the six input dialog types. push() returns at once with the ids of any
dialogs; the user answers in the page and you read pages.logView.dialogResult(id). Reading
pages.logView never opens a page; push() creates and focuses it. With several windows, use the
intended window's logView.
`;

/**
 * Safe wrapper around PagesModel for script access.
 * Implements the IPageCollection interface from api/types/pages.d.ts.
 *
 * All query methods return PageWrapper instances (not raw EditorModel).
 */
export class PageCollectionWrapper implements IAiVisible {
    constructor(
        private readonly pages: PagesModel,
        private readonly releaseList: Array<() => void>,
        /** The minting script context; its origin decides agent access and agent-opened pages. */
        private readonly callContext: IScriptCallContext,
        /** The page the script runs for, when it has one. */
        private readonly callerPageId?: string,
    ) {}

    /**
     * What this caller's opens ask for. An agent's never inherit "session only" from the focused page (the user
     * may be typing in a private one while it works); a board's carry the privacy and route of the board's own
     * page, and the board cannot say otherwise. The user's own scripts leave it to the safety net.
     */
    get sourceRequest(): SourceSessionRequest {
        const { origin } = this.callContext;
        if (!isAgentCaller(origin)) return undefined;
        if (origin !== "board") return false;
        return pageSourceSession(this.pages.query.findPage(this.callerPageId)) ?? false;
    }

    /** MCP-originated context ("agent"): browser pages opened here are marked as the agent's own. */
    private get openedByAgent(): boolean { return originOpensAgentPages(this.callContext.origin); }

    get aiVision(): IAiVisionDescriptor {
        return {
            kind: "Pages",
            summary: "The open pages (tabs) of this window. Page openers return a page summary { id, title, editor, active, … }; its fields: pages.$help.",
            members: PAGES_MEMBERS,
            help: PAGES_HELP,
            children: () => this.aiChildren(),
            index: (key) => {
                if (typeof key === "number") {
                    const page = this.pages.query.pages[key];
                    markPageAttended(page?.id);
                    return this.all[key];
                }
                return this.findPage(key);
            },
            summarize: () => ({
                kind: "Pages",
                count: this.all.length,
                activePageId: this.pages.query.activePage?.id ?? null,
                popoverPageId: this.pages.popoverPageId ?? null,
            }),
        };
    }

    private aiChildren(): IAiChild[] {
        const activeId = this.pages.query.activePage?.id;
        const popoverId = this.pages.popoverPageId;
        const children: IAiChild[] = [
            { segment: ".compare", kind: this.compare.aiVision.kind, summary: "compare pairs and controls" },
            { segment: ".logView", kind: "LogViewEditor", summary: "output and questions for the user" },
        ];
        children.push(...this.all.map((page, i) => {
            const restricted = page.aiVision.restricted?.();
            const active = page.id === activeId ? " ← active" : "";
            const popover = page.id === popoverId ? " ← popover" : "";
            const pinSide = page.pinSide === "right" ? "right-pinned, " : "";
            // A user's session-only page is listed without title, editor or workspace.
            const hidden = page.sessionRefused;
            const editorId = hidden ? "private" : page.editor.id || "no editor";
            const workspace = !hidden && page.workspaceFolder ? ` — workspace ${page.workspaceFolder}` : "";
            const address = page.listAddress ? ` address=${page.listAddress}` : "";
            return {
                segment: `[${i}]`,
                kind: "Page",
                // A browser page's title is web text: written so that it cannot end the line's title early.
                summary: `${JSON.stringify(hidden ? "Private page" : page.title)} id=${page.id} (${pinSide}${editorId}${page.modified ? ", modified" : ""})${workspace}${address}${active}${popover}`,
                ...(restricted ? { restricted } : {}),
            };
        }));
        return children;
    }

    get compare(): CompareModeNode {
        return new CompareModeNode(this.pages, this.callContext.origin);
    }

    get logView(): LogViewEditorFacade {
        // Reading resolves; only a write creates the page. See LogViewEditorFacade's constructor.
        return new LogViewEditorFacade(getMcpLogViewEditor, "log-view", "Log View", getOrCreateMcpLogViewEditor);
    }

    /** A wrapper for any OPEN page, editor or not. A page whose main editor was
     *  detached is still a tab the user sees, so `undefined` here means "no such page" and
     *  nothing else — it must never mean "this page has no editor". */
    private wrap(page: PageModel): PageWrapper;
    private wrap(page: PageModel | null | undefined): PageWrapper | undefined;
    private wrap(page: PageModel | null | undefined): PageWrapper | undefined {
        if (!page) return undefined;
        return new PageWrapper(page.id, this.releaseList, undefined, this.callContext);
    }

    /** What every opener returns: the wrapper of the page, never the internal model. */
    private async opened(opening: Promise<PageModel | undefined>): Promise<PageWrapper | undefined> {
        return this.wrap(await opening);
    }

    /** A per-call context never replaces the origin this collection was minted with. */
    withCallContext(callContext?: IAiCallContext): PageCollectionWrapper {
        if (callContext === this.callContext) return this;
        return new PageCollectionWrapper(
            this.pages, this.releaseList, { ...callContext, origin: this.callContext.origin }, this.callerPageId,
        );
    }

    // ── Queries ───────────────────────────────────────────────────────

    /** Every open page, in tab order — including one whose editor was closed while the tab
     *  stayed open. Filtering those out is what made the agent's page list disagree with the
     *  user's tab strip, shifted every numeric index past the hidden page, and made
     *  `closePage` refuse an id the user can close with one click. */
    get all(): PageWrapper[] {
        return this.pages.query.pages.map((p) => new PageWrapper(p.id, this.releaseList, undefined, this.callContext));
    }

    get activePage(): PageWrapper | undefined {
        const page = this.pages.query.activePage;
        markPageAttended(page?.id);
        return this.wrap(page);
    }

    get popoverPage(): PageWrapper | undefined {
        const pageId = this.pages.popoverPageId;
        return pageId ? this.findPage(pageId) : undefined;
    }

    get groupedPage(): PageWrapper | undefined {
        return this.wrap(this.pages.query.groupedPage);
    }

    findPage(pageId: string): PageWrapper | undefined {
        const page = this.pages.query.findPage(pageId);
        markPageAttended(page?.id);
        return this.wrap(page);
    }

    getGroupedPage(withPageId: string): PageWrapper | undefined {
        return this.wrap(this.pages.query.getGroupedPage(withPageId));
    }

    isLastPage(pageId?: string): boolean {
        return this.pages.query.isLastPage(pageId);
    }

    isGrouped(pageId: string): boolean {
        return this.pages.query.isGrouped(pageId);
    }

    // ── Lifecycle ─────────────────────────────────────────────────────

    async openFile(filePath: string): Promise<PageWrapper | undefined> {
        const page = await this.pages.openPath(filePath, { sourceSession: this.sourceRequest });
        return this.wrap(page);
    }

    async openFolder(folderPath: string): Promise<PageWrapper | undefined> {
        const provider = new FileTreeProvider(fpDirname(folderPath));
        const stat = await provider.stat(folderPath);
        if (!stat.exists || !stat.isDirectory) {
            throw new Error(
                `pages.openFolder expects an existing directory; use pages.openFile to open a file. Path: ${JSON.stringify(folderPath)}`,
            );
        }
        const page = await this.pages.openPath(provider.getFolderOpenUrl(folderPath), {
            sourceSession: this.sourceRequest,
        });
        return this.wrap(page);
    }

    closePage(pageId: unknown): Promise<boolean> {
        const openPageIds = this.all.map(page => page.id);
        validateCallArguments("pages.closePage", [pageId], [
            choiceRule("pageId", openPageIds, 'pages.closePage("<open-page-id>")', { expectedType: "string" }),
        ]);
        return this.pages.lifecycle.closePage(pageId as string);
    }

    openFileWithDialog(): Promise<PageWrapper | undefined> {
        return this.opened(this.pages.openFileWithDialog());
    }

    navigatePageTo(
        pageId: string,
        newFilePath: string,
        options?: {
            revealLine?: number;
            highlightText?: string;
            forceTextEditor?: boolean;
        },
    ): Promise<boolean> {
        markPageAttended(pageId);
        const sourceSession = this.sourceRequest;
        return this.pages.lifecycle.navigatePageTo(
            pageId, newFilePath, sourceSession ? { ...options, sourceSession } : options,
        );
    }

    addEmptyPage(): PageWrapper {
        const page = this.pages.lifecycle.addEmptyPage({ sourceSession: this.sourceRequest });
        return this.wrap(page);
    }

    addEditorPage(
        editor: EditorView,
        language: string,
        title: string,
        content?: string,
    ): PageWrapper {
        assertValueType("title", title, "string", true);
        assertValueType("content", content, "string", true);
        const page = this.pages.lifecycle.addEditorPage(
            editor, language, title, content, undefined, { sourceSession: this.sourceRequest },
        );
        return this.wrap(page);
    }

    async addDrawPage(dataUrl: string, title?: string): Promise<PageWrapper> {
        const page = await this.pages.lifecycle.addDrawPage(dataUrl, title, { sourceSession: this.sourceRequest });
        return this.wrap(page);
    }

    openLinks(
        links: (ILink | string)[],
        title?: string,
    ): PageWrapper {
        const page = this.pages.lifecycle.openLinks(links, title, { sourceSession: this.sourceRequest });
        return this.wrap(page);
    }

    openDiff(params: {
        firstPath: string;
        secondPath: string;
    }): Promise<PageWrapper | undefined> {
        return this.opened(this.pages.lifecycle.openDiff(params, { sourceSession: this.sourceRequest }));
    }

    showAboutPage(): Promise<PageWrapper | undefined> {
        return this.opened(this.pages.standalonePages.show("about-page"));
    }

    showSettingsPage(): Promise<PageWrapper | undefined> {
        return this.opened(this.pages.standalonePages.show("settings-page"));
    }

    showMcpInspectorPage(options?: { url?: string; name?: string; autoConnect?: boolean }): Promise<PageWrapper | undefined> {
        return this.opened(this.pages.showMcpInspectorPage(options));
    }

    showMnemeConfigPage(): Promise<PageWrapper | undefined> {
        return this.opened(this.pages.standalonePages.show("mneme-config-page"));
    }

    showToolsHubPage(options?: { tab?: HubTabInput }): Promise<PageWrapper | undefined> {
        return this.opened(this.pages.standalonePages.show("tools-hub-page", options));
    }

    showBrowserPage(options?: {
        profileName?: string;
        incognito?: boolean;
        tor?: boolean;
        url?: string;
    }): Promise<PageWrapper | undefined> {
        return this.opened(this.pages.showBrowserPage({ ...options, openedByAgent: this.openedByAgent }));
    }

    openUrlInBrowserTab(
        url: string,
        options?: {
            incognito?: boolean;
            profileName?: string;
            external?: boolean;
        },
    ): Promise<string | undefined> {
        const href = validateBrowserOpenInput(url);
        const internalOptions = {
            ...(options?.incognito !== undefined ? { incognito: options.incognito } : {}),
            ...(options?.profileName !== undefined ? { profileName: options.profileName } : {}),
            ...(options?.external !== undefined ? { external: options.external } : {}),
            ...(this.openedByAgent ? { openedByAgent: true } : {}),
            sourceSession: this.sourceRequest,
        };
        return this.pages.openUrlInBrowserTab(href, internalOptions);
    }

    async openUrl(url: string, options?: { editor?: string }): Promise<PageWrapper | undefined> {
        const href = validatePipelineOpenInput(url);
        if (options !== undefined && (typeof options !== "object" || options === null || Array.isArray(options))) {
            throw new TypeError("pages.openUrl options must be an object with an optional string editor.");
        }
        if (options?.editor !== undefined && typeof options.editor !== "string") {
            throw new TypeError("pages.openUrl options.editor must be a string when provided.");
        }

        return this.opened(this.pages.openHref(href, { editor: options?.editor, sourceSession: this.sourceRequest }));
    }

    // ── Navigation ────────────────────────────────────────────────────

    showPage(pageId: string): void {
        // `pages.navigation.showPage` ignores an id it does not know, so a mistyped or stale page id
        // used to return quietly and leave a different page active — the caller then acted on
        // the wrong page believing it had switched. Refuse instead, and name the ids that exist:
        // a guessed value must never be accepted silently.
        if (!this.pages.query.findPage(pageId)) {
            const known = this.all.map(page => page.id).join(", ");
            throw new Error(
                `No page with id ${JSON.stringify(pageId)}. Open page ids are: ${known || "(none)"}.`,
            );
        }
        markPageAttended(pageId);
        withAgentNavigation(() => this.pages.navigation.showPage(pageId));
    }

    // Suppressed like `showPage`: these reach `pages.navigation.showPage` by another route, so without
    // the wrapper the agent's own tab-stepping would come back to it as an activation event.
    showNext(): void {
        withAgentNavigation(() => this.pages.navigation.showNext());
    }

    showPrevious(): void {
        withAgentNavigation(() => this.pages.navigation.showPrevious());
    }

    openPopover(pageId: string): void {
        this.pages.openPopover(pageId);
    }

    closePopover(): void {
        this.pages.closePopover();
    }

    // ── Layout ────────────────────────────────────────────────────────

    moveTab(fromId: string, toId: string): void {
        this.pages.layout.moveTab(fromId, toId);
    }

    pinTab(pageId: string, side?: "left" | "right"): void {
        this.pages.layout.pinTab(pageId, side);
    }

    unpinTab(pageId: string): void {
        this.pages.layout.unpinTab(pageId);
    }

    group(leftPageId: string, rightPageId: string): void {
        this.pages.layout.group(leftPageId, rightPageId);
    }

    ungroup(pageId: string): void {
        this.pages.layout.ungroup(pageId);
    }
}
