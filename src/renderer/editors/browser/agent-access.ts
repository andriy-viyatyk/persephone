/**
 * May an agent (the `call` tree, an MCP-run script, or browser automation) read or drive a page?
 *
 * Incognito and Tor pages are private to the user — unless the agent opened the page itself
 * (`openedByAgent`, an ephemeral flag set by MCP tools and MCP-run scripts, never persisted, so a
 * restored page is the user's again). One rule used by browser facade target resolution and
 * AiVision's `Page.restricted()` (`scripting/api-wrapper/PageWrapper.ts`).
 *
 * Dependency-free on purpose: those callers load at startup and must not pull the browser chunk.
 */
export interface IBrowserAccessFlags {
    isIncognito?: boolean;
    isTor?: boolean;
    openedByAgent?: boolean;
    testPowerAdopted?: boolean;
}

export function isPrivateBrowserSession(state: IBrowserAccessFlags | undefined): boolean {
    return !!state && (state.isIncognito || state.isTor);
}

export function agentMayAccessBrowserPage(state: IBrowserAccessFlags | undefined): boolean {
    return !isPrivateBrowserSession(state) || !!state?.openedByAgent;
}

export const BROWSER_TEST_POWER_REFUSAL = "This test power is available only on a page the agent opened (ctx.openBrowser() or pages.showBrowserPage over MCP) or one adopted with ctx.usePage(); a page the user opened is refused unless the user approves a prompt (asked once per test run) or the page is in a window the test runner created, and user-opened incognito/Tor pages cannot be adopted.";

export function agentMayUseBrowserTestPower(state: IBrowserAccessFlags | undefined): boolean {
    return agentMayAccessBrowserPage(state) && (!!state?.openedByAgent || !!state?.testPowerAdopted);
}

export function privateBrowserRefusal(state: IBrowserAccessFlags): string {
    const mode = state.isTor ? "Tor" : "incognito";
    const remedy = "open a normal browser page instead (pages.showBrowserPage), or open your own private page — pages you open are yours to read";
    return `This browser page is in ${mode} mode and was opened by the user. Agent access is disabled for privacy protection; ${remedy}.`;
}
