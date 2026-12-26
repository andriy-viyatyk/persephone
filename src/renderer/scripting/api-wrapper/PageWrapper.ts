import { EditorId } from "../../../shared/editor-ids";
import "./register-editor-facades";
import { pages } from "../../api/pages";
import type { PageModel } from "../../api/pages/PageModel";
import { editorRegistry } from "../../editors/base/editorRegistry";
import type { EditorModelInstance as EditorModel } from "../../editors/base/EditorModel";
import type { IContentPipe } from "../../api/types/io.pipe";
import { editorCatalog } from "../../editors/base/editor-catalog";
import type { BrowserEditor } from "../../editors/browser/BrowserEditor";
import type { ScriptOutputFlags } from "../ScriptContext";
import type { IAiChild, IAiMember, IAiVisible, IAiVisionDescriptor } from "ai-vision";
import { agentMayAccessBrowserPage, SESSION_ONLY_REFUSAL } from "../../editors/browser/agent-access";
import { assertCallerMayAccessPage, pageAgentRefusal } from "../page-caller-access";
import type { IPage } from "../../api/types/page";
import { editorFacadeRegistry, type IEditorFacade } from "./editor-facade-registry";
import type { IAiCallContext } from "../ai-vision/root";
import { isAgentCaller, scriptRunOrigin } from "../script-origin";
import { codedError } from "../../../shared/coded-error";
import { PageEditorSwitchesNode } from "../ai-vision/page-editor-switches";
import { PageHistoryNode } from "../ai-vision/page-history";
import { PagePanelsNode } from "../ai-vision/page-panels";
import { PageTabNode } from "../ai-vision/page-tab";
import { isArchiveFile, isArchivePath, isPlainLocalPath } from "../../core/utils/file-path";
import { treeActionPolicy } from "../../content/tree-providers/tree-provider-capabilities";
import type { ExplorerEditor } from "../../editors/explorer/ExplorerEditorModel";
import { editorlessPageTitle } from "../../editors/explorer/page-explorer";
import { pageLoadState } from "../../api/pages/page-load-state";
import { mayLoadDirectly } from "../../api/pages/page-source-session";
import { shortPageAddress } from "../ai-vision/page-address";
import { assertValueType } from "../../../shared/value-type";

const PAGE_MEMBERS: readonly IAiMember[] = [
    { name: "id", kind: "property", summary: "Stable page id (pages[\"<id>\"])." },
    { name: "title", kind: "property", summary: "Tab title." },
    { name: "filePath", kind: "property", summary: "Backing file path, or undefined for an unsaved page." },
    { name: "workspaceFolder", kind: "property", summary: "The folder this page's Explorer is rooted at (its workspace), or undefined." },
    { name: "modified", kind: "property", summary: "Unsaved changes, including a board-reported draft." },
    { name: "pinned", kind: "property", summary: "Pinned on the left; a right-pinned tab is false." },
    { name: "pinSide", kind: "property", summary: "\"left\", \"right\" or undefined." },
    {
        name: "content", kind: "property", writable: true,
        summary: "The page's text (text-based editors; empty for browser and image pages). Assign with \"value\".",
        help: "A read or assignment is the raw source; success does not mean a structured editor rendered it. Parse JSON before writing structured content, and to check the rendered editor, activate the page and use window.screen.snapshot().",
    },
    { name: "loadError", kind: "property", summary: "Why the page's content could not be loaded, or undefined." },
    { name: "pipe", kind: "property", node: true, summary: "Content pipe status." },
    { name: "language", kind: "property", writable: true, summary: "Language id; assigning returns { ok: true }. Asked where it is changed, use page.tab.highlight(\"tab-language\")." },
    { name: "tab", kind: "property", node: true, summary: "This page's tab and its controls." },
    { name: "editor", kind: "property", node: true, summary: "Current editor facade; its id tells which operations exist." },
    { name: "editorSwitches", kind: "property", node: true, summary: "Switch this page's editor." },
    { name: "history", kind: "property", node: true, summary: "This page's Back and Forward history." },
    { name: "data", kind: "property", summary: "Free-form per-page data bag shared between scripts." },
    { name: "panels", kind: "property", node: true, summary: "This page's sidebar panels." },
    { name: "grouped", kind: "property", summary: "The page shown beside this one; to only look, use pages.groupedPage.", caution: "reading it CREATES a grouped page if none exists" },
    { name: "runScript", kind: "method", signature: "runScript()", summary: "Run this page's JavaScript/TypeScript content; returns the output text.", caution: "runs code", help: "Run by an agent, the script is agent-origin: the same private-page limits as script.execute." },
    {
        name: "save", kind: "method", signature: "save() -> boolean",
        summary: "Save the page; returns whether it saved. Throws without writing when the file changed on disk or its encoding cannot hold the text; the error says what to do.",
        help: "An untitled page opens Save As and returns dialog attention while the user chooses; a cancelled dialog returns false. A page with no file content (no content host) throws.",
    },
];

