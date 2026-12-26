import { api } from "../../../ipc/renderer/api";
import type { PagesModel } from "./PagesModel";
import type { PageModel } from "./PageModel";

/**
 * A window that is destroyed, and a move, end the private sessions of their pages. Asks page by page, with the page in
 * front. False: the user keeps one.
 */
export async function confirmSessionLoss(model: PagesModel, pages: readonly PageModel[], onAsk?: () => void): Promise<boolean> {
    for (const page of pages) {
        const holders = page.editors.filter((editor) => editor.unsavedSessionData);
        if (!holders.length) continue;
        onAsk?.();
        model.navigation.showPage(page.id);
        // The window may be hidden in the tray, or covered by the window a move just opened.
        // Main knows the window's index; `window/window` would pull the pages back into this module's imports.
        void api.getWindowIndex().then((windowIndex) => api.showWindowPage(windowIndex, page.id));
        for (const editor of holders) if (!(await editor.confirmSessionLoss())) return false;
    }
    return true;
}
