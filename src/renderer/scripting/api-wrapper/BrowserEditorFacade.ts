import { settings } from "../../api/settings/settings";
import { ElementEditorFacade } from "./ElementEditorFacade";
import { AutomationSurface } from "../../automation/AutomationSurface";
import { applyAutomationMethods } from "../../automation/automation-methods";
import type { IAutomationMethods, ITabOption, IWaitOptions } from "../../api/types/automation";
import type { BrowserEditor } from "../../editors/browser/BrowserEditor";
import { BrowserPageRemoteTimeoutError, type BrowserAiVisionRegistration } from "../../editors/browser/page-model/BrowserPageRemote";
import { elementExists, getElementAttribute, getElementHtml, getElementText, getElementValue, waitFor } from "../../automation/queries";
import { dialogs } from "../../automation/page-events";
import { setViewport as setViewportOperation, clearViewport as clearViewportOperation } from "../../automation/page-state";
import { navigateAndWait as navigateAndWaitOperation, navigateBackAndWait, waitForNavigationEvents, type UrlPatternInput } from "../../automation/navigation";
import { resolveElementLocator } from "../../automation/locator";
import { createRemoteProxy, DEFAULT_MAX_LENGTH, type IAiNodeShape, type IAiRemoteResponse, type IAiVisible, type IAiVisionDescriptor, type IAiVisionShape } from "ai-vision";
import type { IBrowserEditor, IBrowserElementLocator, IBrowserTab, IBrowserDialogPolicy, IBrowserViewportOptions, ITemporarySiteExtensionOptions, ITemporarySiteExtensionAttachResult, ITemporarySiteExtensionDetachResult, ITemporarySiteExtensionListItem, IBrowserStorage, IBrowserStorageState, IBrowserClipboard, IBrowserClock, BrowserRouteAction as BrowserRouteApiAction, BrowserRouteOptions as BrowserRouteApiOptions, BrowserUrlPattern } from "../../api/types/browser-editor";
import type { BrowserTestRunRelease, BrowserTestRunStatus } from "../../../shared/browser-test-run-release";
import type { SiteExtensionRequestRule } from "../../../shared/site-extension-request-rules";
import { BROWSER_AUTOMATION_MEMBERS } from "../ai-vision/browser-automation-members";
import { inGroupOrder } from "../ai-vision/member-groups";
import { BROWSER_PLAYWRIGHT_ALIAS_MEMBERS, provideBrowserPlaywrightAlias, suggestBrowserPlaywrightName } from "../ai-vision/browser-playwright-aliases";
import { remoteAppTimeout } from "../ai-vision/remote-app-call";
import { toBrowserTab } from "./browser-tab-projection";
import type { IAiCallContext } from "../ai-vision/root";
import { isAgentCaller } from "../script-origin";
import type { NavigationWaitOptions, NavigationWaitResult, BrowserDownloadWaitOptions } from "../../../ipc/browser-ipc";
import { BrowserStorageState } from "../../editors/browser/test-run/BrowserStorageState";
import { BrowserRequestRoutes } from "../../editors/browser/test-run/BrowserRequestRoutes";
import { BrowserInitScripts } from "../../editors/browser/test-run/BrowserInitScripts";
import { BrowserStorageFacade } from "./browser/BrowserStorageFacade";
import { BrowserDownloadCapture } from "./browser/BrowserDownloadCapture";
import { BrowserClipboardFacade } from "./browser/BrowserClipboardFacade";
import { BrowserClockFacade } from "./browser/BrowserClockFacade";
import { APP_MEMBER, BROWSER_EDITOR_HELP, BROWSER_EDITOR_MEMBERS, BROWSER_ELEMENTS, BROWSER_FACADE_TIERS, BROWSER_MEMBER_GROUPS, PAGE_ORIGIN_NOTE, type BrowserFacadeMemberName } from "./browser/browser-editor-facade-definitions";
import { toBrowserAgentMember } from "./browser/browser-member-tier";
import { assembleEditorDescriptor } from "./EditorFacadeBase";
import { createElementSet } from "../ai-vision/element-highlights";
import { declareHelpOnlyNode, declareRefusedChild } from "../../../shared/ai-vision-refused-help";


