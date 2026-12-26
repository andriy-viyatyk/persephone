import { api } from "../../../../ipc/renderer/api";
import { t } from "../../../../shared/i18n/t";
import { errMessage } from "../../../../shared/utils";
import { DialogButton, dialogButton } from "../../../api/dialogs/dialog-buttons";
import { pages } from "../../../api/pages";

export type TestAdoptionAnswer = "granted" | "denied" | "asking";

/** How many past runs keep their answers; older runs are forgotten. */
const REMEMBERED_RUNS = 8;

/**
 * The user's answers to "may this test run use test access on this page?", kept per (run id, page id) for
 * the life of the app. One shared instance: the answer outlives the page's per-test adoption.
 */
export class BrowserTestAdoptionConsent {
    private readonly runs = new Map<string, Map<string, TestAdoptionAnswer>>();

    answerFor(runId: string, pageId: string): TestAdoptionAnswer | undefined {
        return this.runs.get(runId)?.get(pageId);
    }

    forget(runId: string, pageId: string): void {
        this.runs.get(runId)?.delete(pageId);
    }

    /**
     * Opens the consent dialog once and records the answer when it closes. The dialog window is brought
     * to the front first (the same window and page reveal as a browser notification click), because the
     * user must answer it. Does not wait: callers poll `answerFor`.
     */
    ask(runId: string, pageId: string, description: { title: string; host: string }): void {
        this.record(runId, pageId, "asking");
        void this.prompt(runId, pageId, description);
    }

    private async prompt(runId: string, pageId: string, description: { title: string; host: string }): Promise<void> {
        try {
            const { showConfirmationDialog } = await import("../../../api/dialogs/ConfirmationDialog");
            void this.reveal(pageId);
            const choice = await showConfirmationDialog({
                title: t("api.testAccessTitle"),
                message: t("api.testAccessConfirmation", { title: description.title, host: description.host }),
                buttons: [dialogButton(DialogButton.yes), dialogButton(DialogButton.no)],
            }, pages.query.findPage(pageId));
            this.record(runId, pageId, choice === DialogButton.yes ? "granted" : "denied");
        } catch (error) {
            console.warn("Test access prompt failed: " + errMessage(error));
            this.record(runId, pageId, "denied");
        }
    }

    private async reveal(pageId: string): Promise<void> {
        try {
            await api.showWindowPage(await api.getWindowIndex(), pageId);
        } catch (error) {
            console.warn("Could not bring the window forward for the test access prompt: " + errMessage(error));
        }
    }

    private record(runId: string, pageId: string, answer: TestAdoptionAnswer): void {
        let answers = this.runs.get(runId);
        if (!answers) {
            answers = new Map();
            this.runs.set(runId, answers);
            while (this.runs.size > REMEMBERED_RUNS) {
                const oldest = this.runs.keys().next().value;
                if (oldest === undefined) break;
                this.runs.delete(oldest);
            }
        }
        answers.set(pageId, answer);
    }
}

export const browserTestAdoptionConsent = new BrowserTestAdoptionConsent();
