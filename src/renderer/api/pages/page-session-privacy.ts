/**
 * The rules for "session only" pages: a page opened out of an Incognito or Tor page. Nothing about it (address,
 * title, content, drafts) is written to disk, and agents get the same answer for it as for the page it came from.
 *
 * Only `shared/`, `file-path` and types are imported: no browser chunk and no `pages` singleton.
 */
import { privateSessionPrivacy, type IBrowserAccessFlags, type SessionPrivacy } from "../../../shared/browser-agent-access";
import { EditorId } from "../../../shared/editor-ids";
import { isPlainLocalPath } from "../../core/utils/file-path";

export type { SessionPrivacy };

/**
 * What an open asks for. A value marks the new page; `false` says "not derived from the focused page";
 * `undefined` leaves it to the safety net below. No request ever clears a flag a page already has.
 */
export type SessionPrivacyRequest = SessionPrivacy | false | undefined;

/** The part of a page these rules read. */
export interface IPrivacyPage {
    readonly sessionPrivacy?: SessionPrivacy;
    readonly mainEditor?: { readonly editorId: string; readonly state: { get(): unknown } } | null;
}

/** The privacy of what is taken out of this page: its own flag, else that of a private browser page. */
export function pageSessionPrivacy(page: IPrivacyPage | null | undefined): SessionPrivacy | undefined {
    if (!page) return undefined;
    if (page.sessionPrivacy) return page.sessionPrivacy;
    const editor = page.mainEditor;
    return editor?.editorId === EditorId.browserView
        ? privateSessionPrivacy(editor.state.get() as IBrowserAccessFlags)
        : undefined;
}

/** The one predicate for "nothing about this page may be written to disk". */
export function isSessionOnlyPage(page: IPrivacyPage | null | undefined): boolean {
    return pageSessionPrivacy(page) !== undefined;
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
 * The safety net for opens that name no source (link lists, markdown links, paste, compare): inherit the flag of
 * the focused page while a user action is recent. It reads the flag only, not a private browser editor, so links
 * in the sidebar or bookmarks behave as before while a private browser page is focused.
 */
export function inheritedSessionPrivacy(focused: IPrivacyPage | null | undefined): SessionPrivacy | undefined {
    return focused?.sessionPrivacy && navigator.userActivation.isActive ? focused.sessionPrivacy : undefined;
}

/** Every creating function calls this at its start, before any await and before the first write. */
export function resolveSessionPrivacy(
    requested: SessionPrivacyRequest,
    ownContent: boolean,
    focused: IPrivacyPage | null | undefined,
): SessionPrivacy | undefined {
    if (requested === false) return undefined;
    if (requested) return requested;
    return ownContent ? undefined : inheritedSessionPrivacy(focused);
}
