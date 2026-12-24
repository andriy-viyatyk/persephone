export interface HttpHeader { name: string; value: string }

export interface HttpPart {
    name: string;
    /** The text, or the path of the file. */
    value: string;
    isFile: boolean;
    contentType?: string;
    fileName?: string;
}

export type HttpBody =
    | { kind: "none" }
    | { kind: "text"; text: string }
    | { kind: "multipart"; parts: HttpPart[] }
    | { kind: "file"; path: string };

export interface HttpCommand {
    method: string;
    url: string;
    headers: HttpHeader[];
    body: HttpBody;
}

export interface ParsedHttpCommand {
    command: HttpCommand;
    /** Options and text that change the request and were not applied, as written. */
    ignored: string[];
    /** Local files that curl would read and that the command cannot hold (headers, cookies, config). */
    unreadFiles: string[];
}

export type HttpCommandFormat = "curl-bash" | "curl-cmd" | "fetch" | "fetch-node";

export type HttpRefusal =
    | "nul" | "lineBreak" | "controlChar" | "tooLong" | "fileOrOption" | "headerName" | "formName" | "filePath" | "headBody";

export class HttpCommandError extends Error {
    constructor(readonly code: HttpRefusal) {
        super(`Cannot write the HTTP command: ${code}`);
    }
}
