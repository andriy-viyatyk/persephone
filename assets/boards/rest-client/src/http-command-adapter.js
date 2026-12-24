// The board's request fields <-> the HttpCommand of ../lib/http-command.js, and the texts of its refusals.
import {
    decodeFormFields, encodeFormFields, findHeader, HttpCommandError, parseHttpCommand, writeHttpCommand,
} from "../lib/http-command.js";
import { languageOfContentType } from "./body-rules.js";
import { sentHeaders } from "./header-json.js";
import { t } from "./i18n.js";

const REFUSALS = {
    nul: "errors.copyNul", lineBreak: "errors.copyLineBreak", controlChar: "errors.copyCmdControlChar",
    tooLong: "errors.copyCmdTooLong", fileOrOption: "errors.copyFileOrOption", headerName: "errors.copyHeaderName",
    formName: "errors.copyFormName", filePath: "errors.copyFilePath", headBody: "errors.copyHeadBody",
};

/** The bytes of a form table, or undefined without a named field. Also used by request-execution.js. */
export function formTableBody(rows) {
    const fields = rows.filter(row => row.enabled && row.key.trim()).map(row => ({ key: row.key.trim(), value: row.value }));
    return fields.length ? encodeFormFields(fields) : undefined;
}

/** The headers that are sent, in the shape of lib/http-command.js. Also used by request-execution.js. */
export const commandHeaders = request => sentHeaders(request.headers).map(({ key, value }) => ({ name: key, value }));

const toCommand = request => ({
    method: request.method, url: request.url, headers: commandHeaders(request), body: toBody(request),
});

function toBody(request) {
    if (request.bodyType === "raw" && request.body) return { kind: "text", text: request.body };
    if (request.bodyType === "form-urlencoded") {
        const text = formTableBody(request.formData);
        if (text) return { kind: "text", text };
    }
    if (request.bodyType === "binary" && request.binaryFilePath) return { kind: "file", path: request.binaryFilePath };
    if (request.bodyType === "form-data") {
        const parts = request.formDataEntries.filter(e => e.enabled && e.key.trim()).map(e => (e.type === "file" && e.value
            ? { name: e.key.trim(), value: e.value, isFile: true, contentType: "application/octet-stream" }
            : { name: e.key.trim(), value: e.value, isFile: false }));
        if (parts.length) return { kind: "multipart", parts };
    }
    return { kind: "none" };
}

/** The text of a "Copy as" format. Throws an Error with a translated reason. */
export function copyRequestAs(request, format) {
    try {
        return writeHttpCommand(toCommand(request), format);
    } catch (error) {
        if (!(error instanceof HttpCommandError)) throw error;
        throw new Error(t(REFUSALS[error.code]));
    }
}

/** The fields that a pasted command replaces, or null when the text is not a command. */
export function readPastedRequest(text) {
    const parsed = parseHttpCommand(text);
    if (!parsed) return null;
    const { method, url, headers, body } = parsed.command;
    const ignored = [...parsed.ignored, ...parsed.unreadFiles.map(file => `@${file}`)];
    const contentType = (findHeader(headers, "content-type")?.value ?? "").toLowerCase();
    const changes = {
        method, url, headers: headers.map(h => ({ key: h.name, value: h.value, enabled: true })),
        body: "", bodyType: "none", bodyLanguage: "plaintext", formData: [], formDataEntries: [], binaryFilePath: "",
    };
    const isForm = contentType.includes("x-www-form-urlencoded");
    if (body.kind === "file") {
        Object.assign(changes, { bodyType: "binary", binaryFilePath: body.path });
    } else if (body.kind === "multipart") {
        changes.bodyType = "form-data";
        changes.formDataEntries = body.parts.map(p => ({ key: p.name, value: p.value, type: p.isFile ? "file" : "text", enabled: true }));
        // The table holds no type and no file name; the file's own name is what is sent anyway.
        const differs = p => (p.fileName && !(p.isFile && p.fileName === p.value.split(/[\\/]/).pop()))
            || (p.contentType && !(p.isFile && p.contentType === "application/octet-stream"));
        if (body.parts.some(differs)) ignored.push("-F type=/filename=");
    } else if (body.kind === "text") {
        const fields = isForm ? decodeFormFields(body.text) : null;
        if (fields) Object.assign(changes, { bodyType: "form-urlencoded", formData: fields.map(f => ({ ...f, enabled: true })) });
        else Object.assign(changes, { bodyType: "raw", body: body.text, bodyLanguage: languageOfContentType(contentType) });
    } else if (isForm) {
        changes.bodyType = "form-urlencoded";
    }
    return { changes, ignored };
}
