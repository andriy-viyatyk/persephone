import { settings } from "../settings/settings";
import { themes } from "./themes";
import type { ThemeDefinition } from "../types/themes";

/** A quick-switch slot. The slot is a label: any theme may be assigned to either one. */
export type DefaultThemeSlot = "dark" | "light";

const SLOT_KEYS = {
    dark: "theme.default-dark",
    light: "theme.default-light",
} as const;

const FALLBACK_IDS: Record<DefaultThemeSlot, string> = {
    dark: "persephone",
    light: "persephone-light",
};

export const DEFAULT_THEME_SLOTS: readonly DefaultThemeSlot[] = ["dark", "light"];

export function defaultThemeSettingKey(slot: DefaultThemeSlot): (typeof SLOT_KEYS)[DefaultThemeSlot] {
    return SLOT_KEYS[slot];
}

/**
 * The theme a slot currently points at. A missing, invalid or non-string saved id falls back to
 * the slot's built-in theme; the saved setting is never rewritten here.
 */
export function resolveDefaultTheme(slot: DefaultThemeSlot): ThemeDefinition | undefined {
    const available = themes.list();
    const saved: unknown = settings.get(SLOT_KEYS[slot]);
    if (typeof saved === "string") {
        const match = available.find((theme) => theme.id === saved);
        if (match) return match;
    }
    return available.find((theme) => theme.id === FALLBACK_IDS[slot]);
}

/** Effective theme id of a slot (the built-in id when the built-in theme is somehow unavailable). */
export function resolveDefaultThemeId(slot: DefaultThemeSlot): string {
    return resolveDefaultTheme(slot)?.id ?? FALLBACK_IDS[slot];
}

/** Assign an existing theme to a slot; does not apply it and does not touch the other slot. */
export function setDefaultTheme(slot: DefaultThemeSlot, themeId: string): void {
    if (!themes.get(themeId)) return;
    settings.set(SLOT_KEYS[slot], themeId);
}
