import {
    AI_VISION_PAGE_GLOBAL,
    WEBMCP_REMOTE_PAGE_GLOBAL,
} from "../../../../shared/browser-page-globals";
import type { IAiHostSignal, IAiRemoteRequest, IAiRemoteResponse, IAiVisionShape } from "ai-vision";
import { STALE_REMOTE_SHAPE_MESSAGE } from "ai-vision";
import { Subscription } from "../../../core/state/events";
import { tryParseJson } from "../../../core/utils/parse-utils";
import { errMessage } from "../../../../shared/utils";
import { evaluateInTarget } from "../../../automation/queries";
import { ensureTargetReady } from "../../../automation/page-events";
import {
    logBrowserNavigated,
    logBrowserShapeChanged,
    logRemoteNotify,
} from "../../../scripting/ai-vision/event-log";
import { DEFAULT_URL } from "../browser-state";
import { normalizePageModelReply } from "./page-model-reply";
import { isAutomationContextLoss } from "../../../automation/context-loss";
import { convertSiteModelRefs } from "./page-model-refs";
import { withTimeout } from "../../../core/utils/utils";
import type { BrowserEditor } from "../BrowserEditor";
import type { BrowserEditorState } from "../browser-state";
import { createRemoteHandleExpression } from "../site-extensions/site-runtime-calls";
import { PageRemoteTabState } from "./BrowserPageRemoteTabState";

const AI_VISION_PROBE = `(() => {
    const site = window.${AI_VISION_PAGE_GLOBAL};
    const webmcp = window.${WEBMCP_REMOTE_PAGE_GLOBAL};
    const siteResult = site ? { shape: site.describe(), version: site.version } : null;
    const webmcpResult = webmcp ? { shape: webmcp.describe(), version: webmcp.version } : null;
    if (!siteResult && !webmcpResult?.shape) return null;
    return JSON.stringify({ site: siteResult, webmcp: webmcpResult?.shape ? webmcpResult : null });
})()`;
const MAX_AI_VISION_SHAPE_BYTES = 262_144;
const MAX_AI_VISION_NOTIFY_LENGTH = 512;
const AI_VISION_NOTIFY_LIMIT = 5;
const AI_VISION_NOTIFY_WINDOW_MS = 60_000;
const AI_VISION_LATE_PROBE_INTERVAL_MS = 1_000;
// Tuning limits for page-model discovery.
const PAGE_MODEL_PROBE_WAIT_MS = 250;

export interface BrowserAiVisionRegistration {
    readonly internalTabId: string;
    readonly shape: IAiVisionShape;
    readonly siteShape?: IAiVisionShape;
    readonly webMcpShape?: IAiVisionShape;
    readonly version?: number;
    readonly siteVersion?: number;
    readonly webMcpVersion?: number;
    readonly webMcpNamespace?: string;
    readonly generation: number;
    readonly token: number;
}

export class BrowserPageRemoteTimeoutError extends Error {
    constructor() {
        super("Browser page AiVision request timed out.");
        this.name = "BrowserPageRemoteTimeoutError";
    }
}

interface BrowserAiVisionProbeResult {
    siteShape?: IAiVisionShape;
    siteVersion?: number;
    webMcpShape?: IAiVisionShape;
    webMcpVersion?: number;
}

/** Owns the page-authored remote model and its document-bound transport. */
export class BrowserPageRemote {
    readonly changed = new Subscription<void>();

    /** One record per live inner tab; deleted when the tab is released. */
    private readonly states = new Map<string, PageRemoteTabState>();
    private readonly notifyTimes: number[] = [];
    private token = 0;
    private bindingVersion = 0;
    private disposed = false;

    constructor(private readonly model: BrowserEditor) {
        model.tabReleased.subscribe((tabId) => this.onTabReleased(tabId));
        model.documentLeft.subscribe((tabId) => this.onNavigation(tabId));
    }

    /** The tab's record, created on first write and only for a tab still in `state.tabs` (a late event for a released tab must not recreate it). */
    private tabState(tabId: string): PageRemoteTabState | undefined {
        let state = this.states.get(tabId);
        if (!state && this.model.state.get().tabs.some((tab) => tab.id === tabId)) {
            state = new PageRemoteTabState();
            this.states.set(tabId, state);
        }
        return state;
    }

