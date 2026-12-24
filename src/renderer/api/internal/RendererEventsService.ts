import rendererEvents from "../../../ipc/renderer/renderer-events";
import { pages } from "../pages";
import { pageSourceSession, type SourceSession } from "../pages/page-source-session";
import { mergeSourceSession } from "../../../shared/source-session";
import { app } from "../app";
import { createLinkData } from "../../../shared/link-data";
import { appWindow, signalReadyToQuit } from "../window/window";
import { ui } from "../ui";
import { guard } from "../../core/utils/guard";
import { rendererRpc } from "../renderer-rpc";
import type { MovePageInResult, RendererRpcMethods } from "../../../ipc/renderer-rpc";
import { boardEditorId } from "../../../shared/board/board-editor-id";
import type { EventPayload } from "../../../ipc/event-types";
import type { PageDescriptor } from "../../../shared/types";
import type { LaunchInput } from "../../../shared/launch-input";
import { saveWindowStateForShutdown } from "./save-window-state";
import { confirmSessionLoss } from "../pages/session-loss";
import { settings } from "../settings/settings";
import { errMessage } from "../../../shared/utils";
import { t } from "../../../shared/i18n/t";
import { pullEditorsEdits } from "../../editors/content-host/remote-edits";

function routedSource(): { sourceSession?: SourceSession } {
    const sourceSession = pageSourceSession(pages.query.focusedPage);
    return sourceSession?.route ? { sourceSession } : {};
}

/**
 * A download claimed out of a private or routed page carries that page's record. It is the agent's only when the
 * browser page it came from is one the agent opened.
 */
function claimedDownloadSource(data: EventPayload<"eOpenClaimedBrowserDownload">): SourceSession | false {
    const ownerId = data.ownerEditorId || data.privateOwnerId;
    const ownerPage = ownerId ? pages.query.findPage(ownerId) : undefined;
    const ownerEditor = ownerPage?.editors.find((editor) => editor.id === ownerId);
    const privacy = data.privateOwnerId === undefined ? undefined
        : (ownerEditor?.state.get() as { openedByAgent?: boolean } | undefined)?.openedByAgent ? "agent" : "user";
    const own: SourceSession | undefined = privacy ? { privacy } : undefined;
    if (ownerPage) return mergeSourceSession(pageSourceSession(ownerPage), own) ?? false;
    // The page is gone. A session handle says the traffic may be routed, but not how.
    if (data.sessionHandle) return { ...own, route: "unknown" };
    return own ?? false;
}

/**
 * Renderer IPC events service.
 * Subscribes to IPC events and delegates to pages methods.
 * Will be updated in to delegate to app.pages instead.
 */
export class RendererEventsService {
    private startupEvents: Array<() => Promise<void>> = [];
    private startupEventsReleased = false;
    private startupEventQueue: Promise<void> = Promise.resolve();
    private closing?: Promise<void>;
    private closeAnswer: "saving" | "prompting" = "saving";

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
        rendererRpc.register("movePagePrepare", () => this.runAfterStartup(async (): Promise<null> => null));
        rendererRpc.register("movePageIn", (data) => this.runAfterStartup(() => this.handleMovePageIn(data)));
        rendererRpc.register("movePageOut", (data) => this.runAfterStartup(() => this.handleMovePageOut(data)));
        rendererRpc.register("movePageSettle", (data) => this.runAfterStartup(() => this.handleMovePageSettle(data)));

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

    private handleMovePageIn = async (data: RendererRpcMethods["movePageIn"]["params"]): Promise<MovePageInResult> =>
        (await guard(t("api.failedToMovePage"), () => pages.pageTransfer.accept(data))) ?? { accepted: false };

    /** Runs after the startup queue drains, so a move into a fresh window waits for its own restore. */
    private runAfterStartup<T>(operation: () => Promise<T>): Promise<T> {
        return new Promise<T>((resolve, reject) => {
            this.queueStartupEvent(async () => {
                try { resolve(await operation()); }
                catch (error: unknown) { reject(error); }
            });
        });
    }

