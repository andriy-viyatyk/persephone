// Color palette based on VSCode's Solarized Light theme.
// Copyright (c) Microsoft Corporation. Licensed under MIT.
// https://github.com/microsoft/vscode/blob/main/LICENSE.txt

import { ThemeDefinition } from "./types";

// Solarized Light palette reference:
// base3:  #fdf6e3  base2:  #eee8d5  base1:  #93a1a1  base0:  #839496
// base00: #657b83  base01: #586e75  base02: #073642  base03: #002b36
// yellow: #b58900  orange: #cb4b16  red:    #dc322f  magenta:#d33682
// violet: #6c71c4  blue:   #268bd2  cyan:   #2aa198  green:  #859900

export const solarizedLight: ThemeDefinition = {
    id: "solarized-light",
    name: "Solarized Light",
    isDark: false,
    colors: {
        // background
        "--color-bg-default": "#FDF6E3",
        "--color-bg-dark": "#EEE8D5",
        "--color-bg-light": "#DDD6C1",
        "--color-bg-selection": "#DFCA88",
        "--color-bg-tree-selection": "#DFCA88",
        "--color-bg-scrollbar": "#DDD6C1",
        "--color-bg-scrollbar-thumb": "rgba(101, 123, 131, 0.3)",
        "--color-bg-message": "#DDD6C1",
        "--color-bg-overlay": "rgba(253, 246, 227, 0.8)",
        "--color-bg-overlay-hover": "rgba(253, 246, 227, 0.9)",
        "--color-bg-webview": "#ffffff",
        "--color-bg-backdrop": "rgba(0, 0, 0, 0.3)",
        "--color-bg-media-controls": "rgba(0, 0, 0, 0.8)",
        "--color-bg-window-close": "#c42b1c",

        // text
        "--color-text-default": "#657B83",
        "--color-text-dark": "#586E75",
        "--color-text-light": "#93A1A1",
        "--color-text-selection": "#073642",
        "--color-text-strong": "#073642",

        // icon
        "--color-icon-default": "#657B83",
        "--color-icon-dark": "#586E75",
        "--color-icon-light": "#93A1A1",
        "--color-icon-window-close": "#ffffff",

        // border
        "--color-border-active": "#b49471",
        "--color-border-default": "#D3CDB8",
        "--color-border-light": "#E8E2CF",

        // shadow
        "--color-shadow-default": "rgba(0, 0, 0, 0.12)",

        // misc
        "--color-misc-blue": "#268bd2",
        "--color-misc-link": "#4683ab",
        "--color-misc-green": "#859900",
        "--color-misc-red": "#dc322f",
        "--color-misc-yellow": "#b58900",
        "--color-misc-orange": "#cb4b16",

        // error
        "--color-error-text": "#dc322f",

        // success
        "--color-success-text": "#859900",

        // primary
        "--color-primary-text": "#268bd2",

        // warning
        "--color-warning-text": "#b58900",
        "--color-warning-text-hover": "#a07800",

        // graph
        "--color-graph-bg": "#FDF6E3",
        "--color-graph-node-default": "#268bd2",
        "--color-graph-node-highlight": "#859900",
        "--color-graph-node-selected": "#d33682",
        "--color-graph-border-default": "#268bd2",
        "--color-graph-border-highlight": "#859900",
        "--color-graph-border-selected": "#d33682",
        "--color-graph-link-default": "#93A1A1",
        "--color-graph-link-selected": "#d33682",
        "--color-graph-label-bg": "rgba(238, 232, 213, 0.85)",
        "--color-graph-label-text": "#657B83",
        "--color-graph-group-border": "#2a5a8a",
        "--color-graph-node-special": "#7c3aed",
        "--color-graph-border-special": "#6d28d9",
    },
    monaco: {
        base: "vs",
        colors: {
            "editor.background": "#FDF6E3",
            "menu.background": "#FDF6E3",
            "menu.foreground": "#657B83",
            "menu.selectionBackground": "#DDD6C1",
            "menu.selectionForeground": "#586E75",
            "menu.separatorBackground": "#D3CDB8",
            "menu.border": "#D3CDB8",
        },
    },
};
