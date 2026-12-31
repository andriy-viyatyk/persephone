// Color palette based on VSCode's Monokai theme.
// Copyright (c) Microsoft Corporation. Licensed under MIT.
// https://github.com/microsoft/vscode/blob/main/LICENSE.txt

import { ThemeDefinition } from "./types";

// Monokai palette reference:
// bg:      #272822  bg-light: #3e3d32  highlight: #49483e
// fg:      #f8f8f2  comment:  #75715e
// red:     #f92672  orange:   #fd971f  yellow: #e6db74
// green:   #a6e22e  cyan:     #66d9ef  purple: #ae81ff

export const monokai: ThemeDefinition = {
    id: "monokai",
    name: "Monokai",
    isDark: true,
    colors: {
        // background
        "--color-bg-default": "#272822",
        "--color-bg-dark": "#1e1f1c",
        "--color-bg-light": "#3e3d32",
        "--color-bg-selection": "#49483e",
        "--color-bg-tree-selection": "#49483e",
        "--color-bg-scrollbar": "#3e3d32",
        "--color-bg-scrollbar-thumb": "rgba(121, 121, 121, 0.25)",
        "--color-bg-message": "#3e3d32",
        "--color-bg-overlay": "rgba(0, 0, 0, 0.5)",
        "--color-bg-overlay-hover": "rgba(0, 0, 0, 0.7)",
        "--color-bg-webview": "#ffffff",
        "--color-bg-backdrop": "rgba(0, 0, 0, 0.3)",
        "--color-bg-media-controls": "rgba(0, 0, 0, 0.8)",
        "--color-bg-window-close": "#c42b1c",

        // text
        "--color-text-default": "#f8f8f2",
        "--color-text-dark": "#f8f8f2",
        "--color-text-light": "#75715e",
        "--color-text-selection": "#f8f8f2",
        "--color-text-strong": "#f8f8f0",

        // icon
        "--color-icon-default": "#f8f8f2",
        "--color-icon-dark": "#f8f8f2",
        "--color-icon-light": "#75715e",
        "--color-icon-window-close": "#ffffff",

        // border
        "--color-border-active": "#66d9ef",
        "--color-border-default": "#49483e",
        "--color-border-light": "#3e3d32",

        // shadow
        "--color-shadow-default": "rgba(0, 0, 0, 0.4)",

        // misc
        "--color-misc-blue": "#66d9ef",
        "--color-misc-link": "#afe9f1",
        "--color-misc-green": "#a6e22e",
        "--color-misc-red": "#f92672",
        "--color-misc-yellow": "#e6db74",
        "--color-misc-orange": "#fd971f",

        // error
        "--color-error-text": "#f92672",

        // success
        "--color-success-text": "#a6e22e",

        // primary
        "--color-primary-text": "#66d9ef",

        // warning
        "--color-warning-text": "#fd971f",
        "--color-warning-text-hover": "#fd971f",

        // graph
        "--color-graph-bg": "#272822",
        "--color-graph-node-default": "#66d9ef",
        "--color-graph-node-highlight": "#a6e22e",
        "--color-graph-node-selected": "#f92672",
        "--color-graph-border-default": "#66d9ef",
        "--color-graph-border-highlight": "#a6e22e",
        "--color-graph-border-selected": "#f92672",
        "--color-graph-link-default": "#75715e",
        "--color-graph-link-selected": "#f92672",
        "--color-graph-label-bg": "rgba(73, 72, 62, 0.5)",
        "--color-graph-label-text": "#f8f8f2",
        "--color-graph-group-border": "#3a6ea5",
        "--color-graph-node-special": "#b07ce8",
        "--color-graph-border-special": "#9055c8",
    },
    monaco: {
        base: "vs-dark",
        colors: {
            "editor.background": "#272822",
            "menu.background": "#272822",
            "menu.foreground": "#f8f8f2",
            "menu.selectionBackground": "#49483e",
            "menu.selectionForeground": "#f8f8f2",
            "menu.separatorBackground": "#3e3d32",
            "menu.border": "#3e3d32",
        },
    },
};
