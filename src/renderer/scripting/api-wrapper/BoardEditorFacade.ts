import { ElementEditorFacade } from "./ElementEditorFacade";
import { AutomationSurface } from "../../automation/AutomationSurface";
import { applyAutomationMethods } from "../../automation/automation-methods";
import type { IAutomationMethods, ITabOption } from "../../api/types/automation";
import type {
    BoardRenderState,
    IBoardEditor,
    IBoardManifest,
    IBoardReloadResult,
    IBoardSecondaryView,
} from "../../api/types/board-editor";
import type { IBrowserTab } from "../../api/types/browser-editor";
import {
    createRemoteProxy,
    type IAiRemoteRequest,
    type IAiRemoteResponse,
    type IAiVisible,
    type IAiVisionDescriptor,
} from "ai-vision";
import { BOARD_CDP_TAB } from "../../../ipc/api-types";
import { BOARD_EDITOR_ID_PREFIX } from "../../../shared/board/board-editor-id";
import type { BoardEditorModel } from "../../editors/board/BoardEditorModel";
import type { BoardAiVisionRegistration } from "../../editors/board/model/BoardAiVisionChannel";
import { ensureTargetReady } from "../../automation/page-events";
import { boardDialogs, answerBoardDialog } from "../../editors/board/board-dialogs";
import { boardRegistry } from "../../api/boards/board-registry";
import { boardSecondaryPanelId } from "../../../shared/board/board-ids";
import { projectBoardManifest } from "./board-manifest-projection";
import { AUTOMATION_MEMBER_GROUPS, BROWSER_AUTOMATION_MEMBERS } from "../ai-vision/browser-automation-members";
import { remoteAppTimeout } from "../ai-vision/remote-app-call";
import { toBrowserTab } from "./browser-tab-projection";
import type { IAiCallContext } from "../ai-vision/root";
import { isAgentCaller } from "../script-origin";
import { requireNoPrivateOverlay } from "../../api/window/window-screen";
import {
    APP_MEMBER,
    BOARD_AUTOMATION_TAB_MEMBERS,
    BOARD_ELEMENTS,
    BOARD_HELP,
    BOARD_MEMBERS,
} from "./board-editor-facade-definitions";


// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging -- members come from applyAutomationMethods
export class BoardEditorFacade extends ElementEditorFacade<BoardEditorModel> implements IAiVisible, IBoardEditor {
    private readonly automation: AutomationSurface;
    constructor(
        private readonly editor: BoardEditorModel,
        readonly id: "board-view" | `board-editor:${string}`,
        readonly name: string,
        private readonly callContext?: IAiCallContext,
    ) {
        super(id, name, () => [...BOARD_ELEMENTS, ...editor.chrome.getLiveToolbarElementDeclarations()], { all: true });
        this.setEditor(editor);
        this.automation = new AutomationSurface({
            target: editor.target, host: "board",
            // A board screenshot is a clip of the app window, so what is drawn over the board is in it.
            ...(isAgentCaller(callContext?.origin) ? { captureAccess: requireNoPrivateOverlay } : {}),
        });
    }

    get aiVision(): IAiVisionDescriptor {
        const registration = this.editor.aiVision.getRegistration();
        const app = registration ? this.getAiVisionProxy(registration) : undefined;
        const descriptor = this.describeEditor({
            kind: "BoardEditor",
            summary: "Board page: frame automation, trust state, metadata, secondary views, reload.",
            members: [
                ...BROWSER_AUTOMATION_MEMBERS,
                ...BOARD_AUTOMATION_TAB_MEMBERS,
                ...BOARD_MEMBERS,
                ...(app ? [APP_MEMBER] : []),
            ],
            identitySummaries: {
                id: `board-view, or ${BOARD_EDITOR_ID_PREFIX}<root> as a file/folder editor.`,
                name: "Registry display name.",
            },
            identityIndex: BROWSER_AUTOMATION_MEMBERS.length + BOARD_AUTOMATION_TAB_MEMBERS.length,
            help: BOARD_HELP,
            provide: name => {
                if (name === "app" && app) {
                    // The session now knows this model and hears when it changes.
                    const pageId = this.editor.page?.id;
                    if (pageId) this.callContext?.modelReads?.note(pageId);
                    return { value: app };
                }
                return undefined;
            },
            restricted: () => this.restricted(),
            summarize: () => ({
                kind: "BoardEditor",
                id: this.id,
                name: this.name,
                ...(this.boardRoot !== undefined ? { boardRoot: this.boardRoot } : {}),
                ...(this.folderPath !== undefined ? { folderPath: this.folderPath } : {}),
                ...(this.boardName !== undefined ? { boardName: this.boardName } : {}),
                renderState: this.renderState,
                ...(this.frameReady !== undefined ? { frameReady: this.frameReady } : {}),
                ...(this.busy !== undefined ? { busy: this.busy } : {}),
                ...(this.working !== undefined ? { working: this.working } : {}),
                ...(this.statusText !== undefined ? { statusText: this.statusText } : {}),
            }),
        });
        return { ...descriptor, groups: AUTOMATION_MEMBER_GROUPS };
    }

    /** List the board's main frame and declared secondary-view frames without attaching to CDP. */
    get tabs(): IBrowserTab[] {
        return this.editor.target.tabs.map(toBrowserTab);
    }

    /** Read the selected board frame without attaching to CDP. */
    get activeTab(): IBrowserTab | undefined {
        const tab = this.editor.target.activeTab;
        return tab ? toBrowserTab(tab) : undefined;
    }

    async dialogs(options?: ITabOption): Promise<{ dialogs: Awaited<ReturnType<typeof boardDialogs>> }> {
        return { dialogs: await boardDialogs(this.editor.id, options?.tabId ?? this.editor.frameRegistry.activeTabId) };
    }

