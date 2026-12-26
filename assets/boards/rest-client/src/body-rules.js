// What a body type and a method ask of a request. Applied by RestClientModel; no view or agent member repeats them.
import { CONTENT_TYPES } from "./http-constants.js";

const FIXED_TYPES = { "form-urlencoded": "application/x-www-form-urlencoded", binary: "application/octet-stream" };

/** The Content-Type a body type needs, or undefined when it needs none. */
export const contentTypeForBody = (bodyType, language) =>
    bodyType === "raw" ? CONTENT_TYPES[language] || "text/plain" : FIXED_TYPES[bodyType];

/** A copy of the header rows with Content-Type set and enabled. */
export function withContentType(headers, value) {
    const next = headers.map(row => ({ ...row }));
    const existing = next.find(row => row.key.trim().toLowerCase() === "content-type");
    if (existing) Object.assign(existing, { value, enabled: true });
    else next.push({ key: "Content-Type", value, enabled: true });
    return next;
}

/** GET and HEAD have no body; another method turns "none" into "raw". */
export const bodyTypeForMethod = (request, method) =>
    method === "GET" || method === "HEAD" ? "none" : request.bodyType === "none" ? "raw" : request.bodyType;

export function languageOfContentType(contentType = "") {
    const value = contentType.toLowerCase();
    return ["json", "javascript", "html", "xml"].find(language => value.includes(language)) ?? "plaintext";
}
