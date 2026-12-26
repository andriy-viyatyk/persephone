// The one owner of "what is a readable drawing": the first content and every content from outside go through it.

import { t } from "./i18n.js";
import { errorMessage } from "./image.js";

const EMPTY_DOCUMENT = { elements: [] };

const isPlainObject = (value) => !!value && typeof value === "object" && !Array.isArray(value);

export function createSceneReader({ restore, restoreElements, isInvisiblySmallElement, convertToExcalidrawElements }) {
    const SCENE_RESTORE = { repairBindings: true }; // what Excalidraw does with initialData

    // Restore drops a text without a size.
    function completeText(element) {
        if (element.type !== "text" || element.isDeleted || !String(element.text ?? "").trim()) return element;
        if (element.width > 0 && element.height > 0) return element;
        const [measured] = convertToExcalidrawElements([structuredClone(element)], { regenerateIds: false });
        return { ...element, width: measured.width, height: measured.height };
    }

    // Dropped by restore although the user made it: not deleted, not Excalidraw's own "selection", not invisibly small.
    const isLost = (element) => !element.isDeleted && element.type !== "selection"
        && restoreElements(restoreElements([element], null), null).length === 0 && !isInvisiblySmallElement(element);

    // Restore drops a shape without a size too; that is another reason than an unknown type.
    const hasSize = ({ width, height }) => Number.isFinite(width) && Number.isFinite(height);

    // The parsed document, or why it is not a drawing.
    function parse(text) {
        const source = String(text ?? "").replace(/^\uFEFF/, "");
        if (!source.trim()) return { data: EMPTY_DOCUMENT };
        let data;
        try {
            data = JSON.parse(source);
        } catch (error) {
            return { error: t("error.json", { error: errorMessage(error) }) };
        }
        if (!isPlainObject(data)) return { error: t("error.notDrawing") };
        if (data.type !== undefined && data.type !== "excalidraw") {
            return { error: t("error.type", { type: String(data.type) }) };
        }
        if (!Array.isArray(data.elements)) return { error: t("error.noElements") };
        const { appState, files } = data;
        if ((appState != null && !isPlainObject(appState))
            || (files != null && !(isPlainObject(files) && Object.values(files).every(isPlainObject)))) {
            return { error: t("error.notDrawing") };
        }
        return { data };
    }

    return function readScene(text) {
        const { data, error } = parse(text);
        if (error) return { error };
        try {
            const elements = data.elements.map(completeText); // a null entry throws here
            const once = restore(
                { elements, appState: data.appState ?? {}, files: data.files ?? {} }, null, null, SCENE_RESTORE,
            );
            // Twice: restore is not a fixed point (it drops a shape without a size only then), and Excalidraw
            // restores what it is given.
            const scene = restore(once, null, null, SCENE_RESTORE);
            // Element by element only when something is missing: a large drawing is not restored one by one at
            // every opening.
            const lost = scene.elements.length < elements.length && elements.find(isLost);
            if (lost && !hasSize(lost)) throw new Error(`${lost.type} "${lost.id}": no width or height`);
            if (lost) return { error: t("error.unknownElement", { type: String(lost.type) }) };
            return { scene };
        } catch (failure) {
            return { error: t("error.damaged", { error: errorMessage(failure) }) };
        }
    };
}
