import { alertsBarModel } from "../../../uikit/Notification/AlertsBar";
import { listAlerts, countAlerts, closeAlert, closeAllAlerts } from "../../../api/ui";
import type { IAlert, NotificationType } from "../../../api/types/ui";
import {
    choiceRule,
    numberRule,
    validateCallArguments,
    type IAiMember,
    type IAiVisionDescriptor,
} from "ai-vision";

const ALERT_TYPES: readonly NotificationType[] = ["info", "success", "warning", "error"];

const LIST_ARGUMENTS = [] as const;
const TYPE_ARGUMENTS = [
    choiceRule("type", ALERT_TYPES, 'ui.alerts.count("error")', { required: false }),
] as const;
const CLOSE_ARGUMENTS = [
    numberRule("key", "ui.alerts.close(1)"),
] as const;

const ALERTS_MEMBERS: readonly IAiMember[] = [
    { name: "list", kind: "method", signature: "list()", summary: "Every held toast in insertion order with createdAt and visible.", help: "visible is true for the drawn toasts: the first three, plus a newest non-error toast behind them." },
    { name: "count", kind: "method", signature: "count(type?: 'info' | 'success' | 'warning' | 'error')", summary: "Count held toasts, optionally by severity; count(\"error\") checks for failures." },
    { name: "close", kind: "method", signature: "close(key)", summary: "Dismiss one toast; settles its ui.notify() promise." },
    { name: "closeAll", kind: "method", signature: "closeAll(type?)", summary: "Dismiss all held toasts, optionally by severity." },
];

export class AlertsNode {
    list(...args: unknown[]): IAlert[] {
        validateCallArguments("ui.alerts.list", args, LIST_ARGUMENTS, { maxArgs: 0 });
        return listAlerts();
    }

    count(...args: unknown[]): number {
        const [type] = validateCallArguments("ui.alerts.count", args, TYPE_ARGUMENTS, { maxArgs: 1 });
        return countAlerts(type);
    }

    close(...args: unknown[]): boolean {
        const [key] = validateCallArguments("ui.alerts.close", args, CLOSE_ARGUMENTS, { maxArgs: 1 });
        return closeAlert(key);
    }

    closeAll(...args: unknown[]): number {
        const [type] = validateCallArguments("ui.alerts.closeAll", args, TYPE_ARGUMENTS, { maxArgs: 1 });
        return closeAllAlerts(type);
    }

    get aiVision(): IAiVisionDescriptor {
        return ALERTS_DESCRIPTOR;
    }
}

export const ALERTS_DESCRIPTOR: IAiVisionDescriptor = {
    kind: "UiAlerts",
    summary: "Toast notifications in this window. Check list() after an action that may have failed, before reporting success.",
    members: ALERTS_MEMBERS,
    help: "Close toasts only when the user wants them cleared, such as errors your own action caused.",
    summarize: () => ({ kind: "UiAlerts", count: alertsBarModel.state.get().alerts.length }),
};

export const alertsNode = new AlertsNode();
