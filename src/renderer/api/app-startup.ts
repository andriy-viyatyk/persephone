import type { PagesModel } from "./pages/PagesModel";
import type { LaunchInput } from "../../shared/launch-input";
import type { ILinkData } from "./types/io.link-data";

/** Startup phases run in this order; entries within a phase run in table order. */
export type AppStartupPhase =
    | "bootstrap"
    | "services"
    | "before-pages"
    | "events"
    | "deferred"
    | "before-mount";

/** Values and callbacks the startup table needs from the App composition owner. */
export interface AppStartupContext {
    readonly rendererIndex: Promise<unknown>;
    init(): Promise<void>;
    initSetup(): Promise<void>;
    loadAppServices(): Promise<void>;
    reportServiceFailures(): void;
    reportBackgroundFailure(name: string, error: unknown): void;
    setPages(pages: PagesModel): void;
    getPages(): PagesModel;
    setRendererEventsService(service: { openLaunchInput(input: LaunchInput): Promise<void>; releaseStartupEvents(): void }): void;
    getRendererEventsService(): { releaseStartupEvents(): void } | undefined;
    openStartupInput(input: LaunchInput): Promise<void>;
    checkEmptyPage(): void;
    notifyMnemeExited(error: string): void;
    openRawLink(link: ILinkData): Promise<void>;
    /** True in a browser-session window (a stripped host for one browser page). */
    readonly isSessionWindow: boolean;
}

/** One operation in the ordered renderer startup table. */
export interface AppStartupEntry {
    readonly name: string;
    readonly phase: AppStartupPhase;
    readonly start: (context: AppStartupContext) => Promise<void> | void;
    readonly background?: true;
    readonly delayMs?: number;
    /** Not run in a browser-session window (no content restore, user scripts, launch inputs or endpoints that need an `openWindows` record). */
    readonly skipInSessionWindow?: true;
    /** Runs only in a browser-session window. */
    readonly sessionWindowOnly?: true;
}

