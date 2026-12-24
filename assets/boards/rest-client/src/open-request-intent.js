// The request that an `http.request.open` intent asks for.
import { languageOfContentType } from "./body-rules.js";
import { createDefaultRequest } from "./rest-client-types.js";
import { t } from "./i18n.js";

/** Throws for an intent this board does not take. */
export function requestFromIntent(intent) {
    if (!intent || intent.id !== "http.request.open" || intent.version !== 1) {
        throw new Error("Unsupported REST Client capability request.");
    }
    const payload = intent.payload;
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
        throw new Error("http.request.open expects an object payload.");
    }
    if (typeof payload.url !== "string" || !payload.url.trim()) {
        throw new Error("http.request.open requires a non-empty url string.");
    }
    if (payload.method !== undefined && typeof payload.method !== "string") {
        throw new Error("http.request.open method must be a string.");
    }
    if (payload.headers !== undefined && (
        !payload.headers || typeof payload.headers !== "object" || Array.isArray(payload.headers)
    )) {
        throw new Error("http.request.open headers must be an object of string values.");
    }
    if (payload.body !== undefined && typeof payload.body !== "string") {
        throw new Error("http.request.open body must be a string.");
    }
    if (payload.title !== undefined && typeof payload.title !== "string") {
        throw new Error("http.request.open title must be a string.");
    }
    for (const [key, value] of Object.entries(payload.headers ?? {})) {
        if (typeof value !== "string") {
            throw new Error(`http.request.open header ${key} must have a string value.`);
        }
    }

    const request = createDefaultRequest(requestName(payload.url));
    request.url = payload.url;
    if (payload.method) request.method = payload.method;
    if (payload.headers) {
        request.headers = Object.entries(payload.headers).map(([key, value]) => ({ key, value, enabled: true }));
    }
    if (payload.body) {
        request.body = payload.body;
        request.bodyType = "raw";
        request.bodyLanguage = languageOfContentType(
            payload.headers?.["Content-Type"] || payload.headers?.["content-type"]);
    }
    return request;
}

function requestName(url) {
    try {
        const parsed = new URL(url);
        const segments = parsed.pathname.split("/").filter(Boolean);
        return segments.length > 0 ? segments[segments.length - 1] : parsed.hostname;
    } catch {
        return t("request.default.name");
    }
}
