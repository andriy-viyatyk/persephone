import { registerAiVisionFor, stringRule, choiceRule, validateCallArguments } from "ai-vision";
import { raiseNotification, type ui } from "../../api/ui";
import type { INotifyOptions } from "../../api/types/ui";
import { describeUserInterface } from "./namespaces/ui";
import { ALERT_TYPES } from "./namespaces/ui-alerts";
import { pendingCalls, settleCall } from "./pending-calls";

const NOTIFY_ARGUMENTS = [
    stringRule("message", 'ui.notify("Done", "success")'),
    choiceRule("type", ALERT_TYPES, 'ui.notify("Done", "success")', { required: false }),
] as const;

/**
 * `ui` for the agent's `call`: `notify` answers when the toast is on screen, and the answer of the user is read
 * with `script.result(runId)`. Every other member is the script view's.
 */
export function callUiView(scriptUi: typeof ui): typeof ui {
    const notify = (...args: unknown[]) => {
        const [message, type] = validateCallArguments("ui.notify", args.slice(0, 2), NOTIFY_ARGUMENTS);
        // A `call` has no page: what it raises is the agent's own, so agents may read it.
        const { key, closed } = raiseNotification(message, type, args[2] as INotifyOptions | undefined, "agent-script");
        const outcome = settleCall(async () => ({
            kind: "call", path: "ui.notify", envelope: { path: "ui.notify", result: await closed ?? null },
        }));
        return { key, runId: pendingCalls.keep("call", outcome, { pool: "toasts" }) };
    };
    const view = new Proxy(scriptUi, {
        get: (target, prop) => prop === "notify" ? notify : Reflect.get(target, prop),
    });
    registerAiVisionFor(view, describeUserInterface);
    return view;
}
