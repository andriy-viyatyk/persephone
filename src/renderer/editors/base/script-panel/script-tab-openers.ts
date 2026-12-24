import { pages } from "../../../api/pages";
import type { ScriptTabOpeners } from "./ScriptPanel";

/** The pages that "Open in new tab" of the script panel creates. */
export const scriptTabOpeners: ScriptTabOpeners = {
    openPath: async (filePath, libraryRoot) => {
        const page = await pages.openPath(filePath);
        if (!page || !libraryRoot) return;
        const { attachExplorer } = await import("../../explorer/page-explorer");
        await attachExplorer(page, { rootPath: libraryRoot });
        page.ensureSecondaryViewsModel();
    },
    openLibraryRoot: (libraryRoot) => {
        pages.lifecycle.addEmptyPageWithNavPanel(libraryRoot);
    },
};