    getRegistration = (tabId = this.model.state.get().activeTabId): BrowserAiVisionRegistration | undefined =>
        this.states.get(tabId)?.registration;

    /** True while the tab has a model or a probe that may register one is running. */
    mayHaveRegistration = (tabId = this.model.state.get().activeTabId): boolean => {
        if (this.getRegistration(tabId)) return true;
        const generation = this.documentGeneration(tabId);
        return generation !== undefined && this.states.get(tabId)?.activeProbe?.generation === generation;
    };

    waitForRegistration = async (tabId = this.model.state.get().activeTabId): Promise<BrowserAiVisionRegistration | undefined> => {
        const registration = this.getRegistration(tabId);
        if (registration) return registration;
        const generation = this.documentGeneration(tabId);
        if (generation === undefined) return undefined;
        const probe = this.states.get(tabId)?.activeProbe;
        if (probe?.generation !== generation) return undefined;
        await withTimeout(probe.promise, PAGE_MODEL_PROBE_WAIT_MS, undefined);
        return this.getRegistration(tabId);
    };

    hasRegisteredTab = (tabId: string): boolean => this.states.get(tabId)?.everRegistered === true;

    documentGeneration = (tabId: string): number | undefined => {
        if (!this.model.state.get().tabs.some((tab) => tab.id === tabId)) return undefined;
        return this.states.get(tabId)?.generation ?? 0;
    };

    getBindingVersion = (): number => this.bindingVersion;

    set = (
        tabId: string,
        generation: number,
        shape: IAiVisionShape,
        version?: number,
        siteShape?: IAiVisionShape,
        siteVersion?: number,
        webMcpShape?: IAiVisionShape,
        webMcpVersion?: number,
        webMcpNamespace?: string,
    ): boolean => {
        if (this.disposed || this.documentGeneration(tabId) !== generation) return false;
        const state = this.tabState(tabId);
        if (!state) return false;
        state.registration = {
            internalTabId: tabId,
            shape,
            version,
            siteShape,
            siteVersion,
            webMcpShape,
            webMcpVersion,
            webMcpNamespace,
            generation,
            token: ++this.token,
        };
        state.everRegistered = true;
        this.notifyChanged();
        return true;
    };

    clear = (tabId: string): void => {
        const state = this.tabState(tabId);
        if (!state) return;
        state.generation++;
        if (state.registration) {
            state.registration = undefined;
            this.notifyChanged();
        }
    };

    clearIfCurrent = (tabId: string, generation: number): void => {
        if (this.documentGeneration(tabId) === generation) this.clear(tabId);
    };

    invalidateBinding = (): void => {
        this.bindingVersion++;
    };

    clearAll = (): void => {
        for (const [tabId, state] of this.states) if (state.registration) this.clear(tabId);
    };

    canAccessPage = (): boolean => this.model.agentGate.mayAccess();

    indicator = (state: BrowserEditorState): { source: "none" } | { source: "page" } | { source: "extension"; extensionName: string } => {
        if (!this.model.agentGate.mayAccess(state)) return { source: "none" };
        if (!this.getRegistration(state.activeTabId)) return { source: "none" };
        const extensionName = this.model.siteExtensions.extensionName(state.activeTabId);
        return extensionName === undefined ? { source: "page" } : { source: "extension", extensionName };
    };

    notifyChanged = (): void => {
        if (!this.disposed) this.changed.send(undefined);
    };

    private onNavigation(tabId: string): void {
        this.clear(tabId);
        const state = this.states.get(tabId);
        if (state) {
            state.pendingShapeComparison = undefined;
            state.liveModelAtLoadStart = undefined;
        }
    }

    onNavigationApplied(touched: boolean, url?: string): void {
        if (touched && url !== DEFAULT_URL && this.model.page?.id) {
            logBrowserNavigated(this.model.page.id);
        }
    }

