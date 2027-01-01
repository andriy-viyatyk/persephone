import { ui } from "../../../api/ui";
import { createElements } from "ai-vision/dom";
import type { IAiMember, IAiVisionDescriptor } from "ai-vision";
import { guideNode } from "./ui-guide";
import { AlertsNode } from "./ui-alerts";
import type { IUserInterface } from "../../../api/types/ui";
import { HEADER_ELEMENTS } from "./ui-elements";

const USER_INTERFACE_MEMBERS: readonly IAiMember[] = [
    { name: "confirm", kind: "method", signature: "confirm(message, options?: { title, buttons, defaultButton })", summary: "Confirmation dialog; resolves with the user's choice.", caution: "blocks on the user" },
    { name: "input", kind: "method", signature: "input(message, options?: { title, value, buttons, selectAll })", summary: "Input dialog; resolves with the user's response.", caution: "blocks on the user" },
    { name: "password", kind: "method", signature: "password(options?: { mode: 'encrypt' | 'decrypt' | 'change', message })", summary: "Password dialog.", caution: "blocks on the user; returns secret text" },
    {
        name: "notify", kind: "method", signature: "notify(message, type?: 'info' | 'success' | 'warning' | 'error', options?: { persistent })",
        summary: "Show the user a toast message; over call returns { key, runId } at once.",
        help: "type defaults to info. key is the toast's ui.alerts key. script.result(runId) gives \"clicked\", or null when it closed without a click; while the toast is up it answers pending ({ timeoutMs: 0 } only checks). In a script app.ui.notify resolves when the toast closes.",
    },
    { name: "textDialog", kind: "method", signature: "textDialog(options: { title, text, buttons, readOnly, options, width, height })", summary: "Monaco text dialog.", help: "readOnly defaults to true. options are editor settings: { language, wordWrap, minimap, lineNumbers }.", caution: "blocks on the user" },
    { name: "showProgress", kind: "method", signature: "showProgress(promise, label?)", summary: "Progress overlay while a promise is pending." },
    { name: "createProgress", kind: "method", signature: "createProgress(label?)", summary: "A progress handle; its show() displays an overlay." },
    { name: "notifyProgress", kind: "method", signature: "notifyProgress(label, timeout?)", summary: "Short notification at the top right that closes by itself, after 2 seconds by default." },
    { name: "addScreenLock", kind: "method", signature: "addScreenLock()", summary: "Blocking overlay until released.", caution: "blocks all user interaction" },
    { name: "highlightElement", kind: "method", signature: "highlightElement(selector, text?, options?: { title, text, all, scroll, id })", summary: "Draw an explanatory highlight; returns once drawn, the user dismisses it later." },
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
