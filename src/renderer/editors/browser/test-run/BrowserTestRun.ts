import type { BrowserEditor } from "../BrowserEditor";
import { releaseAutomationInputs } from "../../../automation/input";
import type { BrowserTestRunRelease, BrowserTestRunReleaseItem, BrowserTestRunStatus } from "../../../../shared/browser-test-run-release";

/** A page-side feature a run created and `release()` undoes per tab (`PageInitFeature`). */
export interface ReleasableTestRunFeature {
    readonly kind: "clock" | "clipboard";
    release(tabId: string): Promise<void>;
}

interface TabRecord {
    initScripts: Set<string>;
    routes: Set<string>;
    features: Set<ReleasableTestRunFeature>;
}

// Fixed texts: a release result never carries page-derived text (script sources, patterns, URLs, clipboard text).
const ERROR_TEXT: Record<BrowserTestRunReleaseItem, string> = {
    "init-script": "Could not remove an init script the run added.",
    "route": "Could not remove a request route the run added.",
    "clock": "Could not uninstall the browser clock the run installed.",
    "clipboard": "Could not reset the page clipboard.",
    "input": "Could not release held input.",
};

/**
 * What a web-app test run added to one browser page, and the one operation that undoes exactly that.
 *
 * A run opens when the page is adopted (`BrowserTestPowerAdoption.grant`) or, for a page the agent opened, when the runner
 * seeds storage state; it records only while open. Items that existed before the run are never recorded, so `release()`
 * never touches them. This class grants no power: `testPowerAdopted` is written only by `BrowserTestPowerAdoption`.
 */
export class BrowserTestRun {
    private active = false;
    private readonly tabs = new Map<string, TabRecord>();
    private releasing: Promise<BrowserTestRunRelease> | undefined;

    constructor(private readonly model: BrowserEditor) {
        model.tabReleased.subscribe((tabId) => { this.tabs.delete(tabId); });
    }

    get isActive(): boolean { return this.active; }

    /** Open a run. Records only; grants nothing. */
    begin(): void { this.active = true; }

    recordInitScript(tabId: string, id: string): void { this.record(tabId)?.initScripts.add(id); }
    forgetInitScript(tabId: string, id: string): void { this.tabs.get(tabId)?.initScripts.delete(id); }
    forgetInitScripts(tabId: string): void { this.tabs.get(tabId)?.initScripts.clear(); }
    recordRoute(tabId: string, id: string): void { this.record(tabId)?.routes.add(id); }
    recordFeature(tabId: string, feature: ReleasableTestRunFeature): void { this.record(tabId)?.features.add(feature); }
    forgetFeature(tabId: string, feature: ReleasableTestRunFeature): void { this.tabs.get(tabId)?.features.delete(feature); }

    status(): BrowserTestRunStatus {
        let initScripts = 0;
        let routes = 0;
        let features = 0;
        for (const record of this.tabs.values()) {
            initScripts += record.initScripts.size;
            routes += record.routes.size;
            features += record.features.size;
        }
        return { version: 1, active: this.active, recorded: { initScripts, routes, features } };
    }

    release(): Promise<BrowserTestRunRelease> {
        this.releasing ??= this.runRelease().finally(() => { this.releasing = undefined; });
        return this.releasing;
    }

    dispose(): void {
        this.tabs.clear();
        this.active = false;
    }

    private record(tabId: string): TabRecord | undefined {
        if (!this.active) return undefined;
        let record = this.tabs.get(tabId);
        if (!record) {
            record = { initScripts: new Set(), routes: new Set(), features: new Set() };
            this.tabs.set(tabId, record);
        }
        return record;
    }

    private async runRelease(): Promise<BrowserTestRunRelease> {
        const wasActive = this.active;
        const records = [...this.tabs];
        this.tabs.clear();
        this.active = false;

        const result: BrowserTestRunRelease = {
            version: 1,
            wasActive,
            removed: { initScripts: 0, routes: 0, clock: 0, clipboard: 0 },
            alreadyGone: { initScripts: 0, routes: 0 },
            errors: [],
        };
        const step = async (item: BrowserTestRunReleaseItem, tabId: string | undefined, action: () => Promise<void>): Promise<void> => {
            try {
                await action();
            } catch {
                result.errors.push({ item, ...(tabId !== undefined ? { tabId } : {}), message: ERROR_TEXT[item] });
            }
        };

        try {
            for (const [tabId, record] of records) {
                if (!this.model.findTab(tabId)) continue;
                for (const feature of record.features) {
                    await step(feature.kind, tabId, async () => {
                        await feature.release(tabId);
                        result.removed[feature.kind]++;
                    });
                }
                if (record.routes.size > 0) {
                    for (const id of record.routes) {
                        await step("route", tabId, async () => {
                            await this.model.target.ensureReady(tabId);
                            if (await this.model.target.cdp(tabId).removeRequestRoute(id)) result.removed.routes++;
                            else result.alreadyGone.routes++;
                        });
                    }
                }
                for (const id of record.initScripts) {
                    await step("init-script", tabId, async () => {
                        await this.model.target.ensureReady(tabId);
                        if (await this.model.target.cdp(tabId).removeInitScript(id)) result.removed.initScripts++;
                        else result.alreadyGone.initScripts++;
                    });
                }
            }

            await step("input", undefined, () => releaseAutomationInputs([
                ...this.model.state.get().tabs.map((tab) => this.model.guest.key(tab.id)),
                ...this.model.popups.list().map((popup) => this.model.guest.key(popup.id)),
            ]));
            for (const tab of this.model.state.get().tabs) this.model.automationMenuGuard.clearTab(tab.id);
        } finally {
            // Always last: the adoption is dropped even when every earlier step failed.
            this.model.testPowerAdoption.release();
        }
        return result;
    }
}
