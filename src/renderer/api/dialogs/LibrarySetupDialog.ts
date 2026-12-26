import { TDialogModel } from "../../core/state/model";
import { TComponentState } from "../../core/state/state";
import { fs } from "../../api/fs";
import { settings } from "../settings/settings";
import { ui } from "../../api/ui";
import { copyExampleScripts } from "../../api/library-service";
import { api } from "../../../ipc/renderer/api";
import { showDialog } from "./dialogs-state";
import { errMessage } from "../../../shared/utils";
import { t } from "../../../shared/i18n/t";
import { isArchivePath } from "../../core/utils/file-path";

export const librarySetupDialogId = Symbol("librarySetupDialog");

export interface LibrarySetupDialogProps {
    title?: string;
}

export interface LibrarySetupDialogState extends LibrarySetupDialogProps {
    folderPath: string;
    copyExamples: boolean;
    linking: boolean;
}

const defaultProps: LibrarySetupDialogState = {
    title: undefined,
    folderPath: "",
    copyExamples: true,
    linking: false,
};

export class LibrarySetupDialogModel extends TDialogModel<LibrarySetupDialogState, string | undefined> {
    setFolderPath = (folderPath: string) => {
        this.state.update((state) => { state.folderPath = folderPath; });
    };

    setCopyExamples = (copyExamples: boolean) => {
        this.state.update((state) => { state.copyExamples = copyExamples; });
    };

    browse = async () => {
        const result = await api.showOpenFolderDialog({
            title: t("dialogs.libraryChooseFolder"),
        });
        if (!this.isLive) return;
        if (result && result.length > 0) this.setFolderPath(result[0]);
    };

    link = async () => {
        const { folderPath, copyExamples } = this.state.get();
        const trimmed = folderPath.trim();
        if (!trimmed) return; // before runBusy: an empty field must not set the flag
        await this.runBusy("linking", async () => {
            // Creates the folder or proves that it is one. An archive path keeps the check, so the archive is not rewritten.
            if (!isArchivePath(trimmed) || !await fs.exists(trimmed)) await fs.mkdir(trimmed);
            if (!this.isLive) return;
            if (copyExamples) await copyExampleScripts(trimmed);
            if (!this.isLive) return;
            settings.set("script-library.path", trimmed);
            await this.close(trimmed);
        }, (error) => ui.notify(t("dialogs.libraryLinkError", { error: errMessage(error) }), "error"));
    };
}

export function showLibrarySetupDialog(props?: LibrarySetupDialogProps): Promise<string | undefined> {
    const model = new LibrarySetupDialogModel(
        new TComponentState({
            ...defaultProps,
            ...props,
        }),
    );
    return showDialog({
        viewId: librarySetupDialogId,
        model,
    });
}
