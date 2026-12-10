import { settings } from "../../api/settings";
import { EditorFacadeBase } from "./EditorFacadeBase";
import { AutomationSurface } from "./AutomationSurface";
import type { BrowserEditor } from "../../editors/browser/BrowserEditor";
import { BrowserPageRemoteTimeoutError, type BrowserAiVisionRegistration } from "../../editors/browser/BrowserPageRemote";
import { elementExists, getElementAttribute, getElementHtml, getElementText, getElementValue, waitFor } from "../../automation/queries";
import { dialogs } from "../../automation/page-events";
import { setViewport as setViewportOperation, clearViewport as clearViewportOperation } from "../../automation/page-state";
import { navigateAndWait as navigateAndWaitOperation, navigateBackAndWait, waitForNavigationEvents, type UrlPatternInput } from "../../automation/navigation";
import { resolveElementLocator } from "../../automation/locator";
import { createRemoteProxy, DEFAULT_MAX_LENGTH, type IAiNodeShape, type IAiVisible, type IAiVisionDescriptor, type IAiVisionShape } from "ai-vision";
import type { IBrowserActionOptions, IBrowserClickOptions, IBrowserCoordinateOptions, IBrowserEditor, IBrowserElementLocator, IBrowserHoverOptions, IBrowserKeyboardOptions, IBrowserNetworkRequest, IBrowserNetworkRequestsOptions, IBrowserResponse, IBrowserResponseWaitOptions, IBrowserScreenshot, IBrowserScreenshotOptions, IBrowserSelectOptions, IBrowserTab, IBrowserTypeOptions, IBrowserDialogPolicy, IBrowserConsoleLevel, IBrowserDragDestination, IBrowserDragOptions, IBrowserFormField, IBrowserViewportOptions, IBrowserEvaluateOptions, IBrowserEvaluateFunction, IBrowserLocatorReadOptions, IBrowserQueryOptions, IBrowserQueryResult, IBrowserWaitForFunctionOptions, IBrowserJsonValue, IBrowserPointerTarget, IBrowserPointerOptions, IBrowserMouseMoveOptions, IBrowserWheelOptions, IBrowserWheelDelta, ITemporarySiteExtensionOptions, ITemporarySiteExtensionAttachResult, ITemporarySiteExtensionDetachResult, ITemporarySiteExtensionListItem, IBrowserStorage, IBrowserStorageState, IBrowserClipboard, IBrowserClock, BrowserRouteAction as BrowserRouteApiAction, BrowserRouteOptions as BrowserRouteApiOptions, BrowserUrlPattern } from "../../api/types/browser-editor";
import type { BrowserTestRunRelease, BrowserTestRunStatus } from "../../../shared/browser-test-run-release";
import { AUTOMATION_MEMBER_GROUPS, BROWSER_AUTOMATION_MEMBERS } from "../ai-vision/browser-automation-members";
import { BROWSER_PLAYWRIGHT_ALIAS_MEMBERS, provideBrowserPlaywrightAlias, suggestBrowserPlaywrightName } from "../ai-vision/browser-playwright-aliases";
import { remoteAppTimeout } from "../ai-vision/remote-app-call";
import { toBrowserTab } from "./browser-tab-projection";
import type { IAiCallContext } from "../ai-vision/root";
import type { NavigationWaitOptions, NavigationWaitResult, BrowserDownloadWaitOptions } from "../../../ipc/browser-ipc";
import { BrowserStorageState } from "../../editors/browser/BrowserStorageState";
import { BrowserRequestRoutes } from "../../editors/browser/BrowserRequestRoutes";
import { BrowserInitScripts } from "../../editors/browser/BrowserInitScripts";
import { BrowserStorageFacade } from "./browser/BrowserStorageFacade";
import { BrowserDownloadCapture } from "./browser/BrowserDownloadCapture";
import { BrowserClipboardFacade } from "./browser/BrowserClipboardFacade";
import { BrowserClockFacade } from "./browser/BrowserClockFacade";
import { APP_MEMBER, BROWSER_EDITOR_HELP, BROWSER_EDITOR_MEMBERS, BROWSER_ELEMENTS, BROWSER_FACADE_TIERS, PAGE_ORIGIN_NOTE, type BrowserFacadeMemberName } from "./browser/browser-editor-facade-definitions";
import { toBrowserAgentMember } from "./browser/browser-member-tier";