const PAGE_HELP = `
Narrow page.editor.id before editor-specific calls: if it is "grid-json", page.editor.addRows(5) is
valid.
A page can have NO editor: a tab stays open when its editor is closed under it (for example after its
board is deleted) and shows as "Empty". It is listed and can be activated, pinned, moved and closed;
its editor id is empty, it has no .editor child, content and language read empty, and
pages.navigatePageTo(pageId, filePath) opens a file into it.
routed: true marks a page of, or out of, a Tor or proxied browser page: it loads no remote content by itself.
`;

interface IBrowserPrivacyState {
    profileName?: string;
    isIncognito?: boolean;
    isTor?: boolean;
    openedByAgent?: boolean;
    url?: string;
}

/**
 * One open page for the agent. Identified by its PAGE, not by its editor: a page whose main
 * editor has been detached (`mainEditorId === null`) is a real tab the user sees — it renders
 * the empty-page state and is titled "Empty" — so it must be visible and actionable here too
 *. `model` is therefore nullable, and every member falls back to what such a page
 * genuinely has rather than throwing or pretending an editor is present.
 */
export class PageWrapper implements IAiVisible, Omit<IPage, "editor" | "grouped"> {
    constructor(
        private readonly pageId: string,
        private readonly releaseList: Array<() => void>,
        private readonly outputFlags?: ScriptOutputFlags,
        private readonly callContext?: IAiCallContext,
        /** Set only when the script runs from an editor that is attached to the page but is not its
         *  main editor (`runPageScript` from a secondary text editor). Content-level members then read
         *  that editor, as they always did; everything else follows the page's main editor. */
        private readonly scriptEditorId?: string,
    ) {}

    /** Lookup with no check: identity and tab facts only. Undefined once the page has been closed during the run. */
    private get rawPage(): PageModel | undefined { return pages.query.findPage(this.pageId); }

    /** The page was opened out of a private page by the user. */
    get sessionRefused(): boolean { return this.rawPage?.sourceSession?.privacy === "user"; }

    private get refusedForCaller(): boolean {
        return this.sessionRefused && isAgentCaller(this.callContext?.origin);
    }

    /** Everything else. A new member that reads through this, mainEditor or contentEditor is covered: the call
     *  tree is stopped by `restricted`, a script that reads a member directly by this throw. */
    private get page(): PageModel | undefined {
        if (this.refusedForCaller) throw codedError("private-page", SESSION_ONLY_REFUSAL);
        return this.rawPage;
    }

    /** For the nodes and members that an agent may not use on any private page, not only a session-only one. */
    private readonly assertAccess = (): void => assertCallerMayAccessPage(this.rawPage, this.callContext?.origin);

    private guardedPage(): PageModel | undefined {
        this.assertAccess();
        return this.page;
    }

    /** The page's current main editor. The page is the identity, so an editor switch or a navigation
     *  that replaces it is visible to the next member read. */
    private get mainEditor(): EditorModel | null { return this.page?.mainEditor ?? null; }

