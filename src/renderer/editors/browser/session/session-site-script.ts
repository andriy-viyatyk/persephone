import { codedError } from "../../../../shared/coded-error";
import { api } from "../../../../ipc/renderer/api";
import { callSiteModelMethod } from "../site-extensions/site-model-call";
import { sessionEditor } from "./open-session-page";

/** Attaches the board's site script (read from main on every injection) on each declared host. */
export async function attachSessionScript(hosts: string[], name: string): Promise<void> {
    const editor = sessionEditor();
    if (!editor) throw codedError("not-found", "The session page is not open.");
    const provider = (): Promise<string> => api.browserSessionReadSiteScript();   // main re-reads and re-checks on each call
    for (const host of hosts) {
        const result = await editor.siteExtensions.attachTemporary({ host, name }, provider);
        for (const target of result.targets) {
            if (target.status === "error") console.warn(`[browser-session] site script on ${host}: ${target.error ?? "failed"}`);
        }
    }
}

export async function callSessionApp(method: string, args: unknown[], signal: AbortSignal): Promise<unknown> {
    const editor = sessionEditor();
    if (!editor) throw codedError("not-found", "The session page is not open.");
    return callSiteModelMethod(editor, editor.state.get().activeTabId, method, args, signal);
}