/** Options for targeting a specific browser tab. */
interface TabOption {
    tabId?: string;
}

/** Options for wait methods. */
interface WaitOption extends TabOption {
    timeout?: number;
}

interface BrowserNavigationOptions extends WaitOption, NavigationWaitOptions {}



/**
 * Safe facade around BrowserEditor for script access.
 * Implements the IBrowserEditor interface from api/types/browser-editor.d.ts.
 *
 * - Direct model wrap (no ViewModel acquisition, no ref-counting)
 * - Exposes navigation, automation, and tab management methods
 * - All automation methods accept optional { tabId } to target specific tabs
 */
export class BrowserEditorFacade extends EditorFacadeBase<BrowserEditor> implements IAiVisible, IBrowserEditor {
    private readonly automation: AutomationSurface;
    private readonly storageStateWorkflow: BrowserStorageState;
    private readonly storageFacade: BrowserStorageFacade;
    private readonly clipboardFacade: BrowserClipboardFacade;
    private readonly clockFacade: BrowserClockFacade;
    private readonly downloadCapture: BrowserDownloadCapture;
    private readonly requestRoutes: BrowserRequestRoutes;
    private readonly initScripts: BrowserInitScripts;
    constructor(
        private readonly model: BrowserEditor,
        readonly id: "browser-view",
        readonly name: string,
        private readonly callContext?: IAiCallContext,
    ) {
        super(id, name);
        this.setEditor(model);
        this.automation = new AutomationSurface({
            target: model.target,
            host: "browser",
            tipUrl: (tabId) => this.tipUrl(tabId),
            recordTip: (url, operation) => this.callContext?.tipCollector?.record(url, operation),
        });
        this.initScripts = new BrowserInitScripts(model);
        this.storageStateWorkflow = new BrowserStorageState(model, this.initScripts);
        this.storageFacade = new BrowserStorageFacade(model);
        this.clipboardFacade = new BrowserClipboardFacade(model);
        this.clockFacade = new BrowserClockFacade(model);
        this.downloadCapture = new BrowserDownloadCapture(model);
        this.requestRoutes = new BrowserRequestRoutes(model);
    }

    /** Asks the agent gate for the member's declared tier (browser-editor-facade-definitions.ts). */
    private requireTier(member: BrowserFacadeMemberName): void {
        BROWSER_FACADE_TIERS.require(this.model.agentGate, member);
    }

    private fullscreenKey(options?: { tabId?: string }): string {
        const state = this.model.state.get();
        const tabId = options?.tabId ?? state.activeTabId;
        if (tabId && this.model.popups.has(tabId)) throw new Error("fullscreen() acts on the active tab only; popup IDs are not supported.");
        if (!tabId || tabId !== state.activeTabId || !state.tabs.some(tab => tab.id === tabId)) throw new Error("Browser tab must be active and visible");
        if (!this.model.webview.isVisible(tabId)) {
            throw new Error("Browser tab is hidden or unavailable");
        }
        return this.model.guest.key(tabId);
    }

    fullscreen(selector?: string, options?: { tabId?: string }): Promise<{ fullscreen: boolean }> {
        if (selector !== undefined && typeof selector !== "string") throw new Error("Selector must be a CSS selector");
        this.model.target.assertTabOptions(options);
        this.requireTier("fullscreen");
        return this.model.guest.fullscreen(this.fullscreenKey(options), selector);
    }

    exitFullscreen(options?: { tabId?: string }): Promise<{ fullscreen: boolean }> {
        this.model.target.assertTabOptions(options);
        this.requireTier("exitFullscreen");
        return this.model.guest.exitFullscreen(this.fullscreenKey(options));
    }

    get popups() {
        this.requireTier("popups");
        return this.model.popups.list();
    }

    async closePopup(id: string): Promise<void> {
        this.requireTier("closePopup");
        await this.model.popups.close(id);
    }

    /** Capture the live target before an operation; never use the navigation destination. */
    private tipUrl(tabId?: string): string | undefined {
        if (!this.callContext?.tipCollector) return undefined;
        try {
            if (!settings.get("agent-tips.enabled")) return undefined;
            const state = this.model.state.get();
            return this.model.findTab(tabId || state.activeTabId)?.url;
        } catch { return undefined; }
    }

