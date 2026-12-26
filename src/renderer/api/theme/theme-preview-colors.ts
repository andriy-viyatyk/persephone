import type { ThemeDefinition } from "../types/themes";

export interface ThemePreviewColors {
    bgDefault: string;
    bgDark: string;
    textDefault: string;
    accentColor: string;
}

/** The four theme colors a miniature theme preview draws. */
export function themePreviewColors(theme: ThemeDefinition): ThemePreviewColors {
    return {
        bgDefault: theme.colors["--color-bg-default"],
        bgDark: theme.colors["--color-bg-dark"],
        textDefault: theme.colors["--color-text-default"],
        accentColor: theme.colors["--color-misc-blue"],
    };
}
