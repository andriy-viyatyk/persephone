// The board's buttons in Persephone's page toolbar.

import { notifyFailure } from "./export.js";
import { t } from "./i18n.js";
import { getImageDimensions, mimeFromDataUrl } from "./image.js";

export function createToolbar({ persephone, sync, exporter, insertImage, theme }) {
    let unsubscribe = () => {};
    // The buttons that need a readable drawing.
    const sceneButtons = ["draw-copy-image", "draw-save", "draw-open-new-tab", "draw-snip"];

    function themeControl() {
        const dark = theme.isDark();
        return {
            id: "draw-theme",
            title: t(dark ? "toolbar.theme.light" : "toolbar.theme.dark"),
            icon: { name: dark ? "sun" : "moon" },
        };
    }

    function controls() {
        return [
            { ...themeControl(), type: "button" },
            {
                id: "draw-copy-image",
                type: "button",
                title: t("toolbar.copyImage"),
                icon: { name: "copy" },
            },
            {
                id: "draw-save",
                type: "menu",
                title: t("toolbar.save"),
                icon: { name: "download" },
                items: [
                    { id: "save-svg", label: t("toolbar.save.svg") },
                    { id: "save-png", label: t("toolbar.save.png") },
                ],
            },
            {
                id: "draw-open-new-tab",
                type: "menu",
                title: t("toolbar.openNewTab"),
                icon: { name: "new-window" },
                items: [
                    { id: "open-svg", label: t("toolbar.openNewTab.svg") },
                    { id: "open-image", label: t("toolbar.openNewTab.image") },
                ],
            },
            {
                id: "draw-snip",
                type: "button",
                title: t("toolbar.snip"),
                icon: { name: "snip" },
            },
        ];
    }

    async function screenSnip() {
        if (!sync.api) return;
        try {
            const dataUrl = await persephone.call("shell.startScreenSnip", { args: [true] });
            if (typeof dataUrl !== "string" || !dataUrl) return;
            const dimensions = await getImageDimensions(dataUrl);
            insertImage(dataUrl, mimeFromDataUrl(dataUrl), dimensions); // the drawing reports the change itself
        } catch (error) {
            notifyFailure(persephone, "errors.screenSnip", error);
        }
    }

    const menuActions = {
        "draw-save": { "save-svg": () => exporter.saveAs("svg"), "save-png": () => exporter.saveAs("png") },
        "draw-open-new-tab": {
            "open-svg": () => exporter.openInNewTab("svg"),
            "open-image": () => exporter.openInNewTab("image"),
        },
    };

    const buttonActions = {
        "draw-theme": () => theme.toggle(),
        "draw-copy-image": () => exporter.copyImage(),
        "draw-snip": screenSnip,
    };

    function handleAction(event) {
        if (!event || typeof event !== "object") return;
        if (event.type === "button") void buttonActions[event.id]?.();
        else if (event.type === "menu") void menuActions[event.id]?.[event.value]?.();
    }

    return {
        attach() {
            persephone.toolbar.set(controls().map((control) =>
                sceneButtons.includes(control.id) ? { ...control, disabled: !!sync.blockedReason } : control));
            unsubscribe = persephone.toolbar.onAction(handleAction);
        },
        showBlocked() {
            persephone.toolbar.update(sceneButtons.map((id) => ({ id, disabled: !!sync.blockedReason })));
        },
        showTheme() {
            persephone.toolbar.update([themeControl()]);
        },
        dispose() {
            unsubscribe();
        },
    };
}
