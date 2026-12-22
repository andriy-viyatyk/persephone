import rendererEvents from "../../../ipc/renderer/renderer-events";
import { pages } from "../pages";
import { app } from "../app";
import { createLinkData } from "../../../shared/link-data";
import { appWindow, signalReadyToQuit } from "../window";
import { ui } from "../ui";
import { guard } from "../../core/utils/guard";
import { rendererRpc } from "../renderer-rpc";
import type { RendererRpcMethods } from "../../../ipc/renderer-rpc";
import { boardEditorId } from "../../../shared/board/board-editor-id";
import type { EventPayload } from "../../../ipc/event-types";
import type { PageDescriptor } from "../../../shared/types";
import type { LaunchInput } from "../../../shared/launch-input";
import { saveWindowStateForShutdown } from "./save-window-state";
import { errMessage } from "../../../shared/utils";
import { t } from "../../../shared/i18n/t";

/**
 * Renderer IPC events service.
 * Subscribes to IPC events and delegates to pages methods.
 * Will be updated in to delegate to app.pages instead.
 */
export class RendererEventsService {
    private startupEvents: Array<() => Promise<void>> = [];
    private startupEventsReleased = false;
    private startupEventQueue: Promise<void> = Promise.resolve();

    async init(): Promise<void> {
        // App.initEvents() owns these process-lifetime IPC subscriptions; no view/model
        // owns the application event bus wiring.
        // Page operations (currently delegates to pages)
        rendererEvents.eOpenFile.subscribe((filePath) =>
            this.queueStartupEvent(() => this.openLaunchInput({ kind: "file", path: filePath })),
        );
        rendererEvents.eOpenDiff.subscribe((params) =>
            this.queueStartupEvent(() => this.openLaunchInput({ kind: "diff", ...params })),
        );
        rendererEvents.eShowPage.subscribe((pageId) => this.queueStartupEvent(() => this.handleShowPage(pageId)));
        rendererRpc.register("movePageIn", (data) => this.runAfterStartup(() => this.handleMovePageIn(data)));
        rendererRpc.register("movePageOut", (data, signal) => this.runAfterStartup(() => this.handleMovePageOut(data.pageId, signal)));

        // URL opening
        rendererEvents.eOpenUrl.subscribe((event) => this.queueStartupEvent(() => this.handleOpenUrl(event)));
        rendererEvents.eOpenClaimedBrowserDownload.subscribe((data) => this.queueStartupEvent(() => this.handleClaimedBrowserDownload(data)));
        rendererEvents.eOpenExternalUrl.subscribe((url) =>
            this.queueStartupEvent(() => this.openLaunchInput({ kind: "url", url })),
        );

        // Quit handler
        rendererEvents.eBeforeQuit.subscribe(this.handleBeforeQuit);
        rendererEvents.eReloadForLanguage.subscribe(this.handleReloadForLanguage);

        // Update check notification
        rendererEvents["eUpdateAvailable"].subscribe(this.handleUpdateAvailable);

        // Board `persephone.notify()` toast.
        rendererEvents["eBoardNotify"].subscribe(this.handleBoardNotify);

    }

    releaseStartupEvents(): void {
        this.startupEventsReleased = true;
        const pending = this.startupEvents;
        this.startupEvents = [];
        for (const operation of pending) this.enqueueStartupEvent(operation);
    }

    private queueStartupEvent(operation: () => Promise<void>): void {
        if (this.startupEventsReleased) {
            this.enqueueStartupEvent(operation);
            return;
        }
        this.startupEvents.push(operation);
    }

    private enqueueStartupEvent(operation: () => Promise<void>): void {
        this.startupEventQueue = this.startupEventQueue.then(operation).catch((error: unknown) => {
            console.error("Failed to process queued startup page event:", errMessage(error));
        });
    }

    openLaunchInput = async (input: LaunchInput): Promise<void> => {
        switch (input.kind) {
            case "file":
                await guard(t("api.failedToOpenFile"), () =>
                    app.events.openRawLink.sendAsync(createLinkData(input.path)),
                );
                return;
            case "url":
                // Route through the pipeline — the HTTP resolver decides content vs browser.
                // `browserMode: "internal"` prevents the shell.openExternal fallback, which
                // would loop back to us when Persephone is the OS default browser.
                await guard(t("api.failedToOpenUrl"), () =>
                    app.events.openRawLink.sendAsync(
                        createLinkData(input.url, { browserMode: "internal" }),
                    ),
                );
                return;
            case "diff":
                await guard(t("api.failedToOpenDiff"), () =>
                    pages.lifecycle.openDiff({
                        firstPath: input.firstPath,
                        secondPath: input.secondPath,
                    }),
                );
        }
    };

