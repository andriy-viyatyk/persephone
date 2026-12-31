const color = {
    background: {
        default: "var(--color-bg-default)",
        dark: "var(--color-bg-dark)",
        light: "var(--color-bg-light)",
        selection: "var(--color-bg-selection)",
        /** Focused list/tree selected-row background (VS Code `list.activeSelectionBackground`).
         *  Darker than `selection` (the general accent) in themes whose accent is bright. */
        treeSelection: "var(--color-bg-tree-selection)",
        scrollBar: "var(--color-bg-scrollbar)",
        scrollBarThumb: "var(--color-bg-scrollbar-thumb)",
        message: "var(--color-bg-message)",
        overlay: "var(--color-bg-overlay)",
        overlayHover: "var(--color-bg-overlay-hover)",
        backdrop: "var(--color-bg-backdrop)",
        /** Native media control bar behind Chromium's always-white icons; dark in every theme. */
        mediaControls: "var(--color-bg-media-controls)",
        /** Window close button on hover: Windows' fixed title-bar red, the same in every theme. */
        windowClose: "var(--color-bg-window-close)",
        webview: "var(--color-bg-webview)",
    },
    text: {
        default: "var(--color-text-default)",
        dark: "var(--color-text-dark)",
        light: "var(--color-text-light)",
        selection: "var(--color-text-selection)",
        strong: "var(--color-text-strong)",
    },
    icon: {
        default: "var(--color-icon-default)",
        dark: "var(--color-icon-dark)",
        light: "var(--color-icon-light)",
        /** The close glyph on `background.windowClose`. */
        windowClose: "var(--color-icon-window-close)",
    },
    border: {
        active: "var(--color-border-active)",
        default: "var(--color-border-default)",
        light: "var(--color-border-light)",
    },
    shadow: {
        default: "var(--color-shadow-default)",
    },
    misc: {
        blue: "var(--color-misc-blue)",
        link: "var(--color-misc-link)",
        green: "var(--color-misc-green)",
        red: "var(--color-misc-red)",
        yellow: "var(--color-misc-yellow)",
        orange: "var(--color-misc-orange)",
    },
    error: {
        text: "var(--color-error-text)",
    },
    success: {
        text: "var(--color-success-text)",
    },
    primary: {
        text: "var(--color-primary-text)",
    },
    warning: {
        text: "var(--color-warning-text)",
        textHover: "var(--color-warning-text-hover)",
    },
    graph: {
        background: "var(--color-graph-bg)",
        nodeDefault: "var(--color-graph-node-default)",
        nodeHighlight: "var(--color-graph-node-highlight)",
        nodeSelected: "var(--color-graph-node-selected)",
        nodeBorderDefault: "var(--color-graph-border-default)",
        nodeBorderHighlight: "var(--color-graph-border-highlight)",
        nodeBorderSelected: "var(--color-graph-border-selected)",
        linkDefault: "var(--color-graph-link-default)",
        linkSelected: "var(--color-graph-link-selected)",
        labelBackground: "var(--color-graph-label-bg)",
        labelText: "var(--color-graph-label-text)",
        groupBorder: "var(--color-graph-group-border)",
        nodeSpecial: "var(--color-graph-node-special)",
        borderSpecial: "var(--color-graph-border-special)",
    },
};

export default color;
