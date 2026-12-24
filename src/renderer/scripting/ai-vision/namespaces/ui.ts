import { ui } from "../../../api/ui";
import { createElements } from "ai-vision/dom";
import type { IAiMember, IAiVisionDescriptor } from "ai-vision";
import { guideNode } from "./ui-guide";
import { AlertsNode } from "./ui-alerts";
import type { IUserInterface } from "../../../api/types/ui";
import { HEADER_ELEMENTS } from "./ui-elements";

const USER_INTERFACE_MEMBERS: readonly IAiMember[] = [
    { name: "confirm", kind: "method", signature: "confirm(message, options?: IConfirmOptions)", summary: "Confirmation dialog; resolves with the user's choice.", caution: "blocks on the user" },
    { name: "input", kind: "method", signature: "input(message, options?: IInputOptions)", summary: "Input dialog; resolves with the user's response.", caution: "blocks on the user" },
    { name: "password", kind: "method", signature: "password(options?: IPasswordOptions)", summary: "Password dialog.", caution: "blocks on the user; returns secret text" },
    { name: "notify", kind: "method", signature: "notify(message, type?: NotificationType)", summary: "Toast notification; its promise settles when it is closed.", caution: "may block until dismissed" },
    { name: "textDialog", kind: "method", signature: "textDialog(options: ITextDialogOptions)", summary: "Monaco text dialog.", caution: "blocks on the user" },
    { name: "showProgress", kind: "method", signature: "showProgress(promise, label?)", summary: "Progress overlay while a promise is pending." },
    { name: "createProgress", kind: "method", signature: "createProgress(label?)", summary: "A progress handle; its show() displays an overlay." },
    { name: "notifyProgress", kind: "method", signature: "notifyProgress(label, timeout?)", summary: "Centered auto-dismissing notification." },
    { name: "addScreenLock", kind: "method", signature: "addScreenLock()", summary: "Blocking overlay until released.", caution: "blocks all user interaction" },
    { name: "highlightElement", kind: "method", signature: "highlightElement(selector, text?, options?: IHighlightOptions)", summary: "Draw an explanatory highlight; returns once drawn, the user dismisses it later." },
    { name: "clearHighlights", kind: "method", signature: "clearHighlights(id?)", summary: "Remove one or all highlights." },
    { name: "alerts", kind: "property", node: true, summary: "Toast notifications on screen: read and dismiss." },
    { name: "guide", kind: "property", node: true, summary: "Step-by-step walkthrough that waits for the user's Skip or Next." },
];

/** One node per instance: a script's `ui` view reads its own `alerts`. */
const alertNodes = new WeakMap<IUserInterface, AlertsNode>();

function alertsNodeOf(instance: IUserInterface): AlertsNode {
    let node = alertNodes.get(instance);
    if (!node) alertNodes.set(instance, node = new AlertsNode(instance.alerts));
    return node;
}

export function describeUserInterface(instance: unknown): IAiVisionDescriptor {
    const elements = createElements(HEADER_ELEMENTS, ui.highlightElement.bind(ui));
    return {
        kind: "UserInterface",
        summary: "Dialogs, notifications, progress, highlights, and curated shell controls (ui.elements).",
        members: [...USER_INTERFACE_MEMBERS, ...elements.members],
        provide: (name) => name === "alerts"
            ? { value: alertsNodeOf(instance as IUserInterface) }
            : name === "guide" ? { value: guideNode } : elements.provide(name),
        elements: HEADER_ELEMENTS,
        help: "ui.elements lists named shell controls with purpose, selector and live visibility; window.screen.snapshot() is the full purpose-free tree of everything on screen. A page tab's controls belong to pages[i].tab. Output for the user: pages.logView. Screen documentation: guides.screens. Walkthrough: ui.guide.step(target, message) per control, then ui.guide.end().",
        summarize: () => ({ kind: "UserInterface" }),
    };
}