    async handleDialog(accept: boolean, promptText?: string, options?: ITabOption): Promise<void> {
        await answerBoardDialog(
            this.editor.id,
            options?.tabId ?? this.editor.frameRegistry.activeTabId,
            accept,
            promptText,
        );
    }

    /** Select a board frame and wait until a secondary frame is attachable. */
    async switchTab(tabId: string): Promise<void> {
        await this.editor.target.switchTab(tabId);
        await ensureTargetReady(this.editor.target, tabId);
    }

    get boardRoot(): string | undefined {
        return this.editor.state.get().boardRoot;
    }

    get folderPath(): string | undefined {
        return this.editor.state.get().folderPath;
    }

    get boardName(): string | undefined {
        return this.editor.state.get().selectedBoard;
    }

    get renderState(): BoardRenderState {
        const state = this.editor.state.get();
        if (!state.boardRoot || !state.selectedBoard) return "not-found";
        if (boardRegistry.isDisabledBundled(state.boardRoot)) return "disabled";
        return boardRegistry.permissionOrigin(state.boardRoot) ?? "untrusted";
    }

    async getManifest(): Promise<IBoardManifest | undefined> {
        const manifest = await this.editor.readManifestForFacade();
        return manifest ? projectBoardManifest(manifest) : undefined;
    }

    get secondaryViews(): readonly IBoardSecondaryView[] | undefined {
        const state = this.editor.state.get();
        if (!state.boardRoot || !state.selectedBoard) return undefined;
        const page = this.editor.page;
        return (state.secondaryViewDefs ?? []).map((view) => {
            const panelId = boardSecondaryPanelId(view.id);
            return {
                id: view.id,
                panelId,
                ...(view.html !== undefined ? { html: view.html } : {}),
                ...(view.title !== undefined ? { title: view.title } : {}),
                ...(page ? { expanded: page.activePanelId === panelId } : {}),
            };
        });
    }

    get statusText(): string | undefined {
        if (!this.isResolvedBoard()) return undefined;
        return this.editor.chrome.state.get().statusText || undefined;
    }

    get busy(): boolean | undefined {
        if (!this.isResolvedBoard()) return undefined;
        return this.editor.state.get().busy ?? false;
    }

    get working(): boolean | undefined {
        if (!this.isResolvedBoard()) return undefined;
        return this.editor.workingState.get() === true;
    }

    get frameReady(): boolean | undefined {
        if (!this.isResolvedBoard()) return undefined;
        const registry = this.editor.frameRegistry;
        if (!registry.hasFrame(BOARD_CDP_TAB)) return undefined;
        return registry.isLoaded(BOARD_CDP_TAB);
    }

    get contentHostError(): string | undefined {
        return this.renderState === "trusted" || this.renderState === "bundled"
            ? this.editor.state.get().contentHostError
            : undefined;
    }

    reload(): Promise<IBoardReloadResult> {
        const pageId = this.editor.page?.id;
        return this.automation.runHostOperation("reload", undefined, async () => {
            if (!pageId) throw new Error("Board reload unavailable: no page host attached.");
            const boardRoot = this.boardRoot;
            if (!boardRoot) throw new Error("Board reload unavailable: no board root is attached.");
            const renderState = this.renderState;
            if (renderState !== "trusted" && renderState !== "bundled") {
                return { refreshed: true, pageId, frameReady: false, renderState };
            }
            const result = await this.editor.reloadAndWait();
            return result.cancelled
                ? { refreshed: false, cancelled: true, pageId, frameReady: result.frameReady, renderState }
                : { refreshed: true, pageId, frameReady: result.frameReady, renderState };
        }, { passive: true, tip: false, skipReadiness: true });
    }

    private isResolvedBoard(): boolean {
        const state = this.editor.state.get();
        return !!state.boardRoot && !!state.selectedBoard;
    }

    private restricted(): string | undefined {
        return this.renderState === "untrusted"
            ? "Board content is restricted until the user answers the \"Trust this board?\" dialog; "
                + "this facade never grants trust."
            : undefined;
    }

    private aiVisionProxy?: { token: number; value: IAiVisible };

    private getAiVisionProxy(
        registration: BoardAiVisionRegistration,
    ): IAiVisible {
        if (this.aiVisionProxy?.token === registration.token) return this.aiVisionProxy.value;
        // The proxy is built from ONE registration's shape, so every request it later emits must be
        // checked against that registration's *remote* — a reload re-registers under a new
        // incarnation, and a proxy handed out before it must fail loudly rather than address the
        // new document. A `refresh()` from the same live remote keeps the incarnation and only
        // bumps the token, so the proxy is rebuilt for the new shape while requests already on the
        // wire still complete.
        const incarnation = registration.incarnation;
        const value = createRemoteProxy(registration.shape, (request) => this.sendAiVision(request, incarnation), {
            restricted: () => this.restricted(),
            onWarning: (message) => this.editor.aiVision.warn(message),
        });
        this.aiVisionProxy = { token: registration.token, value };
        return value;
    }

    private async sendAiVision(request: IAiRemoteRequest, incarnation: number): Promise<IAiRemoteResponse> {
        return this.editor.aiVision.request(request, incarnation, () => {
            const timeout = remoteAppTimeout(this.callContext, request, this.editor.page?.id);
            return {
                timeoutMs: timeout.ms,
                timeoutError: timeout.error,
                aggregateTimeoutError: timeout.aggregateError,
            };
        });
    }
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging -- members come from applyAutomationMethods
export interface BoardEditorFacade extends IAutomationMethods {}
applyAutomationMethods(BoardEditorFacade);
