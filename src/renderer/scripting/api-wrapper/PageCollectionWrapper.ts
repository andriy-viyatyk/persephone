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
import type { HubTab } from "../../api/types/tools-hub-editor";
import {
    validateBrowserOpenInput,
    validatePipelineOpenInput,
} from "../../api/pages/open-url-validation";
import { choiceRule, validateCallArguments } from "ai-vision";
import type { IAiCallContext } from "../ai-vision/root";
import { FileTreeProvider } from "../../content/tree-providers/FileTreeProvider";
import { fpDirname } from "../../core/utils/file-path";
import { EditorId } from "../../../shared/editor-ids";
import { editorCatalog } from "../../editors/base/editor-catalog";

// AiVision: the kind-level description of this wrapper. Kept next to the members it
// describes so a new method and its descriptor entry land in the same diff.
const PAGES_MEMBERS: readonly IAiMember[] = [
    { name: "all", kind: "property", summary: "Every open page as an array (index by position)." },
    { name: "activePage", kind: "property", summary: "The page the user works on, or nothing when no page is open. A right-pinned popover does not change it." },
    { name: "popoverPage", kind: "property", summary: "The right-pinned page currently open in a popover, or undefined." },
    { name: "groupedPage", kind: "property", summary: "The page grouped beside the active one, if any." },
    { name: "findPage", kind: "method", signature: "findPage(pageId: string)", summary: "A page by id." },
    { name: "getGroupedPage", kind: "method", signature: "getGroupedPage(withPageId: string)", summary: "The page grouped with the given page, if any." },
    { name: "isGrouped", kind: "method", signature: "isGrouped(pageId: string)", summary: "Whether the page is part of a side-by-side group." },
    { name: "isLastPage", kind: "method", signature: "isLastPage(pageId?: string)", summary: "Whether the page is the only one open." },
    { name: "openFile", kind: "method", signature: "openFile(filePath: string) -> { kind, id, title, editor, language, filePath, modified, pinSide, pinned, active, workspaceFolder?, note?, profileName?, isIncognito?, isTor?, openedByAgent?, url? }", summary: "Find and open a file path from disk in a new page (or focus it if already open); returns a page summary. Address it afterward as pages[<id>]. workspaceFolder is optional; note applies to workspace or no-editor pages, and profileName, isIncognito, isTor, openedByAgent, and permitted url are conditional browser fields. A FOLDER is valid too and is not an error: it opens an empty page whose Explorer panel is rooted at that folder; that page is Persephone's equivalent of opening a VS Code workspace, for browsing the tree." },
    { name: "openFolder", kind: "method", signature: "openFolder(folderPath: string) -> { kind, id, title, editor, language, filePath, modified, pinSide, pinned, active, workspaceFolder?, note?, profileName?, isIncognito?, isTor?, openedByAgent?, url? }", summary: "Open a directory through the same Explorer folder routing used for Folder View, Git Tree, Mneme, and trusted board claims; returns the resolved page summary, or throws for a non-directory and points to pages.openFile for opening files." },
    { name: "closePage", kind: "method", signature: "closePage(pageId: string) -> boolean", summary: "Close a page; returns true when closed and false when closing is refused. A modified editor raises an unsaved-changes dialog; the call returns dialog attention while it is open. Answer through dialogs[index].click(button) or dialogs[index].cancel(); a canceled close returns false.", caution: "unsaved changes prompt the user; a discarded page is gone" },
    { name: "openFileWithDialog", kind: "method", signature: "openFileWithDialog()", summary: "Show the OS open-file dialog to the user." },
    { name: "navigatePageTo", kind: "method", signature: "navigatePageTo(pageId, newFilePath, options?: { revealLine?, highlightText?, forceTextEditor? })", summary: "Point an existing page at another file." },
    { name: "addEmptyPage", kind: "method", signature: "addEmptyPage()", summary: "New empty text page; returns it." },
    { name: "addEditorPage", kind: "method", signature: "addEditorPage(editor, language, title, content?) -> { kind, id, title, editor, language, filePath, modified, pinSide, pinned, active, workspaceFolder?, note?, profileName?, isIncognito?, isTor?, openedByAgent?, url? }", summary: "Create a page for content, a table/grid using grid-json, or a Mermaid diagram using mermaid-view; optionally initializes its content; returns a page summary. Address it afterward as pages[<id>]. workspaceFolder is optional; note applies to workspace or no-editor pages, and profileName, isIncognito, isTor, openedByAgent, and permitted url are conditional browser fields." },
    { name: "addDrawPage", kind: "method", signature: "addDrawPage(dataUrl: string, title?)", summary: "New drawing page from an image data URL." },
    { name: "openLinks", kind: "method", signature: "openLinks(links: (string | ILink)[], title?)", summary: "New links page listing the given URLs/paths." },
    { name: "openDiff", kind: "method", signature: "openDiff({ firstPath, secondPath })", summary: "Open a file compare page." },
    { name: "compare", kind: "property", node: true, summary: "Inspect active compare pairs and enter or exit compare mode for a grouped pair." },
    { name: "logView", kind: "property", node: true, summary: "Show the user output such as a table/grid or Markdown, or ask a question: pages.logView.push(entries) is the agent's output channel. It renders log lines, Mermaid diagrams, grids, code and progress bars into a Log View page, and raises the six interactive dialog types. Use it instead of building a page by hand." },
    { name: "showAboutPage", kind: "method", signature: "showAboutPage()", summary: "Show the About page." },
    { name: "showSettingsPage", kind: "method", signature: "showSettingsPage()", summary: "Show Settings." },
    { name: "showMcpInspectorPage", kind: "method", signature: "showMcpInspectorPage(options?: { url? })", summary: "Show the MCP inspector page." },
    { name: "showMnemeConfigPage", kind: "method", signature: "showMnemeConfigPage()", summary: "Open the Mneme configuration page." },
    { name: "showToolsHubPage", kind: "method", signature: "showToolsHubPage(options?: { tab?: HubTab })", summary: "Show the Tools & Editors hub, optionally selecting a tab." },
    { name: "showBrowserPage", kind: "method", signature: "showBrowserPage(options?: { profileName?, incognito?, tor?, url? })", summary: "Show (or open) a browser page. Choose profileName from settings.browserProfiles; an empty profileName selects the built-in default. Incognito/Tor pages you open this way are yours to read and drive; the user's own private pages stay blocked." },
    { name: "openUrlInBrowserTab", kind: "method", signature: "openUrlInBrowserTab(url, options?: { incognito?, profileName?, external? }) -> string | null", summary: "Open a plain web page or search query in/reusing a browser tab; pages.openUrl(...) is for file-like URLs. Requires a non-empty string and does not reject search text. Returns the page id BEFORE the document loads; act too early and the action lands on a document about to be replaced and still reports success. Await pages[pageId].editor.waitFor({ selector }) (or { text }) for content you expect — waitForNavigation() can return at once because the old document is already complete. Read pages[pageId].title after the wait.", caution: "opens or navigates a browser page" },
    { name: "openUrl", kind: "method", signature: "openUrl(url, options?: { editor? })", summary: "Route a supported URL naming a file through the content pipeline; pages.openUrlInBrowserTab(...) is for a plain web page or search query. Empty, malformed, unsupported, and non-string hrefs are rejected. Cannot name the opened page; inspect pages afterward.", caution: "opens or navigates a page using the content pipeline" },
    { name: "showPage", kind: "method", signature: "showPage(pageId: string)", summary: "Show a page; a right-pinned page opens its popover without changing the active work page." },
    { name: "openPopover", kind: "method", signature: "openPopover(pageId: string)", summary: "Show a right-pinned page in its popover without changing activePage." },
    { name: "closePopover", kind: "method", signature: "closePopover()", summary: "Close the right-pinned page popover without changing activePage." },
    { name: "showNext", kind: "method", signature: "showNext()", summary: "Activate the next tab." },
    { name: "showPrevious", kind: "method", signature: "showPrevious()", summary: "Activate the previous tab." },
    { name: "moveTab", kind: "method", signature: "moveTab(fromId, toId)", summary: "Reorder tabs; the locked launch-board tab stays first and cannot be moved." },
    { name: "pinTab", kind: "method", signature: 'pinTab(pageId, side?: "left" | "right")', summary: "Pin a tab on the left by default or on the requested side; the locked launch-board tab cannot be pinned." },
    { name: "unpinTab", kind: "method", signature: "unpinTab(pageId)", summary: "Unpin a tab; the locked launch-board tab cannot be unpinned." },
    { name: "group", kind: "method", signature: "group(leftPageId, rightPageId)", summary: "Show two pages side by side." },
    { name: "ungroup", kind: "method", signature: "ungroup(pageId)", summary: "Dissolve a page's side-by-side group." },
];

