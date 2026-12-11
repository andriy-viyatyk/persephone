import { codedError } from "../../../shared/coded-error";
import { agentMayAccessBrowserPage, agentMayUseBrowserTestPower, BROWSER_TEST_POWER_REFUSAL, privateBrowserRefusal, type IBrowserAccessFlags } from "./agent-access";
import type { BrowserEditor } from "./BrowserEditor";

/** What a browser agent member needs: nothing of its own ("open": open to the user's own scripts; an agent caller needs page access), page access, or test power. */
export type BrowserMemberTier = "open" | "page" | "test";

/** Re-checks the same tier after an await (power can be released while a call waits). */
export type AccessRecheck = () => void;

/**
 * The only browser-editor owner of the agent access rule's two predicates and refusal texts. Facade members reach it
 * through their declared tier (scripting/api-wrapper/browser/browser-member-tier.ts); model collaborators contain no
 * gate. `PageWrapper` uses agent-access.ts directly on purpose (it loads at startup and must not pull this chunk).
 */
export class BrowserAgentGate {
    constructor(private readonly model: Pick<BrowserEditor, "state">) {}

    mayAccess(state: IBrowserAccessFlags = this.model.state.get()): boolean {
        return agentMayAccessBrowserPage(state);
    }

    mayUseTestPower(state: IBrowserAccessFlags = this.model.state.get()): boolean {
        return agentMayUseBrowserTestPower(state);
    }

    /** The private-page refusal text, or undefined when access is allowed (for return-value refusals). */
    accessRefusal(state: IBrowserAccessFlags = this.model.state.get()): string | undefined {
        return agentMayAccessBrowserPage(state) ? undefined : privateBrowserRefusal(state);
    }

    /** Throws the coded `private-page` refusal (EPIC-234); same text as before. */
    requireAccess(): void {
        const state = this.model.state.get();
        if (!agentMayAccessBrowserPage(state)) throw codedError("private-page", privateBrowserRefusal(state));
    }

    /** Throws `BROWSER_TEST_POWER_REFUSAL` as a plain Error, exactly as today (it is not coded now, and stays so). */
    requireTestPower(): void {
        if (!agentMayUseBrowserTestPower(this.model.state.get())) throw new Error(BROWSER_TEST_POWER_REFUSAL);
    }

    /** An agent caller is held to page access even on a tier "open" member; the user's own scripts are not. */
    requireAgentCallerAccess(agentCaller: boolean): void {
        if (agentCaller) this.requireAccess();
    }

    require(tier: BrowserMemberTier, agentCaller = false): void {
        if (tier === "open") this.requireAgentCallerAccess(agentCaller);
        else if (tier === "page") this.requireAccess();
        else this.requireTestPower();
    }
}
