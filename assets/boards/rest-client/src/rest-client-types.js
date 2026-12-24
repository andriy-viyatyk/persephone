import { t } from "./i18n.js";

/** @typedef {{ key: string, value: string, enabled: boolean }} RestHeader */
/** @typedef {"none" | "form-urlencoded" | "raw" | "binary" | "form-data"} BodyType */
/** @typedef {"plaintext" | "json" | "javascript" | "html" | "xml"} RawLanguage */
/** @typedef {{ key: string, value: string, type: "text" | "file", enabled: boolean }} FormDataEntry */
/** @typedef {{ id: string, name: string, collection: string, method: string, url: string, headers: RestHeader[], body: string, bodyType: BodyType, bodyLanguage: RawLanguage, formData: RestHeader[], binaryFilePath: string, formDataEntries: FormDataEntry[] }} RestRequest */
/** @typedef {{ type: "rest-client", requests: RestRequest[] }} RestClientData */
/** @typedef {{ status: number, statusText: string, headers: RestHeader[], body: string, isBinary?: boolean, contentType?: string }} RestResponse */
/** @typedef {{ response: RestResponse, responseTime: number }} CachedResponse */

export const RAW_LANGUAGES = Object.freeze(["plaintext", "json", "javascript", "html", "xml"]);

/** @param {string} [name] @param {string} [collection] @returns {RestRequest} */
export function createDefaultRequest(name, collection) {
    return {
        id: crypto.randomUUID(),
        name: name || t("request.default.name"),
        collection: collection || "",
        method: "GET",
        url: "",
        headers: [],
        body: "",
        bodyType: "none",
        bodyLanguage: "plaintext",
        formData: [],
        binaryFilePath: "",
        formDataEntries: [],
    };
}

const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);
const isScalar = value => typeof value === "string" || typeof value === "boolean" || Number.isFinite(value);

/**
 * A request with every field, from the file's object. Unknown fields are kept. Throws for a type
 * that cannot be converted without losing data.
 * @param {unknown} raw @param {number} index @returns {RestRequest}
 */
export function normalizeRequest(raw, index) {
    if (!isObject(raw)) throw new Error(t("errors.request.invalid", { index: index + 1 }));
    const fail = field => { throw new Error(t("errors.request.field", { index: index + 1, field })); };
    const text = (source, key, fallback, field = key) => {
        const value = source[key];
        if (value === undefined || value === null) return fallback;
        return isScalar(value) ? String(value) : fail(field);
    };
    const rows = (field, extra) => {
        const value = raw[field];
        if (value === undefined || value === null) return [];
        const list = Array.isArray(value) ? value
            : isObject(value) ? Object.entries(value).map(([key, item]) => (isScalar(item) ? { key, value: item } : fail(field)))
            : fail(field);
        return list.map(row => {
            if (!isObject(row)) fail(field);
            if (row.enabled !== undefined && typeof row.enabled !== "boolean") fail(field);
            return { ...row, key: text(row, "key", "", field), value: text(row, "value", "", field),
                enabled: row.enabled ?? true, ...extra?.(row) };
        });
    };
    const body = text(raw, "body", "");
    return {
        ...raw,
        name: text(raw, "name", ""),
        collection: text(raw, "collection", ""),
        method: text(raw, "method", "") || "GET",
        url: text(raw, "url", ""),
        headers: rows("headers"),
        body,
        bodyType: text(raw, "bodyType", "") || (body ? "raw" : "none"),
        bodyLanguage: text(raw, "bodyLanguage", "") || "plaintext",
        formData: rows("formData"),
        binaryFilePath: text(raw, "binaryFilePath", ""),
        formDataEntries: rows("formDataEntries", row => ({ type: text(row, "type", "text", "formDataEntries") || "text" })),
    };
}