    /** The editor the content-level members (title, content, language, data ...) read: the script's own
     *  editor when it is a secondary editor of the page, otherwise the main editor. */
    private get contentEditor(): EditorModel | null {
        return this.contentEditorOf(this.page);
    }

    private contentEditorOf(page: PageModel | undefined): EditorModel | null {
        if (!page) return null;
        if (this.scriptEditorId) return page.editors.find((e) => e.id === this.scriptEditorId) ?? null;
        return page.mainEditor;
    }

    private languageOf(editor: EditorModel): string {
        return editor.contentHost ? editor.contentHost.state.get().language ?? "" : editor.state.get().language ?? "";
    }

    private contentOf(editor: EditorModel): string {
        // A document that was never read has no text to give, not even an empty one.
        editor.contentHost?.assertLoaded();
        return editor.contentHost?.state.get().content ?? "";
    }

    /** The empty id is meaningful: this page has no editor at all. Never fall back to "monaco"
     *  for such a page — an agent reading `page.editor.id === "monaco"` would go on to write
     *  text into a tab with nothing to write into. */
    private currentEditorId(): string {
        return this.mainEditor?.editorId ?? "";
    }

    /** False for a page whose editor was closed while the tab stayed open. */
    get hasEditor(): boolean { return !!this.rawPage?.mainEditor; }

    get id(): string { return this.pageId; }
    get ready(): Promise<void> { return this.rawPage?.restore.ready ?? Promise.resolve(); }
    get title(): string {
        // No throw: a page listing still works.
        if (this.refusedForCaller) return "Private page";
        const e = this.contentEditor;
        if (!e) {
            const page = this.page;
            return (page && editorlessPageTitle(page)) ?? "Empty";
        }
        return e.contentHost?.state.get().title ?? e.title;
    }
    get modified(): boolean { return this.contentEditorOf(this.rawPage)?.modified ?? false; }
    get pinned(): boolean { return this.rawPage?.pinned ?? false; }
    get pinSide(): "left" | "right" | undefined { return this.rawPage?.pinSide; }
    get filePath(): string | undefined {
        const e = this.contentEditor;
        return e?.contentHost ? e.contentHost.filePath : e?.filePath;
    }

    /** The folder this page's Explorer is rooted at — Persephone's equivalent of a VS Code
     * workspace folder; undefined when the page has no Explorer or is browsing an archive. */
    get workspaceFolder(): string | undefined {
        const explorer = this.page?.findExplorer() as ExplorerEditor | undefined;
        if (!explorer?.treeProvider || !treeActionPolicy(explorer.treeProvider).localFilesystem) return undefined;
        const rootPath = explorer.rootPath;
        // Archive pages use the raw archive file as the Explorer root, so reject both archive
        // entries and archive files while retaining the required plain-local-path gate.
        if (!rootPath || !isPlainLocalPath(rootPath)
            || isArchivePath(rootPath) || isArchiveFile(rootPath)) {
            return undefined;
        }
        return rootPath;
    }

    get content(): string {
        const e = this.contentEditor;
        return e ? this.contentOf(e) : "";
    }

    get loadError(): string | undefined {
        const page = this.page;
        if (!page) return undefined;
        const state = pageLoadState(page);
        return state.status === "waiting" || state.status === "error" ? state.message : undefined;
    }

    get pipe(): IContentPipe | undefined {
        const e = this.mainEditor;
        const host = e?.contentHost;
        return host ? host.pipe ?? undefined : e?.pipe ?? undefined;
    }

    set content(value: string) {
        assertValueType("content", value, "string");
        this.contentEditor?.contentHost?.changeContent(value);
    }

    get language(): string {
        const e = this.contentEditor;
        return e ? this.languageOf(e) : "";
    }

    set language(value: string) {
        assertValueType("language", value, "string");
        editorRegistry.assertKnownLanguage(value);
        const e = this.contentEditor;
        if (!e) {
            throw new Error(
                `Page ${JSON.stringify(this.id)} has no editor, so it has no language. Open a `
                + "file into this empty tab with pages.navigatePageTo(pageId, filePath).",
            );
        }
        if (!e.noLanguage) e.changeLanguage(value);
    }

