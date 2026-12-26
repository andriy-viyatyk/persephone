// The capability requests this board serves: image.edit and diagram.edit.

import { getImageDimensions, mimeFromDataUrl } from "./image.js";

function isPositiveDimension(value) {
    return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function objectPayload(intent, capability) {
    const payload = intent.payload;
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
        throw new TypeError(`${capability} expects an object payload.`);
    }
    return payload;
}

function requiredText(payload, key, capability) {
    if (typeof payload[key] !== "string" || !payload[key].trim()) {
        throw new TypeError(`${capability} expects a non-empty string ${key}.`);
    }
    return payload[key];
}

export function createIntentHandler({ sync, insertImage, converters }) {
    const { convertToExcalidrawElements, parseMermaidToExcalidraw, FONT_FAMILY } = converters;

    async function handleImageIntent(intent) {
        const payload = objectPayload(intent, "image.edit");
        const dataUrl = requiredText(payload, "dataUrl", "image.edit");
        requiredText(payload, "title", "image.edit");
        const suppliedMime = payload.mimeType;
        if (suppliedMime !== undefined
            && (typeof suppliedMime !== "string" || !suppliedMime.trim())) {
            throw new TypeError("image.edit expects mimeType to be a non-empty string.");
        }
        const hasWidth = payload.naturalWidth !== undefined;
        const hasHeight = payload.naturalHeight !== undefined;
        if (hasWidth !== hasHeight
            || (hasWidth && (!isPositiveDimension(payload.naturalWidth)
                || !isPositiveDimension(payload.naturalHeight)))) {
            throw new TypeError("image.edit expects positive naturalWidth and naturalHeight together.");
        }
        await sync.ready;
        const dimensions = hasWidth
            ? { width: payload.naturalWidth, height: payload.naturalHeight }
            : await getImageDimensions(dataUrl);
        insertImage(dataUrl, suppliedMime?.trim() || mimeFromDataUrl(dataUrl), dimensions);
        sync.writeNow();
        intent.resolve({});
    }

    async function handleDiagramIntent(intent) {
        const payload = objectPayload(intent, "diagram.edit");
        const source = requiredText(payload, "source", "diagram.edit");
        requiredText(payload, "title", "diagram.edit");
        let conversion;
        try {
            const converted = await parseMermaidToExcalidraw(source, {
                themeVariables: { fontSize: "16px" },
            });
            const skeleton = converted.elements || [];
            for (const element of skeleton) {
                if (element.type === "text") element.fontFamily = FONT_FAMILY.Helvetica;
                if (element.label) element.label.fontFamily = FONT_FAMILY.Helvetica;
            }
            const elements = convertToExcalidrawElements(skeleton);
            conversion = {
                elements,
                files: converted.files || {},
                imageOnly: elements.length > 0 && elements.every((element) => element.type === "image"),
            };
        } catch (error) {
            const message = typeof error === "string"
                ? error
                : error && typeof error === "object" && typeof error.message === "string"
                    ? error.message
                    : "Failed to convert Mermaid diagram.";
            intent.resolve({ status: "conversion-failed", message }, { discardPage: true });
            return;
        }
        await sync.ready;
        sync.assertReadable();
        const api = sync.api;
        api.addFiles(Object.values(conversion.files));
        api.updateScene({
            elements: [...api.getSceneElements(), ...conversion.elements],
            appState: {
                ...api.getAppState(),
                currentItemFontFamily: FONT_FAMILY.Helvetica,
            },
        });
        sync.writeNow();
        intent.resolve({ status: "opened", imageOnly: conversion.imageOnly });
    }

    return async function handleIntent(intent) {
        if (intent.version !== undefined && intent.version !== 1) {
            throw new Error(`Unsupported capability intent version: ${intent.version}.`);
        }
        if (intent.id === "image.edit") return handleImageIntent(intent);
        if (intent.id === "diagram.edit") return handleDiagramIntent(intent);
        throw new Error(`Unsupported capability intent: ${intent.id}.`);
    };
}
