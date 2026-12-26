import type { EditorView } from "./common";
import type { IPage } from "./page";
import type { ILink } from "./io.tree";
import type { ICompareMode } from "./compare";
import type { ILogViewEditor } from "./log-view-editor";
import type { HubTabInput } from "./tools-hub-editor";

/**
 * IPageCollection — `app.pages`
 *
 * Manage open pages (tabs) in the current window.
 *
 * @example
 * // List all open pages
 * app.pages.activePage
 *
 * // Open a file
 * await app.pages.openFile("C:/data.json");
 *
 * // Add an empty page
 * app.pages.addEmptyPage();
 */
export interface IPageCollection {
    // ── Queries ──────────────────────────────────────────────────────

    /** All open pages (tabs) in the current window. */
    readonly all: IPage[];

    /** Active work page; a right-pinned popover does not change it. */
    readonly activePage: IPage | undefined;

    /** The right-pinned page currently displayed in a popover, or undefined. */
    readonly popoverPage: IPage | undefined;

    /** The grouped (side-by-side) partner of the active page, if any. */
    readonly groupedPage: IPage | undefined;
    /** Active compare-mode pairs and compare-mode controls. */
    readonly compare: ICompareMode;
    /** The fixed MCP Log View writer and inline-dialog read-back surface. */
    readonly logView: ILogViewEditor;

    /** Find a page by its ID. */
    findPage(pageId: string): IPage | undefined;

    /** Get the grouped (side-by-side) partner of a page, if any. */
    getGroupedPage(withPageId: string): IPage | undefined;

    /** True if the page is the last tab in the tab bar. */
    isLastPage(pageId?: string): boolean;

    /** True if the page is currently grouped (side-by-side). */
    isGrouped(pageId: string): boolean;

    // ── Lifecycle ────────────────────────────────────────────────────

    /**
     * Open a file or folder in a new or existing tab. A folder opens an empty page whose Explorer
     * panel is rooted there (Persephone's equivalent of a workspace). Returns the page, or
     * undefined if the path could not be opened.
     */
    openFile(filePath: string): Promise<IPage | undefined>;

    /** Open a directory through the same editor routing used by an Explorer row. */
    openFolder(folderPath: string): Promise<IPage | undefined>;

    /** Close a page by ID. Returns true if closed, false if cancelled (e.g. unsaved changes). */
    closePage(pageId: string): Promise<boolean>;

    /** Show the Open File dialog and open the selected file; returns the page, or undefined when the user cancelled. */
    openFileWithDialog(): Promise<IPage | undefined>;

    /**
     * Navigate an existing page to a different file. Resolves `false` when the page does not exist, the user
     * cancels, the page is closed, or a newer navigation of the page replaced this one.
     */
    navigatePageTo(pageId: string, newFilePath: string, options?: {
        revealLine?: number;
        highlightText?: string;
        forceTextEditor?: boolean;
    }): Promise<boolean>;

    /** Add an empty text page. */
    addEmptyPage(): IPage;

    /** Add a page with a specific editor, language, and title. Optionally set initial content. */
    addEditorPage(editor: EditorView, language: string, title: string, content?: string): IPage;

    /** Create a new drawing page with an embedded image.
     * @param dataUrl Image as data URL (e.g., `"data:image/png;base64,..."`)
     * @param title Optional page title; `.excalidraw` is appended when absent (default final title: `"untitled.excalidraw"`). A supplied `"foo"` therefore opens as `"foo.excalidraw"`.
     */
    addDrawPage(dataUrl: string, title?: string): Promise<IPage>;

    /**
     * Create a link collection page from an array of links or URLs.
     * The Categories panel appears in the sidebar; clicking a link navigates
     * the page's main area to show that file/URL.
     *
     * @param links Array of ILink objects or URL/path strings.
     * @param title Optional page title. Auto-suffixed with ".link.json" if missing.
     *
     * @example
     * // From file paths
     * app.pages.openLinks(["C:/data/report.csv", "C:/data/summary.txt"], "Reports");
     *
     * // From ILink objects with categories
     * app.pages.openLinks([
     *     { title: "API Docs", href: "https://docs.example.com", category: "Reference", tags: ["api"], isDirectory: false },
     *     { title: "Tutorial", href: "https://tutorial.example.com", category: "Learning", tags: ["tutorial"], isDirectory: false },
     * ], "Bookmarks");
     */
    openLinks(links: (ILink | string)[], title?: string): IPage;

