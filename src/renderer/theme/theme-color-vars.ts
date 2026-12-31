/** The complete, ordered set of CSS color variables every theme must provide. */
export const THEME_COLOR_VARS = [
    "--color-bg-default",
    "--color-bg-dark",
    "--color-bg-light",
    "--color-bg-selection",
    "--color-bg-tree-selection",
    "--color-bg-scrollbar",
    "--color-bg-scrollbar-thumb",
    "--color-bg-message",
    "--color-bg-overlay",
    "--color-bg-overlay-hover",
    "--color-bg-webview",
    "--color-bg-backdrop",
    "--color-bg-media-controls",
    "--color-bg-window-close",
    "--color-text-default",
    "--color-text-dark",
    "--color-text-light",
    "--color-text-selection",
    "--color-text-strong",
    "--color-icon-default",
    "--color-icon-dark",
    "--color-icon-light",
    "--color-icon-window-close",
    "--color-border-active",
    "--color-border-default",
    "--color-border-light",
    "--color-shadow-default",
    "--color-misc-blue",
    "--color-misc-link",
    "--color-misc-green",
    "--color-misc-red",
    "--color-misc-yellow",
    "--color-misc-orange",
    "--color-error-text",
    "--color-success-text",
    "--color-primary-text",
    "--color-warning-text",
    "--color-warning-text-hover",
    "--color-graph-bg",
    "--color-graph-node-default",
    "--color-graph-node-highlight",
    "--color-graph-node-selected",
    "--color-graph-border-default",
    "--color-graph-border-highlight",
    "--color-graph-border-selected",
    "--color-graph-link-default",
    "--color-graph-link-selected",
    "--color-graph-label-bg",
    "--color-graph-label-text",
    "--color-graph-group-border",
    "--color-graph-node-special",
    "--color-graph-border-special",
] as const;

export type ThemeColorVar = typeof THEME_COLOR_VARS[number];

const themeColorVarSet: ReadonlySet<string> = new Set(THEME_COLOR_VARS);

/** Narrows an arbitrary string to one of the theme's declared CSS color variables. */
export function isThemeColorVar(value: string): value is ThemeColorVar {
    return themeColorVarSet.has(value);
}
