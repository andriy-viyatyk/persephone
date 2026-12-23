import { validateSiteActions } from "../../../../shared/site-extension-actions";
import type { SiteActionItem } from "../../../../shared/site-extension-actions";
import type { SiteActionOutcome } from "../../../api/types/site-extensions";
import { ui } from "../../../api/ui";
import { errMessage } from "../../../../shared/utils";
import { t } from "../../../../shared/i18n/t";
import { validateSiteActionResult } from "./site-extension-actions";
import type { BrowserEditor } from "../BrowserEditor";
import type { SiteExtensionSource } from "./site-extension-source";
import { boundExtensionError } from "./site-extension-result";
import { openSiteActionResult, openSiteActionVideo, type SiteActionVideoItem } from "./SiteActionResults";
import { ACTION_ERROR_MAX_LENGTH, createInvokeActionExpression, createResolveFetchExpression } from "./site-runtime-calls";

// Tuning: action publication debounce, in-flight fetch cap, fetch URL cap, run timeout, choice lifetime.
const PUBLISH_DEBOUNCE_MS = 100;
const MAX_FETCHES_IN_FLIGHT = 4;
const MAX_FETCH_URL_LENGTH = 4096;
const ACTION_TIMEOUT_MS = 60_000;
const CHOICE_LIFETIME_MS = 60_000;

export interface SiteActionDocumentDeps {
    /** State (tabs, activeTabId), target, guest.key, pageRemote.notifyChanged. */
    model: BrowserEditor;
    tabId: string;
    documentId: number;
    source: SiteExtensionSource;
    /** The controller still holds this document for its tab. */
    isRegistered(): boolean;
    /** The controller's one document check, bound to this tab, document and source. */
    isDocumentCurrent(): boolean;
}

/** One injected site extension on one tab document: its published actions, run state, fetch proxy and pending choice. */
export class SiteActionDocument {
    readonly source: SiteExtensionSource;
    readonly tabId: string;
    readonly documentId: number;
    private readonly fetchKey: string;
    private contextId?: number;
    private readonly fetchRequests = new Set<number>();
    private items: SiteActionItem[] = [];
    private pending?: SiteActionItem[];
    private timer?: ReturnType<typeof setTimeout>;
    private lastPublish = 0;
    private running = false;
    private runVersion = 0;
    private cancelRun?: () => void;
    private cancelled = false;
    private wasInjected = false;
    private choice?: { token: string; runVersion: number; expires: number; items: SiteActionVideoItem[] };

    constructor(private readonly deps: SiteActionDocumentDeps) {
        this.source = deps.source;
        this.tabId = deps.tabId;
        this.documentId = deps.documentId;
        this.fetchKey = deps.model.guest.key(deps.tabId);
    }

    get id(): string { return this.source.id; }
    get injected(): boolean { return this.wasInjected; }

    markInjected(): void {
        if (!this.isCurrent(false)) return;
        this.wasInjected = true;
        this.deps.model.pageRemote.notifyChanged();
    }

    isCurrent(active: boolean): boolean {
        const state = this.deps.model.state.get();
        return !this.cancelled && this.deps.isRegistered()
            && (!active || state.activeTabId === this.tabId)
            && state.tabs.some((tab) => tab.id === this.tabId)
            && this.source.isAllowed() && this.deps.isDocumentCurrent();
    }

    isDocumentCurrent(): boolean { return this.deps.isDocumentCurrent(); }

    actions(): SiteActionItem[] {
        return this.injected && this.isCurrent(false) ? structuredClone(this.items) : [];
    }

    /** The active tab changed: an in-flight run no longer owns the screen. */
    interrupt(): void {
        this.runVersion++;
        this.cancelRun?.();
        this.choice = undefined;
    }

    /** A failed injection that keeps its document: stop everything and forget the published actions. */
    resetAfterFailure(): void {
        this.cancel();
        this.pending = undefined;
        this.items = [];
        this.deps.model.pageRemote.notifyChanged();
    }