    private aiVisionProxy?: { token: string; value: IAiVisible };

    get aiVision(): IAiVisionDescriptor {
        const descriptor = this.describeEditor({
            kind: "BrowserEditor",
            summary: "Browser page: web automation, navigation, inner tabs, test tools.",
            members: [
                ...BROWSER_AUTOMATION_MEMBERS,
                ...BROWSER_EDITOR_MEMBERS.map(toBrowserAgentMember),
                // Listed while a probe is running too, so a read during a re-probe waits for it (bounded).
                ...(this.model.pageRemote.mayHaveRegistration() ? [APP_MEMBER] : []),
                ...BROWSER_PLAYWRIGHT_ALIAS_MEMBERS,
            ],
            identitySummaries: {
                id: "Editor id: browser-view.",
                name: "Registry display name.",
            },
            identityAfter: "unrouteAll",
            help: BROWSER_EDITOR_HELP,
            elements: BROWSER_ELEMENTS,
            highlightOptions: { all: true },
            provide: elementProvide => name => {
                if (name === "app") return {
                    value: this.model.pageRemote.waitForRegistration().then(registration => {
                        if (!registration) throw new Error('"app" is not a member of BrowserEditor');
                        return this.getAiVisionProxy(registration);
                    }),
                };
                if (name === "siteExtensionTrustPrompt") return { value: this.siteExtensionTrustPrompt };
                if (name === "testExtensions") return { value: this.testExtensions };
                if (name === "popups") return { value: this.popups };
                if (name === "storage") return { value: this.storageFacade };
                if (name === "clock") return { value: this.clockFacade };
                const alias = provideBrowserPlaywrightAlias(this, name);
                if (alias) return alias;
                return elementProvide(name);
            },
            suggest: suggestBrowserPlaywrightName,
            summarize: () => {
                const tabs = this.tabs;
                const summary: Record<string, unknown> = {
                    kind: "BrowserEditor",
                    id: this.id,
                    name: this.name,
                    tabCount: tabs.length,
                };
                if (this.url !== undefined) summary.url = this.url;
                if (this.title !== undefined) summary.title = this.title;
                if (this.activeTab) summary.activeTabId = this.activeTab.id;
                return summary;
            },
        });
        return { ...descriptor, groups: AUTOMATION_MEMBER_GROUPS };
    }

    private getAiVisionProxy(registration: BrowserAiVisionRegistration): IAiVisible {
        const token = `${registration.internalTabId}:${registration.generation}:${registration.token}:${this.model.pageRemote.getBindingVersion()}`;
        if (this.aiVisionProxy?.token === token) return this.aiVisionProxy.value;
        const value = createRemoteProxy(
            labelPageShape(registration.shape),
            (request) => {
                const timeout = remoteAppTimeout(this.callContext, request, this.model.page?.id);
                return this.model.pageRemote.request(
                    registration,
                    request,
                    timeout.ms,
                    this.callContext?.maxLength ?? request.maxLength ?? DEFAULT_MAX_LENGTH,
                    this.callContext?.allowNavigation === true,
                ).catch((error: unknown) => {
                    if (error instanceof BrowserPageRemoteTimeoutError) throw timeout.error;
                    throw error;
                });
            },
            {
                originNote: PAGE_ORIGIN_NOTE,
                revalidate: () => this.model.pageRemote.revalidate(registration),
            },
        );
        this.aiVisionProxy = { token, value };
        return value;
    }

    /** The active tab's committed values, which the member summaries expose. */
    get url(): string | undefined {
        return this.model.currentUrl;
    }

    get title(): string | undefined {
        return this.model.activeTab?.pageTitle || undefined;
    }

    navigate(url: string): Promise<void> {
        return this.automation.runHostOperation("navigate", undefined, () => {
            this.model.navigate(url);
        }, { passive: false, tip: false });
    }

    back(options?: BrowserNavigationOptions): Promise<NavigationWaitResult> {
        this.assertActiveTabOnly(options?.tabId, "back");
        return this.automation.runHostOperation("back", options?.tabId, () => {
            const webview = this.model.webview.getActiveWebview();
            if (!webview?.canGoBack()) throw new Error("No back history");
            return navigateBackAndWait(this.model.target, () => webview.goBack(), options);
        }, { passive: false, tip: false });
    }