interface BrowserNavigationOptions extends IWaitOptions, NavigationWaitOptions {}



/** The rows every browser page has; the page's own model (`app`) comes on top. */
const BROWSER_FACADE_ROWS = [
    ...BROWSER_AUTOMATION_MEMBERS,
    ...BROWSER_EDITOR_MEMBERS.map(toBrowserAgentMember),
    ...BROWSER_PLAYWRIGHT_ALIAS_MEMBERS,
];

const BROWSER_DESCRIPTION = {
    kind: "BrowserEditor",
    summary: "Browser page: web automation, navigation, inner tabs, test tools.",
    identitySummaries: { id: "Editor id: browser-view.", name: "Registry display name." },
    elementGroup: "browser-view",
    help: BROWSER_EDITOR_HELP,
};

/** The browser page's members in their groups, in the order of the work. */
const inBrowserGroups = (descriptor: IAiVisionDescriptor): IAiVisionDescriptor =>
    ({ ...descriptor, members: inGroupOrder(BROWSER_MEMBER_GROUPS, descriptor.members), groups: BROWSER_MEMBER_GROUPS });

/** The browser page's descriptor without a page: rows and elements, never a value. */
export function describeBrowserPageStatic(): IAiVisionDescriptor {
    return inBrowserGroups(assembleEditorDescriptor("browser-view", { ...BROWSER_DESCRIPTION, members: BROWSER_FACADE_ROWS },
        createElementSet(BROWSER_ELEMENTS, { highlightOptions: { all: true } })));
}

// What may be said of a browser page's editor while the page is refused. Only for a page that lists this child: a
// session-only page lists none, and does not tell its editor kind.
declareRefusedChild("Page.editor", (listedKind) => listedKind !== BROWSER_DESCRIPTION.kind ? undefined : describeBrowserPageStatic());
// `editors["browser-view"]`: the same descriptor, readable while no browser page is open.
declareHelpOnlyNode(BROWSER_DESCRIPTION.kind, {
    reason: 'Help only: editors["browser-view"] opens and reads no page. Open one with pages.showBrowserPage({ url }) and call the members on pages["<id>"].editor, with the id it returns.',
    callAt: 'pages["<id>"].editor',
    describe: describeBrowserPageStatic,
});

