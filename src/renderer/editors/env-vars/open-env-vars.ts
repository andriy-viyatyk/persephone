import { EditorId } from "../../../shared/editor-ids";
import { boardVars } from "../../api/board-vars/BoardEnvStore";
import type { EnvVarsEditor } from "./EnvVarsEditor";

// =============================================================================
// persephone.var.show() — open the CONFIGURED board-vars file, scoped to the calling
// board's namespace.
//
// Mirrors PagesModel.openFile's "dispatch via openRawLink, then look the page up
// independently" shape rather than calling PagesLifecycleModel.openFile directly — that
// shape is what makes this work identically whether the file is fresh-opened or already
// open in another tab (see task doc, Background/design decision #7).
//
// Imports BoardEnvStore directly (not the api/board-vars barrel) to avoid a circular
// module dependency: the barrel re-exports board-vars-bridge.ts, which imports this file.
// =============================================================================

export async function openEnvVarsPage(namespace?: string): Promise<void> {
    const path = boardVars.filePath;
    if (!path) throw new Error("Board environment variables file is not configured.");

    const { app } = await import("../../api/app");
    const { createLinkData } = await import("../../../shared/link-data");
    await app.events.openRawLink.sendAsync(
        createLinkData(path, {
            target: EditorId.envVarsView,
            ...(namespace ? { envNamespace: namespace } : {}),
            sourceId: "board-vars-show",
        }),
    );

    const { pages } = await import("../../api/pages");
    const page = pages.query.findPageByFilePath(path);
    if (!page) throw new Error(`The environment variables file could not be opened: ${path}`);
    // An existing page can still be restoring; a failed restore rejects here.
    await page.restore.ready;
    // An existing page keeps its editor when the file is opened again.
    if (page.mainEditor?.editorId !== EditorId.envVarsView) await page.switchMainEditor(EditorId.envVarsView);
    const editor = page.mainEditor;
    if (editor?.editorId !== EditorId.envVarsView) {
        throw new Error(`The environment variables file is open in an editor that was not switched: ${path}`);
    }
    if (namespace) (editor as unknown as EnvVarsEditor).focusNamespace(namespace);
}