    forward(options?: BrowserNavigationOptions): Promise<NavigationWaitResult> {
        this.assertActiveTabOnly(options?.tabId, "forward");
        return this.automation.runHostOperation("forward", options?.tabId, () => {
            const webview = this.model.webview.getActiveWebview();
            if (!webview?.canGoForward()) throw new Error("No forward history");
            return navigateBackAndWait(this.model.target, () => webview.goForward(), options);
        }, { passive: false, tip: false });
    }

    navigateAndWait(url: string, options?: BrowserNavigationOptions): Promise<NavigationWaitResult> {
        this.assertActiveTabOnly(options?.tabId, "navigateAndWait");
        return this.automation.runHostOperation("navigateAndWait", options?.tabId,
            () => navigateAndWaitOperation(this.model.target, url, options), { passive: false, tip: false });
    }

    reload(options?: BrowserNavigationOptions): Promise<NavigationWaitResult> {
        this.assertActiveTabOnly(options?.tabId, "reload");
        return this.automation.runHostOperation("reload", options?.tabId, () => {
            if (!this.model.webview.getActiveWebview()) throw new Error("No active tab to reload");
            return navigateBackAndWait(this.model.target, () => this.model.webview.reload(), options);
        }, { passive: false, tip: false });
    }

    /** Run JavaScript in the page and return the result. */
    evaluate(expression: string | IBrowserEvaluateFunction, options?: IBrowserEvaluateOptions): Promise<unknown> { return this.automation.evaluate(expression, options); }

    /**
     * Get an accessibility snapshot of the page as a YAML-like tree.
     * Format matches Playwright MCP's accessibility-snapshot output.
     * Each interactive element has a ref (e.g., ref=e52) usable for targeting.
     */
    snapshot(options?: TabOption & {
        root?: string | { ref: string };
        interactive?: boolean;
        maxNodes?: number;
        maxChars?: number;
    }): Promise<string> { return this.automation.snapshot(options); }

    // =====================================================================
    // Tab management
    // =====================================================================

    /** List of all open tabs in this browser page. */
    get tabs(): IBrowserTab[] {
        const target = this.model.target;
        // `target.tabs` appends popup windows; the browser's `tabs` lists only tab-strip tabs.
        return target.tabs.filter(tab => !target.isPopup(tab.id)).map(toBrowserTab);
    }

    /** The active tab. */
    get activeTab(): IBrowserTab | undefined {
        const tab = this.model.target.activeTab;
        return tab ? toBrowserTab(tab) : undefined;
    }

    /** Open a new tab. Returns the new tab's ID. */
    addTab(url?: string): string {
        return this.model.addTab(url);
    }

    /** Close a tab. Defaults to active tab. */
    closeTab(tabId?: string): "Tab closed" {
        const id = tabId || this.model.state.get().activeTabId;
        if (id) this.model.target.assertTabId(id, "closeTab");
        this.model.tabs.closeTab(id);
        return "Tab closed";
    }

    /** Switch to a tab. */
    switchTab(tabId: string): void {
        this.model.target.assertTabId(tabId, "switchTab");
        this.model.tabs.switchTab(tabId);
    }

    private assertActiveTabOnly(tabId: string | undefined, method: string): void {
        const activeTabId = this.model.state.get().activeTabId;
        if (tabId !== undefined && tabId !== activeTabId) {
            const target = this.model.popups.has(tabId) ? "popup ID" : "non-active tab ID";
            throw new Error(`${method} acts on the active tab only; received a ${target}.`);
        }
    }

    // =====================================================================
    // Query methods
    // =====================================================================

    /** Get textContent of an element. Returns null if not found. */
    getText(locator: IBrowserElementLocator, options?: TabOption): Promise<string | null> {
        return this.automation.runHostOperation("getText", options?.tabId,
            () => getElementText(this.model.target, resolveElementLocator(locator), options?.tabId), { passive: false, tip: true });
    }

    /** Get the value of an input/textarea/select. Returns null if not found. */
    getValue(locator: IBrowserElementLocator, options?: TabOption): Promise<string | null> {
        return this.automation.runHostOperation("getValue", options?.tabId,
            () => getElementValue(this.model.target, resolveElementLocator(locator), options?.tabId), { passive: false, tip: true });
    }