    onInPageNavigation(tabId: string, url: string | undefined): void {
        const modelWasLive = !!this.getRegistration(tabId) || this.states.get(tabId)?.liveModelAtLoadStart === true;
        if (this.hasRegisteredTab(tabId) && !modelWasLive && url !== "about:blank" && this.model.page?.id) {
            logBrowserNavigated(this.model.page.id);
        }
    }

    onLoadStart(tabId: string): void {
        const state = this.tabState(tabId);
        if (state) state.liveModelAtLoadStart = !!state.registration;
    }

    onLoadStop(tabId: string): void {
        if (!this.canAccessPage()) {
            this.clear(tabId);
            return;
        }
        void this.probe(tabId);
    }

    private onTabReleased(tabId: string): void {
        this.clear(tabId); // notifies once, as before
        if (this.model.state.get().activeTabId === tabId) this.invalidateBinding();
        // The tab leaves state.tabs in the same tick (BrowserTabsModel); ids are never reused.
        this.states.get(tabId)?.dispose();
        this.states.delete(tabId);
    }

    dispose(): void {
        this.disposed = true;
        for (const state of this.states.values()) state.dispose();
        this.states.clear();
        this.changed.dispose();
    }

    onReady(tabId: string): void {
        if (this.canAccessPage()) void this.probe(tabId);
    }

    /** The page's model is gone (extension torn down or replaced): drop its registration and let the next probe run fresh. */
    resetPageModel(tabId: string): void {
        this.clear(tabId);
        const state = this.states.get(tabId);
        if (!state) return;
        state.lateProbeTime = undefined;
        if (state.probedGeneration === state.generation) state.probedGeneration = undefined;
    }

    probeForSiteExtensionReload(tabId: string): Promise<void> {
        return this.probe(tabId);
    }

    probeAfterSiteExtensionInjection(tabId: string): void {
        const state = this.states.get(tabId);
        if (!state || this.documentGeneration(tabId) === undefined) return;
        if (state.probedGeneration === state.generation) state.probedGeneration = undefined;
        void this.probe(tabId);
    }

    reprobe(tabId: string, generation: number, token: number, compareShape = false): void {
        const registration = this.getRegistration(tabId);
        if (!registration || registration.generation !== generation || registration.token !== token) return;
        this.clearIfCurrent(tabId, generation);
        const probeGeneration = this.documentGeneration(tabId);
        if (compareShape && probeGeneration !== undefined) {
            const shape = registration.webMcpShape
                ? registration.siteShape ? JSON.stringify(registration.siteShape) : ""
                : JSON.stringify(registration.shape);
            const state = this.tabState(tabId);
            if (state) state.pendingShapeComparison = { generation: probeGeneration, shape };
        }
        void this.probe(tabId);
    }

    onSignal(tabId: string, data: {
        registrationKey?: string;
        payload?: string;
        executionContextId?: number;
        mainContext?: boolean;
    }): void {
        if (!this.canAccessPage()) return;
        if (data.registrationKey !== this.model.guest.key(tabId) || typeof data.payload !== "string") return;
        const webview = this.model.webview.get(tabId);
        if (!webview || !this.model.webview.isReady(tabId)
            || !this.model.state.get().tabs.some((tab) => tab.id === tabId)) return;
        if (data.payload.length > MAX_AI_VISION_SHAPE_BYTES
            || new TextEncoder().encode(data.payload).byteLength > MAX_AI_VISION_SHAPE_BYTES) return;
        const signal = tryParseJson<unknown>(data.payload, undefined);
        if (this.model.siteExtensions.acceptSignal(tabId, data, signal)) return;
        if (!isAiHostSignal(signal)) return;
        if (signal.type === "shape") {
            const registration = this.getRegistration(tabId);
            if (!registration) {
                this.scheduleLateProbe(tabId);
                return;
            }
            if (registration.version === signal.version) return;
            this.reprobe(tabId, registration.generation, registration.token, true);
            return;
        }
        if (!this.hasRegisteredTab(tabId)) return;
        const text = signal.text.replace(/\s+/g, " ").trim();
        if (!text) return;
        const now = Date.now();
        while (this.notifyTimes.length && now - this.notifyTimes[0] >= AI_VISION_NOTIFY_WINDOW_MS) {
            this.notifyTimes.shift();
        }
        if (this.notifyTimes.length >= AI_VISION_NOTIFY_LIMIT) return;
        this.notifyTimes.push(now);
        const boundedText = text.length > MAX_AI_VISION_NOTIFY_LENGTH
            ? `${text.slice(0, MAX_AI_VISION_NOTIFY_LENGTH - 3)}...`
            : text;
        const pageId = this.model.page?.id;
        const path = pageId ? `pages[${JSON.stringify(pageId)}].editor.app` : undefined;
        logRemoteNotify(boundedText, path, "page");
    }

