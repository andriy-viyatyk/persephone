import { TModel } from "../../core/state/model";
import { TMessageType } from "../../core/utils/types";
import { TGlobalState } from "../../core/state/state";
import { KeyedList } from "../shared/keyed-list";
import { uikitText } from "../shared/uikit-text";
import { VanillaView } from "../shared/vanilla-view";
import { AlertItemView, type AlertItemViewProps } from "./AlertItemView";
import type { AlertData } from "./AlertItem";

const maxAlerts = 3;

const staysUntilClosed = (alert: AlertData) => alert.type === "error" || !!alert.persistent;

/** The alerts the bar draws: every transient one and the newest `maxAlerts` that stay. */
export function visibleAlerts(alerts: AlertData[]): AlertData[] {
    const waiting = new Set(alerts.filter(staysUntilClosed).slice(0, -maxAlerts));
    return alerts.filter((alert) => !waiting.has(alert));
}

let alertId = 0;
const getAlertId = () => {
    alertId = alertId > 1000000 ? 0 : ++alertId;
    return alertId;
};

type AlertHeight = { [key: number]: number };
function defaultHeight(current: AlertHeight, alerts: AlertData[]) {
    const newHeight = { ...current };
    alerts.forEach((a) => {
        if (!newHeight[a.key]) {
            newHeight[a.key] = 40;
        }
    });
    return newHeight;
}

const defaultAlertsBarState = {
    alerts: [] as AlertData[],
    height: {} as AlertHeight,
};

type AlertsBarState = typeof defaultAlertsBarState;

class AlertsBarModel extends TModel<AlertsBarState> {
    /** Puts a toast on screen. `key` names it (`ui.alerts`); `closed` settles with what closed it. */
    raiseAlert = (message: string, type: TMessageType, persistent = false, hiddenFromAgents = false) => {
        const key = getAlertId();
        const closed = new Promise<unknown>((resolve) => {
            const alertData: AlertData = {
                message,
                type,
                key,
                createdAt: Date.now(),
                ...(persistent ? { persistent: true } : {}),
                ...(hiddenFromAgents ? { hiddenFromAgents: true } : {}),
                // eslint-disable-next-line @typescript-eslint/no-empty-function
                onClose: () => {},
            };

            alertData.onClose = (value?: unknown) => {
                this.state.update((s) => {
                    s.alerts = s.alerts.filter((a) => a.key !== alertData.key);
                });
                resolve(value);
            };

            // Make room first. Only an older transient toast leaves, through its own close, so its
            // promise settles. `room` is at least 1, so the new alert is never in that slice.
            const next = [...this.state.get().alerts, alertData];
            const staying = next.filter(staysUntilClosed).length;
            const room = Math.max(1, maxAlerts - Math.min(staying, maxAlerts));
            next.filter((a) => !staysUntilClosed(a)).slice(0, -room).forEach((a) => a.onClose());
            this.state.update((s) => {
                s.alerts = [...s.alerts, alertData];
            });

            // Agents read renderer console messages.
            if (type === 'error' && !hiddenFromAgents) {
                // eslint-disable-next-line no-console
                console.error(message);
            }
        });
        return { key, closed };
    };

    addAlert = (message: string, type: TMessageType, persistent = false, hiddenFromAgents = false) =>
        this.raiseAlert(message, type, persistent, hiddenFromAgents).closed;

    alertTop = (alert: AlertData) => this.stackTop(visibleAlerts(this.state.get().alerts).indexOf(alert));

    /** The top of the place after the first `index` drawn toasts. */
    stackTop = (index: number) => {
        const { alerts, height } = this.state.get();
        const shown = visibleAlerts(alerts);
        let res = 42;
        for (let i = 0; i < index; i++) {
            res += (height[shown[i].key] ?? 40) + 8;
        }
        return res;
    };

    updateHeights = (alerts: AlertData[]) => {
        this.state.update((s) => {
            if (alerts.length) {
                s.height = defaultHeight(s.height, alerts);
            } else {
                s.height = {};
            }
        });
    };

    updateHeight = (alert: AlertData, height: number) => {
        if (this.state.get().height[alert.key] !== height) {
            this.state.update((s) => {
                s.height[alert.key] = height;
            });
        }
    };
}

export const alertsBarModel = new AlertsBarModel(
    new TGlobalState(defaultAlertsBarState),
);

type AlertsBarViewProps = Record<string, never>;

export class AlertsBarView extends VanillaView<AlertsBarViewProps> {
    private readonly itemViews = new Map<number, AlertItemView>();
    private readonly alertList: KeyedList<AlertData, number, HTMLDivElement>;
    private readonly moreLine = document.createElement("div");
    private visibleAlerts: AlertData[] = [];
    private live = true;
    private measurementQueued = false;

    public constructor(props: AlertsBarViewProps) {
        super(props, document.createElement("div"));
        this.root.dataset.type = "alerts-bar";
        this.root.style.display = "contents";
        const listHost = document.createElement("div");
        listHost.dataset.part = "alerts-list";
        listHost.style.display = "contents";
        this.moreLine.dataset.type = "alerts-more";
        this.moreLine.hidden = true;
        this.root.append(listHost, this.moreLine);
        this.alertList = new KeyedList<AlertData, number, HTMLDivElement>(listHost, {
            keyOf: (alert) => alert.key,
            create: (alert): HTMLDivElement => {
                const view = new AlertItemView(this.getItemProps(alert));
                this.itemViews.set(alert.key, view);
                view.mount();
                return view.root as HTMLDivElement;
            },
            update: (_element, alert) => {
                this.itemViews.get(alert.key)?.update(this.getItemProps(alert));
            },
            remove: (_element, alert) => {
                const view = this.itemViews.get(alert.key);
                this.itemViews.delete(alert.key);
                view?.dispose();
            },
        });
    }

    protected onMount(): void {
        this.own(() => {
            this.live = false;
        });
        this.own(() => this.alertList.dispose());
        this.bind(
            alertsBarModel.state,
            (state) => state.alerts,
            (alerts) => this.updateAlerts(alerts),
        );
        this.bind(
            alertsBarModel.state,
            (state) => state.height,
            () => this.updatePositions(),
        );
    }

    private updateAlerts(alerts: AlertData[]): void {
        this.visibleAlerts = visibleAlerts(alerts);
        this.alertList.update(this.visibleAlerts);
        const waiting = alerts.length - this.visibleAlerts.length;
        this.moreLine.hidden = waiting === 0;
        this.moreLine.textContent = uikitText("waitingNotifications").replace("{count}", String(waiting));
        this.queueMeasurement();
    }

    private updatePositions(): void {
        this.visibleAlerts.forEach((alert) => {
            this.itemViews.get(alert.key)?.update(this.getItemProps(alert));
        });
        this.moreLine.style.top = `${alertsBarModel.stackTop(this.visibleAlerts.length)}px`;
        this.moreLine.style.right = "16px";
    }

    private getItemProps(alert: AlertData): AlertItemViewProps {
        return {
            data: alert,
            top: alertsBarModel.alertTop(alert),
            right: 16,
        };
    }

    private queueMeasurement(): void {
        if (this.measurementQueued) return;
        this.measurementQueued = true;
        queueMicrotask(() => {
            this.measurementQueued = false;
            if (!this.live) return;

            alertsBarModel.updateHeights(this.visibleAlerts);
            if (!this.live) return;

            this.visibleAlerts.forEach((alert) => {
                const view = this.itemViews.get(alert.key);
                if (view) alertsBarModel.updateHeight(alert, view.root.scrollHeight);
            });
            this.updatePositions();
        });
    }
}