    /** Get an attribute value. Returns null if element or attribute not found. */
    getAttribute(locator: IBrowserElementLocator, attribute: string, options?: TabOption): Promise<string | null> {
        return this.automation.runHostOperation("getAttribute", options?.tabId,
            () => getElementAttribute(this.model.target, resolveElementLocator(locator), attribute, options?.tabId), { passive: false, tip: true });
    }

    /** Get innerHTML of an element. Returns null if not found. */
    getHtml(locator: IBrowserElementLocator, options?: TabOption): Promise<string | null> {
        return this.automation.runHostOperation("getHtml", options?.tabId,
            () => getElementHtml(this.model.target, resolveElementLocator(locator), options?.tabId), { passive: false, tip: true });
    }

    /** Check if an element exists on the page. */
    exists(locator: IBrowserElementLocator, options?: TabOption): Promise<boolean> {
        return this.automation.runHostOperation("exists", options?.tabId,
            () => elementExists(this.model.target, resolveElementLocator(locator), options?.tabId), { passive: false, tip: true });
    }

    count(locator: IBrowserElementLocator, options?: IBrowserLocatorReadOptions): Promise<number> { return this.automation.count(locator, options); }
    isVisible(locator: IBrowserElementLocator, options?: IBrowserLocatorReadOptions): Promise<boolean> { return this.automation.isVisible(locator, options); }
    isEnabled(locator: IBrowserElementLocator, options?: IBrowserLocatorReadOptions): Promise<boolean> { return this.automation.isEnabled(locator, options); }
    isChecked(locator: IBrowserElementLocator, options?: IBrowserLocatorReadOptions): Promise<boolean> { return this.automation.isChecked(locator, options); }
    innerText(locator: IBrowserElementLocator, options?: IBrowserLocatorReadOptions): Promise<string> { return this.automation.innerText(locator, options); }
    allInnerTexts(locator: IBrowserElementLocator, options?: IBrowserLocatorReadOptions): Promise<string[]> { return this.automation.allInnerTexts(locator, options); }
    boundingBox(locator: IBrowserElementLocator, options?: IBrowserLocatorReadOptions): Promise<{ x: number; y: number; width: number; height: number } | null> { return this.automation.boundingBox(locator, options); }
    query(locator: IBrowserElementLocator, options?: IBrowserQueryOptions): Promise<IBrowserQueryResult> { return this.automation.query(locator, options); }
    waitForFunction(fn: string | IBrowserEvaluateFunction, options?: IBrowserWaitForFunctionOptions): Promise<IBrowserJsonValue> { return this.automation.waitForFunction(fn, options); }

    // =====================================================================
    // Interaction methods
    // =====================================================================

    /** Click an element. Throws if not found. */
    click(locator: IBrowserElementLocator, options?: IBrowserClickOptions): Promise<void> { return this.automation.click(locator, options); }

    /** Hover an element by CSS selector or explicit accessibility ref. */
    hover(locator: IBrowserElementLocator, options?: IBrowserHoverOptions): Promise<void> { return this.automation.hover(locator, options); }

    /** Type text into an input/textarea/contentEditable. Clears existing value first. Throws if not found. */
    type(locator: IBrowserElementLocator, text: string, options?: IBrowserTypeOptions): Promise<void> { return this.automation.type(locator, text, options); }

    /** Select an option in a <select> element by value. Throws if not found. */
    select(locator: IBrowserElementLocator, value: string | string[], options?: IBrowserSelectOptions): Promise<void> { return this.automation.select(locator, value, options); }

    /** Capture the selected browser tab as a PNG, or undefined when its session is unavailable. */
    screenshot(options?: IBrowserScreenshotOptions): Promise<IBrowserScreenshot | undefined> { return this.automation.screenshot(options); }

