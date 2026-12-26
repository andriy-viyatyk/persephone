// The drawing as SVG or PNG: to the clipboard, a file or a new tab.

import { t } from "./i18n.js";
import { blobToDataUrl, errorMessage } from "./image.js";

export function notifyFailure(persephone, key, error) {
    const code = error && typeof error === "object" && typeof error.code === "string"
        ? `${error.code}: `
        : "";
    persephone.notify(t(key, { error: `${code}${errorMessage(error)}` }), "error");
}

export function createExporter({ persephone, sync, isDark, exportToSvg, exportToBlob }) {
    function hasExportableElements() {
        if (!sync.api || sync.api.getSceneElements().length === 0) {
            if (sync.api) {
                persephone.notify(t("export.nothing"), "warning");
            }
            return false;
        }
        return true;
    }

    async function svgText() {
        sync.assertReadable();
        const scene = sync.current();
        const svg = await exportToSvg({
            elements: scene.elements,
            appState: {
                ...scene.appState,
                exportBackground: true,
                exportWithDarkMode: isDark(),
            },
            files: scene.files,
        });
        sync.assertReadable();
        return svg.outerHTML;
    }

    async function pngBlob(scale = 2) {
        sync.assertReadable();
        const scene = sync.current();
        const blob = await exportToBlob({
            elements: scene.elements,
            appState: {
                ...scene.appState,
                exportBackground: true,
                exportWithDarkMode: isDark(),
                exportScale: scale,
            },
            files: scene.files,
            mimeType: "image/png",
        });
        sync.assertReadable();
        return blob;
    }

    async function defaultName(extension) {
        try {
            const filePath = await persephone.getFilePath();
            if (typeof filePath === "string" && filePath.trim() !== "") {
                const fileName = filePath.replace(/^.*[\\/]/, "").replace(/\.excalidraw$/i, "");
                if (fileName) return `${fileName}.${extension}`;
            }
        } catch (error) {
            persephone.notify(t("errors.filePath", { error: errorMessage(error) }), "warning");
        }
        return `${t("export.defaultName")}.${extension}`;
    }

    async function copyImage() {
        if (!sync.api || !hasExportableElements()) return;
        try {
            const blob = await pngBlob();
            // Not `navigator.clipboard`: the click that got us here landed on
            // Persephone's toolbar, so this frame's document is not focused and the
            // write would reject with "Document is not focused".
            await persephone.clipboard.writeImage(await blob.arrayBuffer());
        } catch (error) {
            notifyFailure(persephone, "errors.copyImage", error);
        }
    }

    // format: "svg" | "png"
    async function saveAs(format) {
        if (!sync.api || !hasExportableElements()) return;
        try {
            const content = format === "svg" ? await svgText() : await pngBlob();
            const savePath = await persephone.saveFileDialog({
                title: t(`toolbar.save.${format}`),
                defaultPath: await defaultName(format),
                filters: [{ name: format.toUpperCase(), extensions: [format] }],
            });
            if (!savePath) return;
            if (format === "svg") {
                await persephone.writeFile(savePath, content);
            } else {
                const bytes = new Uint8Array(await content.arrayBuffer());
                await persephone.writeFile(savePath, bytes, { encoding: "binary" });
            }
        } catch (error) {
            notifyFailure(persephone, "errors.export", error);
        }
    }

    // kind: "svg" | "image"
    async function openInNewTab(kind) {
        if (!sync.api || !hasExportableElements()) return;
        try {
            if (kind === "svg") {
                const content = await svgText();
                await persephone.capabilities.invoke("content.view", {
                    representation: "svg",
                    content,
                    language: "xml",
                    title: await defaultName("svg"),
                });
            } else {
                const dataUrl = await blobToDataUrl(await pngBlob());
                persephone.openRawLink(dataUrl, { editor: "image-view" });
            }
        } catch (error) {
            notifyFailure(persephone, "errors.export", error);
        }
    }

    return { svgText, pngBlob, copyImage, saveAs, openInNewTab };
}
