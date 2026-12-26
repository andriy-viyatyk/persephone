// The curl argument list and its refusals, the same for every shell.
import { findHeader } from "./headers";
import { HttpCommandError, type HttpCommand } from "./types";

export interface CurlArgument {
    option?: string;
    value?: string;
    /** A line break is data here. */
    multiline?: boolean;
}

export function curlArguments({ method, url, headers, body }: HttpCommand): CurlArgument[] {
    // curl refuses a space in the address.
    const address = url.trim().replace(/ /g, "%20");
    // curl reads these as an option or as the name of a local file.
    if (/^[-@]/.test(address) || headers.some((h) => h.name.startsWith("@"))) throw new HttpCommandError("fileOrOption");
    if (headers.some((h) => !h.name || /[:;]/.test(h.name))) throw new HttpCommandError("headerName");

    const args: CurlArgument[] = [{ value: address }];
    // Without -g, curl expands [1-3] and {a,b} in the address.
    if (/[[\]{}]/.test(address)) args.push({ option: "-g" });
    if (method === "HEAD") {
        if (body.kind !== "none") throw new HttpCommandError("headBody");
        args.push({ option: "--head" });             // `-X HEAD` waits for a body that never comes
    } else if (method !== "GET" || body.kind !== "none") {
        args.push({ option: "-X", value: method });
    }
    for (const { name, value } of headers) {
        if (body.kind === "multipart" && name.toLowerCase() === "content-type") continue;
        args.push({ option: "-H", value: value.trim() ? `${name}: ${value}` : `${name};` });   // `Name:` would remove it
    }
    if ((body.kind === "text" || body.kind === "file") && !findHeader(headers, "content-type")) {
        args.push({ option: "-H", value: "Content-Type:" });   // or curl adds a form content type
    }
    if (body.kind === "text") args.push({ option: "--data-raw", value: body.text, multiline: true });
    if (body.kind === "file") {
        if (body.path === "-") throw new HttpCommandError("filePath");
        args.push({ option: "--data-binary", value: `@${body.path}` });
    }
    if (body.kind === "multipart") {
        for (const part of body.parts) {
            if (!part.name || part.name.includes("=")) throw new HttpCommandError("formName");
            if (!part.isFile) {
                args.push({ option: "--form-string", value: `${part.name}=${part.value}`, multiline: true });
                continue;
            }
            if (part.value === "-") throw new HttpCommandError("filePath");
            const path = part.value.replace(/[\\"]/g, "\\$&");
            args.push({ option: "-F", value: `${part.name}=@"${path}";type=${part.contentType ?? "application/octet-stream"}` });
        }
    }
    return args;
}
