/**
 * Which dialogs, popup menus and toasts an agent may not read: those of a user's private page. The mark is computed
 * once, when the thing is raised, and stored on the entry.
 *
 * No `pages` singleton here: `api/pages.ts` registers the front-page provider.
 */
import { EditorId } from "../../../shared/editor-ids";
import { pageSourceSession, type ISourcePage } from "../pages/page-source-session";

/**
 * Who raised a dialog, menu or toast: a page (or a value captured from it), an agent's own script, the app itself
 * about its own files (no page content, and maybe before the pages exist), or nobody.
 */
export type DialogRaiser = ISourcePage | "agent-script" | "app" | null | undefined;

let frontPages: (() => readonly ISourcePage[]) | undefined;

export function setFrontPages(provider: () => readonly ISourcePage[]): void {
    frontPages = provider;
}

export function isPrivateToUser(page: ISourcePage): boolean {
    return pageSourceSession(page)?.privacy === "user";
}

export function isHiddenFromAgents(raiser: DialogRaiser): boolean {
    if (raiser === "agent-script" || raiser === "app") return false;
    if (raiser) return isPrivateToUser(raiser);
    // Unknown raiser: the page in front decides, and without a provider the thing stays private.
    return frontPages ? frontPages().some(isPrivateToUser) : true;
}

/** The raiser for something an editor raises. A detached non-browser editor names nobody. */
export function editorRaiser(editor: (NonNullable<ISourcePage["mainEditor"]> & {
    readonly page?: ISourcePage | null;
}) | null | undefined): ISourcePage | undefined {
    if (!editor || (!editor.page && editor.editorId !== EditorId.browserView)) return undefined;
    return { sourceSession: editor.page?.sourceSession, mainEditor: editor };
}
