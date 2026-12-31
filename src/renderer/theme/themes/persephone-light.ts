// Light companion to the Persephone theme: the same icon and banner colors on a pale slate ground.

import { ThemeDefinition } from "./types";

// Persephone Light palette reference:
// bg:       #fbfcfd  bg-dark:  #ecf0f1 (icon petal, Flat UI "clouds")  bg-light: #e3e9ed
// fg:       #2c3e50 (the icon's circle)  fg-light: #5d6d7e  fg-bright:#151f29 (dark theme bg-dark)
// accent:   #1e8449 (the banner's "AI agents" green, deepened to read on white)
// stamens:  #9a6700 / #c0611a (darkened for contrast)  web: #2874a6 (graph nodes), links #1f6fa8
// success:  #4d7c0f (olive, kept apart from the accent)  border: #d0d9e0

export const persephoneLight: ThemeDefinition = {
    id: "persephone-light",
    name: "Persephone Light",
    isDark: false,
    colors: {
        // background
        "--color-bg-default": "#fbfcfd",
        "--color-bg-dark": "#ecf0f1",
        "--color-bg-light": "#e3e9ed",
        "--color-bg-selection": "#1e8449",
        "--color-bg-tree-selection": "#1e8449",
        "--color-bg-scrollbar": "#e3e9ed",
        "--color-bg-scrollbar-thumb": "rgba(44, 62, 80, 0.3)",
        "--color-bg-message": "#e3e9ed",
        "--color-bg-overlay": "rgba(255, 255, 255, 0.8)",
        "--color-bg-overlay-hover": "rgba(255, 255, 255, 0.9)",
        "--color-bg-webview": "#ffffff",
        "--color-bg-backdrop": "rgba(0, 0, 0, 0.3)",
        "--color-bg-media-controls": "rgba(0, 0, 0, 0.8)",
        "--color-bg-window-close": "#c42b1c",

        // text
        "--color-text-default": "#2c3e50",
        "--color-text-dark": "#2c3e50",
        "--color-text-light": "#5d6d7e",
        "--color-text-selection": "#ffffff",
        "--color-text-strong": "#151f29",

        // icon
        "--color-icon-default": "#2c3e50",
        "--color-icon-dark": "#2c3e50",
        "--color-icon-light": "#5d6d7e",
        "--color-icon-window-close": "#ffffff",

        // border
        "--color-border-active": "#1e8449",
        "--color-border-default": "#d0d9e0",
        "--color-border-light": "#e6ecf0",

        // shadow
        "--color-shadow-default": "rgba(21, 31, 41, 0.16)",

        // misc
        // misc.blue is the app-wide accent, so it takes the accent green (see persephone.ts).
        "--color-misc-blue": "#1e8449",
        // Links stay blue, as everywhere else: the banner's "Web pages" blue, darkened for white.
        "--color-misc-link": "#1f6fa8",
        "--color-misc-green": "#4d7c0f",
        "--color-misc-red": "#c0392b",
        "--color-misc-yellow": "#9a6700",
        "--color-misc-orange": "#c0611a",

        // error
        "--color-error-text": "#c0392b",

        // success
        "--color-success-text": "#4d7c0f",

        // primary
        "--color-primary-text": "#1e8449",

        // warning
        "--color-warning-text": "#9a6700",
        "--color-warning-text-hover": "#7d5200",

        // graph
        "--color-graph-bg": "#fbfcfd",
        "--color-graph-node-default": "#2874a6",
        "--color-graph-node-highlight": "#1e8449",
        "--color-graph-node-selected": "#c0611a",
        "--color-graph-border-default": "#2874a6",
        "--color-graph-border-highlight": "#145a32",
        "--color-graph-border-selected": "#c0611a",
        "--color-graph-link-default": "#aab7c4",
        "--color-graph-link-selected": "#c0611a",
        "--color-graph-label-bg": "rgba(227, 233, 237, 0.85)",
        "--color-graph-label-text": "#2c3e50",
        "--color-graph-group-border": "#1e8449",
        "--color-graph-node-special": "#7c3aed",
        "--color-graph-border-special": "#6d28d9",
    },
    monaco: {
        base: "vs",
        colors: {
            "editor.background": "#fbfcfd",
            "menu.background": "#fbfcfd",
            "menu.foreground": "#2c3e50",
            "menu.selectionBackground": "#1e8449",
            "menu.selectionForeground": "#ffffff",
            "menu.separatorBackground": "#d0d9e0",
            "menu.border": "#c5d0d8",
        },
    },
};
