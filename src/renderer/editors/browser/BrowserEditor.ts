import { EditorId } from "../../../shared/editor-ids";
import { PAGE_ZOOM_DEFAULT, isValidPageZoom } from "../../../shared/browser-zoom";
import { getPartitionString } from "../../../shared/browser-partition";
import { downloads, unsavedDownloads } from "../../api/downloads";
import { showConfirmationDialog } from "../../api/dialogs/ConfirmationDialog";
import { DialogButton } from "../../api/dialogs/dialog-buttons";
import { editorRaiser } from "../../api/dialogs/agent-visibility";
import { englishMessage, t } from "../../../shared/i18n/t";
import { TComponentState } from "../../core/state/state";
import {
    EditorModel,
    type EditorRestoreOptions,
    type RestoreData,
} from "../base/EditorModel";
import type { EditorDescriptor } from "../../../shared/persistence";
import { Subscription, globalKeyDown } from "../../core/state/events";
import { pages } from "../../api/pages";
import { IncognitoIcon, TorIcon } from "../../theme/language-icons";
import { GlobeIcon } from "../../theme/icons";
import { settings } from "../../api/settings/settings";
import { errMessage } from "../../../shared/utils";
import { BrowserWebviewModel } from "./BrowserWebviewModel";
import { BrowserTranslationController } from "./translation/BrowserTranslationController";
import { BrowserSiteExtensionController } from "./site-extensions/BrowserSiteExtensionController";
import { BrowserUrlBarModel } from "./BrowserUrlBarModel";
import { BrowserBookmarksModel } from "./BrowserBookmarksModel";
import { resolveBrowserProfile } from "./browser-profile";
import { BrowserTargetModel } from "./BrowserTargetModel";
import { BrowserAutomationMenuGuard } from "./BrowserAutomationMenuGuard";
import { BrowserTabsModel } from "./BrowserTabsModel";
import { BrowserTorModel } from "./BrowserTorModel";
import { BrowserProfileNetworkModel } from "./BrowserProfileNetworkModel";
import {
    type BrowserEditorState,
    type BrowserTabData,
    DEFAULT_URL,
    createInternalTabId,
    createBrowserTab,
    createTabGroupId,
    browserPageTitle,
    getDefaultBrowserPageState,
} from "./browser-state";
import { BrowserNavigationModel } from "./BrowserNavigationModel";
import { isPrivateBrowserSession } from "./agent-access";
import { privateSessionPrivacy } from "../../../shared/browser-agent-access";
import { mergeSourceSession, type SourceSession } from "../../../shared/source-session";
import { BrowserPageRemote } from "./page-model/BrowserPageRemote";
import { BrowserFindModel } from "./BrowserFindModel";
import { BrowserPromptsModel } from "./BrowserPromptsModel";
import { BrowserShortcutTable } from "./BrowserShortcutTable";
import { BrowserClipboardRecorder } from "./test-run/BrowserClipboardRecorder";
import { BrowserPageClock } from "./test-run/BrowserPageClock";
import { BrowserTestRun } from "./test-run/BrowserTestRun";
import { BrowserGuestChannel } from "./BrowserGuestChannel";
import { BrowserAgentGate } from "./BrowserAgentGate";
import { BrowserPopupModel } from "./BrowserPopupModel";
import { BrowserSitePermissionsModel } from "./BrowserSitePermissionsModel";
import { BrowserPageLinkOpener } from "./BrowserPageLinkOpener";
import { fs as appFs } from "../../api/fs";
import type { IAudibleEditor } from "../base/audible-editor";
import { BrowserTestPowerAdoption } from "./test-run/BrowserTestPowerAdoption";
import { isWindows } from "../../../shared/platform";

export interface BrowserNewOptions { profileName?: string; incognito?: boolean; tor?: boolean; url?: string; openedByAgent?: boolean; }
interface BrowserRestoreOptions extends EditorRestoreOptions { retryTorOnFailure?: boolean; }
export type BrowserNewResult = { editor: BrowserEditor } | { refused: string };

