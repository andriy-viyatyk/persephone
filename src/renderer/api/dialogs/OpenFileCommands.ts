import { createLinkData } from "../../../shared/link-data";
import { t } from "../../../shared/i18n/t";
import { api } from "../../../ipc/renderer/api";
import { showOpenUrlDialog } from "./OpenUrlDialog";

/** The id of the page that the link opened, when the pipeline reports one. */
async function sendOpenRawLink(href: string): Promise<string | undefined> {
    const { app } = await import("../app");
    const data = createLinkData(href);
    await app.events.openRawLink.sendAsync(data);
    return data.openedPageId;
}

export async function openFileWithDialog(): Promise<string | undefined> {
    const result = await showOpenUrlDialog();
    if (!result) return;

    if (result.type === "url") {
        return sendOpenRawLink(result.value);
    } else if (result.type === "file") {
        return openFileFromDialog();
    }
}

export async function openFileFromDialog(): Promise<string | undefined> {
    const filePaths = await api.showOpenFileDialog({
        title: t("dialogs.openUrlFile"),
        multiSelections: false,
    });
    if (filePaths && filePaths.length > 0) {
        return sendOpenRawLink(filePaths[0]);
    }
}
