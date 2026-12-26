import type { AccessRecheck } from "../BrowserAgentGate";
import type { BrowserEditor } from "../BrowserEditor";

/** Init-script management for one browser page: tab resolution, readiness and the CDP call. */
export class BrowserInitScripts {
    constructor(private readonly model: BrowserEditor) {}

    async add(source: string, options?: { tabId?: string }, recheck?: AccessRecheck): Promise<string> {
        if (typeof source !== "string") throw new TypeError("Init script source must be a string.");
        const tabId = this.model.target.resolveTabOption(options, "addInitScript()");
        // A tab that has not loaded yet (fresh page, inactive window) has no guest WebContents to register on.
        await this.model.target.ensureReady(tabId);
        recheck?.();
        const id = await this.model.target.cdp(tabId).addInitScript(source);
        this.model.testRun.recordInitScript(tabId, id);
        return id;
    }

    async remove(id: string, options?: { tabId?: string }): Promise<boolean> {
        if (typeof id !== "string") throw new TypeError("Init script ID must be a string.");
        const tabId = this.model.target.resolveTabOption(options, "removeInitScript()");
        const removed = await this.model.target.cdp(tabId).removeInitScript(id);
        this.model.testRun.forgetInitScript(tabId, id);
        return removed;
    }

    async clear(options?: { tabId?: string }): Promise<number> {
        const tabId = this.model.target.resolveTabOption(options, "clearInitScripts()");
        const removed = await this.model.target.cdp(tabId).clearInitScripts();
        this.model.testRun.forgetInitScripts(tabId);
        return removed;
    }
}
