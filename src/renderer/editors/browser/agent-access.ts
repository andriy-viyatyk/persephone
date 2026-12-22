/**
 * May an agent (the `call` tree, an MCP-run or agent-origin script, or browser automation) read or drive a page?
 *
 * Incognito and Tor pages are private to the user — unless the agent opened the page itself
 * (`openedByAgent`, an ephemeral flag set by MCP tools and MCP-run scripts, never persisted, so a
 * restored page is the user's again). One rule used by browser facade target resolution and
 * AiVision's `Page.restricted()` (`scripting/api-wrapper/PageWrapper.ts`).
 *
 * In the browser editor, `BrowserAgentGate` (BrowserEditor.agentGate) is the only caller of the two predicates and the
 * refusal texts; `PageWrapper` keeps using this file directly.
 *
 * Dependency-free on purpose: those callers load at startup and must not pull the browser chunk.
 */
import { agentMayAccessBrowserPage, isPrivateBrowserSession, type IBrowserAccessFlags } from "../../../shared/browser-agent-access";

// The pure predicates live in shared/ so the test runner uses the same rule; renderer callers keep importing from here.
export { agentMayAccessBrowserPage, isPrivateBrowserSession };
export type { IBrowserAccessFlags };

export const BROWSER_TEST_POWER_REFUSAL = "This test power is available only on a page the agent opened (ctx.openBrowser() or pages.showBrowserPage over MCP) or one adopted with ctx.usePage(); a page the user opened is refused unless the user approves a prompt (asked once per test run) or the page is in a window the test runner created, and user-opened incognito/Tor pages cannot be adopted.";

export function agentMayUseBrowserTestPower(state: IBrowserAccessFlags | undefined): boolean {
    return agentMayAccessBrowserPage(state) && (!!state?.openedByAgent || !!state?.testPowerAdopted);
}

export const SESSION_ONLY_REFUSAL = "This page was opened out of an Incognito or Tor page by the user. Agent access is disabled for privacy protection; open your own private page and open content from it, pages that come from your pages are yours to read.";

export function privateBrowserRefusal(state: IBrowserAccessFlags): string {
    const mode = state.isTor ? "Tor" : "incognito";
    const remedy = "open a normal browser page instead (pages.showBrowserPage), or open your own private page — pages you open are yours to read";
    return `This browser page is in ${mode} mode and was opened by the user. Agent access is disabled for privacy protection; ${remedy}.`;
}