    isWebMcpRequest(request: Pick<IAiRemoteRequest, "path">, registration: BrowserAiVisionRegistration): boolean {
        if (!registration.webMcpShape) return false;
        if (!registration.siteShape) return true;
        const namespace = registration.webMcpNamespace;
        return !!namespace && (request.path === namespace || request.path.startsWith(`${namespace}.`));
    }

    async request(
        registration: BrowserAiVisionRegistration,
        request: IAiRemoteRequest,
        timeoutMs: number,
        maxLength: number,
        allowNavigation: boolean,
    ): Promise<IAiRemoteResponse> {
        const refusal = this.accessRefusal();
        if (refusal) return { ok: false, error: refusal };
        const current = this.getRegistration(registration.internalTabId);
        if (this.model.state.get().activeTabId !== registration.internalTabId
            || current?.generation !== registration.generation || current?.token !== registration.token) {
            return { ok: false, error: this.aiVisionDocumentRefusal() };
        }
        const webMcp = this.isWebMcpRequest(request, registration);
        const routedRequestBase = webMcp && registration.siteShape && registration.webMcpNamespace
            ? { ...request, path: request.path.slice(registration.webMcpNamespace.length).replace(/^\./, "") }
            : request;
        const routedRequest = { ...routedRequestBase, maxLength };
        const remoteExpression = webMcp ? WEBMCP_REMOTE_PAGE_GLOBAL : AI_VISION_PAGE_GLOBAL;
        const missingRemoteError = JSON.stringify(this.aiVisionMissingRefusal());
        const isModelCall = request.action === "ai:get" || request.action === "ai:invoke";
        const isMethodCall = request.action === "ai:invoke";
        const expression = createRemoteHandleExpression({
            remoteGlobal: remoteExpression,
            missingRemoteError,
            webMcp,
            isMethodCall,
            routedRequest,
        });
        let timer: ReturnType<typeof setTimeout> | undefined;
        let evaluating = false;
        try {
            const response = await Promise.race([
                (async () => {
                    await ensureTargetReady(this.model.target, registration.internalTabId);
                    evaluating = true;
                    return evaluateInTarget(this.model.target, expression, registration.internalTabId);
                })(),
                new Promise<never>((_, reject) => {
                    timer = setTimeout(() => reject(new BrowserPageRemoteTimeoutError()), timeoutMs);
                }),
            ]);
            const parsed = typeof response === "string" ? tryParseJson<unknown>(response, undefined) : undefined;
            if (!parsed || typeof parsed !== "object") return { ok: false, error: "The page returned an invalid AiVision response." };
            const envelope = parsed as { runtimeOwned?: unknown; response?: unknown };
            if (!isAiVisionResponse(envelope.response)) return { ok: false, error: "The page returned an invalid AiVision response." };
            // Method results and property reads are both shaped in the page; a cut must not pass silently.
            if (isModelCall) {
                const normalized = normalizePageModelReply(envelope.response, maxLength, webMcp);
                if (!webMcp && envelope.runtimeOwned === true && normalized.ok) {
                    const isCurrentDocument = (): boolean => {
                        const latest = this.getRegistration(registration.internalTabId);
                        return this.documentGeneration(registration.internalTabId) === registration.generation
                            && latest?.token === registration.token;
                    };
                    const result = await convertSiteModelRefs(
                        this.model.target.cdp(registration.internalTabId),
                        normalized.result,
                        isCurrentDocument,
                    );
                    return { ...normalized, result };
                }
                return normalized;
            }
            return envelope.response;
        } catch (error) {
            if (error instanceof BrowserPageRemoteTimeoutError) throw error;
            if (evaluating && request.action === "ai:invoke" && isAutomationContextLoss(error)) {
                return allowNavigation
                    ? { ok: true, result: { navigated: true } }
                    : { ok: false, code: "page-navigated", error: "Page navigated during the model call; its result is unavailable." };
            }
            return { ok: false, error: errMessage(error, "The browser page AiVision call failed.") };
        } finally {
            if (timer !== undefined) clearTimeout(timer);
        }
    }

