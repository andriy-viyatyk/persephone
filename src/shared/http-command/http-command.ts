// The one reader and writer of cURL and fetch text, for the app and (bundled) for the REST Client board.
import { readCurl } from "./read-curl";
import { readFetch } from "./read-fetch";
import { detectShell, isCurlCommand, looksLikeHttpCommand } from "./recognize";
import { HttpCommandError, type HttpCommand, type HttpCommandFormat, type ParsedHttpCommand } from "./types";
import { writeBash } from "./quote-bash";
import { writeCmd } from "./quote-cmd";
import { writeFetch } from "./write-fetch";

export * from "./types";
export { looksLikeHttpCommand } from "./recognize";
export { encodeFormFields, decodeFormFields } from "./form-body";
export { findHeader, headerRecord } from "./headers";

/** null: not a command, or one that cannot be read. */
export function parseHttpCommand(text: string): ParsedHttpCommand | null {
    const source = text.replace(/\r\n?/g, "\n").trim();   // Windows clipboard text is CRLF
    if (!looksLikeHttpCommand(source)) return null;
    return isCurlCommand(source) ? readCurl(source, detectShell(source)) : readFetch(source);
}

/** What no format can carry. */
function checkCommand({ method, url, headers, body }: HttpCommand): void {
    const parts = body.kind === "multipart" ? body.parts : [];
    const lines = [
        url,
        method,
        ...headers.flatMap(({ name, value }) => [name, value]),
        ...parts.flatMap((part) => (part.isFile ? [part.name, part.value] : [part.name])),
        ...(body.kind === "file" ? [body.path] : []),
    ];
    const data = [
        ...(body.kind === "text" ? [body.text] : []),
        ...parts.flatMap((part) => (part.isFile ? [] : [part.value])),
    ];
    if ([...lines, ...data].some((value) => value.includes("\0"))) throw new HttpCommandError("nul");
    if (lines.some((value) => /[\r\n]/.test(value))) throw new HttpCommandError("lineBreak");
}

/** Throws HttpCommandError when the format cannot carry the request. */
export function writeHttpCommand(command: HttpCommand, format: HttpCommandFormat, options?: { lineBreaks?: boolean }): string {
    checkCommand(command);
    if (format === "fetch") return writeFetch(command, false);
    if (format === "fetch-node") return writeFetch(command, true);
    return format === "curl-bash" ? writeBash(command, options?.lineBreaks ?? true) : writeCmd(command);
}
