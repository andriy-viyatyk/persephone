// What an agent sees of an open drawing (`editor.app`).

import { blobToDataUrl, getImageDimensions, mimeFromDataUrl } from "./image.js";

const AI_VISION_MEMBERS = [
    { name: "id", kind: "property", summary: "The concrete current editor id." },
    { name: "name", kind: "property", summary: "The editor's registry display name." },
    { name: "addImage", kind: "method", signature: "addImage(dataUrl: string, options?: { x?: number; y?: number; maxDimension?: number }): Promise<void>", summary: "Insert an image onto the live canvas. Requires the drawing editor to be mounted (editorIsMounted === true)." },
    { name: "exportAsSvg", kind: "method", signature: "exportAsSvg(): Promise<string>", summary: "Export the drawing as SVG markup string." },
    { name: "exportAsPng", kind: "method", signature: "exportAsPng(options?: { scale?: number }): Promise<string>", summary: "Export the drawing as PNG data URL." },
    { name: "elementCount", kind: "property", summary: "Number of elements on the canvas." },
    { name: "contentError", kind: "property", summary: "Why the drawing's content cannot be read, or undefined." },
    { name: "editorIsMounted", kind: "property", summary: "Whether the Excalidraw editor is currently mounted. When true, addImage() works. When false, addImage() throws." },
];

export function createAgentModel({ sync, exporter, insertImage }) {
    const model = {
        aiVision: {
            kind: "DrawEditor",
            summary: "Drawing (Excalidraw) facade.",
            members: AI_VISION_MEMBERS,
            summarize: () => ({
                kind: "DrawEditor",
                id: "excalidraw",
                name: "Excalidraw",
                ...(sync.blockedReason ? {} : { elementCount: model.elementCount }),
                editorIsMounted: model.editorIsMounted,
                contentError: model.contentError,
            }),
        },
        id: "excalidraw",
        name: "Excalidraw",
        get contentError() {
            return sync.blockedReason;
        },
        get elementCount() {
            sync.assertReadable(); // a count of the stale scene would be wrong
            return sync.api?.getSceneElements().length ?? sync.scene.elements.length;
        },
        get editorIsMounted() {
            return sync.api !== null && !sync.blockedReason;
        },
        async addImage(dataUrl, options) {
            sync.assertReadable();
            if (!sync.api) {
                throw new Error(
                    "addImage() requires the drawing editor to be mounted. " +
                    "Use app.pages.addDrawPage(dataUrl) to create a new page with an image instead.",
                );
            }

            const dimensions = await getImageDimensions(dataUrl);
            insertImage(dataUrl, mimeFromDataUrl(dataUrl), dimensions, options);
        },
        async exportAsSvg() {
            return exporter.svgText();
        },
        async exportAsPng(options) {
            const blob = await exporter.pngBlob(options?.scale ?? 2);
            return blobToDataUrl(blob);
        },
    };
    return model;
}
