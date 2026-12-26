import type { IContentPipe, IPipeDescriptor } from "./io.pipe";
import type { ILink } from "./io.tree";
import type { BoardSourceContext } from "../../../shared/board-source-context";

/**
 * A single revision selector for the File Diff editor (target === "file-diff").
 * Structurally identical to the editor's `RevSel` (single source of truth):
 *   - unstaged → working tree (live editor content)
 *   - staged   → the git index (`:path`)
 *   - head     → the last commit (`HEAD:path`)
 *   - commit   → a specific commit (`<hash>:path`); an empty `hash` means the
 *     empty tree (e.g. a root commit's absent parent → empty side).
 */
export type ILinkDiffRevision =
    | { kind: "unstaged" }
    | { kind: "staged" }
    /** `path`: the repository-relative name at that revision, when the file was renamed. */
    | { kind: "head"; path?: string }
    | { kind: "commit"; hash: string; shortHash: string; path?: string };

/** Output recorded by a Layer 1 or Layer 2 subscriber for Layer 3 to execute. */
export type ILinkAction =
    | { kind: "content" }
    | { kind: "browser" }
    | { kind: "folder-page"; path: string }
    | {
        kind: "capability";
        id: "image.edit";
        payload: { dataUrl: string; title: string };
    }
    | {
        kind: "capability";
        id: "http.request.open";
        payload: {
            url: string;
            method?: string;
            headers?: Record<string, string>;
            body?: string;
            title: string;
        };
    }
    | {
        // A board link handler: the capability's `open` runs on exactly this provider.
        kind: "capability";
        id: string;
        version: number;
        provider: string;
        payload: { url: string; source: string };
    }
    | { kind: "notice"; message: string; level: "warning" | "error" };

/**
 * Persistable link identity, link-item metadata, and HTTP request information.
 * This shape is independent of a single open attempt, so it can be stored on a
 * page as that page's source link.
 */
export interface ILinkCore extends Partial<ILink> {
    /** Raw link string — file path, URL, cURL command, etc. */
    href?: string;
    /** Resolved URL after Layer 1 parsing (normalized path, extracted cURL URL, etc.). */
    url?: string;
    /** HTTP headers. */
    headers?: Record<string, string>;
    /** HTTP method. */
    method?: string;
    /** HTTP body. */
    body?: string;
}

/**
 * Persistable routing and source-provenance metadata. These fields describe
 * where a link should open and why, rather than transient pipeline work.
 */
export interface ILinkNav {
    /** Target editor or capability ID. Callers seed it from ILink.target; Layer 2 resolvers may
     * set or override it before Layer 3 consumes it. */
    target?: string;
    /** Resolved pipe descriptor (set by Layer 2 resolvers). Persisted in page state. */
    pipeDescriptor?: IPipeDescriptor;
    /** ID of the source editor/model that initiated this link opening. */
    sourceId?: string;
    /** Main-attested board root carried to final external launch policy. */
    boardRoot?: string;
    /** Popup had an empty/non-board referrer and requires confirmation before OS launch. */
    unattributedPopup?: boolean;
    /** The selected tag when opened from a Tags panel (`sourceId === "link-tag"`). */
    selectedTag?: string;
    /** Explorer root that scopes a board's in-board boards switcher. */
    explorerRoot?: string;
    /** File a custom-editor board edits; rides its `persephone-board://` source link. */
    filePath?: string;
    /** Open-time sibling snapshot for a custom-editor board; persisted with its source identity. */
    sourceContext?: BoardSourceContext;
}

/**
 * One-open control state. These fields are consumed during the event pipeline
 * and must never be persisted as a page source link.
 */
export interface ILinkPipeline {
    /** Transient script-call request to await the opened page's current restore attempt. */
    waitForPageReady?: boolean;
    /** Set to `true` to short-circuit the current channel's pipeline. */
    handled?: boolean;
    /** Temporal pipe instance (set by Layer 2, consumed by Layer 3). */
    pipe?: IContentPipe;
    /** Layer 2 output consumed by the open pipeline; callers cannot request an action by seeding it. */
    action?: ILinkAction;
    /** Open in this specific page instead of a new tab. */
    pageId?: string;
    /** OUT: the page a handler created, when it created one the caller cannot find again
     *  by file path. Set by the directory branch, whose page is an empty page carrying an
     *  Explorer panel rather than a page bound to the folder — without this, `openFile()`
     *  reported `undefined` for a folder it had just opened successfully. Never an input:
     *  `pageId` above is the "navigate this page" request, and conflating the two would
     *  persist a bogus page id into `sourceLink`. */
    openedPageId?: string;
    /** Scroll to this line after opening. */
    revealLine?: number;
    /** Highlight occurrences of this text after opening. */
    highlightText?: string;
    /** Scroll to this document fragment (anchor / heading slug) after opening. */
    fragment?: string;
    /** Preselect the File Diff "from" (left) revision for a fresh editor. */
    diffFrom?: ILinkDiffRevision;
    /** Preselect the File Diff "to" (right) revision for a fresh editor. */
    diffTo?: ILinkDiffRevision;
    /** Preselect the Environment Variables editor's namespace section. */
    envNamespace?: string;
    /** Browser routing mode ("os-default" | "internal" | "incognito" | "profile:<name>"). */
    browserMode?: string;
    /** Route URL to a specific browser page (add/navigate tab). */
    browserPageId?: string;
    /** How to open in the target browser page ("navigate" | "addTab"). */
    browserTabMode?: "navigate" | "addTab";
    /** Fallback editor target when URL has no recognized extension. */
    fallbackTarget?: string;
    /** Decoded claimed folder for one folder-board open; never persisted. */
    folderPath?: string;
    /** Main-issued private-session capability for one claimed download; never persisted. */
    sessionHandle?: string;
    /** Privacy and route of the page this open was taken out of; `false` says it is not derived from the focused page. Never stored. */
    sourceSession?: { privacy?: "user" | "agent"; route?: "tor" | "incognito" | `profile:${string}` | "unknown" } | false;
    /** The kind of agent caller that sent this link event. Set by Persephone; never stored. */
    scriptCaller?: "agent" | "board";
}

/**
 * Unified link descriptor. It flows through `openRawLink → openLink → openContent`,
 * where callers and each pipeline layer enrich the same object.
 *
 * @example
 * await app.events.openRawLink.sendAsync(io.createLinkData("https://example.com", {
 *     target: "browser",
 *     browserMode: "incognito",
 * }));
 */
export type ILinkData = ILinkCore & Partial<ILinkNav> & Partial<ILinkPipeline>;

/** The persistence-safe subset stored on a page as its source link. */
export type StoredLinkData = ILinkCore & Partial<ILinkNav>;
