import { t } from "../../../shared/i18n/t";
import { EditorId } from "../../../shared/editor-ids";
import { shell } from "../../api/shell";
import { ui } from "../../api/ui";
import { DialogButton } from "../../api/dialogs/dialog-buttons";
import { pages } from "../../api/pages";
import { canGroupLocked } from "../../api/pages/page-tab-state";
import { pageSessionPrivacy } from "../../api/pages/page-session-privacy";
import type { PageModel } from "../../api/pages/PageModel";
import type { EditorView } from "../../../shared/types";
import type { TextFileModel } from "./TextFileModel";
import type { SaveProblem, SourceText } from "./SourceSync";

export type SaveChoice = "overwrite" | "reload" | "compare" | "utf8" | "cancel";

/** The page a disk version can be grouped with; none for bookmarks, sidebar hosts and the popover. */
function comparablePage(model: TextFileModel): PageModel | undefined {
    const page = model.page ? pages.query.findPage(model.page.id) : undefined;
    if (!page || pages.query.isRightPinned(page.id) || !canGroupLocked(page)) return undefined;
    return pages.query.getTextFileHost(page.id) === model ? page : undefined;
}

export async function askSaveProblem(model: TextFileModel, problem: SaveProblem): Promise<SaveChoice> {
    const { title } = model.state.get();
    if (model.page) pages.navigation.showPage(model.id);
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
        if (comparable && comparablePage(model)) {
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

/** The disk version on the left, the user's document on the right (the editable side of compare mode). */
export function openDiskCompare(model: TextFileModel, disk: SourceText): void {
    const page = comparablePage(model);
    if (!page) return;
    const { title, language } = model.state.get();
    pages.layout.ungroup(page.id);
    const diskPage = pages.lifecycle.addEditorPage(
        EditorId.monaco as EditorView, language ?? "plaintext", t("editors.onDiskTitle", { title }),
        disk.content, undefined,
        { sessionOnly: pageSessionPrivacy(page) ?? false, password: disk.password },
    );
    // A pinned document stays in the pinned strip and is then the left side.
    if (page.pinSide !== "left") {
        const all = pages.state.get().pages;
        pages.layout.moveTabByIndex(all.indexOf(diskPage), all.indexOf(page));
    }
    pages.layout.groupTabs(page.id, diskPage.id, false);
    pages.layout.enterCompareMode(page.id);
    pages.navigation.showPage(page.id);
}
