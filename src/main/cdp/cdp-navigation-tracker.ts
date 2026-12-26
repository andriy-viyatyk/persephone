/**
 * Follows the CDP events of one page for one navigation wait and says which document is the result and when it is
 * ready. No Electron calls: the wait gives it the events and takes the result or the error.
 */
import { DOWNLOAD_NOTICE_MS, NETWORK_IDLE_QUIET_MS } from "../../shared/automation-timeouts";
import { isRecord } from "../../shared/utils";
import { InFlightRequests } from "./cdp-in-flight-requests";

export type NavigationWaitUntil = "load" | "domcontentloaded" | "networkidle";
export interface NavigationResult { url: string; status: number | null }

export interface NavigationTrackerOptions {
    kind: "navigation" | "url";
    waitUntil: NavigationWaitUntil;
    /** Count a load that is already in progress at arm time. */
    adopt: boolean;
    /** The caller starts a navigation after the arm step, and only that navigation counts. */
    ownNavigation: boolean;
    urlMatches: (url: string) => boolean;
    done: (result: NavigationResult) => void;
    failed: (error: Error) => void;
}

const CANCELLED_MESSAGE = "Navigation was cancelled before the page finished loading: it was stopped, or another navigation replaced it.";
const DOWNLOAD_MESSAGE = "Navigation started a download, so no new page loaded. To capture the file, call waitForDownload before the navigation.";

// CDP gives a frame's fragment apart from its URL.
const frameUrl = (frame: Record<string, unknown>): string | undefined => typeof frame.url !== "string" ? undefined
    : typeof frame.urlFragment === "string" ? frame.url + frame.urlFragment : frame.url;

export class NavigationTracker {
    private ended = false;
    private isArmed = false;
    private idleTimer: ReturnType<typeof setTimeout> | undefined;
    // Set while a cancelled document request may still turn out to be a download: the wait can only fail then.
    private downloadTimer: ReturnType<typeof setTimeout> | undefined;
    private mainFrameId: string | undefined;
    private currentUrl = "";
    private responseStatus: number | null = null;
    private committed = false;
    private navigationStarted = false;
    private domContentLoaded = false;
    private loaded = false;
    // A document committed while the wait was being armed, or after it.
    private newDocument = false;
    // For a URL wait on the document that was there at arm time, whose lifecycle events are replayed.
    private documentFromBeforeArm = false;
    // An adopted load: requests sent before the arm are not in `inFlight`, so `networkidle` asks Chromium.
    private adoptedLoad = false;
    private networkWasIdle = false;
    /** The main-frame document requests that the wait saw start. */
    private readonly documentRequests = new Set<string>();
    /** The loader of the document that the page shows. */
    private documentLoaderId: string | undefined;
    // A later navigation of the document was cancelled: Chromium then fires no `load` (or `DOMContentLoaded`) for it.
    private loadEventLost = false;
    /** Response status by document request, which has the id of the document's loader. */
    private readonly statuses = new Map<string, number>();
    private readonly inFlight = new InFlightRequests();
    // Until the caller's own navigation committed, what happens in the page is not the result.
    private waitingForOwn: boolean;
    private ownLoaderId: string | undefined;
    private ownSameDocument = false;
    /** A navigation that the page asked for; the caller's own navigations are never announced. */
    private announcedUrl: string | undefined;

    constructor(private readonly options: NavigationTrackerOptions) {
        this.waitingForOwn = options.ownNavigation;
    }

    /** The wait is over: no timer of this tracker stays behind. */
    dispose(): void {
        this.ended = true;
        clearTimeout(this.idleTimer);
        clearTimeout(this.downloadTimer);
    }

    /** The main frame before lifecycle events are enabled, so the replayed events of child frames stay out. */
    frameBeforeArm(frameId: string): void {
        this.mainFrameId = frameId;
        if (this.options.kind === "url" && !this.committed) this.documentFromBeforeArm = true;
    }

    /** The main frame after lifecycle events are enabled; `loading` is the state of the contents now. */
    frameAtArm(frame: Record<string, unknown> & { id: string }, loading: boolean): void {
        this.mainFrameId = frame.id;
        this.currentUrl = frameUrl(frame) ?? this.currentUrl;
        this.documentLoaderId = typeof frame.loaderId === "string" ? frame.loaderId : this.documentLoaderId;
        // Enabling lifecycle events replays the current document's events, so `loaded` is already true
        // when that document finished loading. A load in progress then belongs to a new navigation that
        // has not committed yet; adopting it would resolve with the previous document's URL.
        this.committed = this.options.adopt && (this.newDocument || (loading && !this.loaded));
        this.navigationStarted = this.committed;
        this.adoptedLoad = this.committed && !this.newDocument;
    }

