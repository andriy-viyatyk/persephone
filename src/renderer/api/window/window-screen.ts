import type { IWindowScreen } from "../types/window";
import { windowRecording } from "./window-recording";
import type { RecordingRegion } from "../../../ipc/api-param-types";
import type { IBrowserPointerTarget, IBrowserPointerOptions, IBrowserMouseMoveOptions, IBrowserWheelOptions, IBrowserWheelDelta } from "../types/browser-editor";
import { appTarget } from "../../automation/AppTargetModel";
import { clickAtCoordinates } from "../../automation/mouse";
import { dragCoordinates } from "../../automation/drag";
import { mouseDown as mouseDownOperation, mouseMove as mouseMoveOperation, mouseUp as mouseUpOperation, wheel as wheelOperation } from "../../automation/pointer-actions";
import { AutomationMethods } from "../../automation/automation-methods";
import { codedError } from "../../../shared/coded-error";
import { EditorId } from "../../../shared/editor-ids";
import { isPrivateBrowserSession, type IBrowserAccessFlags } from "../../../shared/browser-agent-access";
import { pages } from "../pages";
import { dialogsState } from "../dialogs/dialogs-state";
import { getVisibleAppPopupMenu } from "../dialogs/showPopupMenu";
import { alertsBarModel, visibleAlerts } from "../../uikit/Notification/AlertsBar";

/**
 * Persephone's own window is stricter than a browser page: its snapshot and screenshots include the active private page,
 * so the `openedByAgent` exception of agentMayAccessBrowserPage does not apply. Any visible Incognito/Tor page refuses.
 * One rule: the AiVision descriptor (`restricted`) and the agent screen's access hook both call it.
 */
export function windowScreenRefusal(): string | undefined {
    const onScreen = dialogsState.get().some((dialog) => dialog.hiddenFromAgents)
        || getVisibleAppPopupMenu()?.hiddenFromAgents
        || visibleAlerts(alertsBarModel.state.get().alerts).some((alert) => alert.hiddenFromAgents);
    if (onScreen) {
        return "Persephone's own window cannot be automated while a dialog, menu or notification of a private page is "
            + "on screen. Ask the user to answer it (dialogs[i].cancel(), menus[0].close() or ui.alerts.close(key) "
            + "dismiss it), then retry.";
    }
    const visiblePages = pages.state.get().pages.filter((page) => pages.query.isPageVisible(page.id));
    for (const page of visiblePages) {
        if (page.sourceSession?.privacy === "user") {
            return "Persephone's own window cannot be automated while a visible page was opened out of a private page. "
                + "Whole-window snapshots and actions would expose it. Hide that page, then retry.";
        }
        const editor = page.mainEditor;
        if (!editor || editor.editorId !== EditorId.browserView) continue;
        const state = editor.state.get() as IBrowserAccessFlags & { isTor?: boolean; isIncognito?: boolean };
        if (isPrivateBrowserSession(state)) {
            const mode = state.isTor ? "Tor" : "incognito";
            return `Persephone's own window cannot be automated while a visible page is in ${mode} mode. `
                + "Whole-window snapshots and actions would expose that private page. Hide the private "
                + "page, including any open popover, then retry.";
        }
    }
    return undefined;
}

/** Throws the coded `private-page` refusal (same text as the call tree). */
export function requireWindowScreenAccess(): void {
    const refusal = windowScreenRefusal();
    if (refusal) throw codedError("private-page", refusal);
}

export interface IWindowScreenOptions {
    /** Agent callers: refuse every operation, and recording.start, while a visible page is private (windowScreenRefusal). */
    guardPrivatePages?: boolean;
}

/** Thin Object Model adapter over the existing app-window automation target. */
export class WindowScreen extends AutomationMethods implements IWindowScreen {
    readonly recording: IWindowScreen["recording"];

    constructor(options: IWindowScreenOptions = {}) {
        const access = options.guardPrivatePages ? requireWindowScreenAccess : undefined;
        super({ target: appTarget, host: "app", ...(access ? { access } : {}) });
        this.recording = {
            start: async (startOptions: { region: RecordingRegion; openPlayer?: boolean; hideStatusChrome?: boolean }) => {
                access?.();
                return windowRecording.start(startOptions.region, startOptions);
            },
            pause: () => windowRecording.pause(),
            resume: () => windowRecording.resume(),
            stop: () => windowRecording.stop("agent"),
            cancel: () => windowRecording.cancel(),
            get state() { return windowRecording.state; },
        };
    }

    clickAt(position: { x: number; y: number }): Promise<void> {
        return this.automation.runHostOperation("clickAt", undefined, () => clickAtCoordinates(appTarget, position, {}, { focusHost: false }), { passive: false, tip: false });
    }
    mouseDown(target: IBrowserPointerTarget, options?: IBrowserPointerOptions): Promise<void> {
        return this.automation.runHostOperation("mouseDown", undefined, () => mouseDownOperation(appTarget, target, options), { passive: false, tip: false });
    }
    mouseMove(target: IBrowserPointerTarget, options?: IBrowserMouseMoveOptions): Promise<void> {
        return this.automation.runHostOperation("mouseMove", undefined, () => mouseMoveOperation(appTarget, target, options), { passive: false, tip: false });
    }
    mouseUp(target?: IBrowserPointerTarget, options?: IBrowserPointerOptions): Promise<void> {
        return this.automation.runHostOperation("mouseUp", undefined, () => mouseUpOperation(appTarget, target, options), { passive: false, tip: false });
    }
    wheel(delta: IBrowserWheelDelta, target?: IBrowserPointerTarget, options?: IBrowserWheelOptions): Promise<void> {
        return this.automation.runHostOperation("wheel", undefined, () => wheelOperation(appTarget, delta, target, options), { passive: false, tip: false });
    }
    dragTo(options: { from: { x: number; y: number }; to: { x: number; y: number } }, timing?: { steps?: number; holdMs?: number }): Promise<void> {
        return this.automation.runHostOperation("dragTo", undefined, () => dragCoordinates(appTarget, options.from, options.to, timing, { validateCoordinates: false, focusHost: false }), { passive: false, tip: false });
    }
}