    async revalidate(registration: BrowserAiVisionRegistration): Promise<boolean | string | undefined> {
        const refusal = this.accessRefusal();
        if (refusal) return refusal;
        const current = this.getRegistration(registration.internalTabId);
        if (this.model.state.get().activeTabId !== registration.internalTabId
            || current?.generation !== registration.generation || current?.token !== registration.token) {
            return this.aiVisionDocumentRefusal();
        }
        const expression = `(() => {
    const site = window[${JSON.stringify(AI_VISION_PAGE_GLOBAL)}];
    const webmcp = window[${JSON.stringify(WEBMCP_REMOTE_PAGE_GLOBAL)}];
    return {
        site: site ? { present: true, version: site.version } : null,
        webmcp: webmcp ? { present: true, version: webmcp.version } : null,
    };
})()`;
        try {
            await ensureTargetReady(this.model.target, registration.internalTabId);
            const result = await evaluateInTarget(this.model.target, expression, registration.internalTabId);
            if (!isAiVisionVersionsResult(result)) return this.aiVisionUnavailableRefusal();
            const versionMatches = (expected: number | undefined, actual: number | undefined): boolean =>
                expected === undefined && actual === undefined
                || expected !== undefined && actual !== undefined && expected === actual;
            if (!versionMatches(registration.siteVersion, result.site?.version)
                || !versionMatches(registration.webMcpVersion, result.webmcp?.version)) {
                this.reprobe(registration.internalTabId, registration.generation, registration.token);
                return this.aiVisionChangedRefusal();
            }
            return undefined;
        } catch (error) {
            console.warn(`[browser] AiVision version revalidation failed: ${errMessage(error)}`);
            return this.aiVisionUnavailableRefusal();
        }
    }

    private probe(tabId: string): Promise<void> {
        if (!this.canAccessPage()) {
            this.clear(tabId);
            return Promise.resolve();
        }
        const generation = this.documentGeneration(tabId);
        const webview = this.model.webview.get(tabId);
        if (generation === undefined || !webview || !this.model.webview.isReady(tabId)) return Promise.resolve();
        const state = this.tabState(tabId);
        if (!state) return Promise.resolve();
        if (state.activeProbe?.generation === generation) return state.activeProbe.promise;
        if (state.probedGeneration === generation) return Promise.resolve();
        state.probedGeneration = generation;
        const probe = this.probeGeneration(tabId, generation, webview);
        const entry = { generation, promise: probe.finally(() => {
            if (state.activeProbe === entry) state.activeProbe = undefined;
        }) };
        state.activeProbe = entry;
        return entry.promise;
    }

