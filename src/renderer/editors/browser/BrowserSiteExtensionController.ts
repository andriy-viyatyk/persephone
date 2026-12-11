import { siteExtensionStore } from "../../api/site-extensions";
import type { SiteExtensionRecord } from "../../api/site-extensions";
import type { SiteExtensionReloadResult, SiteActionOutcome } from "../../api/types/site-extensions";
import { siteExtensionTrust, sameSiteExtensionHostSet } from "../../api/site-extension-trust";
import { sameSiteExtensionRequestRules } from "../../../shared/site-extension-request-rules";
import { api } from "../../../ipc/renderer/api";
import type { SiteActionItem } from "../../../shared/site-extension-actions";
import { SiteExtensionTrustPrompt, SiteExtensionTrustPrompts } from "./site-extension-trust-prompt";
import type { BrowserEditor } from "./BrowserEditor";
import { isPrivateBrowserSession } from "./agent-access";
import { ensureTargetReady } from "../../automation/page-events";
import { evaluateInTarget, EvaluationError } from "../../automation/queries";
import { errMessage } from "../../../shared/utils";
import { withTimeout } from "../../core/utils/utils";
import { SiteActionDocument } from "./SiteActionDocument";
import { TemporarySiteExtensions } from "./TemporarySiteExtensions";
import type { TemporarySiteExtensionEntry, TemporarySiteExtensionOptions } from "./TemporarySiteExtensions";
import { TemporarySiteExtensionAttacher } from "./TemporarySiteExtensionAttacher";
import { createExistingTeardownExpression, createInjectionExpression, createTeardownExpression } from "./site-runtime-calls";
import { mapTemporaryExtensionErrorLocation, type TemporaryExtensionSourceFile } from "./temporary-extension-sources";
import { isSavedHostPage, SavedSiteExtensionSource, TemporarySiteExtensionSource, type SiteExtensionSource } from "./site-extension-source";
import {
    boundExtensionError, extensionError, interpretInjectionDetail, INJECTED, NOT_CURRENT, temporaryOutcome,
    type InjectionResult,
} from "./site-extension-result";

interface BuiltInjection {
    expression: string;
    sourceStartLine: number;
    files: TemporaryExtensionSourceFile[];
}

// Tuning: how long a reload waits for the page model to register again, and how often it checks.
const RELOAD_REGISTRATION_DEADLINE_MS = 3_000;
const RELOAD_REGISTRATION_POLL_MS = 50;

export class BrowserSiteExtensionController {
    private readonly model: BrowserEditor;
    readonly temporary = new TemporarySiteExtensions();
    private readonly prompts: SiteExtensionTrustPrompts;
    private readonly attacher: TemporarySiteExtensionAttacher;
    private readonly siteDocuments = new Map<string, number>();
    private readonly injectedSiteExtensions = new Map<string, { documentId: number; name: string }>();
    private readonly actionDocuments = new Map<string, SiteActionDocument>();
    private readonly unsubscribeTrust: () => void;

    constructor(model: BrowserEditor) {
        this.model = model;
        this.prompts = new SiteExtensionTrustPrompts({
            activeTabId: () => this.model.state.get().activeTabId,
            documentId: (tabId) => this.documentId(tabId),
        });
        this.attacher = new TemporarySiteExtensionAttacher(model, this.temporary, this.prompts, {
            documentFor: (tabId) => this.actionDocuments.get(tabId),
            inject: (tabId, entry) => this.injectSource(this.temporarySource(entry), tabId, this.documentId(tabId)),
            discardPageExtension: (tabId, targetAttached) => this.discardPageExtension(tabId, targetAttached),
        });
        model.webview.guestDetached.subscribe((tabId) => this.releaseGuest(tabId));
        model.tabReleased.subscribe((tabId) => this.onTabReleased(tabId));
        this.unsubscribeTrust = siteExtensionTrust.subscribeSnapshot((snapshot) => this.refreshTrust(snapshot));
    }

    get state(): SiteExtensionTrustPrompts["state"] { return this.prompts.state; }

    documentId(tabId: string): number {
        return this.siteDocuments.get(tabId) ?? 0;
    }

    activePrompt() { return this.prompts.active(); }

    agentPrompt() { return this.prompts.agent(); }

    dismissPrompt(tabId: string, documentId: number): void { this.prompts.dismiss(tabId, documentId); }

    extensionName(tabId: string): string | undefined {
        const marker = this.injectedSiteExtensions.get(tabId);
        return marker?.documentId === this.documentId(tabId) ? marker.name : undefined;
    }

    onDocumentReady(tabId: string): void {
        void this.inject(tabId);
    }

