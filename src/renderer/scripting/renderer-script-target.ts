import { pages } from "../api/pages";

/** Resolve the explicit page or active work page for scripts; a right-pin popover never changes the default. */
export function resolveRendererScriptEditor(pageId?: string) {
    const page = pageId ? pages.query.findPage(pageId) : pages.query.activePage;
    if (pageId && !page) {
        throw new Error(`No page with id ${JSON.stringify(pageId)} is open in this window; list them with pages.all.`);
    }
    return page?.mainEditor ?? undefined;
}
