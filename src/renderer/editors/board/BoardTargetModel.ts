import type { IAutomationCapabilities, IAutomationTarget, IRenderLease, ISyntheticInputHost, ITabbedTarget, ITargetTab } from "../../automation/types";
import { CdpSession } from "../../automation/CdpSession";
import { createInputSession } from "../../automation/input-session";
import { BOARD_CDP_TAB } from "../../../ipc/api-types";
import { panelKey } from "../../api/pages/panel-key";
import { pages } from "../../api/pages";
import { offstageLeases } from "../../components/page-manager/offstage-leases";
import { codedError } from "../../../shared/coded-error";
import { boardFrameKey, boardSecondaryPanelId } from "../../../shared/board/board-ids";
import { parseBoardSecondaryPanelId } from "./board-secondary";
import type { BoardFrameRegistry } from "./model/BoardFrameRegistry";
import type { BoardEditorModel } from "./BoardEditorModel";
import { BOARD_FRAME_READY_TIMEOUT_MS } from "./model/BoardFrameRegistry";

/**
 * Automation adapter for board pages. The board has no `WebContents` of its
 * own, so commands route through the host window's `<iframe>`.
 *
 * A board has no navigation or agent-creatable tabs, but it can have several frames:
 * the main view and each declared secondary view. `tabs` exposes those frames,
 * `switchTab` selects one, and `cdp(tabId?)`, `focusWebview`, and `insertText`
 * operate on the active or explicitly selected frame. Each frame has a separate
 * CDP registration, resolved by its `?v=` nonce.
 *
 * The active tab defaults to `main`, so behavior stays unchanged until a secondary
 * view is selected. Selecting one expands its sidebar panel and waits for the frame
 * to register before issuing commands. Navigation and frame creation or closing are omitted
 * because a board has fixed frames and no page navigation.
 */
export class BoardTargetModel implements IAutomationTarget, ISyntheticInputHost, ITabbedTarget {
    constructor(private readonly model: BoardEditorModel, private readonly registry: BoardFrameRegistry) {}

    get id(): string {
        return this.model.id;
    }

    readonly automationCapabilities: IAutomationCapabilities = {
        forcedHover: true,
        verifiesClicks: true,
        guardsNativeDrag: false,
        rootFrameDepth: 1,
    };

    get pageId(): string | undefined {
        return this.model.page?.id;
    }

    /** Every frame of the board, its secondary views included, is inside the slot of its page. */
    acquireRender(tabId?: string): IRenderLease {
        const release = this.pageId ? offstageLeases.acquire(this.pageId) : (): void => undefined;
        return { element: () => this.registry.getFrame(tabId ?? this.registry.activeTabId), release };
    }

    /**
     * A board screenshot is cut out of the window, so it needs the board on screen. The page manager knows that: a
     * board that another operation holds is drawn behind and has a size, but the window shows another page there.
     */
    assertCanCapture(): void {
        const pageId = this.pageId;
        if (pageId && pages.query.isPageVisible(pageId)) return;
        throw codedError("page-not-visible", "A screenshot of a board is cut out of the window, and this board is not visible. "
            + (pageId ? `Show it with pages.showPage("${pageId}"), then retry.` : "Show its page, then retry."));
    }

    cdp(tabId?: string): CdpSession {
        // Route to the active tab's frame unless an explicit tab is given.
        return new CdpSession(boardFrameKey(this.model.id, tabId ?? this.registry.activeTabId));
    }

    inputCdp(tabId?: string, sessionId?: string) {
        return createInputSession(this.cdp(tabId), sessionId);
    }

    focusWebview(tabId?: string): void {
        // Focus remains available to the explicit synthetic compatibility path. Trusted mouse
        // and keyboard input use the resolved board-frame CDP session; the cross-origin
        // contentWindow itself cannot be focused.
        this.registry.getFrame(tabId ?? this.registry.activeTabId)?.focus();
    }

    async insertText(text: string, tabId?: string): Promise<void> {
        // The board frame is cross-origin — the host renderer can't reach its DOM (SOP).
        // Insert at the focused element via the board-frame CDP session instead. The
        // caller (input.ts) has already focused the target element via the same session.
        await this.cdp(tabId).evaluate(`document.execCommand('insertText', false, ${JSON.stringify(text)})`);
    }

    reload(): void {
        // Soft reload = remount the board frames (the existing toolbar Reload /
        // pages[i].editor.reload() path. Re-handshakes the bridge + re-registers CDP on load.
        this.model.reloadBoard();
    }