    /** Open a diff view for two files side by side; returns the left page, or undefined when it could not be opened. */
    openDiff(params: { firstPath: string; secondPath: string }): Promise<IPage | undefined>;

    /** Show the About page; returns the page. */
    showAboutPage(): Promise<IPage | undefined>;

    /** Show the Settings page; returns the page. */
    showSettingsPage(): Promise<IPage | undefined>;

    /** Show an MCP Inspector page, optionally with a pre-filled URL and connection name; `autoConnect` needs a URL. Returns the page. */
    showMcpInspectorPage(options?: { url?: string; name?: string; autoConnect?: boolean }): Promise<IPage | undefined>;

    /** Show the Mneme configuration page; returns the page. */
    showMnemeConfigPage(): Promise<IPage | undefined>;

    /** Show the Tools & Editors hub, optionally selecting a tab; returns the page. The repositories alias is deprecated; use search. */
    showToolsHubPage(options?: { tab?: HubTabInput }): Promise<IPage | undefined>;

    /**
     * Open a new browser page, optionally with a profile, Tor mode, or URL; returns the page before the URL has
     * loaded, or undefined when none could be opened (e.g. Tor misconfiguration).
     */
    showBrowserPage(options?: {
        profileName?: string;
        incognito?: boolean;
        tor?: boolean;
        url?: string;
    }): Promise<IPage | undefined>;

    /**
     * Open a plain web page or search query in a browser tab (internal or existing).
     * Use this for browser navigation; use `openUrl` when the URL names a file or
     * other content source for the delivery pipeline. The input must be a non-empty
     * string, and search text is intentionally accepted unchanged.
     * Resolves to the Persephone page id before the web document is necessarily
     * loaded (undefined only if no page could be opened, e.g. Tor misconfiguration).
     * Await `pages[pageId].editor.waitForNavigation()` or
     * `pages[pageId].editor.waitFor({ selector })` before page-content actions.
     */
    openUrlInBrowserTab(url: string, options?: {
        incognito?: boolean;
        profileName?: string;
        external?: boolean;
    }): Promise<string | undefined>;

    /**
     * Open a supported URL or file path through the content-delivery pipeline.
     * Use this for a URL naming a file/content source; use `openUrlInBrowserTab`
     * for a plain web page or search query. The pipeline may choose an editor or
     * fall back to a browser, and an optional editor can request a specific one.
     * Returns the page; undefined when the link opened no page here (the OS browser,
     * a board's link handler, a cancelled question): then inspect `pages`.
     */
    openUrl(url: string, options?: { editor?: string }): Promise<IPage | undefined>;

    // ── Navigation ───────────────────────────────────────────────────

    /** Show a page by ID; right-pinned pages open their popover without changing the active page. */
    showPage(pageId: string): void;

    /** Show a right-pinned page in its popover without changing activePage. */
    openPopover(pageId: string): void;

    /** Close the right-pinned page popover without changing activePage. */
    closePopover(): void;

    /** Activate the next tab (wraps around). */
    showNext(): void;

    /** Activate the previous tab (wraps around). */
    showPrevious(): void;

    // ── Layout ───────────────────────────────────────────────────────

    /** Move a tab to a new position. */
    moveTab(fromId: string, toId: string): void;

    /** Pin a tab on the left by default or on the requested side. */
    pinTab(pageId: string, side?: "left" | "right"): void;

    /** Unpin a tab. */
    unpinTab(pageId: string): void;

    /** Group two pages side by side. */
    group(leftPageId: string, rightPageId: string): void;

    /** Remove a page from its group. */
    ungroup(pageId: string): void;
}
