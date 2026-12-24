import { CURL_SHORT, CURL_SILENT, CURL_VALUE_OPTIONS } from "./curl-options";
import { findHeader } from "./headers";
import type { Shell } from "./recognize";
import { tokenizeBash, tokenizeCmd, tokenizePowerShell } from "./tokenize";
import type { HttpBody, HttpHeader, HttpPart, ParsedHttpCommand } from "./types";

/** `json`: a piece of `--json`. */
type DataPiece =
    | { text: string; json?: boolean }
    /** `strips`: curl removes the line breaks of the file. `encoded`: curl sends the file percent-encoded. */
    | { file: string; json?: boolean; strips?: boolean; encoded?: boolean };

/** What the options say, before the request is put together. */
interface CurlOptions {
    headers: HttpHeader[];
    /** Lower-case names of headers removed with `Name:`. */
    removed: Set<string>;
    method: string;
    explicitUrl: string;
    data: DataPiece[];
    /** `--json` was given: it adds its own headers. */
    hasJson: boolean;
    /** A data option was given, also with an empty value. */
    hasData: boolean;
    urlQuery: string[];
    parts: HttpPart[];
    upload: string;
    asQuery: boolean;
    head: boolean;
    cookies: string[];
    user: string;
    bearer: string;
    userAgent: string;
    referer: string;
    range: string;
    ignored: string[];
    unreadFiles: string[];
}

/** `name=text` keeps the name; `=text` and `text` are encoded whole; `@file` and `name@file` need the file. */
function encodeData(value: string): DataPiece {
    const at = value.search(/[=@]/);
    if (at < 0) return { text: encodeURIComponent(value) };
    if (value[at] === "@") return { file: value.slice(at + 1), encoded: true };
    const name = value.slice(0, at);
    return { text: `${name ? `${name}=` : ""}${encodeURIComponent(value.slice(at + 1))}` };
}