    private handleShowPage = async (pageId: EventPayload<"eShowPage">) => {
        await guard(t("api.failedToShowPage"), () => pages.navigation.showPage(pageId));
    };

    private handleMovePageIn = async (data: RendererRpcMethods["movePageIn"]["params"]): Promise<string[] | null> =>
        (await guard(t("api.failedToMovePage"), () => pages.lifecycle.movePageIn(data))) ?? null;

    /** Runs after the startup queue drains, so a move into a fresh window waits for its own restore. */
    private runAfterStartup<T>(operation: () => Promise<T>): Promise<T> {
        return new Promise<T>((resolve, reject) => {
            this.queueStartupEvent(async () => {
                try { resolve(await operation()); }
                catch (error: unknown) { reject(error); }
            });
        });
    }

    private handleMovePageOut = async (pageId: string, signal: AbortSignal): Promise<PageDescriptor | null> =>
        (await guard(t("api.failedToMovePage"), () => pages.lifecycle.movePageOut(pageId, signal))) ?? null;

    private handleOpenUrl = async (event: EventPayload<"eOpenUrl">) => {
        await guard(t("api.failedToOpenUrl"), () =>
            app.events.openRawLink.sendAsync(createLinkData(event.url, {
                ...(event.boardRoot ? { boardRoot: event.boardRoot, sourceId: "board" } : {}),
                ...(event.unattributedPopup ? { unattributedPopup: true } : {}),
            })),
        );
    };

    private handleClaimedBrowserDownload = async (data: EventPayload<"eOpenClaimedBrowserDownload">) => {
        // A download claimed out of a private page opens a session-only page. It is the agent's only when the
        // browser page it came from is one the agent opened.
        const ownerEditor = data.privateOwnerId
            ? pages.query.findPage(data.privateOwnerId)?.editors.find((editor) => editor.id === data.privateOwnerId)
            : undefined;
        const sessionOnly = data.privateOwnerId === undefined ? false
            : (ownerEditor?.state.get() as { openedByAgent?: boolean } | undefined)?.openedByAgent ? "agent" : "user";
        await guard(t("api.failedToOpenUrl"), () =>
            app.events.openRawLink.sendAsync(
                createLinkData(data.url, {
                    target: boardEditorId(data.boardRoot),
                    sessionHandle: data.sessionHandle,
                    sessionOnly,
                }),
            ),
        );
    };

    private handleBeforeQuit = async () => {
        pages.startupRestore.close();
        if (appWindow.isBoardMode) {
            const nonRightPages = pages.state.get().pages.filter((page) => page.pinSide !== "right");
            // A save prompt waits for the user; without this, main's 2-second unresponsive-renderer
            // timer destroys the window while the dialog is still open.
            if (nonRightPages.some((page) => page.needsReleaseConfirmationFor("board-window-quit"))) appWindow.resolveWindowClose("prompting");
            for (const page of nonRightPages) {
                if (!(await page.confirmRelease("board-window-quit"))) {
                    appWindow.resolveWindowClose("cancel");
                    return;
                }
            }
            try {
                await saveWindowStateForShutdown();
            } catch (err) {
                console.error("Failed to prepare board window close:", errMessage(err));
            }
            appWindow.resolveWindowClose("close");
            return;
        }
        try {
            await saveWindowStateForShutdown();
        } catch (err) {
            console.error("Failed to save pages on quit:", errMessage(err));
        }
        signalReadyToQuit();
    };

    private handleReloadForLanguage = async () => {
        pages.startupRestore.close();
        try {
            await saveWindowStateForShutdown();
            window.location.reload();
        } catch (err: unknown) {
            console.error("Failed to save pages before language reload:", errMessage(err));
            void ui.notify(t("settings.languageReloadBlocked"), "error");
        }
    };

    private handleBoardNotify = (data: EventPayload<"eBoardNotify">) => {
        void ui.notify(data.message, data.type ?? "info", { persistent: data.persistent === true });
    };

    private handleUpdateAvailable = async (result: EventPayload<"eUpdateAvailable">) => {
        if (result.updateAvailable && result.releaseInfo) {
            const closeResult = await ui.notify(
                t("api.updateAvailable", { version: result.releaseInfo.version }),
                "info",
            );
            if (closeResult === "clicked") {
                pages.standalonePages.show("about-page").then((): undefined => undefined);
            }
        }
    };
}
