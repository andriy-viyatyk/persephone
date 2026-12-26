import { t } from "../../../shared/i18n/t";
import { shell } from "../../api/shell";
import { ui } from "../../api/ui";
import { DialogButton } from "../../api/dialogs/dialog-buttons";
import type { TextFileModel } from "./TextFileModel";
import type { SaveProblem } from "./SourceSync";
import type { DialogRaiser } from "../../api/dialogs/agent-visibility";

export type SaveChoice = "overwrite" | "reload" | "compare" | "utf8" | "cancel";

export async function askSaveProblem(model: TextFileModel, problem: SaveProblem): Promise<SaveChoice> {
    const { title } = model.state.get();
    const raiser = model.page;
    model.page?.documentPages?.show(model.id);
    if (problem.kind === "encoding") {
        const answer = await ui.confirm(
            t("editors.encodingMessage", { title, encoding: problem.encoding }),
            {
                title: t("editors.encodingTitle"),
                buttons: [DialogButton.saveAsUtf8, DialogButton.cancel],
                defaultButton: DialogButton.cancel,
            },
            raiser,
        );
        return answer === DialogButton.saveAsUtf8 ? "utf8" : "cancel";
    }

    if (problem.kind === "inexact") {
        const answer = await ui.confirm(
            t("editors.inexactMessage", { title, encoding: problem.encoding }),
            {
                title: t("editors.inexactTitle"),
                buttons: [DialogButton.overwrite, DialogButton.cancel],
                defaultButton: DialogButton.cancel,
            },
            raiser,
        );
        return answer === DialogButton.overwrite ? "overwrite" : "cancel";
    }

    if (problem.kind === "unreadable") {
        return askOverConflict(
            [t("editors.sourceUnreadableMessage", { title, reason: problem.reason }), "", t("editors.overwriteHint")],
            [DialogButton.overwrite],
            raiser,
        );
    }
    // A locked disk text cannot be compared with an unlocked document.
    const comparable = !(model.state.get().password && !problem.disk.password
        && shell.encryption.isEncrypted(problem.disk.content));
    return askSourceChanged(
        title,
        problem.kind === "changed" ? "editors.sourceChangedMessage" : "editors.sourceDiffersMessage",
        comparable && !!model.page?.documentPages?.canCompareWithDisk(model),
        raiser,
    );
}

/** The question before a save over a file that holds another text than the one that was read. */
export async function askSourceChanged(
    title: string,
    message: "editors.sourceChangedMessage" | "editors.sourceDiffersMessage",
    canCompare = false,
    raiser?: DialogRaiser,
): Promise<SaveChoice> {
    const lines = [t(message, { title }), "", t("editors.overwriteHint"), t("editors.reloadHint")];
    const buttons: string[] = [DialogButton.overwrite, DialogButton.reload];
    if (canCompare) {
        lines.push(t("editors.compareHint"));
        buttons.push(DialogButton.compare);
    }
    return askOverConflict(lines, buttons, raiser);
}

async function askOverConflict(lines: string[], choices: string[], raiser?: DialogRaiser): Promise<SaveChoice> {
    const buttons = [...choices, DialogButton.cancel];
    const answer = await ui.confirm(lines.join("\n"), {
        title: t("editors.sourceChangedTitle"), buttons, defaultButton: DialogButton.cancel,
    }, raiser);
    if (answer === DialogButton.overwrite) return "overwrite";
    if (answer === DialogButton.reload) return "reload";
    if (answer === DialogButton.compare) return "compare";
    return "cancel";
}
