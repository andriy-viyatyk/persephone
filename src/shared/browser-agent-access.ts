/**
 * The pure part of the agent-access rule for browser pages: incognito and Tor pages are private to the user
 * unless the agent opened the page itself. Shared by the renderer (`renderer/editors/browser/agent-access.ts`)
 * and the test runner, which reads the same flags from `pages.all` rows. Dependency-free on purpose.
 */
export interface IBrowserAccessFlags {
    isIncognito?: boolean;
    isTor?: boolean;
    openedByAgent?: boolean;
    testPowerAdopted?: boolean;
}

export function isPrivateBrowserSession(state: IBrowserAccessFlags | undefined): boolean {
    return !!state && !!(state.isIncognito || state.isTor);
}

/** "user": from a private page the user opened (agents are refused). "agent": from a private page the agent opened. */
export type SessionPrivacy = "user" | "agent";

/** The privacy content taken out of a browser page with these flags carries; undefined for an ordinary page. */
export function privateSessionPrivacy(state: IBrowserAccessFlags | undefined): SessionPrivacy | undefined {
    if (!isPrivateBrowserSession(state)) return undefined;
    return state?.openedByAgent ? "agent" : "user";
}

export function agentMayAccessBrowserPage(state: IBrowserAccessFlags | undefined): boolean {
    return !isPrivateBrowserSession(state) || !!state?.openedByAgent;
}