const PAGES_HELP = `
The open pages (tabs) of this window. Index by position — pages[0] — or by id — pages["<id>"].
activePage is the page the user works on. A right-pinned page can display in a popover over it
without becoming active; inspect popoverPage or use pages[pageId] to work with that page. Use
openPopover(pageId) and closePopover() to control the popover without changing activePage.
Ids are stable while the page is open; positions change when tabs move.
Read a page's text with pages[i].content, replace it by assigning "value" to the same path, switch
editors with pages[i].editor; narrow its id for editor-specific operations, then use
pages[i].editorSwitches.switchTo(id) to switch. Create pages with addEmptyPage(), addEditorPage(...)
or openFile(path). openFile accepts a folder as well as a file: a folder opens an empty page whose
Explorer panel is rooted there. Use openFolder(path) to navigate a folder through the same routing
as an Explorer row, including Folder View, Git Tree, Mneme, and trusted board folder claims. It
returns the resolved page summary; a non-directory throws and points to pages.openFile for opening
files. To read a folder's entries yourself, use fs.listDir / fs.listDirWithTypes.
Workspaces: Persephone has no separate workspace feature, workspace files, workspace settings, or
multi-root workspaces: a workspace is a page whose Explorer is rooted at a project folder
(Persephone's equivalent of a VS Code workspace); open one with pages.openFile(folderPath). Several
such workspace pages may be open at once, one per page; find them by reading workspaceFolder across
pages.
For a non-monaco editor, pass the editor's required language; structured pages
also need the documented title suffix when the editor-switch button depends on it. The editor
registry and the pages resource provide the complete editor/language/suffix table.

pages.logView belongs to this window. With multiple windows, address the intended window before
using its Log View; otherwise output is written to the first/current window selected by the call
context.

openDiff({ firstPath, secondPath }) remains the path-based entry point that
opens/groups pages and enters compare mode. Inspect pages.compare.pairs for explicit left/right
page identity, use pages.compare.enter(pageId) or exit(pageId) for compare mode, and highlight
compare-root or compare-exit through pages.compare.elements. Compare elements live in the active
pair's left page slot.
To SHOW the user something or ASK them a question, use pages.logView — not a hand-built page. One
pages.logView.push("message"), pages.logView.push({ type: "log.info", text: "message" }), or
pages.logView.push([...]) call renders log lines, markdown, mermaid diagrams, grids (JSON or CSV),
code blocks and progress bars, and raises the six input.* dialog types. A plain string is one
log.info line. push() returns immediately with the ids of any dialogs it created; the user answers
them in the page and you read the answer with pages.logView.dialogResult(id). Reading pages.logView never opens a page: its state
reads as undefined until one exists, and push() creates and focuses it. Scripts also have the
global ui facade for the same channel.
For opening a plain web page or search query, use pages.openUrlInBrowserTab(url, options); it accepts
any non-empty string and returns a browser page id before the document necessarily loads. Await
pages[pageId].editor.waitFor({ selector }) (waitForNavigation() may return at once) before
page-content actions, then read pages[pageId].title for the loaded title. For a URL naming a file or
other content source, use pages.openUrl(url, { editor? }); it validates a supported pipeline href,
returns void, cannot name the opened page, and requires inspecting pages after the await. These two
openers are distinct: pages.openUrlInBrowserTab always opens a browser tab, while pages.openUrl
routes a file-like URL through the content pipeline and lets it choose the editor. The ordinary page-object guidance above remains the
place for opening files by path with openFile(path).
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
        /** MCP-originated context: browser pages opened here are marked as the agent's own. */
        private readonly openedByAgent = false,
        private readonly callContext?: IAiCallContext,
    ) {}

    get aiVision(): IAiVisionDescriptor {
        return {
            kind: "Pages",
            summary: "The open pages (tabs) of this window.",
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
            { segment: ".compare", kind: this.compare.aiVision.kind, summary: "active compare pairs and compare-mode controls" },
            { segment: ".logView", kind: "LogViewEditor", summary: "show the user output or ask them a question — the agent's output channel" },
        ];
        children.push(...this.all.map((page, i) => {
            const restricted = page.aiVision.restricted?.();
            const active = page.id === activeId ? " ← active" : "";
            const popover = page.id === popoverId ? " ← popover" : "";
            const pinSide = page.pinSide === "right" ? "right-pinned, " : "";
            const editorId = page.editor.id || "no editor";
            const workspace = page.workspaceFolder ? ` — workspace ${page.workspaceFolder}` : "";
            return {
                segment: `[${i}]`,
                kind: "Page",
                summary: `"${page.title}" id=${page.id} (${pinSide}${editorId}${page.modified ? ", modified" : ""})${workspace}${active}${popover}`,
                ...(restricted ? { restricted } : {}),
            };
        }));
        return children;
    }

    get compare(): CompareModeNode {
        return new CompareModeNode(this.pages);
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
        return new PageWrapper(
            page.mainEditor ?? null, this.releaseList, undefined, this.callContext, page,
        );
    }

    withCallContext(callContext?: IAiCallContext): PageCollectionWrapper {
        if (callContext === this.callContext) return this;
        return new PageCollectionWrapper(this.pages, this.releaseList, this.openedByAgent, callContext);
    }

    // ── Queries ───────────────────────────────────────────────────────

    /** Every open page, in tab order — including one whose editor was closed while the tab
     *  stayed open. Filtering those out is what made the agent's page list disagree with the
     *  user's tab strip, shifted every numeric index past the hidden page, and made
     *  `closePage` refuse an id the user can close with one click. */
    get all(): PageWrapper[] {
        return this.pages.query.pages.map((p) => new PageWrapper(
            p.mainEditor ?? null, this.releaseList, undefined, this.callContext, p,
        ));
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
        const page = await this.pages.openPath(filePath);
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
        // A plain folder resolves to the category view, which only works beside an Explorer panel;
        // open the bare path so the resolver gives it an Explorer page. Claimed folders (Git Tree,
        // Mneme, boards) open in their own editor through the Explorer row link.
        const plainFolder = editorCatalog.resolveFolder(folderPath) === EditorId.categoryView;
        const page = await this.pages.openPath(plainFolder ? folderPath : provider.getFolderNavigationUrl(folderPath));
        return this.wrap(page);
    }

    closePage(pageId: unknown): Promise<boolean> {
        const openPageIds = this.all.map(page => page.id);
        validateCallArguments("pages.closePage", [pageId], [
            choiceRule("pageId", openPageIds, 'pages.closePage("<open-page-id>")', { expectedType: "string" }),
        ]);
        return this.pages.lifecycle.closePage(pageId as string);
    }

    openFileWithDialog(): Promise<void> {
        return this.pages.openFileWithDialog();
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
        return this.pages.lifecycle.navigatePageTo(pageId, newFilePath, options);
    }

    addEmptyPage(): PageWrapper {
        const page = this.pages.lifecycle.addEmptyPage();
        return this.wrap(page);
    }

    addEditorPage(
        editor: EditorView,
        language: string,
        title: string,
        content?: string,
    ): PageWrapper {
        const page = this.pages.lifecycle.addEditorPage(editor, language, title, content);
        return this.wrap(page);
    }

    async addDrawPage(dataUrl: string, title?: string): Promise<PageWrapper> {
        const page = await this.pages.lifecycle.addDrawPage(dataUrl, title);
        return this.wrap(page);
    }

    openLinks(
        links: (ILink | string)[],
        title?: string,
    ): PageWrapper {
        const page = this.pages.lifecycle.openLinks(links, title);
        return this.wrap(page);
    }

    openDiff(params: {
        firstPath: string;
        secondPath: string;
    }): Promise<void> {
        return this.pages.lifecycle.openDiff(params);
    }

    showAboutPage(): Promise<void> {
        return this.pages.standalonePages.show("about-page").then((): undefined => undefined);
    }

    showSettingsPage(): Promise<void> {
        return this.pages.standalonePages.show("settings-page").then((): undefined => undefined);
    }

    showMcpInspectorPage(options?: { url?: string }): Promise<void> {
        return this.pages.showMcpInspectorPage(options);
    }

    showMnemeConfigPage(): Promise<void> {
        return this.pages.standalonePages.show("mneme-config-page").then((): undefined => undefined);
    }

    showToolsHubPage(options?: { tab?: HubTab }): Promise<void> {
        return this.pages.standalonePages.show("tools-hub-page", options).then((): undefined => undefined);
    }

    showBrowserPage(options?: {
        profileName?: string;
        incognito?: boolean;
        tor?: boolean;
        url?: string;
    }): Promise<void> {
        // Internal showBrowserPage returns the PageModel; the script-facing API
        // stays void — scripts must not receive internal model instances.
        return this.pages.showBrowserPage({ ...options, openedByAgent: this.openedByAgent }).then((): void => undefined);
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
        };
        return this.pages.openUrlInBrowserTab(href, internalOptions);
    }

    async openUrl(url: string, options?: { editor?: string }): Promise<void> {
        const href = validatePipelineOpenInput(url);
        if (options !== undefined && (typeof options !== "object" || options === null || Array.isArray(options))) {
            throw new TypeError("pages.openUrl options must be an object with an optional string editor.");
        }
        if (options?.editor !== undefined && typeof options.editor !== "string") {
            throw new TypeError("pages.openUrl options.editor must be a string when provided.");
        }

        const { app } = await import("../../api/app");
        await app.openRawLink(
            href,
            options?.editor !== undefined ? { editor: options.editor } : undefined,
        );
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