/**
 * Safe facade around BrowserEditor for script access.
 * Implements the IBrowserEditor interface from api/types/browser-editor.d.ts.
 *
 * - Direct model wrap (no ViewModel acquisition, no ref-counting)
 * - Exposes navigation, automation, and tab management methods
 * - All automation methods accept optional { tabId } to target specific tabs
 */
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging -- members come from applyAutomationMethods
export class BrowserEditorFacade extends ElementEditorFacade<BrowserEditor> implements IAiVisible, IBrowserEditor {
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
        super(id, name, BROWSER_ELEMENTS, { all: true });
        this.setEditor(model);
        this.automation = new AutomationSurface({
            target: model.target,
            host: "browser",
            access: () => this.model.agentGate.requireAgentCallerAccess(this.agentCaller),
            tipUrl: (tabId) => this.tipUrl(tabId),
            recordTip: (url, operation) => this.callContext?.tipCollector?.record(url, operation),
            driving: (tabId) => this.driving(tabId),
        });
        this.initScripts = new BrowserInitScripts(model);
        this.storageStateWorkflow = new BrowserStorageState(model, this.initScripts);
        this.storageFacade = new BrowserStorageFacade(model);
        this.clipboardFacade = new BrowserClipboardFacade(model);
        this.clockFacade = new BrowserClockFacade(model);
        this.downloadCapture = new BrowserDownloadCapture(model);
        this.requestRoutes = new BrowserRequestRoutes(model);
    }

    /** True when an agent (script.execute, the call tree, a board's persephone.call) is calling this facade. */
    private get agentCaller(): boolean { return isAgentCaller(this.callContext?.origin); }

    /** Asks the agent gate for the member's declared tier (browser-editor-facade-definitions.ts). */
    private requireTier(member: BrowserFacadeMemberName): void {
        BROWSER_FACADE_TIERS.require(this.model.agentGate, member, this.agentCaller);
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

    /** Puts the tab into the run's page-dialog scope, so a dialog there ends the waiting call. */
    private driving(tabId: string | undefined): void {
        const scope = this.callContext?.pageDialogs;
        const pageId = this.model.page?.id;
        if (!scope || !pageId) return;
        const id = tabId || this.model.state.get().activeTabId;
        scope.add({
            key: this.model.target.cdp(id).registrationKey,
            pageId,
            tabId: id,
            isActiveTab: () => this.model.state.get().activeTabId === id,
        });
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
            ...BROWSER_DESCRIPTION,
            // `app` is listed while a probe is running too, so a read during a re-probe waits for it (bounded).
            members: [...BROWSER_FACADE_ROWS, ...(this.model.pageRemote.mayHaveRegistration() ? [APP_MEMBER] : [])],
            provide: name => {
                if (name === "app") return {
                    value: this.model.pageRemote.waitForRegistration().then(registration => {
                        if (!registration) throw new Error('"app" is not a member of BrowserEditor');
                        const pageId = this.model.page?.id;
                        if (pageId) this.callContext?.modelReads?.note(pageId);
                        return this.getAiVisionProxy(registration);
                    }),
                };
                return provideBrowserPlaywrightAlias(this, name);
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
        return inBrowserGroups(descriptor);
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
                ).then(labelPageAnswer).catch((error: unknown) => {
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
        this.requireTier("url");
        return this.model.currentUrl;
    }

    get title(): string | undefined {
        this.requireTier("title");
        return this.model.activeTab?.pageTitle || undefined;
    }

    navigate(url: string): Promise<void> {
        return this.automation.runHostOperation("navigate", undefined, () => {
            this.model.navigation.navigate(url);
        }, { passive: false, tip: false, frames: false });
    }

    back(options?: BrowserNavigationOptions): Promise<NavigationWaitResult> {
        this.assertActiveTabOnly(options?.tabId, "back");
        return this.automation.runHostOperation("back", options?.tabId, () => {
            const webview = this.model.webview.getActiveWebview();
            if (!webview?.canGoBack()) throw new Error("No back history");
            return navigateBackAndWait(this.model.target, () => webview.goBack(), options);
        }, { passive: false, tip: false, frames: false });
    }

    forward(options?: BrowserNavigationOptions): Promise<NavigationWaitResult> {
        this.assertActiveTabOnly(options?.tabId, "forward");
        return this.automation.runHostOperation("forward", options?.tabId, () => {
            const webview = this.model.webview.getActiveWebview();
            if (!webview?.canGoForward()) throw new Error("No forward history");
            return navigateBackAndWait(this.model.target, () => webview.goForward(), options);
        }, { passive: false, tip: false, frames: false });
    }

    navigateAndWait(url: string, options?: BrowserNavigationOptions): Promise<NavigationWaitResult> {
        this.assertActiveTabOnly(options?.tabId, "navigateAndWait");
        return this.automation.runHostOperation("navigateAndWait", options?.tabId,
            () => navigateAndWaitOperation(this.model.target, url, options), { passive: false, tip: false, frames: false });
    }

    reload(options?: BrowserNavigationOptions): Promise<NavigationWaitResult> {
        this.assertActiveTabOnly(options?.tabId, "reload");
        return this.automation.runHostOperation("reload", options?.tabId, () => {
            if (!this.model.webview.getActiveWebview()) throw new Error("No active tab to reload");
            return navigateBackAndWait(this.model.target, () => this.model.webview.reload(), options);
        }, { passive: false, tip: false, frames: false });
    }

    // =====================================================================
    // Tab management
    // =====================================================================

    /** List of all open tabs in this browser page. */
    get tabs(): IBrowserTab[] {
        this.requireTier("tabs");
        const target = this.model.target;
        // `target.tabs` appends popup windows; the browser's `tabs` lists only tab-strip tabs.
        return target.tabs.filter(tab => !target.isPopup(tab.id)).map(toBrowserTab);
    }

    /** The active tab. */
    get activeTab(): IBrowserTab | undefined {
        this.requireTier("activeTab");
        const tab = this.model.target.activeTab;
        return tab ? toBrowserTab(tab) : undefined;
    }

    /** Open a new tab. Returns the new tab's ID. */
    addTab(url?: string): string {
        this.requireTier("addTab");
        return this.model.addTab(url);
    }

    /** Close a tab. Defaults to active tab. */
    closeTab(tabId?: string): "Tab closed" {
        this.requireTier("closeTab");
        const id = tabId || this.model.state.get().activeTabId;
        if (id) this.model.target.assertTabId(id, "closeTab");
        this.model.tabs.closeTab(id);
        return "Tab closed";
    }

    /** Switch to a tab. */
    switchTab(tabId: string): void {
        this.requireTier("switchTab");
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
    getText(locator: IBrowserElementLocator, options?: ITabOption): Promise<string | null> {
        return this.automation.runHostOperation("getText", options?.tabId,
            () => getElementText(this.model.target, resolveElementLocator(locator), options?.tabId), { passive: false, tip: true });
    }

    /** Get the value of an input/textarea/select. Returns null if not found. */
    getValue(locator: IBrowserElementLocator, options?: ITabOption): Promise<string | null> {
        return this.automation.runHostOperation("getValue", options?.tabId,
            () => getElementValue(this.model.target, resolveElementLocator(locator), options?.tabId), { passive: false, tip: true });
    }

    /** Get an attribute value. Returns null if element or attribute not found. */
    getAttribute(locator: IBrowserElementLocator, attribute: string, options?: ITabOption): Promise<string | null> {
        return this.automation.runHostOperation("getAttribute", options?.tabId,
            () => getElementAttribute(this.model.target, resolveElementLocator(locator), attribute, options?.tabId), { passive: false, tip: true });
    }

    /** Get innerHTML of an element. Returns null if not found. */
    getHtml(locator: IBrowserElementLocator, options?: ITabOption): Promise<string | null> {
        return this.automation.runHostOperation("getHtml", options?.tabId,
            () => getElementHtml(this.model.target, resolveElementLocator(locator), options?.tabId), { passive: false, tip: true });
    }

    /** Check if an element exists on the page. */
    exists(locator: IBrowserElementLocator, options?: ITabOption): Promise<boolean> {
        return this.automation.runHostOperation("exists", options?.tabId,
            () => elementExists(this.model.target, resolveElementLocator(locator), options?.tabId), { passive: false, tip: true });
    }

    // =====================================================================
    // Interaction methods
    // =====================================================================

    setViewport(options: IBrowserViewportOptions): Promise<void> {
        return this.automation.runHostOperation("setViewport", options.tabId,
            () => setViewportOperation(this.model.target, options), { passive: false, tip: false });
    }

    clearViewport(options?: ITabOption): Promise<void> {
        return this.automation.runHostOperation("clearViewport", options?.tabId,
            () => clearViewportOperation(this.model.target, options), { passive: false, tip: false });
    }

    /** Read the active HTTPS tab's Chromium certificate chain, or undefined when unavailable. */
    getCertificate(): Promise<{ url: string; certificates: string[] } | undefined> {
        this.requireTier("getCertificate");
        return this.model.sitePermissions.getCertificate();
    }

    dialogs(options?: ITabOption & { policy?: IBrowserDialogPolicy }): Promise<Awaited<ReturnType<typeof dialogs>>> { return this.automation.dialogs(options); }

    handleDialog(accept: boolean, promptText?: string, options?: ITabOption): Promise<void> { return this.automation.handleDialog(accept, promptText, options); }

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

    get storage(): IBrowserStorage { this.requireTier("storage"); return this.storageFacade; }
    get clipboard(): IBrowserClipboard { this.requireTier("clipboard"); return this.clipboardFacade; }
    get clock(): IBrowserClock { this.requireTier("clock"); return this.clockFacade; }

    /** Runner call: "adopted", or "waiting-for-user" while the user's consent prompt for a page they opened is open. */
    adoptForTestRun(runId?: string): Promise<"adopted" | "waiting-for-user"> {
        if (runId !== undefined && typeof runId !== "string") throw new Error("Invalid test run id");
        this.requireTier("adoptForTestRun");
        return this.model.testPowerAdoption.adopt(runId);
    }
    /** Runner call: undo what the run added to this page, release held input, then drop the adoption (tier "open": it must always work). */
    // Not gated on purpose: the runner calls it as cleanup and it must always work. It only undoes what a run added, and a user-opened private page can never be adopted, so there is nothing to undo on one.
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

    async trustSiteExtension(): Promise<{ status: "trusted" | "changed" | "unavailable" | "not-current" | "no-prompt"; id?: string; hosts?: string[]; fetchHosts?: string[]; requestRules?: SiteExtensionRequestRule[] }> {
        this.requireTier("trustSiteExtension");
        const prompt = this.model.siteExtensions.activePrompt();
        if (!prompt) return { status: "no-prompt" };
        const status = await this.model.siteExtensions.trustPrompt(prompt.internalTabId, prompt.documentId);
        return status === "trusted" ? { status, id: prompt.id, hosts: [...prompt.hosts], fetchHosts: [...prompt.fetchHosts], requestRules: prompt.requestRules.map((rule) => ({ ...rule })) } : { status };
    }

    dismissSiteExtensionTrustPrompt(): { status: "dismissed" | "no-prompt" } {
        this.requireTier("dismissSiteExtensionTrustPrompt");
        const prompt = this.model.siteExtensions.activePrompt();
        if (!prompt) return { status: "no-prompt" };
        this.model.siteExtensions.dismissPrompt(prompt.internalTabId, prompt.documentId);
        return { status: "dismissed" };
    }

    // =====================================================================
    // Wait methods
    // =====================================================================

    /** Wait for a selector state using 100 ms timers; attached preserves the legacy default. */
    waitForSelector(selector: IBrowserElementLocator, options?: IWaitOptions & { state?: "attached" | "detached" | "visible" | "hidden" }): Promise<void> {
        return this.automation.runHostOperation("waitForSelector", options?.tabId, () => waitFor(this.model.target, {
            mode: { kind: "selector", locator: resolveElementLocator(selector), state: options?.state ?? "attached" },
            timeout: options?.timeout, tabId: options?.tabId,
        }), { passive: false, tip: false });
    }

    /** Wait for a next or in-progress main-frame navigation using CDP events. */
    waitForNavigation(options?: BrowserNavigationOptions): Promise<NavigationWaitResult> {
        // No trigger: this waits for the next navigation OR one already loading.
        return this.automation.runHostOperation("waitForNavigation", options?.tabId,
            () => waitForNavigationEvents(this.model.target, () => {}, { ...options, adoptInProgress: true }), { passive: false, tip: false, frames: false });
    }

    async waitForURL(pattern: UrlPatternInput, options?: BrowserNavigationOptions): Promise<NavigationWaitResult> {
        return this.automation.runHostOperation("waitForURL", options?.tabId,
            () => waitForNavigationEvents(this.model.target, () => {}, { ...options, kind: "url", urlPattern: pattern }), { passive: false, tip: false, frames: false });
    }

    /** Wait for a specified number of milliseconds. */
    wait(ms: number): Promise<void> {
        return this.automation.runHostOperation("wait", undefined,
            () => new Promise<void>((resolve) => setTimeout(resolve, ms)), { passive: false, tip: false, render: false });
    }

}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging -- members come from applyAutomationMethods
export interface BrowserEditorFacade extends IAutomationMethods {}
applyAutomationMethods(BrowserEditorFacade);

function labelPageShape(shape: IAiVisionShape): IAiVisionShape {
    return { ...shape, root: labelPageNode(shape.root, true) };
}

/** An answer can carry the shape of a node that the page's own shape does not have. */
function labelPageAnswer(response: IAiRemoteResponse): IAiRemoteResponse {
    return response.ok && response.node ? { ...response, node: labelPageNode(response.node, false) } : response;
}

function labelPageNode(node: IAiNodeShape, root: boolean): IAiNodeShape {
    return {
        ...node,
        kind: `page:${node.kind}`,
        ...(root ? { summary: `[Page-authored data] ${node.summary}` } : {}),
        members: node.members.map((member) => ({
            ...member,
            ...(member.node ? { node: labelPageNode(member.node, false) } : {}),
            ...(member.item ? { item: labelPageNode(member.item, false) } : {}),
        })),
        ...(node.item ? { item: labelPageNode(node.item, false) } : {}),
    };
}
