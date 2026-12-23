import type { AccessRecheck } from "../BrowserAgentGate";
import type { BrowserEditor } from "../BrowserEditor";
import { pageClipboardRecorderSource } from "./page-clipboard-recorder";
import { PageInitFeature } from "./PageInitFeature";

/** Run state of the page clipboard recorder: its init-script registration (a `PageInitFeature`) and CDP calls, for an already-resolved tab. */
export class BrowserClipboardRecorder {
    private readonly feature: PageInitFeature;

    constructor(private readonly model: BrowserEditor) {
        this.feature = new PageInitFeature(model, {
            kind: "clipboard",
            errors: { remove: "Could not fully reset browser clipboard." },
            undoSource: pageClipboardRecorderSource("reset"),
        });
    }

    async arm(tabId: string, recheck?: AccessRecheck): Promise<void> {
        await this.ensure(tabId, recheck);
    }

    async read(tabId: string, recheck?: AccessRecheck): Promise<string | null> {
        await this.ensure(tabId, recheck);
        await this.model.target.ensureReady(tabId);
        const result: unknown = await this.model.target.cdp(tabId).evaluate(pageClipboardRecorderSource("read"));
        return typeof result === "string" ? result : null;
    }

    async write(tabId: string, text: string, recheck?: AccessRecheck): Promise<void> {
        await this.ensure(tabId, recheck);
        await this.model.target.ensureReady(tabId);
        await this.model.target.cdp(tabId).evaluate(pageClipboardRecorderSource("write", text));
    }

    /** Reset the recorder and drop its registration (the registration is removed even if the page-side reset throws). */
    async resetForTestRun(tabId: string, recheck?: AccessRecheck): Promise<void> {
        await this.feature.remove(tabId, { force: true, recheck });
    }

    private async ensure(tabId: string, recheck?: AccessRecheck): Promise<void> {
        await this.feature.install(tabId, pageClipboardRecorderSource("install"), "ensure", recheck);
    }
}
