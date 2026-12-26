// A cURL or fetch command as the app sends it at once. A local file is never read here.
import { findHeader, headerRecord, parseHttpCommand, type HttpCommand, type HttpPart } from "../../../shared/http-command/http-command";

export interface ParsedHttpRequest {
    url: string;
    method: string;
    headers: Record<string, string>;
    body: string;
}

export type HttpRequestRead = { kind: "request"; request: ParsedHttpRequest } | { kind: "needsFile"; file: string };

/** null: not a command, or one that cannot be read. */
export function readHttpRequest(text: string): HttpRequestRead | null {
    const parsed = parseHttpCommand(text);
    if (!parsed) return null;
    const file = localFile(parsed.command) ?? parsed.unreadFiles[0];
    if (file !== undefined) return { kind: "needsFile", file };

    const { method, url, headers, body } = parsed.command;
    const record = headerRecord(headers);
    let content = body.kind === "text" ? body.text : "";
    if (body.kind === "multipart") {
        const boundary = boundaryFor(body.parts);
        content = multipartText(body.parts, boundary);
        const own = findHeader(headers, "content-type");
        if (own) delete record[own.name];
        record["Content-Type"] = `multipart/form-data; boundary=${boundary}`;
    }
    return { kind: "request", request: { url, method, headers: record, body: content } };
}

/** The first local file that the body names. */
function localFile({ body }: HttpCommand): string | undefined {
    if (body.kind === "file") return body.path;
    if (body.kind === "multipart") return body.parts.find((part) => part.isFile)?.value;
    return undefined;
}

/** A boundary that no value contains. */
function boundaryFor(parts: HttpPart[]): string {
    let boundary = "----PersephoneFormBoundary";
    while (parts.some((part) => part.value.includes(boundary))) boundary += "x";
    return boundary;
}

function multipartText(parts: HttpPart[], boundary: string): string {
    const fields = parts.map(({ name, value, contentType }) => {
        const type = contentType ? `Content-Type: ${contentType}\r\n` : "";
        // curl writes a quote in a name as %22.
        return `--${boundary}\r\nContent-Disposition: form-data; name="${name.replace(/"/g, "%22")}"\r\n${type}\r\n${value}\r\n`;
    });
    return `${fields.join("")}--${boundary}--\r\n`;
}