    focus(locator: IBrowserElementLocator, options?: IBrowserActionOptions): Promise<void> { return this.automation.focus(locator, options); }
    clickAt(position: { x: number; y: number }, options?: IBrowserCoordinateOptions): Promise<void> { return this.automation.clickAt(position, options); }
    dragTo(points: { from: { x: number; y: number }; to: { x: number; y: number } }, options?: { tabId?: string; steps?: number; holdMs?: number }): Promise<void> { return this.automation.dragTo(points, options); }
    mouseDown(target: IBrowserPointerTarget, options?: IBrowserPointerOptions): Promise<void> { return this.automation.mouseDown(target, options); }
    mouseMove(target: IBrowserPointerTarget, options?: IBrowserMouseMoveOptions): Promise<void> { return this.automation.mouseMove(target, options); }
    mouseUp(target?: IBrowserPointerTarget, options?: IBrowserPointerOptions): Promise<void> { return this.automation.mouseUp(target, options); }
    wheel(delta: IBrowserWheelDelta, target?: IBrowserPointerTarget, options?: IBrowserWheelOptions): Promise<void> { return this.automation.wheel(delta, target, options); }
    drag(source: IBrowserElementLocator, destination: IBrowserDragDestination, options?: IBrowserDragOptions): Promise<void> { return this.automation.drag(source, destination, options); }

    fillForm(fields: IBrowserFormField[]): Promise<void> { return this.automation.fillForm(fields); }

    setInputFiles(locator: IBrowserElementLocator, paths: string[], options?: TabOption): Promise<void> { return this.automation.setInputFiles(locator, paths, options); }

    setViewport(options: IBrowserViewportOptions): Promise<void> {
        return this.automation.runHostOperation("setViewport", options.tabId,
            () => setViewportOperation(this.model.target, options), { passive: false, tip: false });
    }

    clearViewport(options?: TabOption): Promise<void> {
        return this.automation.runHostOperation("clearViewport", options?.tabId,
            () => clearViewportOperation(this.model.target, options), { passive: false, tip: false });
    }

    /** Read the recorded network requests for the selected browser tab. */
    networkRequests(options?: IBrowserNetworkRequestsOptions): Promise<IBrowserNetworkRequest[]> { return this.automation.networkRequests(options); }

    /** Read the active HTTPS tab's Chromium certificate chain, or undefined when unavailable. */
    getCertificate(): Promise<{ url: string; certificates: string[] } | undefined> {
        return this.model.sitePermissions.getCertificate();
    }

    check(locator: IBrowserElementLocator, options?: IBrowserActionOptions): Promise<void> { return this.automation.check(locator, options); }

    dialogs(options?: TabOption & { policy?: IBrowserDialogPolicy }): Promise<Awaited<ReturnType<typeof dialogs>>> { return this.automation.dialogs(options); }

    handleDialog(accept: boolean, promptText?: string, options?: TabOption): Promise<void> { return this.automation.handleDialog(accept, promptText, options); }

    get siteActions() {
        this.requireTier("siteActions");
        return this.model.siteExtensions.actions();
    }

    async runSiteAction(id: string) {
        this.requireTier("runSiteAction");
        return this.model.siteExtensions.runAction(id);
    }

    async chooseSiteActionResult(token: string, index: number) {
        this.requireTier("chooseSiteActionResult");
        return this.model.siteExtensions.chooseResult(token, index);
    }

    async attachTestExtension(options: ITemporarySiteExtensionOptions): Promise<ITemporarySiteExtensionAttachResult> {
        this.requireTier("attachTestExtension");
        return this.model.siteExtensions.attachTemporary(options);
    }

    async addInitScript(source: string, options?: { tabId?: string }): Promise<string> {
        this.requireTier("addInitScript");
        return this.initScripts.add(source, options, () => this.requireTier("addInitScript"));
    }

    async route(urlOrRegex: BrowserUrlPattern, response: BrowserRouteApiAction, options?: BrowserRouteApiOptions & { tabId?: string }): Promise<void> {
        this.requireTier("route");
        const { tabId, ...routeOptions } = options ?? {};
        await this.requestRoutes.add(urlOrRegex, response, routeOptions, tabId, () => this.requireTier("route"));
    }

    async unroute(urlOrRegex?: BrowserUrlPattern, options?: { tabId?: string }): Promise<void> {
        this.requireTier("unroute");
        await this.requestRoutes.remove(urlOrRegex, options?.tabId, () => this.requireTier("unroute"));
    }