    onNavigationStarted(tabId: string, isMainFrame: boolean, isSameDocument: boolean): void {
        if (isMainFrame && !isSameDocument) this.clear(tabId);
    }

    onNavigation(tabId: string): void {
        this.clear(tabId);
        this.temporary.forgetTab(tabId);
        this.siteDocuments.set(tabId, this.documentId(tabId) + 1);
        this.prompts.forgetTab(tabId);
    }

    /** The guest went (tab closed, view unmounted, editor disposed): cancel what is bound to it. */
    private releaseGuest(tabId: string): void {
        this.clear(tabId);
        this.temporary.forgetTab(tabId);
    }

    /** The tab is gone for good: also drop the tab-only records. */
    private onTabReleased(tabId: string): void {
        this.releaseGuest(tabId);
        this.siteDocuments.delete(tabId);
        this.prompts.forgetTab(tabId);
    }

    onActiveTabChanged(tabId: string): void {
        this.actionDocuments.get(tabId)?.interrupt();
    }

    refreshTrust(snapshot = siteExtensionTrust.snapshot): void {
        for (const [tabId, doc] of this.actionDocuments) {
            if (!doc.isCurrent(false)) this.clear(tabId);
        }
        this.prompts.refresh(snapshot);
    }

    /** The one answer to "is this tab still on the document this work started for". */
    isDocumentCurrent(tabId: string, documentId: number, matches: (url: URL) => boolean): boolean {
        if (this.documentId(tabId) !== documentId) return false;
        const webview = this.model.webview.get(tabId);
        if (!webview) return false;
        try { return matches(new URL(webview.getURL())); } catch { return false; }
    }

    listTemporary(): ReturnType<TemporarySiteExtensions["list"]> { return this.temporary.list(); }

    attachTemporary(options: TemporarySiteExtensionOptions, sourceProvider?: () => Promise<string>): ReturnType<TemporarySiteExtensionAttacher["attach"]> {
        return this.attacher.attach(options, sourceProvider);
    }

    detachTemporary(host: string): ReturnType<TemporarySiteExtensionAttacher["detach"]> {
        return this.attacher.detach(host);
    }

    private clear(tabId: string, targetAttached = true): void {
        const actions = this.actionDocuments.get(tabId);
        if (targetAttached) actions?.cancel();
        else actions?.cancelAfterTargetDetach();
        this.actionDocuments.delete(tabId);
        if (this.injectedSiteExtensions.delete(tabId) || actions) this.model.pageRemote.notifyChanged();
    }

    /** Drop the tab's action document and the page model it published, so the next probe starts fresh. */
    private discardPageExtension(tabId: string, targetAttached = true): void {
        this.clear(tabId, targetAttached);
        this.model.pageRemote.resetPageModel(tabId);
    }

    dispose(): void {
        this.unsubscribeTrust();
        for (const tabId of new Set([...this.injectedSiteExtensions.keys(), ...this.actionDocuments.keys()])) this.clear(tabId, false);
        this.temporary.clear();
        this.siteDocuments.clear();
        this.prompts.dispose();
    }

    private setMarker(tabId: string, documentId: number, name: string): void {
        const previous = this.injectedSiteExtensions.get(tabId);
        if (previous?.documentId === documentId && previous.name === name) return;
        this.injectedSiteExtensions.set(tabId, { documentId, name });
        this.model.pageRemote.notifyChanged();
    }

    async trustPrompt(tabId: string, documentId: number): Promise<"trusted" | "changed" | "unavailable" | "not-current"> {
        const prompt = this.prompts.find(tabId, documentId);
        const documentCurrent = (): boolean => !!prompt && this.isDocumentCurrent(tabId, documentId, (url) => isSavedHostPage(url, prompt.host));
        if (!prompt || !documentCurrent()) return "not-current";
        if (!prompt.available) return "unavailable";
        const current = await siteExtensionStore.findForHost(prompt.host).catch((): undefined => undefined);
        if (!documentCurrent()) return "not-current";
        if (!current || current.id !== prompt.id || !sameSiteExtensionHostSet(current.hosts, prompt.hosts)
            || !sameSiteExtensionHostSet(current.fetchHosts, prompt.fetchHosts)
            || !sameSiteExtensionRequestRules(current.requestRules, prompt.requestRules)) {
            if (current) this.prompts.set(SiteExtensionTrustPrompt.from(current, tabId, documentId, prompt.host));
            else this.prompts.set({ ...prompt, available: false });
            return current ? "changed" : "unavailable";
        }
        await siteExtensionTrust.trust(current.id, prompt.hosts, prompt.fetchHosts, prompt.requestRules);
        if (!documentCurrent()) return "trusted";
        this.prompts.clear(tabId, documentId);
        await this.injectSource(this.savedSource(current, prompt.host), tabId, documentId);
        return "trusted";
    }

