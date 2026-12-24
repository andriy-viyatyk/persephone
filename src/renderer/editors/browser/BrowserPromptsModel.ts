import type { BrowserPermissionPromptData } from "../../../ipc/browser-ipc";
import { TComponentState } from "../../core/state/state";
import type { BrowserEditor } from "./BrowserEditor";

export interface BrowserPermissionPrompt extends BrowserPermissionPromptData {
    internalTabId: string;
    /** Set for a page asking to hand a URL to a board (asked by the renderer, never sent to main). */
    boardScheme?: BoardSchemePrompt;
}

export interface BoardSchemePrompt {
    scheme: string;
    /** The claiming board's display name. */
    board: string;
    /** The URL the page asked for (the latest one while the prompt is up). */
    url: string;
}

export type BrowserPromptDecision = "allow" | "block";

export interface BrowserPromptsState {
    blockedPopupCount: number;
    /** The tab whose popups were last blocked; "Allow" grants that tab's current site. */
    blockedPopupTabId: string;
    /** Who was blocked in that tab: popup window ids, and "" for the tab's own page. */
    blockedPopupSources: string[];
    permissionPrompts: BrowserPermissionPrompt[];
}

const DEFAULT_PROMPTS_STATE: BrowserPromptsState = {
    blockedPopupCount: 0,
    blockedPopupTabId: "",
    blockedPopupSources: [],
    permissionPrompts: [],
};

/** Owns transient blocked-popup and permission-prompt state for browser tabs. */
export class BrowserPromptsModel {
    readonly state = new TComponentState<BrowserPromptsState>(DEFAULT_PROMPTS_STATE);
    /** Answer callbacks of the prompts the renderer raised itself (board-scheme hand-offs), by request id. */
    private readonly localResolvers = new Map<string, (decision: BrowserPromptDecision) => void>();

    constructor(private readonly model: BrowserEditor) {
        model.tabReleased.subscribe((tabId) => this.clearTab(tabId));
        model.documentLeft.subscribe((tabId) => this.clearTab(tabId));
    }

    countBlockedPopup = (internalTabId: string, popupId = ""): void => {
        this.state.update((state) => {
            if (state.blockedPopupTabId !== internalTabId) {
                state.blockedPopupCount = 0;
                state.blockedPopupSources = [];
            }
            state.blockedPopupTabId = internalTabId;
            state.blockedPopupCount++;
            if (!state.blockedPopupSources.includes(popupId)) state.blockedPopupSources.push(popupId);
        });
    };

    enqueuePermission = (prompt: BrowserPermissionPromptData, internalTabId: string): void => {
        this.state.update((state) => {
            if (!state.permissionPrompts.some((item) => item.requestId === prompt.requestId)) {
                state.permissionPrompts.push({ ...prompt, internalTabId });
            }
        });
    };

    /**
     * Ask whether the page in `internalTabId` may hand `boardScheme.url` to its board. A repeat request
     * for the same tab, origin and scheme while the bar is up updates that prompt instead of stacking
     * another; `onDecision` gets the user's answer (not called when the prompt is dropped).
     */
    askBoardScheme = (internalTabId: string, origin: string, boardScheme: BoardSchemePrompt, onDecision: (decision: BrowserPromptDecision) => void): void => {
        const pending = this.state.get().permissionPrompts.find((item) => item.internalTabId === internalTabId
            && item.topLevelOrigin === origin && item.boardScheme?.scheme === boardScheme.scheme);
        const requestId = pending?.requestId ?? crypto.randomUUID();
        this.localResolvers.set(requestId, onDecision);
        this.state.update((state) => {
            const existing = state.permissionPrompts.find((item) => item.requestId === requestId);
            if (existing) existing.boardScheme = boardScheme;
            else state.permissionPrompts.push({ requestId, topLevelOrigin: origin, permissions: [], boardScheme, internalTabId });
        });
    };

    /**
     * The page in `internalTabId` asked for protected media and was refused. Main offers the choice only in Incognito,
     * and a stored answer is not asked again. **Allow** reloads the tab, which then gets no refusing header.
     */
    askProtectedMedia = async (internalTabId: string): Promise<void> => {
        const registrationKey = this.model.guest.key(internalTabId);
        const generation = this.model.pageRemote.documentGeneration(internalTabId);
        const { origin, entries } = await this.model.guest.getSitePermissions(registrationKey);
        // The document may be gone (a reload of the same address too) while main answered.
        if (!origin || this.model.pageRemote.documentGeneration(internalTabId) !== generation) return;
        const entry = entries.find((item) => item.key === "mediaKeySystem");
        if (!entry || entry.decision) return;
        if (this.state.get().permissionPrompts.some((item) => item.internalTabId === internalTabId
            && item.permissions.includes("mediaKeySystem"))) return;
        const requestId = crypto.randomUUID();
        this.localResolvers.set(requestId, (decision) => {
            void this.model.guest.setSitePermission(registrationKey, origin, "mediaKeySystem", decision).then((stored) => {
                if (!stored || decision !== "allow") return;
                if (this.model.state.get().activeTabId === internalTabId) this.model.webview.reload();
                else this.model.webview.get(internalTabId)?.reload();
            });
        });
        this.state.update((state) => {
            state.permissionPrompts.push({ requestId, topLevelOrigin: origin, permissions: ["mediaKeySystem"], internalTabId });
        });
    };

    /** The tab's document or the tab itself is gone: its prompts and popup bar go. */
    clearTab = (internalTabId: string): void => {
        for (const prompt of this.state.get().permissionPrompts) {
            if (prompt.internalTabId === internalTabId) this.localResolvers.delete(prompt.requestId);
        }
        this.state.update((state) => {
            state.permissionPrompts = state.permissionPrompts.filter((item) => item.internalTabId !== internalTabId);
            if (state.blockedPopupTabId === internalTabId) {
                state.blockedPopupCount = 0;
                state.blockedPopupSources = [];
            }
        });
    };

    /** Main settled this request: remove its bar. Queued prompts behind it stay. */
    withdrawPermission = (requestId: string): void => {
        this.state.update((state) => {
            state.permissionPrompts = state.permissionPrompts.filter((item) => item.requestId !== requestId);
        });
    };

    dismissBlockedPopups = (): void => {
        this.state.update((state) => {
            state.blockedPopupCount = 0;
            state.blockedPopupSources = [];
        });
    };

    allowPopups = (): void => {
        const { blockedPopupTabId: tabId, blockedPopupSources } = this.state.get();
        if (tabId) for (const source of blockedPopupSources) this.model.guest.allowPopups(tabId, source || undefined);
        this.dismissBlockedPopups();
    };

    resolvePermissionPrompt = (requestId: string, decision: BrowserPromptDecision): void => {
        this.state.update((state) => {
            state.permissionPrompts = state.permissionPrompts.filter((prompt) => prompt.requestId !== requestId);
        });
        const local = this.localResolvers.get(requestId);
        if (local) {
            this.localResolvers.delete(requestId);
            local(decision);
            return;
        }
        this.model.guest.resolvePermissionRequest(requestId, decision);
    };
}
