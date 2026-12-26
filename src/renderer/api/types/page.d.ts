import type { EditorView } from "./common";
import type { ITextEditor } from "./text-editor";
import type { IGridEditor } from "./grid-editor";
import type { IEnvVarsEditor } from "./env-vars-editor";
import type { IArchiveEditor } from "./archive-editor";
import type { ILinkEditor } from "./link-editor";
import type { IBrowserEditor } from "./browser-editor";
import type { IMarkdownEditor } from "./markdown-editor";
import type { IAboutEditor } from "./about-editor";
import type { ISvgEditor } from "./svg-editor";
import type { IHtmlEditor } from "./html-editor";
import type { IMermaidEditor } from "./mermaid-editor";
import type { IMcpInspectorEditor } from "./mcp-inspector-editor";
import type { IImageEditor } from "./image-editor";
import type { IVideoEditor } from "./video-editor";
import type { IFileDiffEditor } from "./file-diff-editor";
import type { ILogViewEditor } from "./log-view-editor";
import type { IGenericEditor } from "./generic-editor";
import type { IPageEditorSwitches } from "./page-editor-switches";
import type { IPagePanels } from "./page-panels";
import type { IPageTab } from "./page-tab";
import type { IPageHistory } from "./page-history";
import type { IContentPipe } from "./io.pipe";
import type { IFolderViewEditor } from "./folder-view-editor";
import type { IGitTreeEditor } from "./git-tree-editor";
import type { IBoardEditor } from "./board-editor";
import type { IBoardInfoEditor } from "./board-info-editor";
import type { IToolsetEditor } from "./toolset-editor";
import type { IToolsHubEditor } from "./tools-hub-editor";
import type { IMnemeConfigEditor } from "./mneme-config-editor";
import type { IMnemeRootEditor } from "./mneme-root-editor";

/** The operation-bearing editor ids represented by the facade union. */
export type IFacadeEditorId =
    | "monaco"
    | "grid-json" | "grid-csv" | "grid-jsonl"
    | "env-vars-view" | "archive-view" | "link-view" | "md-view" | "svg-view" | "html-view"
    | "mermaid-view" | "browser-view" | "mcp-view" | "image-view" | "video-view" | "file-diff" | "log-view"
    | "category-view" | "git-tree"
    | "board-view" | `board-editor:${string}` | "board-info" | "toolset-view" | "tools-hub-view"
    | "mneme-config" | "mneme-root" | "about-view";

/**
 * Built-in editors without an operation facade, plus runtime custom board ids, plus `""` for a
 * page that has NO editor at all — a tab left open after its editor was closed. The
 * empty id is a real value `page.editor.id` can hold, so comparing against it must type-check.
 */
export type IGenericEditorId = Exclude<EditorView, IFacadeEditorId>
    | ""
    | (string & { readonly __genericEditorId: unique symbol });

export type IEditorFacade =
    | ITextEditor | IGridEditor | IEnvVarsEditor | IArchiveEditor | ILinkEditor | IBrowserEditor
    | IMarkdownEditor | ISvgEditor | IHtmlEditor | IMermaidEditor
    | IMcpInspectorEditor | IImageEditor | IVideoEditor | IFileDiffEditor | ILogViewEditor
    | IFolderViewEditor | IGitTreeEditor | IGenericEditor
    | IBoardEditor | IBoardInfoEditor | IToolsetEditor | IToolsHubEditor
    | IMnemeConfigEditor | IMnemeRootEditor | IAboutEditor;

/**
 * IPage — represents a page (tab) in the current window.
 *
 * Available as the `page` global in scripts, or via `app.pages.activePage`.
 */
export interface IPage {
    readonly id: string;
    /** Resolves when this page's current content restore attempt settles. */
    readonly ready: Promise<void>;
    readonly title: string;
    readonly modified: boolean;
    /** Whether this page is pinned on the left; right-pinned pages are false. */
    readonly pinned: boolean;
    /** The tab's pin side, or undefined when unpinned. */
    readonly pinSide: "left" | "right" | undefined;
    readonly filePath?: string;
    /** The project folder this page's Explorer is rooted at, or undefined without a folder Explorer or while browsing an archive. */
    readonly workspaceFolder?: string;
    /** Why the page's content could not be loaded. While set, reading or writing `content` and `save()` throw. */
    readonly loadError?: string;
    /** Current primary content pipe, when this page has one. */
    readonly pipe?: IContentPipe;
    content: string;
    language: string;
    /** The current editor facade. Narrow on editor.id before using operations. */
    readonly editor: IEditorFacade;
    /** The toolbar's switch projection and editor-switch operation. */
    readonly editorSwitches: IPageEditorSwitches;
    /** This page's navigation history; Browser webview history is separate. */
    readonly history: IPageHistory;
    readonly tab: IPageTab;
    readonly data: Record<string, any>;
    readonly panels: IPagePanels;
    readonly grouped: IPage;

    /** Run this page's content as a script; only javascript/typescript pages are valid. */
    runScript(): Promise<string>;

    /**
     * Save this page through its content host; resolves false if Save As is cancelled.
     * Throws without writing when the file changed on disk or its encoding cannot hold the text; the error
     * says what to do.
     */
    save(): Promise<boolean>;
}

/**
 * The discriminant narrows the operation union:
 *
 * const editor = page.editor;
 * if (editor.id === "grid-json") {
 *     editor.addRows(5);
 * }
 */