/** `name=text`, `name=@path` or `name=@"pa\"th";type=a/b;filename=x`. `<file` (content from a file) is not read. */
function readFormPart(value: string, ignored: (text: string) => void): HttpPart | { file: string } | null {
    const eq = value.indexOf("=");
    if (eq < 1) return null;
    const name = value.slice(0, eq);
    let content = value.slice(eq + 1);
    const marker = content[0] === "@" || content[0] === "<" ? content[0] : "";
    content = content.slice(marker.length);
    let main: string;
    let tail: string;
    const quoted = /^"((?:\\[\\"]|[^"])*)"/.exec(content);
    if (quoted) {
        main = quoted[1].replace(/\\([\\"])/g, "$1");
        tail = content.slice(quoted[0].length);
    } else {
        const at = content.search(marker ? /[;,]/ : /;\s*(type|filename|headers)=/);
        main = at < 0 ? content : content.slice(0, at);
        tail = at < 0 ? "" : content.slice(at);
    }
    if (marker === "<") return { file: main };
    if (marker && tail.startsWith(",")) ignored(tail);
    if (/;\s*headers=/.test(tail)) ignored(";headers=");
    const param = (key: string) => new RegExp(`;\\s*${key}=("[^"]*"|[^;]*)`).exec(tail)?.[1].replace(/^"|"$/g, "");
    return { name, value: main, isFile: marker === "@", contentType: param("type"), fileName: param("filename") };
}

function addHeader(options: CurlOptions, value: string): void {
    if (value.startsWith("@")) {
        options.unreadFiles.push(value.slice(1));
        return;
    }
    const colon = value.indexOf(":");
    if (colon > 0) {
        const name = value.slice(0, colon).trim();
        const content = value.slice(colon + 1).trim();
        if (content) options.headers.push({ name, value: content });
        else options.removed.add(name.toLowerCase());
    } else if (value.endsWith(";")) {
        options.headers.push({ name: value.slice(0, -1).trim(), value: "" });
    }
}

function addData(options: CurlOptions, value: string, written: string, kind: { strips?: boolean; json?: boolean } = {}): void {
    options.hasData = true;
    if (value === "@-") options.ignored.push(`${written} @-`);
    else options.data.push(value.startsWith("@") ? { file: value.slice(1), ...kind } : { text: value, json: kind.json });
}

function apply(options: CurlOptions, name: string, value: string, written: string): void {
    switch (name) {
        case "header": addHeader(options, value); break;
        case "request": options.method = value.toUpperCase(); break;
        case "url":
            if (value.startsWith("@")) options.unreadFiles.push(value.slice(1));
            else options.explicitUrl = value;
            break;
        case "data":
        case "data-ascii": addData(options, value, written, { strips: true }); break;
        case "data-binary": addData(options, value, written); break;
        case "json":
            options.hasJson = true;
            addData(options, value, written, { json: true });
            break;
        case "data-raw": options.hasData = true; options.data.push({ text: value }); break;
        case "data-urlencode": options.hasData = true; options.data.push(encodeData(value)); break;
        case "url-query": {
            const piece = value.startsWith("+") ? { text: value.slice(1) } : encodeData(value);
            if ("file" in piece) options.unreadFiles.push(piece.file);
            else options.urlQuery.push(piece.text);
            break;
        }
        case "form": {
            const part = readFormPart(value, (text) => options.ignored.push(text));
            if (!part) options.ignored.push(written);
            else if ("file" in part) options.unreadFiles.push(part.file);
            else options.parts.push(part);
            break;
        }
        case "form-string": {
            const eq = value.indexOf("=");
            if (eq < 1) options.ignored.push(written);
            else options.parts.push({ name: value.slice(0, eq), value: value.slice(eq + 1), isFile: false });
            break;
        }
        case "upload-file":
            if (value === "-" || value === ".") options.ignored.push(`${written} ${value}`);
            else options.upload = value;
            break;
        case "get": options.asQuery = true; break;
        case "head": options.head = true; break;
        case "cookie":
            if (!value) break;   // `-b ''` only turns the cookie engine on
            if (value.includes("=")) options.cookies.push(value);
            else options.unreadFiles.push(value);
            break;
        case "user": options.user = value.includes(":") ? value : `${value}:`; break;
        case "oauth2-bearer": options.bearer = value; break;
        case "user-agent": options.userAgent = value; break;
        case "referer": options.referer = value.replace(/;auto$/, ""); break;
        case "range": options.range = value; break;
        case "config": options.unreadFiles.push(value); break;
        default:
            if (!CURL_SILENT.has(name) && !options.ignored.includes(written)) options.ignored.push(written);
    }
}

/** Walks the words; returns the words that are not options or option values. */
function readOptions(words: string[], options: CurlOptions): string[] {
    const candidates: string[] = [];
    let optionsEnded = false;
    const use = (name: string, value: string | undefined, written: string) => {
        // A value option without a value does nothing.
        if (value !== undefined || !CURL_VALUE_OPTIONS.has(name)) apply(options, name, value ?? "", written);
    };
    for (let i = 1; i < words.length; i++) {
        const word = words[i];
        if (!optionsEnded && word === "--") { optionsEnded = true; continue; }
        if (optionsEnded || word.length < 2 || word[0] !== "-") { candidates.push(word); continue; }
        if (word === "-:" || word === "--next") { options.ignored.push(word); break; }
        if (word.startsWith("--")) {
            const eq = word.indexOf("=");
            const name = word.slice(2, eq < 0 ? undefined : eq);
            const value = !CURL_VALUE_OPTIONS.has(name) ? undefined : eq < 0 ? words[++i] : word.slice(eq + 1);
            use(name, value, `--${name}`);
            continue;
        }
        for (let j = 1; j < word.length; j++) {
            const name = CURL_SHORT[word[j]] ?? word[j];
            if (!CURL_VALUE_OPTIONS.has(name)) { use(name, undefined, `-${word[j]}`); continue; }
            use(name, word.slice(j + 1) || words[++i], `-${word[j]}`);
            break;
        }
    }
    return candidates;
}

function withQuery(url: string, query: string): string {
    const hash = url.indexOf("#");
    const [address, fragment] = hash < 0 ? [url, ""] : [url.slice(0, hash), url.slice(hash)];
    return `${address}${address.includes("?") ? "&" : "?"}${query}${fragment}`;
}

function chooseUrl(candidates: string[], options: CurlOptions): string {
    const url = options.explicitUrl
        || candidates.find((word) => /^[a-z][a-z0-9+.-]*:\/\//i.test(word))
        || candidates.find((word) => /^(localhost|\[[\da-f:]+\]|[\w-]+(\.[\w-]+)+)(:\d+)?([/?#]|$)/i.test(word))
        || candidates[0]
        || "";
    let used = !!options.explicitUrl;
    for (const word of candidates) {
        if (!used && word === url) used = true;
        else options.ignored.push(word);
    }
    return url;
}

/** The data pieces as one body: `&` stands before a `-d` piece, nothing before a `--json` piece. */
function dataBody(options: CurlOptions): HttpBody {
    const pieces = options.data;
    const [first] = pieces;
    if (pieces.length === 1 && "file" in first && !first.encoded) {
        // A sender of the file sends its bytes, with the line breaks that curl would remove.
        if (first.strips) options.ignored.push("-d @file");
        return { kind: "file", path: first.file };
    }
    let text = "";
    for (const piece of pieces) {
        if ("file" in piece) options.unreadFiles.push(piece.file);
        else text += `${text && !piece.json ? "&" : ""}${piece.text}`;
    }
    return text ? { kind: "text", text } : { kind: "none" };
}

/** UTF-8 bytes in base64, as curl sends a user name and password. */
const base64 = (text: string) => btoa(String.fromCharCode(...new TextEncoder().encode(text)));

/** Headers that curl adds by itself for the given options, unless the command names or removes them. */
function addImpliedHeaders(options: CurlOptions, body: HttpBody): void {
    const add = (name: string, value: string) => {
        if (!value || options.removed.has(name.toLowerCase()) || findHeader(options.headers, name)) return;
        options.headers.push({ name, value });
    };
    const { user, bearer, range, cookies } = options;
    add("Authorization", user ? `Basic ${base64(user)}` : bearer ? `Bearer ${bearer}` : "");
    add("User-Agent", options.userAgent);
    add("Referer", options.referer);
    add("Range", range ? `bytes=${range}` : "");
    add("Cookie", cookies.join("; "));
    if (options.hasJson) {
        add("Content-Type", "application/json");
        add("Accept", "application/json");
    } else if (options.hasData && body.kind !== "multipart") {   // also for an empty `-d`
        add("Content-Type", "application/x-www-form-urlencoded");
    }
}

function assemble(options: CurlOptions, candidates: string[]): ParsedHttpCommand | null {
    let url = chooseUrl(candidates, options);
    if (!url) return null;

    let body: HttpBody;
    if (options.parts.length) {
        if (options.hasData) options.ignored.push("-d");
        if (options.upload) options.ignored.push("-T");
        body = { kind: "multipart", parts: options.parts };
    } else if (options.upload) {
        body = { kind: "file", path: options.upload };
        // curl appends the file name to a path that ends with /.
        if (/^(?:[a-z][a-z0-9+.-]*:\/\/)?[^?#]*\/$/i.test(url)) {
            url += encodeURIComponent(options.upload.split(/[\\/]/).pop() ?? "");
        }
    } else {
        body = dataBody(options);
    }

    if (options.asQuery) {
        if (body.kind === "text") url = withQuery(url, body.text);
        else if (body.kind === "file") options.unreadFiles.push(body.path);
        if (body.kind !== "multipart") body = { kind: "none" };
    }
    for (const query of options.urlQuery) url = withQuery(url, query);

    // `-G` turns the data into the query, so curl adds no header for it.
    if (options.asQuery) options.hasData = false;
    addImpliedHeaders(options, body);
    // The boundary of a multipart body belongs to the sender.
    const headers = body.kind === "multipart"
        ? options.headers.filter((h) => h.name.toLowerCase() !== "content-type" || !/^multipart\//i.test(h.value))
        : options.headers;

    const method = options.method || (options.head ? "HEAD" : options.asQuery ? "GET" : options.upload ? "PUT"
        : body.kind !== "none" || options.hasData ? "POST" : "GET");
    return { command: { method, url, headers, body }, ignored: options.ignored, unreadFiles: options.unreadFiles };
}

/** null: the text cannot be read as a curl command with an address. */
export function readCurl(source: string, { shell, certain }: { shell: Shell; certain: boolean }): ParsedHttpCommand | null {
    const tokenize = shell === "bash" ? tokenizeBash : shell === "cmd" ? tokenizeCmd : tokenizePowerShell;
    // Nothing named the shell and cmd cannot read it: bash can, when a quoted value holds | or >.
    const tokens = tokenize(source) ?? (certain ? null : tokenizeBash(source));
    if (!tokens || !/^curl(\.exe)?$/i.test(tokens.words[0] ?? "")) return null;
    const options: CurlOptions = {
        headers: [], removed: new Set(), method: "", explicitUrl: "", data: [], hasJson: false, hasData: false, urlQuery: [],
        parts: [], upload: "", asQuery: false, head: false, cookies: [], user: "", bearer: "", userAgent: "",
        referer: "", range: "", ignored: [], unreadFiles: [],
    };
    const candidates = readOptions(tokens.words, options);
    if (tokens.rest) options.ignored.push(tokens.rest);
    return assemble(options, candidates);
}