    private savedSource(extension: SiteExtensionRecord, host: string): SavedSiteExtensionSource {
        return new SavedSiteExtensionSource(extension, host, { isPrivateSession: () => isPrivateBrowserSession(this.model.state.get()) });
    }

    private temporarySource(entry: TemporarySiteExtensionEntry): TemporarySiteExtensionSource {
        return new TemporarySiteExtensionSource(entry, this.temporary);
    }

    private temporaryFor(tabId: string): TemporarySiteExtensionEntry | undefined {
        const webview = this.model.webview.get(tabId);
        if (!webview) return undefined;
        try { return this.temporary.match(new URL(webview.getURL())); } catch { return undefined; /* Saved-extension selection handles non-URL documents. */ }
    }

    /** The https host of the tab's page when it is ready and not in a private session. */
    private readyHttpsHost(tabId: string): string | undefined {
        if (isPrivateBrowserSession(this.model.state.get())) return undefined;
        const webview = this.model.webview.get(tabId);
        if (!webview || !this.model.webview.isReady(tabId)) return undefined;
        try { const url = new URL(webview.getURL()); return url.protocol === "https:" ? url.hostname : undefined; }
        catch { return undefined; }
    }

    async reload(): Promise<SiteExtensionReloadResult> {
        const tabId = this.model.state.get().activeTabId;
        const documentId = this.documentId(tabId);
        const temporary = this.temporaryFor(tabId);
        if (temporary) return this.reloadTemporary(tabId, documentId, temporary);
        const notCurrent = (): SiteExtensionReloadResult => ({ status: "not-current", registered: false });
        const host = this.readyHttpsHost(tabId);
        const isCurrent = (): boolean => host !== undefined && this.model.state.get().activeTabId === tabId
            && this.model.webview.isReady(tabId) && !isPrivateBrowserSession(this.model.state.get())
            && this.isDocumentCurrent(tabId, documentId, (url) => isSavedHostPage(url, host));
        if (host === undefined || !isCurrent()) return notCurrent();
        await siteExtensionTrust.load().catch((): undefined => undefined);
        if (!isCurrent()) return notCurrent();
        const found = await siteExtensionStore.findForHost(host).catch((): undefined => undefined);
        if (!isCurrent()) return notCurrent();
        if (!found) return { status: "no-extension", registered: false };
        const grant = siteExtensionTrust.get(found.id);
        if (grant && !grant.enabled) return { status: "disabled", registered: false };
        if (!siteExtensionTrust.isGranted(found)) {
            this.prompts.show(tabId, documentId, found, host);
            return { status: "waiting-for-user", registered: false };
        }
        if (!isCurrent()) return notCurrent();
        try {
            if (!await this.model.target.cdp(tabId).attach({ aiVisionBinding: true })) return notCurrent();
            if (!isCurrent()) return notCurrent();
            await ensureTargetReady(this.model.target, tabId);
            if (!isCurrent()) return notCurrent();
            const extension = await siteExtensionStore.findForHost(host);
            if (!isCurrent()) return notCurrent();
            if (!extension) return { status: "no-extension", registered: false };
            const currentGrant = siteExtensionTrust.get(extension.id);
            if (currentGrant && !currentGrant.enabled) return { status: "disabled", registered: false };
            if (!siteExtensionTrust.isGranted(extension)) {
                this.prompts.show(tabId, documentId, extension, host);
                return { status: "waiting-for-user", registered: false };
            }
            const source = this.savedSource(extension, host);
            this.clear(tabId);
            const teardownResult = await evaluateInTarget(this.model.target, createTeardownExpression(source.pagePredicate(), source.id), tabId);
            if (!isCurrent()) return notCurrent();
            if (String(teardownResult) !== "ok") return notCurrent();
            this.discardPageExtension(tabId);
            const generation = this.model.pageRemote.documentGeneration(tabId);
            if (generation === undefined || !isCurrent()) return notCurrent();
            const injection = await this.injectSource(source, tabId, documentId, { probe: false });
            if (!isCurrent()) return notCurrent();
            if (injection.status !== "injected") return injection.status === "extension-error"
                ? { status: "extension-error", registered: false, error: injection.error } : notCurrent();
            const deadline = Date.now() + RELOAD_REGISTRATION_DEADLINE_MS;
            await withTimeout(this.model.pageRemote.probeForSiteExtensionReload(tabId), Math.max(0, deadline - Date.now()), undefined);
            if (!isCurrent()) return notCurrent();
            const registeredSinceReload = (): boolean => {
                const registration = this.model.pageRemote.getRegistration(tabId);
                return registration !== undefined && registration.generation >= generation;
            };
            while (Date.now() < deadline) {
                if (registeredSinceReload()) return { status: "injected", registered: true };
                await new Promise<void>((resolve) => setTimeout(resolve, Math.min(RELOAD_REGISTRATION_POLL_MS, deadline - Date.now())));
                if (!isCurrent()) return notCurrent();
            }
            return { status: "injected", registered: registeredSinceReload() };
        } catch (error) {
            if (!isCurrent()) return notCurrent();
            return { status: "extension-error", registered: false, error: boundExtensionError(errMessage(error, "Extension reload failed.")) };
        }
    }

