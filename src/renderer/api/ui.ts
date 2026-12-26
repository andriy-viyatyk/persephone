import type {
    IUserInterface,
    IConfirmOptions,
    IInputOptions,
    IInputResult,
    IPasswordOptions,
    ITextDialogOptions,
    ITextDialogResult,
    IHighlightOptions,
    IHighlightResult,
    IAlerts,
    IAlert,
    NotificationType,
    INotifyOptions,
} from "./types/ui";
import type { IAiHighlightApi } from "ai-vision/dom";
import { installHighlightOverlay } from "ai-vision/dom";
import { alertsBarModel, visibleAlerts } from "../uikit/Notification/AlertsBar";
import type { AlertData } from "../uikit/Notification/AlertItem";
import { showConfirmationDialog } from "./dialogs/ConfirmationDialog";
import { showInputDialog } from "./dialogs/InputDialog";
import { showPasswordDialog } from "./dialogs/PasswordDialog";
import { showTextDialog } from "./dialogs/TextDialog";
import { isHiddenFromAgents, type DialogRaiser } from "./dialogs/agent-visibility";
import { assertValueType } from "../../shared/value-type";

export function listAlerts(): IAlert[] {
    const all = alertsBarModel.state.get().alerts;
    const shown = visibleAlerts(all);
    return all.map((alert) => ({
        key: alert.key,
        type: alert.type,
        message: alert.message,
        createdAt: alert.createdAt,
        visible: shown.includes(alert),
    }));
}

function findAlert(key: number): AlertData | undefined {
    return alertsBarModel.state.get().alerts.find((alert) => alert.key === key);
}

export function countAlerts(type?: NotificationType): number {
    return alertsBarModel.state.get().alerts.filter((alert) => type === undefined || alert.type === type).length;
}

export function closeAlert(key: number): boolean {
    const alert = findAlert(key);
    if (!alert) return false;
    alert.onClose();
    return true;
}

export function closeAllAlerts(type?: NotificationType): number {
    const alerts = alertsBarModel.state.get().alerts.filter((alert) => type === undefined || alert.type === type);
    alerts.forEach((alert) => alert.onClose());
    return alerts.length;
}

/** A toast on screen: its `ui.alerts` key, and the answer that arrives when it closes. */
export function raiseNotification(
    message: string,
    type?: NotificationType,
    options?: INotifyOptions,
    raiser?: DialogRaiser,
): { key: number; closed: Promise<string | undefined> } {
    const { key, closed } = alertsBarModel.raiseAlert(
        message, type ?? "info", options?.persistent === true, isHiddenFromAgents(raiser),
    );
    return { key, closed: closed as Promise<string | undefined> };
}

const alerts: IAlerts = {
    list: listAlerts,
    count: countAlerts,
    close: closeAlert,
    closeAll: closeAllAlerts,
};

const HIDDEN_ALERT_MESSAGE = "Notification of a private page (hidden from agents).";

/** `ui.alerts` for agents: the toast of a user's private page keeps its place, not its text. */
export const agentAlerts: IAlerts = {
    list: () => {
        const hidden = new Set(alertsBarModel.state.get().alerts
            .filter((alert) => alert.hiddenFromAgents).map((alert) => alert.key));
        return listAlerts().map((alert) => hidden.has(alert.key)
            ? { ...alert, message: HIDDEN_ALERT_MESSAGE, hidden: true }
            : alert);
    },
    count: countAlerts,
    close: closeAlert,
    // Dismissing all does not take away what the agent could not read.
    closeAll: (type?: NotificationType) => {
        const readable = alertsBarModel.state.get().alerts
            .filter((alert) => !alert.hiddenFromAgents && (type === undefined || alert.type === type));
        readable.forEach((alert) => alert.onClose());
        return readable.length;
    },
};

/** Internal renderer request for a declaration-scoped temporary reveal. */
export interface IHighlightRevealRequest {
    readonly selector: string;
    readonly display: string;
}

type IHighlightApi = IAiHighlightApi;

export interface IDeclarationHighlightOptions {
    readonly id: string;
    readonly buttons: readonly string[];
    readonly onButton: (label: string, id: string) => void;
}

declare global {
    interface Window {
        __aiVisionHighlight?: IHighlightApi;
    }
}

