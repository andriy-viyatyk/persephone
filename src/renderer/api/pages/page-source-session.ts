/**
 * The rules for what a page inherits from the page it was opened out of (see `shared/source-session.ts`).
 *
 * - Privacy ("session only", from an Incognito or Tor page): nothing about the page is written to disk, and agents
 *   get the same answer for it as for the page it came from.
 * - Route (Tor, a proxy): the app loads nothing of the page's content over the direct connection by itself.
 *
 * Only `shared/`, `file-path` and types are imported: no browser chunk and no `pages` singleton.
 */
import { privateSessionPrivacy, type IBrowserAccessFlags } from "../../../shared/browser-agent-access";
import { mergeSourceSession, type SourceSession, type SourceSessionRequest } from "../../../shared/source-session";
import { EditorId } from "../../../shared/editor-ids";
import { isPlainLocalPath } from "../../core/utils/file-path";

export type { SourceSession, SourceSessionRequest };

/** The part of a page these rules read. */
export interface ISourcePage {
    readonly sourceSession?: SourceSession;
    readonly mainEditor?: {
        readonly editorId: string;
        /** A browser editor's live record. */
        readonly sourceSession?: SourceSession;
        readonly state: { get(): unknown };
    } | null;
}

/** The record of what is taken out of this page: its own, merged with that of a browser page. */
export function pageSourceSession(page: ISourcePage | null | undefined): SourceSession | undefined {
    if (!page) return undefined;
    const editor = page.mainEditor;
    if (editor?.editorId !== EditorId.browserView) return page.sourceSession;
    const privacy = privateSessionPrivacy(editor.state.get() as IBrowserAccessFlags);
    return mergeSourceSession(page.sourceSession, editor.sourceSession ?? (privacy ? { privacy } : undefined));
}

/** The one predicate for "nothing about this page may be written to disk". */
export function isSessionOnlyPage(page: ISourcePage | null | undefined): boolean {
    return !!pageSourceSession(page)?.privacy;
}

/** The one predicate for "the app may load this page's remote content over its own connection". */
export function mayLoadDirectly(page: ISourcePage | null | undefined): boolean {
    // An unknown page is closed: what it holds is not known.
    return !!page && !pageSourceSession(page)?.route;
}

/**
 * Content that never inherits: a plain local path or folder, an empty new document (nothing given), or a
 * browser editor, which has its own session rules.
 */
export function isOwnContent(source: string | { readonly editorId: string } | null | undefined): boolean {
    if (!source) return true;
    return typeof source === "string" ? isPlainLocalPath(source) : source.editorId === EditorId.browserView;
}

/**
 * The safety net for opens that name no source (link lists, markdown links, paste, compare): inherit the record of
 * the focused page while a user action is recent. It reads the page's record only, not a browser editor, so links
 * in the sidebar or bookmarks behave as before while a browser page is focused.
 */
export function inheritedSourceSession(focused: ISourcePage | null | undefined): SourceSession | undefined {
    return focused?.sourceSession && navigator.userActivation.isActive ? focused.sourceSession : undefined;
}

/** Every creating function calls this at its start, before any await and before the first write. */
export function resolveSourceSession(
    requested: SourceSessionRequest,
    ownContent: boolean,
    focused: ISourcePage | null | undefined,
): SourceSession | undefined {
    if (requested === false) return undefined;
    if (requested) return requested;
    return ownContent ? undefined : inheritedSourceSession(focused);
}
