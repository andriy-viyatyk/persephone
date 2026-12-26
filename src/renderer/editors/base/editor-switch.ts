import type { PageModel } from "../../api/pages/PageModel";
import { editorCatalog } from "./editor-catalog";
import { editorSwitchStrategies } from "./editor-switch-strategies";
import { showConfirmationDialog } from "../../api/dialogs/ConfirmationDialog";
import { DialogButton, dialogButton } from "../../api/dialogs/dialog-buttons";
import { editorRaiser } from "../../api/dialogs/agent-visibility";
import { mayLoadDirectly } from "../../api/pages/page-source-session";
import { codedError } from "../../../shared/coded-error";
import { t } from "../../../shared/i18n/t";

/** Who asked for the switch. Anything that does not say "user" is a script or an agent. */
export type SwitchCaller = "user" | "script";

export async function switchMainEditor(
    page: PageModel, newEditorId: string, by: SwitchCaller = "script",
): Promise<void> {
    const oldEditor = page.mainEditor;
    if (!oldEditor || oldEditor.editorId === newEditorId) return;

    const candidate = editorCatalog.getSwitchCandidate(oldEditor, newEditorId);
    const strategy = editorSwitchStrategies.firstMatch(oldEditor, candidate);
    if (!strategy) throw new Error(`No editor registered for id: ${newEditorId}`);
    if (candidate.boardRoot && !mayLoadDirectly(page) && !candidate.takesRoutedContent) {
        const name = candidate.displayLabel ?? candidate.label;
        if (by !== "user") {
            throw codedError("routed-page", `routed-page: this content came from a Tor or proxied page, and the board "${name}" `
                + "may load content over the direct connection. Only the user can switch the page to it.");
        }
        const answer = await showConfirmationDialog({
            title: t("board.routedContentTitle"),
            message: t("board.routedContentQuestion", { name }),
            buttons: [{ id: "Open board", label: t("board.openBoard") }, dialogButton(DialogButton.cancel)],
        }, editorRaiser(oldEditor));
        // The page can have moved on while the question was open.
        if (answer !== "Open board" || page.isDisposed || page.isInert || page.mainEditor !== oldEditor) return;
    }
    await strategy.run(page, oldEditor, candidate);
}
