import { MAX_REQUEST_BODY_BYTES } from "./http-constants.js";
import { readResponseBody } from "./response-body.js";
import { suggestFileName } from "./response-file.js";
import { t } from "./i18n.js";
import { headerRecord } from "../lib/http-command.js";
import { commandHeaders, formTableBody } from "./http-command-adapter.js";

const encoder = new TextEncoder();

function filenameFromPath(path) { return path.split(/[\\/]/).at(-1) || "upload.bin"; }

/** As browsers write a name between the quotes of Content-Disposition. */
const quotedName = value => value.replace(/"/g, "%22").replace(/\r/g, "%0D").replace(/\n/g, "%0A");

function appendChunk(chunks, chunk, size) {
    const nextSize = size + chunk.byteLength;
    if (nextSize > MAX_REQUEST_BODY_BYTES) throw new Error(t("errors.requestBodyLimit"));
    chunks.push(chunk);
    return nextSize;
}

async function buildBody(request, headers) {
    if (request.bodyType === "raw") return request.body || undefined;
    if (request.bodyType === "form-urlencoded") {
        return formTableBody(request.formData);
    }
    if (request.bodyType === "binary") {
        if (!request.binaryFilePath) return undefined;
        const bytes = await persephone.readFile(request.binaryFilePath, { encoding: "binary" });
        if (!(bytes instanceof Uint8Array)) throw new Error(t("errors.fileBridgeBinary"));
        if (bytes.byteLength > MAX_REQUEST_BODY_BYTES) throw new Error(t("errors.requestBodyLimit"));
        return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    }
    if (request.bodyType !== "form-data") return undefined;

    const boundary = `----FormBoundary${crypto.randomUUID().replace(/-/g, "")}`;
    const chunks = [];
    let size = 0;
    for (const entry of request.formDataEntries.filter(row => row.enabled && row.key.trim())) {
        const key = quotedName(entry.key.trim());
        size = appendChunk(chunks, encoder.encode(`--${boundary}\r\n`), size);
        if (entry.type === "file" && entry.value) {
            const bytes = await persephone.readFile(entry.value, { encoding: "binary" });
            if (!(bytes instanceof Uint8Array)) throw new Error(t("errors.fileBridgeBinary"));
            // Check each file immediately after readFile; the bridge has no size-query operation.
            if (bytes.byteLength > MAX_REQUEST_BODY_BYTES) throw new Error(t("errors.requestBodyLimit"));
            size = appendChunk(chunks, encoder.encode(`Content-Disposition: form-data; name="${key}"; filename="${quotedName(filenameFromPath(entry.value))}"\r\nContent-Type: application/octet-stream\r\n\r\n`), size);
            size = appendChunk(chunks, bytes, size);
            size = appendChunk(chunks, encoder.encode("\r\n"), size);
        } else {
            size = appendChunk(chunks, encoder.encode(`Content-Disposition: form-data; name="${key}"\r\n\r\n${entry.value}\r\n`), size);
        }
    }
    size = appendChunk(chunks, encoder.encode(`--${boundary}--\r\n`), size);
    headers["Content-Type"] = `multipart/form-data; boundary=${boundary}`;
    return new Blob(chunks).arrayBuffer();
}

export async function executeRequest(request, signal) {
    const started = Date.now();
    try {
        // Equal names are joined, so that Send gives the server what a copied command does.
        const headers = headerRecord(commandHeaders(request));
        const body = await buildBody(request, headers);
        const response = await persephone.fetch(request.url, {
            method: request.method, headers, ...(body === undefined ? {} : { body }), timeout: 30000,
            maxRedirects: 10, rejectUnauthorized: true, signal,
        });
        const responseHeaders = [];
        response.headers.forEach((value, key) => responseHeaders.push({ key, value, enabled: true }));
        const contentType = response.headers.get("content-type") || "";
        const content = readResponseBody(await response.arrayBuffer(), contentType);
        const fileName = suggestFileName({ url: request.url, disposition: response.headers.get("content-disposition"), contentType });
        return {
            response: { status: response.status, statusText: response.statusText, headers: responseHeaders, contentType, fileName, ...content },
            responseTime: Date.now() - started,
        };
    } catch (error) {
        const [statusText, body] = signal?.aborted
            ? [t("response.status.cancelled"), t("response.cancelled")]
            : [t("response.status.error"), error?.message || t("errors.send")];
        return {
            response: { status: 0, statusText, headers: [], body },
            responseTime: Date.now() - started,
        };
    }
}
