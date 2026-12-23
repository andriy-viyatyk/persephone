import { isMac, supportedPlatform } from "./platform";
import { isShortcutKey, letterShortcuts, shortcut, type ShortcutDescriptor } from "./shortcut-keys";

export interface PrimaryModifierEvent {
    readonly ctrlKey: boolean;
    readonly metaKey: boolean;
}

export interface ShortcutEvent extends PrimaryModifierEvent {
    readonly code: string;
    readonly key: string;
    readonly altKey: boolean;
    readonly shiftKey: boolean;
}

export const primaryModifier = supportedPlatform === "darwin" && isMac ? "Cmd" : "Ctrl";

/** Shared identities for application shortcuts whose key handling is centrally owned. */
export const keymap = {
    nextTab: shortcut("Tab", "Tab"),
    previousTab: shortcut("Tab", "Tab", "Shift"),
    closePageW: shortcut("KeyW", "W"),
    closePageF4: shortcut("F4", "F4"),
    newPage: shortcut("KeyN", "N"),
    newWindow: shortcut("KeyN", "N", "Shift"),
    openFile: shortcut("KeyO", "O"),
    nextTheme: shortcut("BracketRight", "]", "Alt"),
    previousTheme: shortcut("BracketLeft", "[", "Alt"),
    copyImage: letterShortcuts.copy,
} as const;

/** Selects only the platform's primary modifier flag; callers retain all other checks. */
export function isPrimaryModifier(event: PrimaryModifierEvent): boolean {
    return primaryModifier === "Cmd" ? event.metaKey : event.ctrlKey;
}

/** Matches the descriptor's key and required modifiers without rejecting additional modifiers. */
export function matchesShortcut(event: ShortcutEvent, descriptor: ShortcutDescriptor): boolean {
    if (!isShortcutKey(event, descriptor) || !isPrimaryModifier(event)) return false;
    return descriptor.modifiers.every((modifier) => modifier === "Alt" ? event.altKey : event.shiftKey);
}

export function formatShortcut(
    descriptor: ShortcutDescriptor,
    modifier: "Ctrl" | "Cmd" = primaryModifier,
): string {
    return [modifier, ...descriptor.modifiers, descriptor.key].join("+");
}
