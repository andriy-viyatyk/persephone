import { evaluateInTarget } from "../../../automation/queries";
import { errMessage } from "../../../../shared/utils";
import type { BrowserEditor } from "../BrowserEditor";
import type { SiteActionDocument } from "./SiteActionDocument";
import type { SiteExtensionTrustPrompts } from "./site-extension-trust-prompt";
import type { TemporarySiteExtensionEntry, TemporarySiteExtensionOptions, TemporarySiteExtensions } from "./TemporarySiteExtensions";
import { TemporarySiteExtensionSource } from "./site-extension-source";
import { boundExtensionError, temporaryOutcome, type InjectionResult } from "./site-extension-result";
import { createTeardownExpression } from "./site-runtime-calls";

export interface TemporaryAttachmentHost {
    documentFor(tabId: string): SiteActionDocument | undefined;
    inject(tabId: string, entry: TemporarySiteExtensionEntry): Promise<InjectionResult>;
    discardPageExtension(tabId: string, targetAttached?: boolean): void;
}

type AttachTarget = { id: string; status: "injected" | "deferred" | "error"; error?: string };

/** Attaches, detaches and cleans up temporary site extensions across the editor's tabs. */
export class TemporarySiteExtensionAttacher {
    constructor(
        private readonly model: BrowserEditor,
        private readonly registry: TemporarySiteExtensions,
        private readonly prompts: SiteExtensionTrustPrompts,
        private readonly host: TemporaryAttachmentHost,
    ) {}

    async attach(options: TemporarySiteExtensionOptions, sourceProvider?: () => Promise<string>): Promise<{ host: string; targets: AttachTarget[] }> {
        const { entry, previous } = await this.registry.attach(options, sourceProvider);
        const targets: AttachTarget[] = [];
        const tabs = this.model.state.get().tabs;
        const cleanupFailures = previous
            ? new Map((await this.cleanupRevision(previous, tabs.map((tab) => tab.id))).map((failure) => [failure.id, failure.error]))
            : new Map<string, string>();
        for (const prompt of [...this.prompts.state.get().siteExtensionTrustPrompts]) {
            const promptTab = this.model.webview.get(prompt.internalTabId);
            if (!promptTab) continue;
            try {
                if (this.registry.match(new URL(promptTab.getURL())) === entry) {
                    this.prompts.clear(prompt.internalTabId, prompt.documentId);
                }
            } catch { /* A prompt for a non-HTTP document remains governed by the saved path. */ }
        }
        for (const tab of tabs) {
            const webview = this.model.webview.get(tab.id);
            let url: URL;
            try { url = new URL(webview?.getURL() ?? tab.url); } catch { continue; }
            if (this.registry.match(url) !== entry) continue;
            const cleanupError = cleanupFailures.get(tab.id);
            if (cleanupError) {
                targets.push({ id: tab.id, status: "error", error: cleanupError });
                this.registry.record(entry, tab.id, { status: "error", error: cleanupError });
                continue;
            }
            if (!webview || !this.model.webview.isReady(tab.id)) {
                targets.push({ id: tab.id, status: "deferred" });
                this.registry.record(entry, tab.id, { status: "deferred" });
                continue;
            }
            this.registry.record(entry, tab.id, { status: "pending" });
            const outcome = temporaryOutcome(await this.host.inject(tab.id, entry));
            targets.push({ id: tab.id, ...outcome });
            this.registry.record(entry, tab.id, outcome);
        }
        return { host: entry.host, targets };
    }

    async detach(host: string): Promise<{ status: "detached" | "not-found"; errors: { id: string; error: string }[] }> {
        const entry = this.registry.remove(host);
        if (!entry) return { status: "not-found", errors: [] };
        const errors = await this.cleanupRevision(entry, this.model.state.get().tabs.map((tab) => tab.id));
        return { status: "detached", errors };
    }

    private async cleanupRevision(entry: TemporarySiteExtensionEntry, tabIds: string[]): Promise<{ id: string; error: string }[]> {
        const { model, host } = this;
        const errors: { id: string; error: string }[] = [];
        for (const tabId of tabIds) {
            const doc = host.documentFor(tabId);
            if (!doc || doc.source.identity !== TemporarySiteExtensionSource.identityOf(entry)) continue;
            doc.cancel();
            const webview = model.webview.get(tabId);
            const current = (): boolean => host.documentFor(tabId) === doc && !!webview && model.webview.get(tabId) === webview
                && model.webview.isReady(tabId) && doc.isDocumentCurrent();
            if (!current()) {
                host.discardPageExtension(tabId, false);
                errors.push({ id: tabId, error: "The document became unavailable before extension cleanup; reload the tab to undo page effects." });
                continue;
            }
            try {
                const result = await evaluateInTarget(model.target, createTeardownExpression(doc.source.pagePredicate(), doc.id), tabId);
                if (!current() || String(result) !== "ok") {
                    errors.push({ id: tabId, error: "The extension cleanup could not be confirmed; reload the tab to undo page effects." });
                }
            } catch (error) {
                errors.push({ id: tabId, error: boundExtensionError(errMessage(error, "Extension cleanup failed.")) });
            }
            if (host.documentFor(tabId) === doc) {
                host.discardPageExtension(tabId);
                void model.pageRemote.probeForSiteExtensionReload(tabId).catch((): undefined => undefined);
            }
        }
        return errors;
    }
}
