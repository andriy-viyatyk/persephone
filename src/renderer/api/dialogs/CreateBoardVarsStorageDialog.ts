import { TDialogModel } from "../../core/state/model";
import { TComponentState } from "../../core/state/state";
import { fs } from "../../api/fs";
import { ui } from "../../api/ui";
import { settings } from "../settings/settings";
import { errMessage } from "../../../shared/utils";
import { showDialog } from "./dialogs-state";
import { t } from "../../../shared/i18n/t";

export const createBoardVarsStorageDialogId = Symbol("createBoardVarsStorageDialog");

/** `true` on Create, `undefined`/`false` on Cancel/Esc/X. */
export type CreateBoardVarsStorageResult = boolean | undefined;

export interface CreateBoardVarsStorageDialogState {
    path: string;
    /** Transient — a create is in flight; guards double-submit and disables Create. */
    creating: boolean;
}

export class CreateBoardVarsStorageDialogModel extends TDialogModel<
    CreateBoardVarsStorageDialogState,
    CreateBoardVarsStorageResult
> {
    setPath = (value: string) => this.state.update((state) => { state.path = value; });

    browse = async () => {
        const state = this.state.get();
        const picked = await fs.showSaveDialog({
            title: t("dialogs.createBoardVarsFileTitle"),
            defaultPath: state.path.trim() || undefined,
            filters: [
                { name: "Env JSON", extensions: ["env.json"] },
                { name: "JSON", extensions: ["json"] },
            ],
        });
        if (!this.isLive) return;
        if (picked) this.setPath(picked);
    };

    /** Create-on-click: write an empty store if needed, save the setting, and close on success. */
    submit = async () => {
        const path = this.state.get().path.trim();
        if (!path) return; // before runBusy: an empty field must not set the flag
        await this.runBusy("creating", async () => {
            if (!(await fs.exists(path))) await fs.write(path, "{}\n");
            if (!this.isLive) return;
            settings.set("board-vars.file", path);
            await this.close(true);
        }, (error) => ui.notify(t("dialogs.createBoardVarsError", { error: errMessage(error) }), "error"));
    };
}

/** Shows the create-storage dialog, defaulting to the currently-configured `board-vars.file`
 *  path if one is set, or the Persephone data folder otherwise. */
export async function showCreateBoardVarsStorageDialog(): Promise<boolean> {
    const defaultPath = settings.get("board-vars.file") || (await fs.dataFileName("board-vars.env.json"));
    const model = new CreateBoardVarsStorageDialogModel(
        new TComponentState({
            path: defaultPath,
            creating: false,
        }),
    );
    const result = await showDialog({
        viewId: createBoardVarsStorageDialogId,
        model,
    });
    return result === true;
}