    async unrouteAll(options?: { tabId?: string }): Promise<void> {
        this.requireTier("unrouteAll");
        await this.requestRoutes.remove(undefined, options?.tabId, () => this.requireTier("unrouteAll"));
    }

    async storageState(options?: { tabId?: string }): Promise<IBrowserStorageState> {
        this.model.target.assertTabOptions(options);
        if (options?.tabId !== undefined) this.model.target.assertTabId(options.tabId, "storageState()");
        this.requireTier("storageState");
        return this.storageStateWorkflow.capture(options?.tabId, () => this.requireTier("storageState"));
    }

    /** Wait for one eligible page download; runner calls copy it into run output. */
    waitForDownload(options?: BrowserDownloadWaitOptions) {
        this.requireTier("waitForDownload");
        return this.downloadCapture.wait(options, () => this.requireTier("waitForDownload"));
    }

    get storage(): IBrowserStorage { return this.storageFacade; }
    get clipboard(): IBrowserClipboard { return this.clipboardFacade; }
    get clock(): IBrowserClock { return this.clockFacade; }

    /** Runner call: "adopted", or "waiting-for-user" while the user's consent prompt for a page they opened is open. */
    adoptForTestRun(runId?: string): Promise<"adopted" | "waiting-for-user"> {
        if (runId !== undefined && typeof runId !== "string") throw new Error("Invalid test run id");
        this.requireTier("adoptForTestRun");
        return this.model.testPowerAdoption.adopt(runId);
    }
    /** Runner call: undo what the run added to this page, release held input, then drop the adoption (tier "open": it must always work). */
    releaseFromTestRun(): Promise<BrowserTestRunRelease> {
        return this.model.testRun.release();
    }

    /** Runner probe: its presence tells the runner that `releaseFromTestRun` returns a structured result. Counts only. */
    get testRunStatus(): BrowserTestRunStatus {
        this.requireTier("testRunStatus");
        return this.model.testRun.status();
    }

    async applyStorageStateForTestRun(state: unknown): Promise<string> {
        this.requireTier("applyStorageStateForTestRun");
        return this.storageStateWorkflow.applyForTestRun(state, () => this.requireTier("applyStorageStateForTestRun"));
    }

    async clearClipboardForTestRun(): Promise<void> {
        this.requireTier("clearClipboardForTestRun");
        await this.clipboardFacade.clearClipboardForTestRun(() => this.requireTier("clearClipboardForTestRun"));
    }

    async removeInitScript(id: string, options?: { tabId?: string }): Promise<boolean> {
        this.requireTier("removeInitScript");
        return this.initScripts.remove(id, options);
    }

    async clearInitScripts(options?: { tabId?: string }): Promise<number> {
        this.requireTier("clearInitScripts");
        return this.initScripts.clear(options);
    }

    async detachTestExtension(host: string): Promise<ITemporarySiteExtensionDetachResult> {
        this.requireTier("detachTestExtension");
        return this.model.siteExtensions.detachTemporary(host);
    }

    get testExtensions(): ITemporarySiteExtensionListItem[] {
        this.requireTier("testExtensions");
        return this.model.siteExtensions.listTemporary();
    }

    get siteExtensionTrustPrompt() {
        this.requireTier("siteExtensionTrustPrompt");
        const prompt = this.model.siteExtensions.agentPrompt();
        return prompt ? {
            ...prompt,
            note: "Call trustSiteExtension() for an extension you built on the user's request. Any other extension is the user's decision in the bar above the page, unless they ask you to review and trust it.",
        } : undefined;
    }

    async trustSiteExtension(): Promise<{ status: "trusted" | "changed" | "unavailable" | "not-current" | "no-prompt"; id?: string; hosts?: string[]; fetchHosts?: string[] }> {
        this.requireTier("trustSiteExtension");
        const prompt = this.model.siteExtensions.activePrompt();
        if (!prompt) return { status: "no-prompt" };
        const status = await this.model.siteExtensions.trustPrompt(prompt.internalTabId, prompt.documentId);
        return status === "trusted" ? { status, id: prompt.id, hosts: [...prompt.hosts], fetchHosts: [...prompt.fetchHosts] } : { status };
    }

