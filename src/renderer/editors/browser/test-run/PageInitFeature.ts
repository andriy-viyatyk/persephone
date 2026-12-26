import type { AccessRecheck } from "../BrowserAgentGate";
import type { BrowserEditor } from "../BrowserEditor";
import type { ReleasableTestRunFeature } from "./BrowserTestRun";

export interface PageInitFeatureOptions {
    kind: "clock" | "clipboard";
    /** Verbatim error texts of the feature; `register` and `install` are used only by `replace` installs. */
    errors: { register?: string; install?: string; remove: string };
    /** Page-side expression evaluated before the registration is removed (clock: uninstall, clipboard: reset). */
    undoSource: string;
}

/**
 * One page-side feature (fake clock, clipboard recorder) that is installed in the current document and registered as an
 * init script for future ones, per inner tab. Owns the `tabId -> init-script id` map for its editor, drops a tab's entry
 * when the tab is released, and records itself in the editor's `BrowserTestRun` when it created the registration.
 */
export class PageInitFeature implements ReleasableTestRunFeature {
    readonly kind: "clock" | "clipboard";
    private readonly ids = new Map<string, string>();

    constructor(private readonly model: BrowserEditor, private readonly options: PageInitFeatureOptions) {
        this.kind = options.kind;
        model.tabReleased.subscribe((tabId) => this.dropTab(tabId));
    }

    has(tabId: string): boolean { return this.ids.has(tabId); }

    /**
     * Install in the current document and register for future documents. `replace`: an existing registration is removed
     * first (clock). `ensure`: an existing registration is kept and only the current document is (re)installed (clipboard).
     */
    async install(tabId: string, source: string, mode: "replace" | "ensure", recheck?: AccessRecheck): Promise<void> {
        await this.model.target.ensureReady(tabId);
        recheck?.();
        const cdp = this.model.target.cdp(tabId);
        if (mode === "ensure") {
            if (!this.ids.has(tabId)) {
                this.ids.set(tabId, await cdp.addInitScript(source));
                // Recorded as soon as the registration exists, so release removes it even if the evaluate below fails.
                this.model.testRun.recordFeature(tabId, this);
            }
            await cdp.evaluate(source);
            return;
        }

        if (this.ids.has(tabId)) await this.remove(tabId);
        let id: string;
        try {
            id = await cdp.addInitScript(source);
        } catch {
            throw new Error(this.options.errors.register ?? "Could not register the page feature for future documents.");
        }
        try {
            await cdp.evaluate(source);
        } catch {
            try { await cdp.removeInitScript(id); } catch { /* Keep the original install failure. */ }
            throw new Error(this.options.errors.install ?? "Could not install the page feature in the current document.");
        }
        this.ids.set(tabId, id);
        this.model.testRun.recordFeature(tabId, this);
    }

    /**
     * Page-side undo, then remove the registration, then forget the tab. Both steps always run; one error text at the end.
     * `force` evaluates the page side even without a registration (the legacy clipboard reset).
     */
    async remove(tabId: string, options?: { force?: boolean; recheck?: AccessRecheck }): Promise<void> {
        await this.model.target.ensureReady(tabId);
        options?.recheck?.();
        const id = this.ids.get(tabId);
        if (id === undefined && !options?.force) return;
        const cdp = this.model.target.cdp(tabId);
        let failed = false;
        try {
            await cdp.evaluate(this.options.undoSource);
        } catch {
            failed = true;
        }
        if (id !== undefined) {
            try {
                await cdp.removeInitScript(id);
            } catch {
                failed = true;
            }
            this.ids.delete(tabId);
        }
        this.model.testRun.forgetFeature(tabId, this);
        if (failed) throw new Error(this.options.errors.remove);
    }

    /** Called by `BrowserTestRun.release` for a recorded tab. */
    release(tabId: string): Promise<void> { return this.remove(tabId); }

    /** Tab closed: forget it and remove the registration best-effort while its guest still exists. */
    private dropTab(tabId: string): void {
        const id = this.ids.get(tabId);
        if (id === undefined) return;
        this.ids.delete(tabId);
        void this.removeBestEffort(tabId, id);
    }

    private async removeBestEffort(tabId: string, id: string): Promise<void> {
        try {
            await this.model.target.ensureReady(tabId);
            await this.model.target.cdp(tabId).removeInitScript(id);
        } catch { /* Tab release must continue if its CDP target is already unavailable. */ }
    }
}