    private async reloadTemporary(tabId: string, documentId: number, entry: TemporarySiteExtensionEntry): Promise<SiteExtensionReloadResult> {
        if (!this.model.webview.isReady(tabId)) return { status: "not-current", registered: false };
        const injected = await this.injectSource(this.temporarySource(entry), tabId, documentId, { force: true });
        if (injected.status === "extension-error") return { status: "extension-error", registered: false, error: injected.error };
        if (injected.status !== "injected") return { status: "not-current", registered: false };
        return { status: "injected", registered: this.model.pageRemote.getRegistration(tabId) !== undefined };
    }

    /** Runs on document ready: injects the matching temporary or saved extension, or offers the trust prompt. */
    private async inject(tabId: string): Promise<void> {
        const webview = this.model.webview.get(tabId);
        if (!webview) return;
        let pageUrl: URL;
        try { pageUrl = new URL(webview.getURL()); } catch { return; }
        const documentId = this.documentId(tabId);
        const temporary = this.temporary.match(pageUrl);
        if (temporary) {
            this.prompts.clear(tabId);
            const result = await this.injectSource(this.temporarySource(temporary), tabId, documentId);
            this.temporary.record(temporary, tabId, temporaryOutcome(result));
            return;
        }
        await siteExtensionTrust.load().catch((): undefined => undefined);
        if (isPrivateBrowserSession(this.model.state.get())) return;
        if (pageUrl.protocol !== "https:") return;
        const host = pageUrl.hostname;
        const extension = await siteExtensionStore.findForHost(host).catch((): undefined => undefined);
        if (!extension || !this.isDocumentCurrent(tabId, documentId, (url) => isSavedHostPage(url, host))) return;
        const grant = siteExtensionTrust.get(extension.id);
        if (siteExtensionTrust.isGranted(extension)) {
            await this.injectSource(this.savedSource(extension, host), tabId, documentId);
            return;
        }
        if (grant && !grant.enabled) return;
        this.prompts.show(tabId, documentId, extension, host);
    }

    private async injectSource(
        source: SiteExtensionSource,
        tabId: string,
        documentId: number,
        options: { probe?: boolean; force?: boolean } = {},
    ): Promise<InjectionResult> {
        const allowed = (): boolean => source.isAllowed() && this.isDocumentCurrent(tabId, documentId, (url) => source.matches(url));
        if (!allowed()) return NOT_CURRENT;
        let built: BuiltInjection;
        try { built = await this.buildInjection(source); }
        catch (error) {
            console.warn(`[site-extension] ${source.id}: extension files could not be read`);
            return extensionError(`Extension files could not be read: ${errMessage(error, "read failed")}`);
        }
        if (!allowed()) return NOT_CURRENT;
        let document: SiteActionDocument | undefined;
        let detail: string;
        try {
            const blocked = await this.prepareTab(source, tabId, allowed, options.force === true);
            if (blocked) return blocked;
            document = this.createDocument(source, tabId, documentId);
            detail = String(await evaluateInTarget(this.model.target, built.expression, tabId));
        } catch (error) {
            this.abandonDocument(document);
            console.warn(`[site-extension] ${source.id}: ${errMessage(error, "injection failed").slice(0, 256)}`);
            const location = error instanceof EvaluationError && error.exceptionLineNumber !== undefined
                ? mapTemporaryExtensionErrorLocation({ lineNumber: error.exceptionLineNumber, lineNumberIsZeroBased: true }, built.sourceStartLine, built.files)
                : undefined;
            return extensionError(`Extension evaluation failed${location ? ` at ${location}` : ""}: ${errMessage(error, "injection failed")}`);
        }
        if (!allowed() || this.actionDocuments.get(tabId) !== document) { this.abandonDocument(document); return NOT_CURRENT; }
        const failure = interpretInjectionDetail(detail, source.id, built.sourceStartLine, built.files);
        if (failure) { this.abandonDocument(document); return failure; }
        document.markInjected();
        this.setMarker(tabId, documentId, source.name);
        if (options.probe !== false) this.model.pageRemote.probeAfterSiteExtensionInjection(tabId);
        return INJECTED;
    }