    get editor(): IEditorFacade {
        this.mainEditor?.contentHost?.assertLoaded();
        const id = this.currentEditorId();
        if (!id) return editorFacadeRegistry.create("", null, "None");
        const name = editorCatalog.describe(id)?.label
            ?? editorRegistry.resolveDefinition(id)?.name
            ?? id;
        return editorFacadeRegistry.create(id, this.mainEditor, name, this.callContext);
    }

    get editorSwitches(): PageEditorSwitchesNode {
        return new PageEditorSwitchesNode(() => this.guardedPage() ?? null, this.assertAccess);
    }

    get history(): PageHistoryNode {
        return new PageHistoryNode(() => this.guardedPage());
    }

    get tab(): PageTabNode {
        return new PageTabNode(() => this.rawPage ?? null, () => this.refusedForCaller, this.assertAccess);
    }

    // An editorless page has no editor to hold a script data bag. Hand back a fresh object so a
    // read or write is harmless rather than a TypeError mid-iteration; it does not persist.
    get data(): Record<string, unknown> {
        const e = this.contentEditor;
        return e?.contentHost?.scriptData ?? e?.scriptData ?? {};
    }
    get panels(): PagePanelsNode {
        return new PagePanelsNode(() => this.guardedPage() ?? null, this.assertAccess);
    }

    get grouped(): PageWrapper {
        const pageId = this.id;
        if (this.refusedForCaller) throw codedError("private-page", SESSION_ONLY_REFUSAL);
        if (!pages.query.getGroupedPage(pageId)?.mainEditor) pages.layout.requireGroupedText(pageId);
        // An existing partner of a session-only or routed page is marked before the script writes into it.
        else pages.layout.inheritGroupedSource(pageId);
        const grouped = pages.query.getGroupedPage(pageId);
        if (!grouped) throw new Error("requireGroupedText: failed to materialize text host");
        return new GroupedPageWrapper(grouped.id, this.releaseList, this.outputFlags, this.callContext);
    }

    get aiVision(): IAiVisionDescriptor {
        return {
            kind: "Page",
            summary: "One open page (tab).",
            members: PAGE_MEMBERS,
            help: PAGE_HELP,
            identity: () => `pages[${JSON.stringify(this.id)}]`,
            children: () => this.aiChildren(),
            restricted: () => this.aiRestricted(),
            summarize: () => this.aiSummary(),
        };
    }

    private browserState(): IBrowserPrivacyState | undefined {
        const main = this.rawPage?.mainEditor;
        return main && main.editorId === EditorId.browserView
            ? main.state.get() as IBrowserPrivacyState
            : undefined;
    }

    /** The `url` field of the summary: the active tab of a browser page that is not private to the user. */
    private get summaryUrl(): string | undefined {
        const state = this.browserState();
        if (this.sessionRefused || !state || !agentMayAccessBrowserPage(state)) return undefined;
        return (this.mainEditor as unknown as BrowserEditor).currentUrl || undefined;
    }

    /** Host and path of the summary's url, for a listing line. */
    get listAddress(): string | undefined { return shortPageAddress(this.summaryUrl); }

    /** What a script's printed result and JSON.stringify show: the page summary, not the wrapper's fields. */
    toJSON(): Record<string, unknown> {
        return this.rawPage ? this.aiSummary() : { kind: "Page", id: this.id, closed: true };
    }

    private aiRestricted(): string | undefined {
        return pageAgentRefusal(this.rawPage);
    }

    private aiChildren(): IAiChild[] {
        if (this.sessionRefused) return [];
        // A failed document has no facade to offer; a listing never throws.
        const editor = this.mainEditor?.contentHost?.loadError ? undefined : this.editor;
        // No `.editor` child on an empty page: there is nothing to drive, and offering one would
        // read as "this page has an editor". `navigatePageTo` is what makes the tab useful again.
        const children: IAiChild[] = editor?.id
            ? [{
                segment: ".editor",
                kind: editor.aiVision.kind,
                summary: `facade for the current editor (${editor.id})`,
            }]
            : [];
        if (this.pipe) children.push({
            segment: ".pipe",
            kind: "ContentPipe",
            summary: "content pipe status",
        });
        const pageId = this.id;
        if (pages.query.isGrouped(pageId)) {
            const grouped = pages.query.getGroupedPage(pageId);
            if (grouped) children.push({ segment: ".grouped", kind: "Page", summary: `grouped beside this page: "${grouped.sourceSession?.privacy === "user" ? "Private page" : grouped.title}"` });
        }
        return children;
    }

