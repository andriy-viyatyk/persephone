import { registerAiVisionFor } from "ai-vision";
import { agentAlerts, ui } from "../../api/ui";
import type { DialogRaiser } from "../../api/dialogs/agent-visibility";
import { pages } from "../../api/pages";
import { describeUserInterface } from "../ai-vision/namespaces/ui";
import { isAgentCaller, type ScriptOrigin } from "../script-origin";

/** The `ui` methods that raise something, and the position of their raiser argument. */
const RAISER_ARGUMENT: Partial<Record<PropertyKey, number>> = {
    confirm: 2,
    input: 2,
    password: 1,
    textDialog: 1,
    notify: 3,
};

/**
 * `app.ui` for one script: what it raises names the script's page (an agent's own script is visible to agents), and an
 * agent caller's `alerts` hide the text of private toasts.
 */
export function scriptUiView(origin: ScriptOrigin, pageId: string | undefined): typeof ui {
    const raiser = (): DialogRaiser => origin === "agent"
        ? "agent-script"
        : pageId ? pages.query.findPage(pageId) : undefined;
    const view = new Proxy(ui, {
        get: (target, prop) => {
            if (prop === "alerts") return isAgentCaller(origin) ? agentAlerts : target.alerts;
            const value = Reflect.get(target, prop);
            if (typeof value !== "function") return value;
            const position = RAISER_ARGUMENT[prop];
            if (position === undefined) return value.bind(target);
            return (...args: unknown[]) => {
                const passed = args.slice(0, position);
                while (passed.length < position) passed.push(undefined);
                return (value as (...all: unknown[]) => unknown).apply(target, [...passed, raiser()]);
            };
        },
    });
    registerAiVisionFor(view, describeUserInterface);
    return view;
}