    get tabs(): ReadonlyArray<ITargetTab> {
        const s = this.model.state.get();
        const defs = s.secondaryViewDefs ?? [];
        const mainTab: ITargetTab = {
            id: BOARD_CDP_TAB,
            url: "board:///index.html",
            title: s.selectedBoard ?? "Board",
            loading: false,
            active: this.registry.activeTabId === BOARD_CDP_TAB,
        };
        const secondaryTabs = defs.map<ITargetTab>((d) => {
            const id = boardSecondaryPanelId(d.id);
            return {
                id,
                url: `board:///${d.html ?? "index.html"}?view=${encodeURIComponent(d.id)}`,
                title: d.title ?? d.id,
                // `loading:true` means "declared but not attachable yet" — its sidebar panel
                // is closed, or open but its frame hasn't registered for CDP. switchTab /
                // ensureReady open it and wait on demand.
                loading: !this.registry.isLoaded(id),
                active: this.registry.activeTabId === id,
            };
        });
        return [mainTab, ...secondaryTabs];
    }

    get activeTab(): ITargetTab | undefined {
        return this.tabs.find((t) => t.active) ?? this.tabs[0];
    }

    /**
     * Select which board frame `browser_*` drives. Selecting the main frame is instant;
     * selecting a secondary view auto-expands its sidebar panel and WAITS until the frame
     * is CDP-attachable, so the command that follows always succeeds.
     */
    async switchTab(tabId: string): Promise<void> {
        if (tabId === BOARD_CDP_TAB) {
            this.registry.selectTab(BOARD_CDP_TAB);
            return;
        }
        const viewId = parseBoardSecondaryPanelId(tabId);
        if (viewId === null || !this.registry.hasSecondaryView(viewId)) throw new Error(`Unknown board view '${tabId}'.`);
        this.registry.selectTab(tabId);
        await this.mountAndWait(tabId);
    }

    /**
     * Readiness gate the dispatcher awaits before EVERY board command. If the active tab is
     * a secondary view whose frame isn't attachable yet — panel closed, or open but still
     * loading — expand + wait here so the command that follows always succeeds. A no-op for
     * the main tab and for an already-ready secondary (resolves immediately).
     */
    async ensureReady(tabId = this.registry.activeTabId): Promise<void> {
        if (tabId === BOARD_CDP_TAB) {
            if (this.registry.isFrameReady(tabId)) return;
            const ready = await this.registry.waitForFrameReady(tabId, BOARD_FRAME_READY_TIMEOUT_MS);
            if (!ready) throw new Error(`Board tab '${tabId}' did not become ready within ${BOARD_FRAME_READY_TIMEOUT_MS} ms.`);
            return;
        }
        // The registry records when a frame REGISTERED for CDP — not whether it is on screen.
        // A secondary panel that has loaded and then been collapsed keeps its frame mounted and
        // registered, and Chromium omits hidden subtrees from the accessibility tree, so a
        // snapshot of a loaded-but-collapsed frame comes back EMPTY instead of failing. Skipping
        // the mount for an already-loaded tab therefore produced a silent empty answer, which is
        // worse than an error. `mountAndWait` is the only thing that expands and activates the
        // panel, and it resolves immediately when the frame is already loaded, so run it for
        // every secondary tab rather than trusting the registration flag.
        await this.mountAndWait(tabId);
    }

    /**
     * Open + activate the secondary panel (so BoardWebview mounts its frame) and resolve
     * once the frame has registered for CDP. Mirrors how getTarget calls showPage to make a
     * page automatable — a visible-but-expected UI side effect.
     */
    private async mountAndWait(tabId: string): Promise<void> {
        const page = this.model.page;
        const loaded = this.waitForLoaded(tabId, 5000);
        page?.setSecondaryViewsState({ open: true });
        page?.setActivePanel(panelKey(this.model.id, tabId));
        await loaded;
    }

    /**
     * Resolve once the tab's frame has finished loading + registered for CDP
     * (the registry's loaded flag), or after `timeoutMs`. Never rejects: on the rare timeout the
     * following CDP command still runs and cdp-service's resolve-and-retry surfaces any
     * genuine failure with a real message.
     */
    private waitForLoaded(tabId: string, timeoutMs: number): Promise<void> {
        if (this.registry.isLoaded(tabId)) return Promise.resolve();
        return this.registry.waitForFrameLoad(tabId, timeoutMs).then((): void => undefined);
    }
}