    /** The last step of the arm: every navigation that the caller triggers starts after this. */
    armed(): void {
        this.isArmed = true;
        if (this.options.kind === "url" && this.options.urlMatches(this.currentUrl)) {
            this.committed = true;
            this.navigationStarted = true;
            this.maybeFinish();
        } else if (this.options.adopt && this.newDocument) {
            // Its events may all have arrived already.
            this.maybeFinish();
        }
    }

    private finish(): void {
        if (this.ended) return;
        const url = this.currentUrl;
        this.options.done({ url, status: /^(about|data):/i.test(url) ? null : this.responseStatus });
    }

    private fail(message: string): void {
        if (!this.ended) this.options.failed(new Error(message));
    }

    private maybeFinish(): void {
        // An ended wait must not start an idle timer: nothing would clear it.
        if (this.ended || this.downloadTimer) return;
        const { waitUntil, urlMatches } = this.options;
        const url = this.currentUrl;
        if (!this.navigationStarted || !this.committed || !urlMatches(url)) return;
        if (url.startsWith("chrome-error://")) return;
        const about = url.startsWith("about:");
        if (waitUntil === "domcontentloaded" && (this.domContentLoaded || about)) this.finish();
        else if (waitUntil === "load" && (this.loaded || about)) this.finish();
        else if (waitUntil === "networkidle") {
            // The `load` of a page waits for the first load of its cross-site frames, whose requests are not seen.
            if (!this.loaded && !about) return;
            if ((this.documentFromBeforeArm || this.adoptedLoad) && !this.networkWasIdle) return;
            clearTimeout(this.idleTimer);
            if (this.inFlight.idle) {
                this.idleTimer = setTimeout(() => {
                    if (this.committed && urlMatches(this.currentUrl) && this.inFlight.idle) this.finish();
                }, NETWORK_IDLE_QUIET_MS);
            }
        }
    }

    private isOtherFrame(frameId: unknown): boolean {
        return typeof frameId !== "string" || (!!this.mainFrameId && frameId !== this.mainFrameId);
    }

    /** One event of the root session. */
    handle(method: string, raw: Record<string, unknown>): void {
        if (method.startsWith("Network.")) {
            this.onNetwork(method, raw);
        } else if (method === "Page.frameRequestedNavigation") {
            if (this.isOtherFrame(raw.frameId) || raw.disposition !== "currentTab") return;
            this.announcedUrl = typeof raw.url === "string" ? raw.url : undefined;
        } else if (method === "Page.frameStartedNavigating") {
            this.onStartedNavigating(raw);
        } else if (method === "Page.downloadWillBegin") {
            if (this.downloadTimer && !this.isOtherFrame(raw.frameId)) this.fail(DOWNLOAD_MESSAGE);
        } else if (method === "Page.frameNavigated") {
            this.onFrameNavigated(raw);
        } else if (method === "Page.navigatedWithinDocument") {
            this.onNavigatedWithinDocument(raw);
        } else if (method === "Page.frameDetached") {
            if (typeof raw.frameId !== "string" || raw.frameId === this.mainFrameId) return;
            this.inFlight.frameGone(raw.frameId);
            this.maybeFinish();
        } else if (!this.waitingForOwn) {
            this.onLoadProgress(method, raw);
        }
    }

    private onStartedNavigating(raw: Record<string, unknown>): void {
        if (this.isOtherFrame(raw.frameId)) return;
        const announced = this.announcedUrl;
        this.announcedUrl = undefined;
        if (!this.isArmed || !this.waitingForOwn || this.ownLoaderId !== undefined) return;
        if (typeof raw.loaderId !== "string" || (announced !== undefined && raw.url === announced)) return;
        this.ownLoaderId = raw.loaderId;
        this.ownSameDocument = typeof raw.navigationType === "string" && /sameDocument/i.test(raw.navigationType);
    }

    private onLoadProgress(method: string, raw: Record<string, unknown>): void {
        if (method === "Page.frameStartedLoading") {
            if (this.isOtherFrame(raw.frameId)) return;
            this.navigationStarted = true;
        } else if (method === "Page.lifecycleEvent") {
            if (this.isOtherFrame(raw.frameId)) return;
            if (raw.name === "DOMContentLoaded") this.domContentLoaded = true;
            if (raw.name === "load") this.loaded = true;
            if (raw.name === "networkIdle") this.networkWasIdle = true;
            this.maybeFinish();
        } else if (method === "Page.loadEventFired") {
            this.loaded = true;
            this.maybeFinish();
        } else if (method === "Page.frameStoppedLoading") {
            // The only sign that such a document has loaded.
            if (!this.loadEventLost || this.isOtherFrame(raw.frameId)) return;
            this.domContentLoaded = true;
            this.loaded = true;
            this.maybeFinish();
        }
    }

