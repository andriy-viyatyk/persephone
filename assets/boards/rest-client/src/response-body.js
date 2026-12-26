// Whether a response is text or binary, how its text is decoded, and which bytes Save writes.

const encoder = new TextEncoder();

const set = list => new Set(list.split(" "));
const TEXT_APPLICATION = set("json xml javascript x-javascript ecmascript yaml x-yaml toml sql graphql x-ndjson ndjson jsonl x-www-form-urlencoded");
const BINARY_APPLICATION = set("octet-stream pdf zip x-zip-compressed gzip x-gzip x-tar x-7z-compressed x-rar-compressed vnd.rar x-bzip2 wasm msword vnd.ms-excel vnd.ms-powerpoint protobuf x-protobuf vnd.google.protobuf");
const BINARY_PREFIXES = ["image/", "audio/", "video/", "font/",
    "application/vnd.openxmlformats-officedocument.", "application/vnd.oasis.opendocument."];

/** The type of a `Content-Type` without its parameters, in lower case. */
export const mediaType = (contentType = "") => contentType.split(";")[0].trim().toLowerCase();

/** "text" or "binary" by the declared type, or undefined when the type does not say. */
export function kindOfType(type) {
    const [group, subtype = ""] = type.split("/");
    const application = group === "application";
    if (group === "text" || /\+(json|xml)$/.test(type) || (application && TEXT_APPLICATION.has(subtype))) return "text";
    if (BINARY_PREFIXES.some(prefix => type.startsWith(prefix)) || (application && BINARY_APPLICATION.has(subtype))) return "binary";
    return undefined;
}

function bomCharset(bytes) {
    if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return "utf-8";
    if (bytes[0] === 0xff && bytes[1] === 0xfe) return "utf-16le";
    if (bytes[0] === 0xfe && bytes[1] === 0xff) return "utf-16be";
    return undefined;
}

const declaredCharset = contentType => /;\s*charset\s*=\s*"?([^";\s]+)/i.exec(contentType)?.[1].toLowerCase();

/** A label that `TextDecoder` does not know falls back to UTF-8. */
function decode(bytes, charset, fatal) {
    let decoder;
    try { decoder = new TextDecoder(charset || "utf-8", { fatal }); }
    catch { decoder = new TextDecoder("utf-8", { fatal }); }
    return decoder.decode(bytes);
}

/** The text of bytes whose type is unknown, or undefined when they are not text. */
function sniffText(bytes, charset) {
    if (!charset?.startsWith("utf-16") && bytes.includes(0)) return undefined;
    try { return decode(bytes, charset, true); }
    catch { return undefined; }
}

function sameBytes(a, b) {
    if (a.length !== b.length) return false;
    // A plain loop: a response can be large.
    for (let index = 0; index < a.length; index++) if (a[index] !== b[index]) return false;
    return true;
}

export function base64ToBytes(value) {
    const binary = atob(value);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return bytes;
}

function bytesToBase64(bytes) {
    let binary = "";
    const chunkSize = 0x8000;
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + chunkSize, bytes.length)));
    }
    return btoa(binary);
}

/** The body fields of a response: text in `body`, or base64 of a binary one. */
export function readResponseBody(buffer, contentType = "") {
    const bytes = new Uint8Array(buffer);
    const byteLength = bytes.byteLength;
    const charset = bomCharset(bytes) ?? declaredCharset(contentType);
    const kind = kindOfType(mediaType(contentType));
    const text = kind === "text" ? decode(bytes, charset, false)
        : kind === "binary" ? undefined : sniffText(bytes, charset);
    if (text === undefined) return { isBinary: true, body: bytesToBase64(bytes), byteLength };
    // The received bytes are kept when the text does not give them back (another charset, a BOM).
    const exact = sameBytes(encoder.encode(text), bytes);
    return { isBinary: false, body: text, byteLength, ...(exact ? {} : { bytes }) };
}

/** What Save writes. */
export const responseBytes = response => (response.isBinary
    ? base64ToBytes(response.body) : response.bytes ?? encoder.encode(response.body));