export type BrowserQueueEvent = { type: "focus" };
export type BrowserQueueRequest = never;

export class BrowserEditor extends EditorModel<
    BrowserEditorState,
    BrowserQueueEvent,
    BrowserQueueRequest
> implements IAudibleEditor {
    readonly audibleEditor = true as const;
    static async createNew(options: BrowserNewOptions = {}): Promise<BrowserNewResult> {
        if (options.tor) {
            const torPath = settings.get("tor.exe-path");
            if (isWindows) {
                if (!torPath) return { refused: t("browser.browserTorNeedsExe") };
                if (!(await appFs.exists(torPath))) return { refused: t("browser.browserTorExeNotFound", { path: torPath }) };
            }
        }
        const editor = new BrowserEditor(new TComponentState(getDefaultBrowserPageState()));
        try {
            editor.configureMode(options); editor.navigation.applyRememberedSearchEngine();
            if (options.url && !options.tor) editor.navigation.navigate(options.url);
            await editor.restore({ retryTorOnFailure: true });
            const { route } = editor.state.get();
            if (route.status === "failed") {
                throw new Error(route.reason ? route.error : t("browser.browserProxyOpenFailed", { error: route.error }));
            }
            return { editor };
        } catch (error) {
            await editor.dispose(); return { refused: errMessage(error) };
        }
    }

    configureMode(options: BrowserNewOptions): void {
        if (!(options.profileName || options.incognito || options.tor || options.openedByAgent)) return;
        this.state.update((state) => {
            if (options.profileName) state.profileName = options.profileName;
            if (options.incognito) state.isIncognito = true;
            if (options.tor) state.isTor = true;
            if (options.openedByAgent) state.openedByAgent = true;
            state.title = browserPageTitle(state, this.activeTab?.pageTitle);
        });
    }

    matches(options: Pick<BrowserNewOptions, "incognito" | "profileName" | "openedByAgent" | "tor">): boolean {
        const state = this.state.get();
        // A Tor page takes links of its own owner, and only while it is connected.
        if (options.tor) {
            return !!state.isTor && state.torStatus === "connected" && !!state.openedByAgent === !!options.openedByAgent;
        }
        return options.incognito
            // An Incognito page takes links of its own owner only.
            ? !!state.isIncognito && !!state.openedByAgent === !!options.openedByAgent
            : !isPrivateBrowserSession(state) && (options.profileName === undefined || (state.profileName ?? "") === options.profileName);
    }

    /** What content taken out of this page carries: its privacy and its route, as they are now. */
    get sourceSession(): SourceSession | undefined {
        const privacy = privateSessionPrivacy(this.state.get());
        const route = this.network.sourceRoute;
        return mergeSourceSession(privacy ? { privacy } : undefined, route ? { route } : undefined);
    }

    readonly editorId = EditorId.browserView;
    get audible(): boolean {
        return this.state.get()._anyTabAudible;
    }
    get muted(): boolean {
        return this.state.get().pageMuted ?? false;
    }
    readonly soundButtonWhenSilent = true;
    toggleMuteAll = (): void => this.tabs.toggleMuteAll();
    noLanguage = true;
    skipSave = true;
    readonly guest: BrowserGuestChannel;
    readonly agentGate: BrowserAgentGate;
    readonly popups: BrowserPopupModel;
    readonly webview: BrowserWebviewModel;
    readonly find: BrowserFindModel;
    readonly prompts: BrowserPromptsModel;
    readonly translation: BrowserTranslationController;
    readonly siteExtensions: BrowserSiteExtensionController;
    readonly pageRemote: BrowserPageRemote;
    readonly urlBar: BrowserUrlBarModel;
    readonly navigation: BrowserNavigationModel;
    readonly bookmarks: BrowserBookmarksModel;
    readonly target: BrowserTargetModel;
    readonly automationMenuGuard: BrowserAutomationMenuGuard;
    readonly tabs: BrowserTabsModel;
    readonly tor: BrowserTorModel;
    readonly network: BrowserProfileNetworkModel;
    readonly sitePermissions: BrowserSitePermissionsModel;
    /** Opens URLs taken from page data (context-menu links/images, `target=_blank`) under the page-open policy. */
    readonly pageLinks: BrowserPageLinkOpener;
    readonly testPowerAdoption: BrowserTestPowerAdoption;
    /** What the current web-app test run added to this page, and the one release that undoes it. */
    readonly testRun: BrowserTestRun;
    readonly pageClock: BrowserPageClock;
    readonly pageClipboard: BrowserClipboardRecorder;
    /** "This inner tab is being released" (tab closed, or the editor is disposing). Runs before the tab leaves `state.tabs` and before its guest goes. Subscribers run in constructor order; see the ordering note in the constructor. Handlers must not assume the tab is the last one. */
    readonly tabReleased = new Subscription<string>();
    /** The document of an inner tab is gone: a new one committed, an error page replaced it, or the page crashed.
     *  Sent only by `BrowserWebviewModel`. A navigation that only starts keeps the document. */
    readonly documentLeft = new Subscription<string>();
    /** Another inner tab is shown; carries the id of the tab that was left. */
    readonly activeTabLeft = new Subscription<string>();
    private readonly shortcuts: BrowserShortcutTable;
    private keyDownSub: () => void;
    private readonly incognitoId = crypto.randomUUID();
    private readonly torId = crypto.randomUUID();

    constructor(state: TComponentState<BrowserEditorState>) {
        super(state);
        this.automationMenuGuard = new BrowserAutomationMenuGuard(this);
        this.own(() => this.automationMenuGuard.dispose());
        // Tab release order (subscribers run in the order constructed below). Two rules only:
        //  A. automation input release (BrowserPopupModel) runs before the guest goes (it sits before every guest-touching subscriber);
        //  B. siteExtensions is constructed before pageRemote, so extensions cancel before the page model clears.
        //     The same order holds for `documentLeft`.
        // Everything else is independent. A new per-tab collaborator subscribes in its own constructor.
        this.guest = new BrowserGuestChannel(() => this.id);
        this.agentGate = new BrowserAgentGate(this);
        this.popups = new BrowserPopupModel(this);
        this.tabs = new BrowserTabsModel(this);
        this.navigation = new BrowserNavigationModel(this);
        this.bookmarks = new BrowserBookmarksModel(this);
        this.tor = new BrowserTorModel(this);
        this.network = new BrowserProfileNetworkModel(this);
        this.webview = new BrowserWebviewModel(this);
        this.prompts = new BrowserPromptsModel(this);
        this.find = new BrowserFindModel(this);
        this.shortcuts = new BrowserShortcutTable({
            focusUrlInput: () => this.urlBar.focusUrlInput(),
            openFind: () => this.find.open(),
            isFindVisible: () => this.find.state.get().findBarVisible,
            closeFind: () => this.find.close(),
            stopActiveGuest: () => this.webview.getActiveWebview()?.stop(),
            reloadOrStop: () => this.webview.reloadOrStop(),
            hardReload: () => this.webview.hardReload(),
            openDevTools: () => this.webview.openDevTools(),
            goBack: () => this.webview.goBack(),
            goForward: () => this.webview.goForward(),
            goHome: () => this.navigation.goHome(),
            isFocused: () => pages.query.focusedPage === this.page,
        });
        let shownTab = state.get().activeTabId;
        this.own(state.subscribe(() => {
            const left = shownTab;
            shownTab = state.get().activeTabId;
            if (shownTab !== left) this.activeTabLeft.send(left);
        }));
        this.siteExtensions = new BrowserSiteExtensionController(this);
        this.translation = new BrowserTranslationController(this);
        this.pageRemote = new BrowserPageRemote(this);
        this.urlBar = new BrowserUrlBarModel(this);
        this.target = new BrowserTargetModel(this);
        this.sitePermissions = new BrowserSitePermissionsModel(this);
        this.pageLinks = new BrowserPageLinkOpener(this);
        this.testPowerAdoption = new BrowserTestPowerAdoption(this);
        this.testRun = new BrowserTestRun(this);
        this.pageClock = new BrowserPageClock(this);
        this.pageClipboard = new BrowserClipboardRecorder(this);
        this.own(() => this.tabReleased.dispose());
        this.own(() => this.documentLeft.dispose());
        this.own(() => this.activeTabLeft.dispose());
        this.own(() => this.testRun.dispose());
        this.webview.init();
        this.keyDownSub = globalKeyDown.subscribe((event) => this.handleBrowserShortcut(event, "global"));
        this.own(this.keyDownSub);
    }

    /** Downloads this page would lose with its session; only private entries carry an owner. */
    private get unsavedDownloadCount(): number {
        return unsavedDownloads(downloads.state.get().downloads, this.id).length;
    }

    override get unsavedSessionData(): boolean { return this.unsavedDownloadCount > 0; }

    override needsReleaseConfirmation(): boolean { return this.unsavedSessionData; }

    override confirmRelease(): Promise<boolean> { return this.confirmSessionLoss(); }

    override async confirmSessionLoss(): Promise<boolean> {
        const count = this.unsavedDownloadCount;
        if (!count) return true;
        return await showConfirmationDialog({
            title: t("browser.downloadsTitle"),
            message: t("browser.downloadsLoseQuestion", { count }),
        }, editorRaiser(this)) === DialogButton.yes; // default buttons Yes / Cancel, focus on Cancel
    }

    /** Electron session partition string, derived from profile state. */
    get partition(): string {
        const state = this.state.get();
        return getPartitionString(state.profileName, state.isIncognito, this.incognitoId, state.isTor, this.torId);
    }
    get activeTab(): BrowserTabData | undefined { const state = this.state.get(); return state.tabs.find((tab) => tab.id === state.activeTabId); }
    findTab = (id: string): BrowserTabData | undefined => this.state.get().tabs.find((tab) => tab.id === id);
    /** Put the profile session on its configured route before the first navigation. */
    armProfileNetwork = async (): Promise<void> => this.network.armProxy();
    showNetworkInfoDialog = async (): Promise<void> => this.network.showInfoDialog();
    retryProfileNetwork = async (): Promise<void> => { try { await this.network.armProxy(); } catch { /* `route` carries the error-panel reason. */ } };
    releaseTab = (internalTabId: string): void => this.tabReleased.send(internalTabId);

    async dispose(): Promise<void> {
        for (const tab of this.state.get().tabs) this.tabReleased.send(tab.id);
        await this.popups.inputsReleased(); // inputs released before any guest goes
        this.popups.dispose();
        this.webview.dispose();
        this.translation.dispose();
        this.siteExtensions.dispose();
        this.pageRemote.dispose();
        const s = this.state.get();
        await Promise.all([this.tabs.dispose(), this.bookmarks.dispose()]);
        this.tor.dispose();
        this.network.dispose();
        await super.dispose();

        // Clear this profile's HTTP, code, shader and shared-dictionary caches
        // to free disk space; site data stays.
        // Skip incognito/tor: no persist: prefix means no disk storage.
        // Skip a moved page: its target page is using the profile.
        if (!isPrivateBrowserSession(s) && !this.movedOut) {
            this.guest.clearCache(this.partition);
        }
    }

    handleBrowserShortcut = (event: KeyboardEvent, source: "root" | "global"): void => {
        this.shortcuts.dispatch(event, source);
    };

    focus(): void { this.queue.send({ type: "focus" }); }

    async restore(options: BrowserRestoreOptions = {}): Promise<void> {
        await super.restore(options);
        const s = this.state.get();

        if (s.isTor) {
            await this.armTorProxy(options.retryTorOnFailure === true);
        }

        if (!s.isTor) {
            try {
                await this.armProfileNetwork();
            } catch {
                // Recorded in `route` by the sub-model.
            }
        }

        if (this.activeTab?.url && this.activeTab.url !== DEFAULT_URL) {
            this.state.update((st) => {
                st.title = browserPageTitle(st, this.activeTab?.pageTitle);
            });
        }
    }

    private async armTorProxy(retryOnFailure: boolean): Promise<void> {
        try {
            await this.tor.armProxy();
        } catch (error) {
            this.state.update((state) => {
                state.torStatus = "error";
                state.torOverlayVisible = true;
                state.torLog += (state.torLog ? "\n" : "") + `Could not secure the session: ${errMessage(error)}`;
            });
            if (!retryOnFailure) return;
            try { await this.tor.armProxy(); }
            catch (retryError) { throw new Error(t("browser.browserTorSecureFailed", { error: errMessage(retryError) }), { cause: retryError }); }
        }
    }

    get currentUrl(): string | undefined { return this.activeTab?.url; }

    getRestoreData(): EditorDescriptor {
        const s = this.state.get();
        const tabs = s.tabs.map((tab) => ({ ...tab }));
        const url = this.currentUrl;
        return {
            editorId: this.editorId,
            id: s.id,
            state: {
                title: s.title,
                modified: s.modified,
                secondaryView: s.secondaryView,
                url,
                pageTitle: this.activeTab?.pageTitle || "",
                tabs,
                activeTabId: s.activeTabId,
                tabsPanelWidth: s.tabsPanelWidth,
                bookmarksWidth: s.bookmarksWidth, // NH3 promoted to persisted (sixth instance of leftPanelWidth-equivalent silent fix)
                bookmarksSidebarWidth: s.bookmarksSidebarWidth, // Persist the secondary-view sidebar width.

                profileName: s.profileName,
                isIncognito: s.isIncognito,
                isTor: s.isTor,
                searchEngineId: s.searchEngineId,
                lastSearchQuery: s.lastSearchQuery,
            } as Record<string, unknown>,
        };
    }

    applyRestoreData(data: RestoreData<BrowserEditorState> & { url?: string; pageTitle?: string }): void {
        super.applyRestoreData(data);
        this.state.update((s) => {
            if (data.tabs && data.tabs.length > 0) {
                // Re-assign fresh IDs to restored tabs
                s.tabs = data.tabs.map((t) => ({
                    ...t,
                    loading: false, audible: false, canGoBack: false, canGoForward: false, crashed: false,
                    id: createInternalTabId(),
                    groupId: t.groupId || createTabGroupId(),
                    zoomPercent: isValidPageZoom(t.zoomPercent) ? t.zoomPercent : PAGE_ZOOM_DEFAULT,
                }));
                // Map activeTabId: if the original activeTabId matches a tab by index, use the new ID
                const origIndex = data.tabs.findIndex(
                    (t) => t.id === data.activeTabId,
                );
                s.activeTabId =
                    origIndex >= 0 ? s.tabs[origIndex].id : s.tabs[0].id;
            } else {
                if (data.url && s.tabs[0]) s.tabs[0].url = data.url;
                if (data.pageTitle && s.tabs[0]) s.tabs[0].pageTitle = data.pageTitle;
            }
            // Never persisted or copied: the new partition has no route until its model sets one.
            s.route = { status: "arming" };
            s._anyTabAudible = false;
            if (!data.tabs?.length && s.tabs.length) {
                s.tabs[0].loading = false;
                s.tabs[0].audible = false;
                s.tabs[0].crashed = false;
                s.tabs[0].canGoBack = false;
                s.tabs[0].canGoForward = false;
            }
            if (data.tabsPanelWidth) s.tabsPanelWidth = data.tabsPanelWidth;
            if (data.bookmarksWidth !== undefined) s.bookmarksWidth = data.bookmarksWidth; // NH3
            if (data.bookmarksSidebarWidth !== undefined) s.bookmarksSidebarWidth = data.bookmarksSidebarWidth;
            if (data.profileName !== undefined) s.profileName = data.profileName;
            if (data.isIncognito !== undefined) s.isIncognito = data.isIncognito;
            if (data.isTor !== undefined) {
                s.isTor = data.isTor;
                if (data.isTor) {
                    // A Tor page is never restored from disk (US-2141); this runs when one is moved to
                    // another window or duplicated, which starts a new Tor session: show the overlay
                    // with "Reconnect" and start from one blank tab.
                    s.torStatus = "disconnected";
                    s.torOverlayVisible = true;
                    const fresh = createBrowserTab();
                    s.tabs = [fresh];
                    s.activeTabId = fresh.id;
                    s.title = englishMessage("editors.browser");
                }
            }
            const active = s.tabs.find((tab) => tab.id === s.activeTabId);
            s.title = browserPageTitle(
                { isIncognito: s.isIncognito, isTor: s.isTor, openedByAgent: s.openedByAgent },
                active?.pageTitle,
            );
            if (data.searchEngineId) s.searchEngineId = data.searchEngineId;
            if (data.lastSearchQuery) s.lastSearchQuery = data.lastSearchQuery;
        });
        this.urlBar.syncFromUrl(this.activeTab?.url || "");
        this.tabs.resetMaterialized(this.state.get().activeTabId);
    }

    getIconElement = (): SVGElement | undefined => {
        const s = this.state.get();
        if (s.isTor) return TorIcon.createElement();
        if (s.isIncognito) return IncognitoIcon.createElement();
        return GlobeIcon.createElement({ color: resolveBrowserProfile(s).color });
    }

    /** Update tab metadata other than its committed URL. */
    updateTab = (
        internalTabId: string,
        updates: Partial<Omit<BrowserTabData, "url" | "canGoBack" | "canGoForward">>,
    ) => {
        this.state.update((s) => {
            const tab = s.tabs.find((item) => item.id === internalTabId);
            if (!tab) return;
            if (updates.zoomPercent !== undefined) tab.zoomPercent = updates.zoomPercent;
            if (updates.pageTitle !== undefined) tab.pageTitle = updates.pageTitle;
            if (updates.loading !== undefined) tab.loading = updates.loading;
            if (updates.favicon !== undefined) tab.favicon = updates.favicon;
            if (updates.audible !== undefined) {
                tab.audible = updates.audible;
                s._anyTabAudible = s.tabs.some((t) => t.audible);
            }
            if (updates.muted !== undefined) tab.muted = updates.muted;
            if (updates.crashed !== undefined) tab.crashed = updates.crashed;

            if (internalTabId === s.activeTabId && updates.pageTitle !== undefined)
                s.title = browserPageTitle(s, tab.pageTitle);
        });
    };

    /** Add a new internal tab and switch to it.
     *  If parentGroupId is provided, the new tab inherits that group and is inserted after the active tab.
     *  Otherwise the tab is appended at the end. Returns the new tab's ID.
     *
     *  A blank tab focuses the URL bar, because a blank tab is a question the user has to answer
     *  and the URL bar is where the answer goes. `BrowserView` does this for a new browser page;
     *  doing it here is what makes a tab added to an existing page behave the same. A tab opened
     *  *at* a URL is left alone: the page it is loading is the answer, and stealing focus from it
     *  would fight the webview for the caret. */
    addTab = (url = DEFAULT_URL, parentGroupId?: string): string => {
        const internalTabId = this.tabs.addTab(url, parentGroupId);
        if (url === DEFAULT_URL) this.urlBar.focusUrlInput();
        return internalTabId;
    };

}