    private onFrameNavigated(raw: Record<string, unknown>): void {
        const frame = raw.frame;
        if (!isRecord(frame) || typeof frame.id !== "string" || frame.parentId !== undefined) return;
        const loaderId = typeof frame.loaderId === "string" ? frame.loaderId : undefined;
        // An older load can commit late: it is not the caller's.
        if (this.waitingForOwn && (loaderId === undefined || loaderId !== this.ownLoaderId)) return;
        this.waitingForOwn = false;
        this.mainFrameId = frame.id;
        this.currentUrl = frameUrl(frame) ?? this.currentUrl;
        this.documentLoaderId = loaderId;
        this.loadEventLost = false;
        this.responseStatus = (loaderId === undefined ? undefined : this.statuses.get(loaderId)) ?? null;
        this.committed = true;
        this.newDocument = true;
        this.navigationStarted = true;
        this.domContentLoaded = false;
        this.loaded = false;
        this.documentFromBeforeArm = false;
        this.adoptedLoad = false;
        this.networkWasIdle = false;
        clearTimeout(this.idleTimer);
        this.maybeFinish();
    }

    /** The document and its status stay: only the address changed. */
    private onNavigatedWithinDocument(raw: Record<string, unknown>): void {
        if (this.isOtherFrame(raw.frameId)) return;
        if (this.waitingForOwn && !this.ownSameDocument) return;
        this.waitingForOwn = false;
        this.currentUrl = typeof raw.url === "string" ? raw.url : this.currentUrl;
        this.committed = true;
        this.navigationStarted = true;
        // A replayed, adopted or newly committed document has truthful flags: it may still be loading.
        if (!this.documentFromBeforeArm && !this.adoptedLoad && !this.newDocument) {
            this.domContentLoaded = true;
            this.loaded = true;
        }
        this.maybeFinish();
    }

    private onNetwork(method: string, raw: Record<string, unknown>): void {
        const requestId = raw.requestId;
        if (typeof requestId !== "string") return;
        if (method === "Network.requestWillBeSent") {
            if (raw.type === "Document" && (this.mainFrameId === undefined || raw.frameId === this.mainFrameId)) {
                this.inFlight.clear();
                this.documentRequests.add(requestId);
                this.loadEventLost = false;
            }
            if (this.inFlight.started(requestId, raw)) clearTimeout(this.idleTimer);
        } else if (method === "Network.responseReceived") {
            this.inFlight.responded(requestId, raw.response);
            if (raw.type === "Document" && !this.isOtherFrame(raw.frameId)
                && isRecord(raw.response) && typeof raw.response.status === "number") {
                this.statuses.set(requestId, raw.response.status);
            }
        } else if (method === "Network.dataReceived") {
            if (this.inFlight.received(requestId, raw.encodedDataLength)) this.maybeFinish();
        } else if (method === "Network.loadingFinished" || method === "Network.loadingFailed") {
            if (method === "Network.loadingFailed"
                && (this.waitingForOwn ? requestId === this.ownLoaderId : this.documentRequests.has(requestId))) {
                // Once the wait has a document, a later navigation that is cancelled (a download, a 204, a stop) takes
                // nothing from it. The document's own request can still be cancelled, in the middle of its body.
                if (!(raw.canceled === true && this.committed && requestId !== this.documentLoaderId)) {
                    this.onDocumentFailed(requestId, raw);
                    return;
                }
                this.loadEventLost = true;
            }
            this.inFlight.ended(requestId);
            this.maybeFinish();
        }
    }

    private onDocumentFailed(requestId: string, raw: Record<string, unknown>): void {
        if (raw.canceled !== true) {
            const errorText = typeof raw.errorText === "string" ? raw.errorText : "Unknown network error";
            this.fail(`Main-frame navigation failed: ${errorText}`);
            return;
        }
        const status = this.statuses.get(requestId);
        if (status === 204 || status === 205) {
            this.fail(`Navigation loaded no new page: the server answered ${status}. The page did not change.`);
        } else if (status === undefined) {
            this.fail(CANCELLED_MESSAGE);
        } else {
            // A download is announced right after the request of its document is cancelled.
            clearTimeout(this.downloadTimer);
            this.downloadTimer = setTimeout(() => this.fail(CANCELLED_MESSAGE), DOWNLOAD_NOTICE_MS);
        }
    }
}
