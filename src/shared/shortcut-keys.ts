/**
 * The letter shortcuts and the rule that matches them on any keyboard layout.
 *
 * No imports: the board frame, the guest preload, the renderer and main all load this file.
 */

export type ShortcutModifier = "Alt" | "Shift";

export interface ShortcutDescriptor {
    readonly code: string;
    readonly key: string;
    readonly modifiers: readonly ShortcutModifier[];
}

export interface ShortcutKeyEvent {
    readonly code: string;
    readonly key: string;
}

export interface CtrlShortcutEvent extends ShortcutKeyEvent {
    readonly ctrlKey: boolean;
    readonly altKey: boolean;
    readonly shiftKey: boolean;
}

export function shortcut(
    code: string,
    key: string,
    ...modifiers: ShortcutModifier[]
): ShortcutDescriptor {
    return { code, key, modifiers };
}

export const letterShortcuts = {
    find: shortcut("KeyF", "F"),
    undo: shortcut("KeyZ", "Z"),
    selectAll: shortcut("KeyA", "A"),
    copy: shortcut("KeyC", "C"),
    cut: shortcut("KeyX", "X"),
    paste: shortcut("KeyV", "V"),
    reload: shortcut("KeyR", "R"),
    save: shortcut("KeyS", "S"),
    focusAddress: shortcut("KeyL", "L"),
} as const;

const LATIN_LETTER = /^[a-z]$/i;
const LETTER_CODE = /^Key[A-Z]$/;

/**
 * The key of the descriptor was pressed. For a letter shortcut the typed Latin letter decides (QWERTZ, AZERTY, Dvorak); the
 * physical key counts only when the layout types something else (Ukrainian, Greek). Modifiers are not checked.
 */
export function isShortcutKey(event: ShortcutKeyEvent, descriptor: ShortcutDescriptor): boolean {
    if (LATIN_LETTER.test(event.key) && LETTER_CODE.test(descriptor.code)) {
        return descriptor.code === `Key${event.key.toUpperCase()}`;
    }
    return event.code === descriptor.code;
}

/** Ctrl + the key. Alt is refused (AltGr types letters and can arrive as Ctrl+Alt). Shift is the caller's. */
export function isCtrlShortcut(event: CtrlShortcutEvent, descriptor: ShortcutDescriptor): boolean {
    return event.ctrlKey && !event.altKey && isShortcutKey(event, descriptor);
}

/** Ctrl + the key without Shift and Alt. */
export function isPlainCtrlShortcut(event: CtrlShortcutEvent, descriptor: ShortcutDescriptor): boolean {
    return !event.shiftKey && isCtrlShortcut(event, descriptor);
}