    private async probeGeneration(
        tabId: string,
        generation: number,
        webview: NonNullable<ReturnType<BrowserEditor["webview"]["get"]>>,
    ): Promise<void> {
        let serialized: unknown;
        try {
            const cdp = this.model.target.cdp(tabId);
            if (!await cdp.attach({ aiVisionBinding: true })) return;
            await ensureTargetReady(this.model.target, tabId);
            serialized = await evaluateInTarget(this.model.target, AI_VISION_PROBE, tabId);
        } catch {
            return;
        }
        if (typeof serialized !== "string") {
            if (this.getRegistration(tabId)?.generation === generation) return;
            this.settleShapeComparison(tabId, generation, undefined);
            this.clearIfCurrent(tabId, generation);
            return;
        }
        if (new TextEncoder().encode(serialized).byteLength > MAX_AI_VISION_SHAPE_BYTES) {
            const state = this.tabState(tabId);
            if (state && state.warnedGeneration !== generation) {
                state.warnedGeneration = generation;
                console.warn(`[browser] AiVision shape exceeded ${MAX_AI_VISION_SHAPE_BYTES} UTF-8 bytes for tab ${tabId}.`);
            }
            this.clearIfCurrent(tabId, generation);
            return;
        }
        const parsed = tryParseJson<unknown>(serialized, undefined);
        if (parsed === null) {
            this.settleShapeComparison(tabId, generation, undefined);
            this.clearIfCurrent(tabId, generation);
            return;
        }
        const probe = isBrowserAiVisionProbeResult(parsed);
        if (!probe || this.model.webview.get(tabId) !== webview
            || !this.model.webview.isReady(tabId)
            || !this.model.state.get().tabs.some((tab) => tab.id === tabId)
            || this.documentGeneration(tabId) !== generation) return;
        const current = this.getRegistration(tabId);
        if (!probe.siteShape && !probe.webMcpShape) {
            this.settleShapeComparison(tabId, generation, undefined);
            this.clearIfCurrent(tabId, generation);
            return;
        }
        const composed = composeBrowserAiVisionShape(probe.siteShape, probe.webMcpShape);
        if (!composed) return;
        if (current?.generation === generation && current.siteVersion === probe.siteVersion
            && current.webMcpVersion === probe.webMcpVersion
            && JSON.stringify(current.shape) === JSON.stringify(composed.shape)) return;
        if (this.set(tabId, generation, composed.shape, composed.version,
            probe.siteShape, probe.siteVersion, probe.webMcpShape, probe.webMcpVersion, composed.namespace)) {
            const comparisonShape = probe.siteShape && probe.webMcpShape
                ? JSON.stringify(probe.siteShape)
                : JSON.stringify(composed.shape);
            this.settleShapeComparison(tabId, generation, comparisonShape);
        }
    }

    private settleShapeComparison(tabId: string, generation: number, shape: string | undefined): void {
        const state = this.states.get(tabId);
        const pending = state?.pendingShapeComparison;
        if (!state || !pending || pending.generation !== generation) return;
        state.pendingShapeComparison = undefined;
        if (pending.shape === "") return;
        const pageId = this.model.page?.id;
        if (pageId && shape !== pending.shape) logBrowserShapeChanged(pageId);
    }

    private scheduleLateProbe(tabId: string): void {
        const state = this.tabState(tabId);
        if (!state || state.lateProbeTimer) return;
        const wait = (state.lateProbeTime ?? 0) + AI_VISION_LATE_PROBE_INTERVAL_MS - Date.now();
        const probe = (): void => {
            state.lateProbeTimer = undefined;
            state.lateProbeTime = Date.now();
            if (!this.getRegistration(tabId)) this.probeAfterSiteExtensionInjection(tabId);
        };
        if (wait <= 0) {
            probe();
            return;
        }
        state.lateProbeTimer = setTimeout(probe, wait);
    }

    private accessRefusal(): string | undefined {
        return this.model.agentGate.accessRefusal();
    }

    private aiVisionPath(): string | undefined {
        const pageId = this.model.page?.id;
        return pageId ? `pages[${JSON.stringify(pageId)}].editor.app` : undefined;
    }

    aiVisionDocumentRefusal(): string {
        const path = this.aiVisionPath();
        return path ? `The browser page's AiVision document is no longer active; read ${path} again.` : STALE_REMOTE_SHAPE_MESSAGE;
    }

    aiVisionChangedRefusal(): string {
        const path = this.aiVisionPath();
        return path ? `The browser page's AiVision model changed; read ${path} again to pick up the new one.` : STALE_REMOTE_SHAPE_MESSAGE;
    }

    aiVisionMissingRefusal(): string {
        const path = this.aiVisionPath();
        return path ? `The browser page no longer exposes an AiVision model; read ${path} again.` : STALE_REMOTE_SHAPE_MESSAGE;
    }

    aiVisionUnavailableRefusal(): string {
        const path = this.aiVisionPath();
        return path ? `The browser page's AiVision document is unavailable; read ${path} again.` : STALE_REMOTE_SHAPE_MESSAGE;
    }
}

