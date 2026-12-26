// The file name that Save suggests for a response.
import { kindOfType, mediaType } from "./response-body.js";

const MAX_LENGTH = 150;
const SERVER_SCRIPT = /\.(php|asp|aspx|ashx|jsp|cgi|do)$/i;
const DEVICE_NAME = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;

const EXTENSIONS = {
    "application/json": "json", "text/json": "json", "text/html": "html", "application/xhtml+xml": "html",
    "application/xml": "xml", "text/xml": "xml", "application/javascript": "js", "text/javascript": "js",
    "text/css": "css", "application/yaml": "yaml", "application/x-yaml": "yaml", "text/yaml": "yaml",
    "text/plain": "txt", "text/csv": "csv", "image/svg+xml": "svg", "image/png": "png", "image/jpeg": "jpg",
    "image/gif": "gif", "image/webp": "webp", "application/pdf": "pdf", "application/zip": "zip",
    "application/x-zip-compressed": "zip", "application/gzip": "gz", "application/x-gzip": "gz",
    "application/x-tar": "tar", "application/x-7z-compressed": "7z", "application/msword": "doc",
    "application/vnd.ms-excel": "xls", "application/vnd.ms-powerpoint": "ppt",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
    "application/vnd.oasis.opendocument.text": "odt", "application/vnd.oasis.opendocument.spreadsheet": "ods",
    "application/vnd.oasis.opendocument.presentation": "odp", "font/woff": "woff", "font/woff2": "woff2",
    "font/ttf": "ttf", "application/wasm": "wasm", "audio/mpeg": "mp3", "video/mp4": "mp4",
};

function decoded(text) {
    try { return decodeURIComponent(text); }
    catch { return text; }
}

function dispositionName(disposition = "") {
    const extended = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(disposition)?.[1];
    if (extended) return decoded(extended.trim());
    const plain = /filename\s*=\s*(?:"([^"]*)"|([^;]+))/i.exec(disposition);
    return plain ? (plain[1] ?? plain[2]).trim() : "";
}

function urlName(url = "") {
    try { return decoded(new URL(url).pathname.split("/").filter(Boolean).at(-1) ?? ""); }
    catch { return ""; }
}

/** A name that the file system takes: no folder, no reserved character or device name, not too long. */
function safeName(name) {
    let safe = name.split(/[\\/]/).at(-1)
        .replace(/[<>:"|?*\u0000-\u001f\u007f]/g, "_")
        .replace(/^[. ]+|[. ]+$/g, "");
    if (DEVICE_NAME.test(safe)) safe = `_${safe}`;
    if (safe.length > MAX_LENGTH) {
        const dot = safe.lastIndexOf(".");
        const extension = dot > 0 && safe.length - dot <= 16 ? safe.slice(dot) : "";
        safe = safe.slice(0, MAX_LENGTH - extension.length) + extension;
    }
    return safe;
}

function extensionOfType(contentType) {
    const type = mediaType(contentType);
    if (EXTENSIONS[type]) return EXTENSIONS[type];
    if (type.endsWith("+json")) return "json";
    if (type.endsWith("+xml")) return "xml";
    return kindOfType(type) === "text" ? "txt" : "bin";
}

export function suggestFileName({ url, disposition, contentType } = {}) {
    const declared = dispositionName(disposition ?? "");
    let name = safeName(declared || urlName(url)) || "response";
    // "export.php" names the script that wrote the response, not the file.
    if (!declared) name = name.replace(SERVER_SCRIPT, "") || "response";
    return /.\.[^.]+$/.test(name) ? name : `${name}.${extensionOfType(contentType)}`;
}
