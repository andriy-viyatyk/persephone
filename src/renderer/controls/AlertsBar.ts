import { notify, type ShownNotification, type Tone } from "@persephone-ui/core";
import { TGlobalState } from "../core/state/state";
import type { TMessageType } from "../core/utils/types";
import { nameElement } from "../view/name-element";

export interface AlertData {
    message: string;
    type: TMessageType;
    key: number;
    createdAt: number;
    /** Stays until the user closes or clicks it (error alerts always do). */
    persistent?: boolean;
    /** The toast of a user's private page: agents do not read its text. */
    hiddenFromAgents?: boolean;
    onClose: (value?: unknown) => void;
}

/** So many of those that stay are shown at once: the rule of the kit's notifications. */
const maxAlerts = 3;

const tones: Record<TMessageType, Tone> = { info: "info", success: "success", warning: "warning", error: "danger" };

const staysUntilClosed = (alert: AlertData) => alert.type === "error" || !!alert.persistent;

/** The alerts on the screen: every transient one and the newest `maxAlerts` that stay. */
export function visibleAlerts(alerts: AlertData[]): AlertData[] {
    const waiting = new Set(alerts.filter(staysUntilClosed).slice(0, -maxAlerts));
    return alerts.filter((alert) => !waiting.has(alert));
}

let alertId = 0;
const getAlertId = () => {
    alertId = alertId > 1000000 ? 0 : ++alertId;
    return alertId;
};

/** The notifications of the kit, with a list of those that are open: agents and scripts read it. */
class AlertsBarModel {
    public readonly state = new TGlobalState({ alerts: [] as AlertData[] });

    /** Puts a toast on screen. `key` names it (`ui.alerts`); `closed` settles with what closed it. */
    public raiseAlert(message: string, type: TMessageType, persistent = false, hiddenFromAgents = false) {
        const key = getAlertId();
        const closed = new Promise<unknown>((resolve) => {
            let answer: unknown;
            const alert: AlertData = {
                message,
                type,
                key,
                createdAt: Date.now(),
                ...(persistent ? { persistent: true } : {}),
                ...(hiddenFromAgents ? { hiddenFromAgents: true } : {}),
                onClose: (value) => {
                    answer = value;
                    notification.close();
                },
            };
            const notification: ShownNotification = nameElement(notify(message, {
                tone: tones[type],
                stays: persistent || undefined,
                onClose: () => {
                    this.state.update((s) => { s.alerts = s.alerts.filter((item) => item.key !== key); });
                    resolve(answer);
                },
            }), "notification");
            notification.root.dataset.id = String(key);
            this.state.update((s) => { s.alerts = [...s.alerts, alert]; });
            notification.root.addEventListener("click", (event) => {
                if (event.target instanceof Element && event.target.closest("button")) return;
                if (getSelection()?.toString()) return; // the user has selected its text
                alert.onClose("clicked");
            });

            // Agents read renderer console messages.
            if (type === "error" && !hiddenFromAgents) {
                // eslint-disable-next-line no-console
                console.error(message);
            }
        });
        return { key, closed };
    }

    public addAlert(message: string, type: TMessageType, persistent = false, hiddenFromAgents = false): Promise<unknown> {
        return this.raiseAlert(message, type, persistent, hiddenFromAgents).closed;
    }
}

export const alertsBarModel = new AlertsBarModel();