export const appStartupEntries: readonly AppStartupEntry[] = [
    {
        name: "bootstrap",
        phase: "bootstrap",
        start: async (context) => {
            await Promise.all([context.rendererIndex, context.init(), context.initSetup()]);
        },
    },
    {
        name: "app-services",
        phase: "services",
        start: (context) => context.loadAppServices(),
    },
    {
        name: "keep-screen-awake-state",
        phase: "services",
        start: async () => {
            const { keepScreenAwakeModel } = await import("./window/keep-screen-awake");
            keepScreenAwakeModel.init();
        },
    },
    {
        name: "app-service-failures",
        phase: "services",
        start: (context) => context.reportServiceFailures(),
    },
    {
        name: "ui-preferences",
        phase: "services",
        start: async () => {
            const { load } = await import("./ui-preferences");
            await load();
        },
    },
    {
        name: "module-service-status",
        skipInSessionWindow: true,
        phase: "services",
        start: async () => {
            const { moduleServiceStatus } = await import("./module-service/module-service-status");
            await moduleServiceStatus.load();
        },
    },
    {
        name: "filesystem-and-settings-ready",
        phase: "services",
        start: async () => {
            const [{ fs }, { settings }] = await Promise.all([import("./fs"), import("./settings/settings")]);
            await Promise.all([fs.wait(), settings.wait()]);
        },
    },
    {
        name: "board-vars-watch",
        skipInSessionWindow: true,
        phase: "services",
        start: async () => {
            const { boardVars } = await import("./board-vars/BoardEnvStore");
            boardVars.start();
        },
    },
    {
        name: "theme-service",
        phase: "services",
        start: async () => {
            const [{ themeService }, { settings }] = await Promise.all([
                import("./theme/theme-service"),
                import("./settings/settings"),
            ]);
            themeService.start(settings);
        },
    },
    {
        name: "custom-theme-storage",
        phase: "services",
        start: async () => {
            const { initCustomThemeStorage } = await import("./theme/custom-theme-storage");
            await initCustomThemeStorage();
        },
    },
    {
        name: "published-boards",
        skipInSessionWindow: true,
        phase: "services",
        background: true,
        start: async () => {
            const { publishedBoards } = await import("./boards/published-boards");
            await publishedBoards.load();
        },
    },
    {
        name: "board-install-registry",
        skipInSessionWindow: true,
        phase: "services",
        background: true,
        start: async () => {
            const { boardInstallRegistry } = await import("./boards/board-install-registry");
            await boardInstallRegistry.load();
        },
    },
    {
        name: "board-git-catalog",
        skipInSessionWindow: true,
        phase: "services",
        background: true,
        start: async () => {
            const { boardGitCatalog } = await import("./boards/board-git-catalog");
            await boardGitCatalog.load();
        },
    },
    {
        name: "registered-tools",
        skipInSessionWindow: true,
        phase: "services",
        background: true,
        start: async () => {
            const { registeredTools } = await import("./tools/registered-tools");
            await registeredTools.ensureInitialized();
        },
    },
    // The renderer trust snapshot and editor registry must be ready before persisted boards restore.
    {
        name: "board-and-editor-registries",
        phase: "before-pages",
        start: async () => {
            const { settings } = await import("./settings/settings");
            await settings.wait();
            const { boardRegistry } = await import("./boards/board-registry");
            await boardRegistry.load();
            await import("./editor-categories");
            const { customEditorRegistry } = await import("./boards/custom-editor-registry");
            await customEditorRegistry.ensureInitialized();
            const [{ editorCatalog }, { boardEditorSource }] = await Promise.all([
                import("../editors/base/editor-catalog"),
                import("./boards/board-editor-source"),
            ]);
            editorCatalog.registerSource(boardEditorSource);
        },
    },
    {
        name: "restore-pages",
        phase: "before-pages",
        start: async (context) => {
            const [{ fs }, { initRendererRpc }] = await Promise.all([
                import("./fs"),
                import("./renderer-rpc-bootstrap"),
            ]);
            await fs.wait();
            // Restored boards may call the renderer bridge immediately; install its queue first.
            initRendererRpc();
            const { pages } = await import("./pages");
            context.setPages(pages);
            await pages.persistence.init();
        },
    },
    {
        name: "event-registrations",
        phase: "events",
        start: async () => {
            const { siteExtensionTrust } = await import("./site-extensions/site-extension-trust");
            siteExtensionTrust.start();
            // Not awaited: browser tabs wait for the first rule publication themselves, and a
            // failure here must not stop the rest of startup.
            const { startSiteExtensionRequestRules } = await import("./site-extensions/site-extension-request-rules");
            void startSiteExtensionRequestRules().catch((error: unknown) => {
                console.error("Site-extension request rules did not initialize.", error);
            });
            const { initBoardNavigationReturn } = await import("./board-navigation-return");
            initBoardNavigationReturn();
            const { initAlertEventFeed } = await import("../scripting/ai-vision/alert-watch");
            initAlertEventFeed();

            // EventChannel runs subscribers LIFO, so register the fallback opener first.
            const { registerOpenHandler } = await import("../content/open-handler");
            const { registerResolvers } = await import("../content/resolvers");
            const { registerRawLinkParsers } = await import("../content/parsers");
            registerOpenHandler();
            registerResolvers();
            registerRawLinkParsers();
            const { initPipeResourceServer } = await import("../content/pipe-resource-server");
            const { resolveBoardPagePipe } = await import("./boards/board-page-pipe");
            initPipeResourceServer({ resolvePagePipe: resolveBoardPagePipe });
        },
    },
    {
        name: "event-services",
        phase: "events",
        start: async (context) => {
            const [
                { GlobalEventService },
                { KeyboardService },
                { WindowStateService },
                { RendererEventsService },
                { CopySourcePrivacyService },
            ] = await Promise.all([
                import("./internal/GlobalEventService"),
                import("./internal/KeyboardService"),
                import("./internal/WindowStateService"),
                import("./internal/RendererEventsService"),
                import("./internal/CopySourcePrivacyService"),
            ]);
            const globalEvents = new GlobalEventService();
            const keyboard = new KeyboardService();
            const windowState = new WindowStateService();
            const rendererEvents = new RendererEventsService();
            context.setRendererEventsService(rendererEvents);
            await Promise.all([
                globalEvents.init(),
                keyboard.init(),
                windowState.init(),
                rendererEvents.init(),
                new CopySourcePrivacyService().init(),
            ]);
        },
    },
    {
        name: "renderer-rpc-ready",
        phase: "events",
        // Release requests only after every event-service handler is initialized.
        start: async () => {
            const { markRendererRpcReady } = await import("./renderer-rpc-bootstrap");
            markRendererRpcReady();
        },
    },
    {
        name: "settings-effects",
        phase: "events",
        // Settings subscriptions must start before any startup input can change settings.
        start: async () => {
            const { settings } = await import("./settings/settings");
            await settings.wait();
            const { startSettingsEffects } = await import("./settings/settings-effects");
            startSettingsEffects(settings);
        },
    },
    {
        name: "voice-typing",
        skipInSessionWindow: true,
        phase: "events",
        start: async () => {
            const { voiceTypingService } = await import("./speech/voice-typing/VoiceTypingService");
            voiceTypingService.start();
        },
    },
    {
        name: "browser-sessions-store",
        skipInSessionWindow: true,
        phase: "events",
        // The sessions tab button reads this window's mirror of the main-process session list.
        start: async () => {
            const { browserSessionsStore } = await import("./browser-sessions/session-store");
            browserSessionsStore.start();
        },
    },
    {
        name: "mneme-exit-notification",
        skipInSessionWindow: true,
        phase: "events",
        start: async (context) => {
            const ipcRendererEvents = (await import("../../ipc/renderer/renderer-events")).default;
            ipcRendererEvents.eMnemeStatusChanged.subscribe((status) => {
                if (status.error) context.notifyMnemeExited(status.error);
            });
        },
    },
    {
        name: "mneme-and-autoload-startup",
        skipInSessionWindow: true,
        phase: "deferred",
        delayMs: 1500,
        background: true,
        start: async (context) => {
            try {
                const { mnemeStatusModel } = await import("./mneme/mneme-status");
                mnemeStatusModel.init();
                const { mnemeConnection } = await import("./mneme/mneme-connection");
                mnemeConnection.init();
            } catch (error) {
                context.reportBackgroundFailure("mneme-startup", error);
            }
            try {
                const { autoloadService } = await import("./autoload-service");
                await context.getPages().startupRestore.whenRestored();
                await autoloadService.loadScripts();
            } catch (error) {
                context.reportBackgroundFailure("autoload-startup", error);
            }
        },
    },
    {
        name: "browser-session-ready",
        phase: "before-mount",
        sessionWindowOnly: true,
        // The session window is not an `openWindows` record; this is its own ready signal to main.
        start: async () => {
            const { api } = await import("../../ipc/renderer/api");
            await api.browserSessionWindowReady();
        },
    },
    {
        name: "launch-board-window",
        skipInSessionWindow: true,
        phase: "before-mount",
        // Resolve and lock the board page before startup inputs can navigate elsewhere.
        start: async (context) => {
            const { appWindow } = await import("./window/window");
            if (!appWindow.boardRoot) return;
            const { encodePersephoneBoardLink } = await import("../content/persephone-board-link");
            const { createLinkData } = await import("../../shared/link-data");
            await context.openRawLink(createLinkData(encodePersephoneBoardLink(appWindow.boardRoot)));
            const pages = context.getPages();
            const launchedBoardPage = pages.boardPageRouter.findPageByBoardRoot(appWindow.boardRoot);
            if (launchedBoardPage) pages.layout.markLockedBoardPage(launchedBoardPage, appWindow.boardRoot);
        },
    },
    {
        name: "startup-inputs",
        skipInSessionWindow: true,
        phase: "before-mount",
        start: async (context) => {
            const { api } = await import("../../ipc/renderer/api");
            const startupInputs = await api.getStartupInputs();
            const pages = context.getPages();
            void pages.startupRestore.whenRestored().then(async () => {
                for (const input of startupInputs) await context.openStartupInput(input);
                context.checkEmptyPage();
                const events = context.getRendererEventsService();
                events?.releaseStartupEvents();
            });
        },
    },
];

/** Runs one contiguous phase; background work is reported and never blocks its caller. */
export async function runAppStartupPhase(
    phase: AppStartupPhase,
    context: AppStartupContext,
): Promise<void> {
    for (const entry of appStartupEntries) {
        if (entry.phase !== phase) continue;
        if (context.isSessionWindow ? entry.skipInSessionWindow : entry.sessionWindowOnly) continue;
        if (entry.delayMs !== undefined) {
            setTimeout(() => runBackgroundEntry(entry, context), entry.delayMs);
        } else if (entry.background) {
            void runBackgroundEntry(entry, context);
        } else {
            try {
                await entry.start(context);
            } catch (error) {
                context.reportBackgroundFailure(entry.name, error);
                throw error;
            }
        }
    }
}

async function runBackgroundEntry(entry: AppStartupEntry, context: AppStartupContext): Promise<void> {
    try {
        await entry.start(context);
    } catch (error) {
        context.reportBackgroundFailure(entry.name, error);
    }
}
