// The request headers as a JSON object, and the text of that view while it does not parse.
import { t } from "./i18n.js";

/** Name to value; a repeated name becomes an array. Used for the JSON view and every "Copy headers". */
export function headersObject(rows) {
    const grouped = new Map();
    for (const { key, value } of rows) {
        grouped.set(key, grouped.has(key) ? [grouped.get(key)].flat().concat(value) : value);
    }
    return Object.fromEntries(grouped);
}

/** The request headers that are sent. */
export const sentHeaders = rows => rows.filter(row => row.enabled && row.key.trim())
    .map(row => ({ key: row.key.trim(), value: row.value }));

/** The text of the JSON view: the enabled rows. Disabled rows are not shown and not touched. */
export const formatHeaders = rows =>
    JSON.stringify(headersObject(rows.filter(row => row.enabled && (row.key || row.value))), null, 2);

/** Rows of a JSON text. Throws with a message for text that is not such an object. */
export function parseHeaders(text) {
    let parsed;
    try { parsed = JSON.parse(text); }
    catch { throw new Error(t("request.headers.json.invalidBeforeTable")); }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error(t("request.headers.json.objectError"));
    }
    return Object.entries(parsed).flatMap(([key, value]) => [value].flat().map(item => {
        if (!["string", "number", "boolean"].includes(typeof item)) {
            throw new Error(t("request.headers.json.valueError"));
        }
        return { key, value: String(item), enabled: true };
    }));
}

/** The new enabled rows, with every disabled row kept at its old position. */
export function mergeHeaders(previous, rows) {
    const merged = [...rows];
    previous.forEach((row, index) => {
        if (!row.enabled) merged.splice(Math.min(index, merged.length), 0, row);
    });
    return merged;
}

/** The text that does not parse, per request id. */
export class HeaderDrafts {
    #drafts = new Map();
    get(id) { return this.#drafts.get(id); }
    has(id) { return this.#drafts.has(id); }
    set(id, text, message) { this.#drafts.set(id, { text, message }); }
    delete(id) { this.#drafts.delete(id); }
    prune(ids) {
        for (const id of this.#drafts.keys()) if (!ids.has(id)) this.#drafts.delete(id);
    }
}
