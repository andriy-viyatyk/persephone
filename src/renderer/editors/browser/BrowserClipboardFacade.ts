import { agentMayUseBrowserTestPower, BROWSER_TEST_POWER_REFUSAL } from "./agent-access";
import type { BrowserEditor } from "./BrowserEditor";
import { pageClipboardRecorderSource } from "./page-clipboard-recorder";
import type { IAiVisionDescriptor, IAiVisible } from "ai-vision";
import { callSensitivePolicy, toAgentMember, type IPersephoneAiMember } from "../../../shared/ai-vision-call-policy";

const MEMBERS: readonly IPersephoneAiMember[] = [
    { name: "arm", kind: "method", signature: "arm()", summary: "Isolate the page's clipboard and observe its text/plain writes (current and future documents)." },
    { name: "readText", kind: "method", signature: "readText() -> string | null", summary: "Last text/plain the page wrote; null until one is observed.", sensitive: callSensitivePolicy("clipboard.readText") },
    { name: "writeText", kind: "method", signature: "writeText(text)", summary: "Stage text for the page's next clipboard read or Ctrl+V / Shift+Insert paste.", sensitive: callSensitivePolicy("clipboard.writeText") },
];

const registrations = new WeakMap<BrowserEditor, Map<string, string>>();

export class BrowserClipboardFacade implements IAiVisible {
    constructor(private readonly model: BrowserEditor) {}

    get aiVision(): IAiVisionDescriptor {
        return {
            kind: "BrowserClipboard",
            summary: "The page's clipboard, isolated for tests; never reads the OS clipboard.",
            members: MEMBERS.map(toAgentMember),
            help: "Call arm() before the page action. After arm(), copy, cut and paste (keys, context menu, Electron menu) and navigator.clipboard never touch the OS clipboard: copy and cut go to a private buffer, and paste delivers the staged writeText value (once), else the page's own last copy, as an untrusted paste event (insertText for an uncancelled editable target).",
            summarize: () => ({ kind: "BrowserClipboard" }),
        };
    }

    async arm(): Promise<void> {
        const tabId = this.requireAccess();
        await this.ensureRecorder(tabId);
    }

    async readText(): Promise<string | null> {
        const tabId = this.requireAccess();
        await this.ensureRecorder(tabId);
        await this.model.target.ensureReady(tabId);
        const result: unknown = await this.model.target.cdp(tabId).evaluate(pageClipboardRecorderSource("read"));
        return typeof result === "string" ? result : null;
    }

    async writeText(text: string): Promise<void> {
        if (typeof text !== "string") throw new TypeError("clipboard.writeText(text) requires a string.");
        const tabId = this.requireAccess();
        await this.ensureRecorder(tabId);
        await this.model.target.ensureReady(tabId);
        await this.model.target.cdp(tabId).evaluate(pageClipboardRecorderSource("write", text));
    }

    async clearClipboardForTestRun(): Promise<void> {
        const tabId = this.requireAccess();
        await this.model.target.ensureReady(tabId);
        try {
            await this.model.target.cdp(tabId).evaluate(pageClipboardRecorderSource("reset"));
        } finally {
            await removeRegistration(this.model, tabId);
        }
    }

    private requireAccess(): string {
        if (!agentMayUseBrowserTestPower(this.model.state.get())) throw new Error(BROWSER_TEST_POWER_REFUSAL);
        const tabId = this.model.state.get().activeTabId;
        if (!tabId) throw new Error("No active browser tab.");
        this.model.target.assertTabId(tabId, "clipboard");
        return tabId;
    }

    private async ensureRecorder(tabId: string): Promise<void> {
        await this.model.target.ensureReady(tabId);
        let map = registrations.get(this.model);
        if (!map) {
            map = new Map();
            registrations.set(this.model, map);
        }
        if (!map.has(tabId)) {
            const id = await this.model.target.cdp(tabId).addInitScript(pageClipboardRecorderSource("install"));
            map.set(tabId, id);
        }
        await this.model.target.cdp(tabId).evaluate(pageClipboardRecorderSource("install"));
    }
}

/** Remove a tab's registration before its guest is released; the CDP removal is best-effort. */
export function releaseBrowserClipboardTab(model: BrowserEditor, tabId: string): void {
    const id = registrations.get(model)?.get(tabId);
    registrations.get(model)?.delete(tabId);
    if (!id) return;
    void removeInitScriptBestEffort(model, tabId, id);
}

async function removeRegistration(model: BrowserEditor, tabId: string): Promise<void> {
    const map = registrations.get(model);
    const id = map?.get(tabId);
    map?.delete(tabId);
    if (map?.size === 0) registrations.delete(model);
    if (!id) return;
    await model.target.cdp(tabId).removeInitScript(id);
}

async function removeInitScriptBestEffort(model: BrowserEditor, tabId: string, id: string): Promise<void> {
    try {
        await model.target.ensureReady(tabId);
        await model.target.cdp(tabId).removeInitScript(id);
    } catch { /* Tab release must continue if its CDP target is already unavailable. */ }
}
