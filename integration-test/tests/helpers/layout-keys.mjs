// Keys as a non-US keyboard layout produces them: `key` is what the layout types, `code` is the physical key.
// Automation key presses always describe a US keyboard, so these are synthetic DOM events; the app handlers do not
// look at `isTrusted`.

/** Ukrainian layout: the letter typed by the key at each US position. */
export const UKRAINIAN = { KeyA: "ф", KeyF: "а", KeyR: "к", KeyS: "і", KeyZ: "я" };

/** An expression that dispatches Ctrl+key on the first matching visible element and returns `defaultPrevented`. */
export function keyDownExpression(selector, code, key, modifiers = {}) {
    const init = { bubbles: true, cancelable: true, ctrlKey: true, code, key, ...modifiers };
    return `() => {
        const target = Array.from(document.querySelectorAll(${JSON.stringify(selector)}))
            .find((element) => element.getClientRects().length);
        if (!target) throw new Error("No visible element for " + ${JSON.stringify(selector)});
        const event = new KeyboardEvent("keydown", ${JSON.stringify(init)});
        target.dispatchEvent(event);
        return event.defaultPrevented;
    }`;
}

/** Dispatch Ctrl+key in the app window. */
export function pressLayoutKey(ctx, selector, code, key, modifiers) {
    return ctx.app.window.screen.evaluate(keyDownExpression(selector, code, key, modifiers));
}
