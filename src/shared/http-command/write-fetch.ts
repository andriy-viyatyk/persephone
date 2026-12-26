import { findHeader } from "./headers";
import type { HttpCommand, HttpHeader, HttpPart } from "./types";

const text = (value: string) => JSON.stringify(value);

const fileExpression = (path: string, nodeJs: boolean) =>
    nodeJs ? `await openAsBlob(${text(path)})` : `selectedFile(${text(path)})`;

/** An object, or an array of pairs when a name repeats. */
function writeHeaders(headers: HttpHeader[]): string {
    const repeats = new Set(headers.map((h) => h.name.toLowerCase())).size < headers.length;
    const entries = headers.map(({ name, value }) =>
        repeats ? `    [${text(name)}, ${text(value)}]` : `    ${text(name)}: ${text(value)}`);
    const [open, close] = repeats ? ["[", "]"] : ["{", "}"];
    return `  headers: ${open}\n${entries.join(",\n")}\n  ${close}`;
}

function appendLine(part: HttpPart, nodeJs: boolean): string {
    const content = part.isFile
        ? `${fileExpression(part.value, nodeJs)}, ${text(part.value.split(/[\\/]/).pop() ?? "")}`
        : text(part.value);
    return `form.append(${text(part.name)}, ${content});`;
}

export function writeFetch({ method, url, headers, body }: HttpCommand, nodeJs: boolean): string {
    const lines: string[] = [];
    const hasFile = body.kind === "file" || (body.kind === "multipart" && body.parts.some((part) => part.isFile));
    if (hasFile) {
        lines.push(nodeJs
            ? "const { openAsBlob } = await import(\"node:fs\");"
            : "// Choose this file yourself: a page cannot read a local path.");
    }
    if (body.kind === "multipart") {
        lines.push("const form = new FormData();", ...body.parts.map((part) => appendLine(part, nodeJs)));
    }

    const options: string[] = [];
    if (method !== "GET") options.push(`  method: ${text(method)}`);
    // The boundary of a multipart body is chosen by fetch.
    const sent = body.kind === "multipart" && findHeader(headers, "content-type")
        ? headers.filter((h) => h.name.toLowerCase() !== "content-type")
        : headers;
    if (sent.length) options.push(writeHeaders(sent));
    if (body.kind === "text") options.push(`  body: ${text(body.text)}`);
    if (body.kind === "multipart") options.push("  body: form");
    if (body.kind === "file") options.push(`  body: ${fileExpression(body.path, nodeJs)}`);

    const call = `${nodeJs ? "const res = await fetch" : "fetch"}(${text(url)}`;
    lines.push(options.length ? `${call}, {\n${options.join(",\n")}\n});` : `${call});`);
    return lines.join("\n");
}