    private aiSummary(): Record<string, unknown> {
        if (this.sessionRefused) {
            return {
                kind: "Page", id: this.id, title: "Private page", pinned: this.pinned, pinSide: this.pinSide,
                active: pages.query.activePage?.id === this.id,
            };
        }
        const editorId = this.currentEditorId();
        const workspaceFolder = this.workspaceFolder;
        const summary: Record<string, unknown> = {
            kind: "Page", id: this.id, title: this.title, editor: editorId || null,
            language: this.language, filePath: this.filePath, modified: this.modified,
            pinSide: this.pinSide, pinned: this.pinned, active: pages.query.activePage?.id === this.id,
        };
        if (this.rawPage && !mayLoadDirectly(this.rawPage)) summary.routed = true;
        if (workspaceFolder) summary.workspaceFolder = workspaceFolder;
        const loadError = this.loadError;
        if (loadError) summary.loadError = loadError;
        if (!editorId) {
            // A folder-browsing page is editorless BY DESIGN — `openFile(folderPath)` opens
            // exactly this, an empty page whose Explorer panel is rooted at the folder. The
            // generic note below reads as a failure there and tells the caller to close the
            // page it just successfully opened, so name what the page actually is instead.
            summary.note = workspaceFolder
                ? `This tab has no editor because it is a workspace page: its Explorer `
                    + `panel is rooted at ${workspaceFolder}. Browse it through `
                    + `pages["${this.id}"].panels.explorer, or open one of its files into this `
                    + `tab with pages.navigatePageTo(pageId, filePath).`
                : "This tab is open but has no editor. Open a file into it with "
                    + "pages.navigatePageTo(pageId, filePath), or close it with pages.closePage(pageId).";
        }
        const state = this.browserState();
        if (state) {
            summary.profileName = state.profileName ?? "";
            summary.isIncognito = !!state.isIncognito;
            summary.isTor = !!state.isTor;
            if (state.openedByAgent) summary.openedByAgent = true;
            const url = this.summaryUrl;
            if (url) summary.url = url;
        }
        return summary;
    }

    async runScript(): Promise<string> {
        await pages.startupRestore.waitForSettled();
        const attached = this.mainEditor;
        if (!attached) {
            throw new Error(`Page ${JSON.stringify(this.id)} has no editor, so there is no script to run.`);
        }
        const language = this.languageOf(attached);
        const { isScriptLanguage } = await import("../transpile");
        if (!isScriptLanguage(language)) throw new Error("runScript() is only available for javascript/typescript pages");
        const { scriptRunner } = await import("../ScriptRunner");
        // An agent caller runs the page script as an agent (same private-page limits as script.execute); the user's call stays a user run.
        return scriptRunner.runWithResult(this.contentOf(attached), attached, language, scriptRunOrigin(this.callContext?.origin));
    }

    async save(): Promise<boolean> {
        const contentHost = this.mainEditor?.contentHost;
        if (!contentHost) {
            throw new Error(`Page ${JSON.stringify(this.id)} has no file content to save.`);
        }
        return contentHost.saveFile(false, "throw");
    }
}

class GroupedPageWrapper extends PageWrapper {
    constructor(
        pageId: string,
        releaseList: Array<() => void>,
        private readonly flags?: ScriptOutputFlags,
        callContext?: IAiCallContext,
    ) {
        super(pageId, releaseList, flags, callContext);
    }

    set content(value: string) {
        super.content = value;
        if (this.flags) this.flags.groupedContentWritten = true;
    }

    get content(): string { return super.content; }
}