function isSchemaMajorOne(value: unknown): value is number {
    return typeof value === "number" && Number.isFinite(value) && Math.floor(value) === 1;
}

function isAiVisionShape(value: unknown): value is IAiVisionShape {
    if (!value || typeof value !== "object") return false;
    const shape = value as { schemaVersion?: unknown; root?: unknown };
    if (!isSchemaMajorOne(shape.schemaVersion) || !shape.root || typeof shape.root !== "object") return false;
    const root = shape.root as { kind?: unknown; summary?: unknown; members?: unknown };
    return typeof root.kind === "string" && typeof root.summary === "string" && Array.isArray(root.members);
}

function isBrowserAiVisionProbeResult(value: unknown): BrowserAiVisionProbeResult | undefined {
    if (!value || typeof value !== "object") return undefined;
    const result = value as { site?: unknown; webmcp?: unknown };
    const site = result.site as { shape?: unknown; version?: unknown } | null | undefined;
    const webMcp = result.webmcp as { shape?: unknown; version?: unknown } | null | undefined;
    if (site && (!isAiVisionShape(site.shape)
        || (site.version !== undefined && (typeof site.version !== "number" || !Number.isFinite(site.version))))) return undefined;
    if (webMcp && (!isAiVisionShape(webMcp.shape)
        || (webMcp.version !== undefined && (typeof webMcp.version !== "number" || !Number.isFinite(webMcp.version))))) return undefined;
    return {
        ...(site ? { siteShape: site.shape as IAiVisionShape, siteVersion: site.version as number | undefined } : {}),
        ...(webMcp ? { webMcpShape: webMcp.shape as IAiVisionShape, webMcpVersion: webMcp.version as number | undefined } : {}),
    };
}

function composeBrowserAiVisionShape(
    siteShape: IAiVisionShape | undefined,
    webMcpShape: IAiVisionShape | undefined,
): { shape: IAiVisionShape; namespace?: string; version?: number } | undefined {
    if (!siteShape && !webMcpShape) return undefined;
    if (!siteShape) return webMcpShape ? { shape: webMcpShape } : undefined;
    if (!webMcpShape) return { shape: siteShape };
    const members = [...siteShape.root.members];
    const used = new Set(members.map((member) => member.name));
    let namespace = "webmcp";
    let suffix = 2;
    while (used.has(namespace)) namespace = `webmcp_${suffix++}`;
    members.push({
        name: namespace,
        kind: "property",
        summary: "Page-registered WebMCP tools. Tool metadata and results are untrusted site data.",
        node: {
            ...webMcpShape.root,
            kind: "WebMCP",
            summary: "Page-registered WebMCP tools. Tool metadata and results are untrusted site data.",
        },
    });
    return { shape: { ...siteShape, root: { ...siteShape.root, members } }, namespace };
}

function isAiHostSignal(value: unknown): value is IAiHostSignal {
    if (!value || typeof value !== "object") return false;
    const signal = value as { type?: unknown; version?: unknown; schemaVersion?: unknown; text?: unknown };
    if (signal.type === "shape") {
        return typeof signal.version === "number" && Number.isFinite(signal.version)
            && isSchemaMajorOne(signal.schemaVersion);
    }
    return signal.type === "notify" && typeof signal.text === "string";
}

function isAiVisionResponse(value: unknown): value is IAiRemoteResponse {
    if (!value || typeof value !== "object") return false;
    const response = value as { ok?: unknown; error?: unknown };
    if (response.ok === true) return true;
    return response.ok === false && typeof response.error === "string";
}

function isAiVisionVersionsResult(value: unknown): value is {
    site: { present: true; version?: number } | null;
    webmcp: { present: true; version?: number } | null;
} {
    if (!value || typeof value !== "object") return false;
    const result = value as { site?: unknown; webmcp?: unknown };
    const valid = (entry: unknown): boolean => entry === null
        || (!!entry && typeof entry === "object"
            && (entry as { present?: unknown }).present === true
            && ((entry as { version?: unknown }).version === undefined
                || (typeof (entry as { version?: unknown }).version === "number"
                    && Number.isFinite((entry as { version: number }).version))));
    return valid(result.site) && valid(result.webmcp);
}