    async run(id: string): Promise<SiteActionOutcome> {
        const contains = (items: SiteActionItem[]): boolean => items.some((item) => item.children?.length ? contains(item.children) : item.id === id);
        if (!this.injected || this.contextId === undefined || !this.isCurrent(true)) return { status: "not-current" };
        if (!contains(this.items)) return { status: "error", error: t("browser.siteActionUnknown") };
        if (this.running) return { status: "busy" };
        this.running = true;
        const runVersion = ++this.runVersion;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const expression = createInvokeActionExpression(id);
        const operation = this.deps.model.target.cdp(this.tabId).send("Runtime.evaluate", {
            expression, contextId: this.contextId, awaitPromise: true, returnByValue: true,
        }).then((response) => {
            if (response.exceptionDetails) {
                const description = String(response.exceptionDetails.exception?.description ?? "Action handler failed");
                throw new Error(description.split("\n")[0].replace(/^Error: /, "").slice(0, ACTION_ERROR_MAX_LENGTH));
            }
            return response.result?.value as unknown;
        });
        let timedOut = false;
        let settled = false;
        const cancelled = Symbol("cancelled");
        const cancellation = new Promise<typeof cancelled>((resolve) => { this.cancelRun = () => resolve(cancelled); });
        void operation.then(() => { settled = true; if (timedOut) this.running = false; }, () => { settled = true; if (timedOut) this.running = false; });
        try {
            const result = await Promise.race([operation, cancellation, new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), ACTION_TIMEOUT_MS); })]);
            if (result === cancelled) { timedOut = !settled; return { status: "not-current" }; }
            if (this.runVersion !== runVersion || !this.isCurrent(true)) return { status: "not-current" };
            if (result === undefined) { timedOut = !settled; throw new Error(t("browser.siteActionTimeout")); }
            const outcome = await openSiteActionResult(validateSiteActionResult(result), {
                isCurrent: () => this.runVersion === runVersion && this.isCurrent(true),
                offerChoice: (items) => this.offerChoice(items, runVersion),
                sessionOnly: this.deps.model.pageLinks.privacy,
                routedPage: this.deps.model.network.routed
                    ? { openUrl: (url) => this.deps.model.pageLinks.openLink(url, this.tabId, "menu") }
                    : undefined,
            });
            // An opened result already happened, and opening a URL as a new inner tab of this page is
            // itself what makes the document stop being current; report what was done.
            if (outcome.status === "opened") return outcome;
            return this.runVersion === runVersion && this.isCurrent(true) ? outcome : { status: "not-current" };
        } catch (error) {
            if (this.runVersion !== runVersion || !this.isCurrent(true)) return { status: "not-current" };
            const message = boundExtensionError(errMessage(error, t("browser.siteActionFailure")));
            ui.notify(t("browser.siteActionFailed", { error: message }), "error");
            return { status: "error", error: message };
        } finally { if (timer) clearTimeout(timer); this.cancelRun = undefined; if (!timedOut) this.running = false; }
    }

    ownsChoice(token: string): boolean { return this.choice?.token === token; }

    async choose(token: string, index: number): Promise<SiteActionOutcome> {
        const choice = this.choice?.token === token ? this.choice : undefined;
        this.choice = undefined;
        if (!choice || choice.runVersion !== this.runVersion || choice.expires < Date.now()
            || !Number.isInteger(index) || !choice.items[index] || !this.isCurrent(true)) return { status: "not-current" };
        try {
            const outcome = await openSiteActionVideo(choice.items[index],
                () => this.runVersion === choice.runVersion && this.isCurrent(true), this.deps.model.pageLinks.privacy,
                this.deps.model.network.routed);
            return choice.runVersion === this.runVersion && this.isCurrent(true) ? outcome : { status: "not-current" };
        } catch (error) {
            if (!this.isCurrent(true) || choice.runVersion !== this.runVersion) return { status: "not-current" };
            const message = boundExtensionError(errMessage(error));
            ui.notify(t("browser.siteActionFailed", { error: message }), "error");
            return { status: "error", error: message };
        }
    }

    private offerChoice(items: SiteActionVideoItem[], runVersion: number): SiteActionOutcome {
        const token = crypto.randomUUID();
        this.choice = { token, runVersion, expires: Date.now() + CHOICE_LIFETIME_MS, items };
        return { status: "choice-required", token, choices: items.map((item) => ({ label: item.label })) };
    }

    acceptPublication(envelope: object, contextId: number): void {
        if (!this.acceptsContext(contextId)) return;
        if (Object.keys(envelope).some((key) => key !== "type" && key !== "items")) return;
        let items: SiteActionItem[];
        try { items = validateSiteActions((envelope as { items?: unknown }).items, false).items; } catch { return; }
        this.contextId = contextId;
        this.pending = items;
        const publish = (): void => {
            this.timer = undefined;
            if (!this.isCurrent(false) || !this.pending) return;
            this.items = this.pending;
            this.pending = undefined;
            this.lastPublish = Date.now();
            this.deps.model.pageRemote.notifyChanged();
        };
        if (this.timer) return;
        const delay = Math.max(0, this.lastPublish + PUBLISH_DEBOUNCE_MS - Date.now());
        if (delay) this.timer = setTimeout(publish, delay); else publish();
    }

    acceptFetch(envelope: object, contextId: number): void {
        const request = envelope as { id?: unknown; url?: unknown };
        if (!this.acceptsContext(contextId)
            || Object.keys(envelope).some((key) => key !== "type" && key !== "id" && key !== "url")
            || !Number.isSafeInteger(request.id) || (request.id as number) < 1
            || typeof request.url !== "string" || request.url.length > MAX_FETCH_URL_LENGTH) return;
        this.contextId = contextId;
        const id = request.id as number;
        if (this.fetchRequests.has(id)) return;
        if (this.source.fetchUnavailableReason) { this.resolveFetch(id, { error: this.source.fetchUnavailableReason }); return; }
        if (this.fetchRequests.size >= MAX_FETCHES_IN_FLIGHT) { this.resolveFetch(id, { error: "Too many fetch requests" }); return; }
        const respond = (result: { text?: string; error?: string }): void => {
            if (!this.fetchRequests.has(id) || !this.isCurrent(false) || this.contextId !== contextId) return;
            this.resolveFetch(id, result);
        };
        this.fetchRequests.add(id);
        void this.source.fetchText(this.fetchKey, request.url)
            .then(respond, () => respond({ error: "Fetch failed" }))
            .finally(() => this.fetchRequests.delete(id));
    }

    acceptFetchCancel(envelope: object, contextId: number): void {
        if (!this.acceptsContext(contextId) || Object.keys(envelope).length !== 1) return;
        this.fetchRequests.clear();
        this.source.cancelFetches(this.fetchKey);
    }

    cancel(): void {
        this.cancelResources(true);
    }

    cancelAfterTargetDetach(): void {
        this.cancelResources(false);
    }

    /** Shared gate of the three signals: same main-world context, still the current document. */
    private acceptsContext(contextId: number): boolean {
        return this.isCurrent(false) && (this.contextId === undefined || this.contextId === contextId);
    }

    private resolveFetch(id: number, result: { text?: string; error?: string }): void {
        if (this.contextId === undefined) return;
        const response = JSON.stringify({ id, ...result });
        void this.deps.model.target.cdp(this.tabId).send("Runtime.evaluate", {
            expression: createResolveFetchExpression(response),
            contextId: this.contextId,
            returnByValue: true,
        }).catch((): undefined => undefined);
    }

    private cancelResources(resolvePending: boolean): void {
        if (this.cancelled) return;
        this.cancelled = true;
        if (this.timer) clearTimeout(this.timer);
        this.timer = undefined;
        this.cancelRun?.();
        this.cancelRun = undefined;
        this.choice = undefined;
        this.source.cancelFetches(this.fetchKey);
        if (resolvePending) {
            for (const id of this.fetchRequests) this.resolveFetch(id, { error: "Fetch cancelled" });
        }
        this.fetchRequests.clear();
    }
}
