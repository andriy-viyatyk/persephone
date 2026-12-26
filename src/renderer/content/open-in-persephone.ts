import { EditorId } from "../../shared/editor-ids";
import { getLanguageByExtension } from "../core/utils/language-mapping";
import { fpExtname } from "../core/utils/file-path";
import { editorCatalog } from "../editors/base/editor-catalog";
import type { SourceSession } from "../api/pages/page-source-session";

/**
 * Whether Persephone has its own editor or board for this local file: a dedicated built-in editor
 * (image, video, archive, Markdown, a `.note.json`…), an installed board that claims the file, or a
 * text language Monaco knows by extension. A file with none of these (an `.exe`, a `.docx`, a file
 * with no extension) belongs to the operating system's default application.
 *
 * Used by the browser Downloads popup to choose between opening a download in a tab and handing
 * it to Windows.
 */
export function canOpenInPersephone(filePath: string): boolean {
    const editorId = editorCatalog.resolveFile(filePath);
    if (editorId && editorId !== EditorId.monaco) return true;
    const extension = fpExtname(filePath);
    return !!extension && !!getLanguageByExtension(extension);
}

/** Open a local file in a Persephone tab with its default editor or board, or show the tab that
 *  already has it open. `sourceSession` marks the new page for a download of a private or routed page. */
export async function openInPersephone(filePath: string, sourceSession?: SourceSession): Promise<void> {
    const { pages } = await import("../api/pages");
    const page = pages.query.findPageByFilePath(filePath);
    if (page) {
        pages.navigation.showPage(page.id);
        return;
    }
    const { app } = await import("../api/app");
    await app.openRawLink(filePath, { sourceSession });
}
