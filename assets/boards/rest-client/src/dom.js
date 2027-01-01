// Small helpers for the page: elements, and the kit's components that are only a class on an element.
import { icon, setTooltip } from "../lib/ui-kit/core.js";

export function element(tag, className = "", text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

/** `variant`: primary, quiet or danger. */
export function textButton(label, onClick, { variant, size, name, iconName } = {}) {
    const button = element("button", "pk-button");
    button.type = "button";
    if (variant) button.dataset.variant = variant;
    if (size) button.dataset.size = size;
    if (name) button.dataset.name = name;
    if (iconName) button.append(icon(iconName));
    button.append(label);
    if (onClick) button.addEventListener("click", onClick);
    return button;
}

/** `label` is its tooltip and its name for a screen reader. */
export function iconButton(iconName, label, onClick, { name, variant } = {}) {
    const button = element("button", "pk-icon-button");
    button.type = "button";
    if (name) button.dataset.name = name;
    if (variant) button.dataset.variant = variant;
    setButtonLabel(button, label);
    button.append(icon(iconName));
    if (onClick) button.addEventListener("click", onClick);
    return button;
}

export function setButtonLabel(button, label) {
    if (button.getAttribute("aria-label") === label) return;
    button.title = label;
    button.setAttribute("aria-label", label);
}

/** A row of controls above what they belong to. */
export function toolbar(label, ...children) {
    const bar = element("div", "pk-toolbar");
    bar.dataset.size = "small";
    bar.setAttribute("role", "toolbar");
    bar.setAttribute("aria-label", label);
    bar.append(...children);
    return bar;
}

/** One line in the middle of a panel that has nothing else to show. */
export function emptyMessage(text, ...more) {
    const message = element("div", "empty-message");
    message.append(element("span", "", text), ...more);
    return message;
}

/** The whole text as a tooltip, only while it is cut off. */
export function tooltipWhenCut(node, text = () => node.value ?? node.textContent) {
    setTooltip(node, () => (node.scrollWidth > node.clientWidth ? text() : undefined));
}

/** A text field of the kit. */
export function textInput({ className = "", name, label, placeholder = label, onInput }) {
    const input = element("input", `pk-input ${className}`.trim());
    input.type = "text";
    input.spellcheck = false;
    input.placeholder = placeholder;
    input.setAttribute("aria-label", label);
    if (name) input.dataset.name = name;
    input.addEventListener("input", () => onInput(input.value));
    return input;
}