    dismissSiteExtensionTrustPrompt(): { status: "dismissed" | "no-prompt" } {
        this.requireTier("dismissSiteExtensionTrustPrompt");
        const prompt = this.model.siteExtensions.activePrompt();
        if (!prompt) return { status: "no-prompt" };
        this.model.siteExtensions.dismissPrompt(prompt.internalTabId, prompt.documentId);
        return { status: "dismissed" };
    }

    async consoleMessages(options?: TabOption & { since?: number; level?: IBrowserConsoleLevel }) {
        return this.automation.consoleMessages(options);
    }

    async pageErrors(options?: TabOption) {
        return this.automation.pageErrors(options);
    }

    uncheck(locator: IBrowserElementLocator, options?: IBrowserActionOptions): Promise<void> { return this.automation.uncheck(locator, options); }

    clear(locator: IBrowserElementLocator, options?: IBrowserTypeOptions): Promise<void> { return this.automation.clear(locator, options); }

    // =====================================================================
    // Wait methods
    // =====================================================================

    /** Wait for a selector state using 100 ms timers; attached preserves the legacy default. */
    waitForSelector(selector: string, options?: WaitOption & { state?: "attached" | "detached" | "visible" | "hidden" }): Promise<void> {
        const timeout = options?.timeout ?? 10_000;
        return this.automation.runHostOperation("waitForSelector", options?.tabId, () => waitFor(this.model.target, {
            mode: { kind: "selector", selector: resolveElementLocator(selector).selector, state: options?.state ?? "attached" },
            timeout, tabId: options?.tabId,
        }), { passive: false, tip: false });
    }

    /** Wait for exactly one selector, text, textGone, or time condition. */
    waitFor(options: {
        selector?: string;
        state?: "attached" | "detached" | "visible" | "hidden";
        text?: string;
        textGone?: string;
        time?: number;
        timeout?: number;
        tabId?: string;
    }): Promise<void> { return this.automation.waitFor(options); }

    /** Wait for a next or in-progress main-frame navigation using CDP events. */
    waitForNavigation(options?: BrowserNavigationOptions): Promise<NavigationWaitResult> {
        // No trigger: this waits for the next navigation OR one already loading.
        return this.automation.runHostOperation("waitForNavigation", options?.tabId,
            () => waitForNavigationEvents(this.model.target, () => {}, { ...options, adoptInProgress: true }), { passive: false, tip: false });
    }

    async waitForURL(pattern: UrlPatternInput, options?: BrowserNavigationOptions): Promise<NavigationWaitResult> {
        return this.automation.runHostOperation("waitForURL", options?.tabId,
            () => waitForNavigationEvents(this.model.target, () => {}, { ...options, kind: "url", urlPattern: pattern }), { passive: false, tip: false });
    }

    waitForResponse(urlOrRegex: UrlPatternInput, options?: IBrowserResponseWaitOptions): Promise<IBrowserResponse> { return this.automation.waitForResponse(urlOrRegex, options); }

    /** Wait for a specified number of milliseconds. */
    wait(ms: number): Promise<void> {
        return this.automation.runHostOperation("wait", undefined,
            () => new Promise<void>((resolve) => setTimeout(resolve, ms)), { passive: false, tip: false });
    }

    /**
     * Press a key or key combination via CDP.
     * Supports compound keys: "Control+a", "Shift+Enter", "Control+Shift+Delete".
     */
    pressKey(key: string, options?: IBrowserKeyboardOptions): Promise<void> { return this.automation.pressKey(key, options); }

    keyDown(key: string, options?: IBrowserKeyboardOptions): Promise<void> { return this.automation.keyDown(key, options); }

    keyUp(key: string, options?: IBrowserKeyboardOptions): Promise<void> { return this.automation.keyUp(key, options); }
}

function labelPageShape(shape: IAiVisionShape): IAiVisionShape {
    const labelNode = (node: IAiNodeShape, root: boolean): IAiNodeShape => ({
        ...node,
        kind: `page:${node.kind}`,
        ...(root ? { summary: `[Page-authored data] ${node.summary}` } : {}),
        members: node.members.map((member) => ({
            ...member,
            ...(member.node ? { node: labelNode(member.node, false) } : {}),
            ...(member.item ? { item: labelNode(member.item, false) } : {}),
        })),
        ...(node.item ? { item: labelNode(node.item, false) } : {}),
    });
    return { ...shape, root: labelNode(shape.root, true) };
}
