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

export function agentMayAccessBrowserPage(state: IBrowserAccessFlags | undefined): boolean {
    return !isPrivateBrowserSession(state) || !!state?.openedByAgent;
}
