const TEXT_INPUT_TYPES = new Set(["text", "password", "search", "url", "email", "tel", "number"]);

/** Enter submits a dialog only from a single-line text input. */
export function isDialogSubmitKey(event: KeyboardEvent): boolean {
    return event.key === "Enter" && !event.repeat && !event.defaultPrevented
        && !event.isComposing && event.keyCode !== 229
        && event.target instanceof HTMLInputElement && TEXT_INPUT_TYPES.has(event.target.type);
}
