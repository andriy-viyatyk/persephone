import { t } from "../../../shared/i18n/t";
import { shell } from "../../api/shell";
import { ui } from "../../api/ui";
import { DialogButton } from "../../api/dialogs/dialog-buttons";
import type { TextFileModel } from "./TextFileModel";
import type { SaveProblem } from "./SourceSync";

export type SaveChoice = "overwrite" | "reload" | "compare" | "utf8" | "cancel";

export async function askSaveProblem(model: TextFileModel, problem: SaveProblem): Promise<SaveChoice> {
    const { title } = model.state.get();
    model.page?.documentPages?.show(model.id);
    if (problem.kind === "encoding") {
        const answer = await ui.confirm(
            t("editors.encodingMessage", { title, encoding: problem.encoding }),
            {
                title: t("editors.encodingTitle"),
                buttons: [DialogButton.saveAsUtf8, DialogButton.cancel],
                defaultButton: DialogButton.cancel,
            },
        );
        return answer === DialogButton.saveAsUtf8 ? "utf8" : "cancel";
    }

    const lines: string[] = [];
    const buttons: string[] = [DialogButton.overwrite];
    if (problem.kind === "unreadable") {
        lines.push(t("editors.sourceUnreadableMessage", { title, reason: problem.reason }), "",
            t("editors.overwriteHint"));
    } else {
        lines.push(t(problem.kind === "changed" ? "editors.sourceChangedMessage" : "editors.sourceDiffersMessage",
            { title }), "", t("editors.overwriteHint"), t("editors.reloadHint"));
        buttons.push(DialogButton.reload);
        // A locked disk text cannot be compared with an unlocked document.
        const comparable = !(model.state.get().password && !problem.disk.password
            && shell.encryption.isEncrypted(problem.disk.content));
        if (comparable && model.page?.documentPages?.canCompareWithDisk(model)) {
            lines.push(t("editors.compareHint"));
            buttons.push(DialogButton.compare);
        }
    }
    buttons.push(DialogButton.cancel);
    const answer = await ui.confirm(lines.join("\n"), {
        title: t("editors.sourceChangedTitle"), buttons, defaultButton: DialogButton.cancel,
    });
    if (answer === DialogButton.overwrite) return "overwrite";
    if (answer === DialogButton.reload) return "reload";
    if (answer === DialogButton.compare) return "compare";
    return "cancel";
}
