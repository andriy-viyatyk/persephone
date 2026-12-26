import { EditorId } from "../../shared/editor-ids";
import { codedError } from "../../shared/coded-error";
import type { IPageHost } from "../api/pages/IPageHost";
import { agentMayAccessBrowserPage, privateBrowserRefusal, SESSION_ONLY_REFUSAL, type IBrowserAccessFlags } from "../editors/browser/agent-access";
import { isAgentCaller, type ScriptOrigin } from "./script-origin";

/** Why an agent may not use this page, or undefined. The one rule behind Page.restricted() and the members a script reads directly. */
export function pageAgentRefusal(page: IPageHost | null | undefined): string | undefined {
    if (!page) return undefined;
    if (page.sourceSession?.privacy === "user") return SESSION_ONLY_REFUSAL;
    const main = page.mainEditor;
    if (main?.editorId !== EditorId.browserView) return undefined;
    const state = main.state.get() as IBrowserAccessFlags;
    return agentMayAccessBrowserPage(state) ? undefined : privateBrowserRefusal(state);
}

/** Throws `private-page` for an agent or a board; the user's own script is never refused. */
export function assertCallerMayAccessPage(page: IPageHost | null | undefined, origin: ScriptOrigin | undefined): void {
    if (!isAgentCaller(origin)) return;
    const refusal = pageAgentRefusal(page);
    if (refusal) throw codedError("private-page", refusal);
}