    private async buildInjection(source: SiteExtensionSource): Promise<BuiltInjection> {
        const [loaded, runtime] = await Promise.all([source.loadSource(), api.getSiteExtensionRuntime()]);
        const built = createInjectionExpression({
            host: source.host, id: source.id, policyExpression: source.pagePredicate(), params: source.params, runtime, source: loaded.source,
        });
        return { ...built, files: loaded.files };
    }

    /** Attach the target and make room for the new document. Returns a result to stop with, or undefined to go on. */
    private async prepareTab(source: SiteExtensionSource, tabId: string, allowed: () => boolean, force: boolean): Promise<InjectionResult | undefined> {
        if (!await this.model.target.cdp(tabId).attach({ aiVisionBinding: true })) {
            console.warn(`[site-extension] ${source.id}: CDP attach failed`);
            return source.failureStatus("attach");
        }
        if (!allowed()) return NOT_CURRENT;
        await ensureTargetReady(this.model.target, tabId);
        if (!allowed()) return NOT_CURRENT;
        const existing = this.actionDocuments.get(tabId);
        if (!existing) {
            if (!source.claimsUnownedPageExtension) return undefined;
            const swept = String(await evaluateInTarget(this.model.target, createExistingTeardownExpression(source.pagePredicate()), tabId));
            if (!allowed()) return NOT_CURRENT;
            if (swept !== "none" && swept !== "ok") return source.failureStatus("unowned-teardown");
            if (swept === "ok") this.model.pageRemote.resetPageModel(tabId);
            return undefined;
        }
        if (existing.source.identity === source.identity && existing.isCurrent(false) && !force) {
            return existing.injected ? INJECTED : NOT_CURRENT;
        }
        const torn = await evaluateInTarget(this.model.target, createTeardownExpression(existing.source.pagePredicate(), existing.id), tabId);
        if (!allowed()) return NOT_CURRENT;
        if (String(torn) !== "ok") return source.failureStatus("teardown");
        this.discardPageExtension(tabId);
        return undefined;
    }

    private createDocument(source: SiteExtensionSource, tabId: string, documentId: number): SiteActionDocument {
        this.clear(tabId);
        const document: SiteActionDocument = new SiteActionDocument({
            model: this.model, tabId, documentId, source,
            isRegistered: () => this.actionDocuments.get(tabId) === document,
            isDocumentCurrent: () => this.isDocumentCurrent(tabId, documentId, (url) => source.matches(url)),
        });
        this.actionDocuments.set(tabId, document);
        return document;
    }

    /** A failed injection: keep a cancelled document (temporary: the page-side marker may remain) or forget the tab (saved). */
    private abandonDocument(document: SiteActionDocument | undefined): void {
        if (!document || this.actionDocuments.get(document.tabId) !== document) return;
        if (document.source.retainsFailedDocument) document.resetAfterFailure(); else this.clear(document.tabId);
    }

    acceptSignal(tabId: string, data: { mainContext?: boolean; executionContextId?: number }, signal: unknown): boolean {
        if (!signal || typeof signal !== "object") return false;
        const type = (signal as { type?: unknown }).type;
        if (type !== "fetch-cancel" && type !== "fetch-request" && type !== "actions-published") return false;
        const document = this.actionDocuments.get(tabId);
        const contextId = data.mainContext ? data.executionContextId : undefined;
        if (document && typeof contextId === "number") {
            if (type === "fetch-cancel") document.acceptFetchCancel(signal, contextId);
            else if (type === "fetch-request") document.acceptFetch(signal, contextId);
            else document.acceptPublication(signal, contextId);
        }
        return true;
    }

    actions(tabId = this.model.state.get().activeTabId): SiteActionItem[] {
        return this.actionDocuments.get(tabId)?.actions() ?? [];
    }

    async runAction(id: string): Promise<SiteActionOutcome> {
        const doc = this.actionDocuments.get(this.model.state.get().activeTabId);
        return doc ? doc.run(id) : { status: "not-current" };
    }

    async chooseResult(token: string, index: number): Promise<SiteActionOutcome> {
        for (const doc of this.actionDocuments.values()) {
            if (doc.ownsChoice(token)) return doc.choose(token, index);
        }
        return { status: "not-current" };
    }
}
