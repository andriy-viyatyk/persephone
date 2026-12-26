import type { AccessRecheck } from "../BrowserAgentGate";
import type { BrowserEditor } from "../BrowserEditor";
import { buildBrowserClockSource } from "./browser-clock-script";
import { PageInitFeature } from "./PageInitFeature";

/** Run state of the fake page clock: its init-script registration (a `PageInitFeature`) and CDP calls, for an already-resolved tab. */
export class BrowserPageClock {
    private readonly feature: PageInitFeature;

    constructor(private readonly model: BrowserEditor) {
        this.feature = new PageInitFeature(model, {
            kind: "clock",
            errors: {
                register: "Could not register browser clock for future documents.",
                install: "Could not install browser clock in the current document.",
                remove: "Could not fully uninstall browser clock.",
            },
            undoSource: "window[Symbol.for('persephone.browser-clock')]?.uninstall()",
        });
    }

    async install(tabId: string, initialTime: number, recheck?: AccessRecheck): Promise<void> {
        await this.feature.install(tabId, buildBrowserClockSource(initialTime), "replace", recheck);
    }

    async fastForward(tabId: string, ms: number, recheck?: AccessRecheck): Promise<void> {
        await this.model.target.ensureReady(tabId);
        recheck?.();
        const expression = `(() => { const clock = window[Symbol.for("persephone.browser-clock")]; if (!clock) throw new Error("Browser clock is not installed."); clock.fastForward(${ms}); })()`;
        try {
            await this.model.target.cdp(tabId).evaluate(expression);
        } catch {
            throw new Error("Could not advance browser clock.");
        }
    }

    async uninstall(tabId: string, recheck?: AccessRecheck): Promise<void> {
        await this.feature.remove(tabId, { recheck });
    }
}