    /** A failure reaches main, which then tells this window to restore the page. */
    private handleMovePageOut = async (data: RendererRpcMethods["movePageOut"]["params"]): Promise<PageDescriptor | null> => {
        try {
            return await pages.pageTransfer.giveUp(data.pageId, data.targetWindowIndex);
        } catch (error: unknown) {
            void ui.notify(`${t("api.failedToMovePage")} ${errMessage(error)}`, "error");
            throw error;
        }
    };

    private handleMovePageSettle = async (data: RendererRpcMethods["movePageSettle"]["params"]): Promise<null> => {
        await pages.pageTransfer.settle(data);
        return null;
    };

    private handleOpenUrl = async (event: EventPayload<"eOpenUrl">) => {
        await guard(t("api.failedToOpenUrl"), () =>
            app.events.openRawLink.sendAsync(createLinkData(event.url, {
                // No activation check: `window.open` has used the activation.
                ...routedSource(),
                ...(event.boardRoot ? { boardRoot: event.boardRoot, sourceId: "board" } : {}),
                ...(event.unattributedPopup ? { unattributedPopup: true } : {}),
            })),
        );
    };

    private handleClaimedBrowserDownload = async (data: EventPayload<"eOpenClaimedBrowserDownload">) => {
        const sourceSession = claimedDownloadSource(data);
        await guard(t("api.failedToOpenUrl"), () =>
            app.events.openRawLink.sendAsync(
                createLinkData(data.url, {
                    target: boardEditorId(data.boardRoot),
                    sessionHandle: data.sessionHandle,
                    sourceSession,
                }),
            ),
        );
    };

    private reportClose = (answer: "saving" | "prompting"): void => {
        this.closeAnswer = answer;
        appWindow.resolveWindowClose(answer);
    };

    /** Main asks again while the user is asked: repeat where we are, never save twice. */
    private handleBeforeQuit = (data: EventPayload<"eBeforeQuit">): void => {
        if (this.closing) {
            appWindow.resolveWindowClose(this.closeAnswer);
            return;
        }
        // Before anything that can take time: main takes a silent renderer for a hung one.
        this.reportClose("saving");
        this.closing = this.runClose(data.mayHide).finally(() => { this.closing = undefined; });
    };

    private runClose = async (mayHide: boolean): Promise<void> => {
        const saveState = () => saveWindowStateForShutdown(() => this.reportClose("saving"));
        if (appWindow.isBoardMode) {
            const nonRightPages = pages.state.get().pages.filter((page) => page.pinSide !== "right");
            const pull = pullEditorsEdits(nonRightPages.flatMap((page) => page.editors));
            if (pull) await pull;
            // A save prompt waits for the user: main waits without a limit.
            if (nonRightPages.some((page) => page.needsReleaseConfirmationFor("board-window-quit"))) this.reportClose("prompting");
            for (const page of nonRightPages) {
                if (!(await page.confirmRelease("board-window-quit"))) {
                    appWindow.resolveWindowClose("cancel");
                    return;
                }
            }
            try {
                await saveState();
            } catch (err) {
                console.error("Failed to prepare board window close:", errMessage(err));
            }
            appWindow.resolveWindowClose("close");
            return;
        }
        // A window that only hides keeps its private sessions; a destroyed one ends them with their downloads.
        const hides = mayHide && settings.get("window.close-to-tray");
        if (!hides && !appWindow.isSessionMode
            && !(await confirmSessionLoss(pages, pages.state.get().pages, () => this.reportClose("prompting")))) {
            appWindow.resolveWindowClose("cancel");
            return;
        }
        try {
            await saveState();
        } catch (err) {
            console.error("Failed to save pages on quit:", errMessage(err));
        }
        signalReadyToQuit();
    };

    private handleReloadForLanguage = async () => {
        try {
            await saveWindowStateForShutdown();
            window.location.reload();
        } catch (err: unknown) {
            console.error("Failed to save pages before language reload:", errMessage(err));
            void ui.notify(t("settings.languageReloadBlocked"), "error");
        }
    };

    private handleBoardNotify = (data: EventPayload<"eBoardNotify">) => {
        void ui.notify(data.message, data.type ?? "info", { persistent: data.persistent === true },
            data.ownerId ? pages.query.findPage(data.ownerId) : undefined);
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