class UserInterface implements IUserInterface {
    readonly alerts = alerts;

    // The `raiser` parameters are internal (not in types/ui.d.ts): the page the text comes from.
    async confirm(message: string, options?: IConfirmOptions, raiser?: DialogRaiser): Promise<string | null> {
        const result = await showConfirmationDialog({
            message,
            ...options,
        }, raiser);
        return result ?? null;
    }

    async input(message: string, options?: IInputOptions, raiser?: DialogRaiser): Promise<IInputResult | null> {
        const result = await showInputDialog({
            message,
            ...options,
        }, raiser);
        return result ?? null;
    }

    async password(options?: IPasswordOptions, raiser?: DialogRaiser): Promise<string | null> {
        const result = await showPasswordDialog(options, raiser);
        return result ?? null;
    }

    notify(
        message: string,
        type?: NotificationType,
        options?: INotifyOptions,
        raiser?: DialogRaiser,
    ): Promise<string | undefined> {
        return raiseNotification(message, type, options, raiser).closed;
    }

    async textDialog(options: ITextDialogOptions, raiser?: DialogRaiser): Promise<ITextDialogResult | null> {
        const result = await showTextDialog(options, raiser);
        return result ?? null;
    }

    async showProgress<T>(promise: Promise<T>, label?: string): Promise<T> {
        const { showProgress } = await import("../uikit/Progress/progressModel");
        return showProgress(promise, label ?? "Processing...");
    }

    async createProgress(label?: string): Promise<import("../uikit/Progress/progressModel").ProgressHandle> {
        const { createProgress } = await import("../uikit/Progress/progressModel");
        const handle = createProgress(label ?? "Processing...");
        // Checked here: the uikit model may not import the owner of value types.
        return {
            get label() { return handle.label; },
            set label(value: string) {
                assertValueType("label", value, "string");
                handle.label = value;
            },
            show: <T>(promise: Promise<T>) => handle.show(promise),
        };
    }

    notifyProgress(label: string, timeout?: number): void {
        import("../uikit/Progress/progressModel").then(({ notifyProgress }) => {
            notifyProgress(label, timeout);
        });
    }

    async addScreenLock(): Promise<{ release: () => void }> {
        const { addScreenLock, removeScreenLock } = await import("../uikit/Progress/progressModel");
        const lock = addScreenLock();
        return { release: () => removeScreenLock(lock) };
    }

    async highlightElement(
        selector: string,
        text?: string,
        options?: IHighlightOptions,
        reveal?: IHighlightRevealRequest,
    ): Promise<IHighlightResult> {
        const api = await loadHighlight();
        const highlightOptions = { ...options } as IHighlightOptions;
        // reveal is declaration-owned; do not let an undeclared runtime property on a script's
        // options object turn the public highlight method into a general-purpose style override.
        delete (highlightOptions as IHighlightOptions & { reveal?: unknown }).reveal;
        return api.show({
            ...highlightOptions,
            selector,
            text: text ?? options?.text,
            ...(reveal ? { reveal } : {}),
        });
    }

    async clearHighlights(id?: string): Promise<number> {
        const api = window.__aiVisionHighlight;
        // Nothing loaded means nothing highlighted; do not install the module just to clear.
        if (!api) return 0;
        return api.clear(id);
    }
}

// Element highlighting uses the published package overlay.
let highlightLoader: Promise<IHighlightApi> | undefined;

function loadHighlight(): Promise<IHighlightApi> {
    if (!highlightLoader) {
        highlightLoader = Promise.resolve()
            .then(() => installHighlightOverlay())
            .catch((error) => {
                highlightLoader = undefined;
                throw error;
            });
    }
    return highlightLoader;
}

/** Draw a curated declaration highlight with options owned by the declaration provider. */
export async function highlightDeclarationElement(
    selector: string,
    text: string | undefined,
    options: IDeclarationHighlightOptions,
    reveal?: IHighlightRevealRequest,
): Promise<IHighlightResult> {
    const api = await loadHighlight();
    return api.show({
        id: options.id,
        buttons: options.buttons,
        onButton: options.onButton,
        selector,
        text,
        ...(reveal ? { reveal } : {}),
    });
}

export const ui = new UserInterface();
