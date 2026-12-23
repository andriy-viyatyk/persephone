import { api } from "../../../../ipc/renderer/api";
import { browserTestAdoptionConsent } from "./BrowserTestAdoptionConsent";
import type { BrowserEditor } from "../BrowserEditor";

export type TestAdoptionResult = "adopted" | "waiting-for-user";

export const TEST_ACCESS_DENIED = "The user declined test access to this page for this run.";

/**
 * Owns the deliberately ephemeral grant used by browser-test runner calls.
 *
 * Pages the agent opened, pages in a runner-created window and pages of a throwaway test instance are
 * adopted freely. Any other page is the user's: the first adoption in a run asks the user once, and the
 * answer (also a denial) is remembered for that run and page.
 */
export class BrowserTestPowerAdoption {
    constructor(private readonly model: BrowserEditor) {}

    async adopt(runId?: string): Promise<TestAdoptionResult> {
        const state = this.model.state.get();
        this.model.agentGate.requireAccess();
        if (state.testPowerAdopted || state.openedByAgent) return this.grant();
        const policy = await api.getTestAdoptionPolicy();
        if (!policy.consentRequired) return this.grant();
        const pageId = this.model.page?.id;
        if (!pageId) throw new Error("This browser page is not open in a window, so test access cannot be requested.");
        // A call without a run id has no memory: its answer is used once, then forgotten.
        const runKey = runId ?? "";
        const answer = browserTestAdoptionConsent.answerFor(runKey, pageId);
        if (answer === "asking") return "waiting-for-user";
        if (answer) {
            if (!runId) browserTestAdoptionConsent.forget(runKey, pageId);
            if (answer === "granted") return this.grant();
            throw new Error(TEST_ACCESS_DENIED);
        }
        browserTestAdoptionConsent.ask(runKey, pageId, this.describePage());
        return "waiting-for-user";
    }

    /** The only writer of `testPowerAdopted = false`; called last by `BrowserTestRun.release()`. */
    release(): void {
        this.model.state.update((state) => { state.testPowerAdopted = false; });
    }

    /** The only writer of `testPowerAdopted = true`. A fresh adoption opens the run recording; a re-adoption keeps the open run. */
    private grant(): TestAdoptionResult {
        if (!this.model.state.get().testPowerAdopted) this.model.testRun.begin();
        this.model.state.update((current) => { current.testPowerAdopted = true; });
        return "adopted";
    }

    private describePage(): { title: string; host: string } {
        const title = this.model.state.get().title || this.model.activeTab?.pageTitle || "";
        let host = "";
        try { host = new URL(this.model.currentUrl ?? "").host; } catch { /* no URL yet */ }
        return { title: title || host || "(untitled)", host: host || "(no address)" };
    }
}
