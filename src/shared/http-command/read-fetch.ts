// Reads a fetch call as JavaScript literals. Nothing is evaluated.
import { findHeader } from "./headers";
import type { HttpBody, HttpHeader, HttpPart, ParsedHttpCommand } from "./types";

type Value =
    | string | number | boolean | null | undefined | Value[]
    | { object: [string, Value][] }
    | { file: string }
    | { form: HttpPart[] };

class Unreadable extends Error {}

const IDENTIFIER = /[A-Za-z_$][\w$]*/y;
const ESCAPES: Record<string, string> = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", v: "\v", 0: "\0" };
/** Options that do not change the request that is sent. */
const SILENT_KEYS = new Set([
    "mode", "credentials", "referrerPolicy", "cache", "redirect", "keepalive", "signal", "priority", "integrity", "duplex", "window",
]);

class Reader {
    pos = 0;
    constructor(private readonly text: string, private readonly forms: Map<string, HttpPart[]>) {}

    skipSpace(): void {
        this.match(/(?:\s|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*/y, false);
    }

    /** The sticky pattern at the position, after spaces and comments. */
    match(pattern: RegExp, skip = true): string[] | null {
        if (skip) this.skipSpace();
        pattern.lastIndex = this.pos;
        const found = pattern.exec(this.text);
        if (found) this.pos = pattern.lastIndex;
        return found;
    }

    eat(token: string): boolean {
        this.skipSpace();
        if (!this.text.startsWith(token, this.pos)) return false;
        this.pos += token.length;
        return true;
    }

    expect(token: string): void {
        if (!this.eat(token)) throw new Unreadable();
    }

    atEnd(): boolean {
        this.skipSpace();
        return this.pos >= this.text.length;
    }

    remaining(): string {
        return this.text.slice(this.pos);
    }

    /** Next is `,`, `}`, `]` or `)`. */
    atSeparator(): boolean {
        this.skipSpace();
        return /^[,}\])]/.test(this.text.slice(this.pos, this.pos + 1));
    }

    string(): string {
        this.skipSpace();
        const quote = this.text[this.pos];
        if (quote !== "'" && quote !== '"' && quote !== "`") throw new Unreadable();
        let value = "";
        for (let i = this.pos + 1; i < this.text.length; i++) {
            const c = this.text[i];
            if (c === quote) {
                this.pos = i + 1;
                return value;
            }
            if (quote === "`" && c === "$" && this.text[i + 1] === "{") break;
            if (c !== "\\") { value += c; continue; }
            const m = /^\\(?:x([\da-fA-F]{2})|u([\da-fA-F]{4})|u\{([\da-fA-F]{1,6})\}|([\s\S]))/.exec(this.text.slice(i, i + 10));
            if (!m) break;
            const [all, x, u4, u, other] = m;
            const code = x || u4 || u;
            if (code) value += String.fromCodePoint(Math.min(parseInt(code, 16), 0x10ffff));
            else if (other !== "\n") value += ESCAPES[other] ?? other;   // a line break after \ continues the string
            i += all.length - 1;
        }
        throw new Unreadable();
    }

    value(): Value {
        this.skipSpace();
        const next = this.text[this.pos];
        if (next === "'" || next === '"' || next === "`") return this.string();
        if (this.eat("{")) return this.object();
        if (this.eat("[")) return this.list("]", () => this.value());
        const number = this.match(/-?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/y);
        if (number) return Number(number[0]);
        const word = this.match(IDENTIFIER)?.[0];
        if (word === "true") return true;
        if (word === "false") return false;
        if (word === "null") return null;
        if (word === "undefined") return undefined;
        if (word === "JSON") return this.stringify();
        if (word === "selectedFile") return this.file();
        if (word === "await" && this.match(IDENTIFIER)?.[0] === "openAsBlob") return this.file();
        const form = word ? this.forms.get(word) : undefined;
        if (form) return { form };
        throw new Unreadable();
    }

    private object(): Value {
        return {
            object: this.list("}", (): [string, Value] => {
                const key = this.key();
                this.expect(":");
                return [key, this.value()];
            }),
        };
    }

    key(): string {
        return this.match(IDENTIFIER)?.[0] ?? this.match(/\d+/y)?.[0] ?? this.string();
    }

    /** Items up to the closing token, with an optional last comma. */
    private list<T>(close: string, item: () => T): T[] {
        const items: T[] = [];
        while (!this.eat(close)) {
            items.push(item());
            if (!this.eat(",")) { this.expect(close); break; }
        }
        return items;
    }

    private stringify(): string {
        this.expect(".");
        if (this.match(IDENTIFIER)?.[0] !== "stringify") throw new Unreadable();
        this.expect("(");
        const value = this.value();
        this.expect(")");
        return JSON.stringify(plain(value)) ?? "";
    }

    private file(): Value {
        this.expect("(");
        const path = this.string();
        this.expect(")");
        return { file: path };
    }

    /** Moves past one unreadable expression: up to a `,` or a closing bracket at depth 0, over strings and comments. */
    skipExpression(): void {
        let depth = 0;
        while (!this.atEnd()) {
            const c = this.text[this.pos];
            if (depth === 0 && /[,}\])]/.test(c)) return;
            if (c === "'" || c === '"' || c === "`") {
                this.match(/(["'`])(?:\\[\s\S]|(?!\1)[^\\])*\1?/y);
                continue;
            }
            if ("([{".includes(c)) depth++;
            else if (")]}".includes(c)) depth--;
            this.pos++;
        }
    }
}

function plain(value: Value): unknown {
    if (Array.isArray(value)) return value.map(plain);
    if (value === null || typeof value !== "object") return value;
    if ("object" in value) return Object.fromEntries(value.object.map(([key, item]) => [key, plain(item)]));
    throw new Unreadable();
}

function readHeaders(value: Value): HttpHeader[] {
    if (value === undefined) return [];
    let pairs: Value[];
    if (Array.isArray(value)) pairs = value;
    else if (value !== null && typeof value === "object" && "object" in value) pairs = value.object;
    else throw new Unreadable();
    return pairs.map((pair) => {
        if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== "string") throw new Unreadable();
        const content = pair[1];
        if (content !== null && typeof content === "object") throw new Unreadable();
        return { name: pair[0], value: String(content) };
    });
}

function readBody(value: Value): HttpBody {
    if (value === null || value === undefined || value === "") return { kind: "none" };
    if (typeof value === "string") return { kind: "text", text: value };
    if (typeof value === "object" && "form" in value) return { kind: "multipart", parts: value.form };
    if (typeof value === "object" && "file" in value) return { kind: "file", path: value.file };
    throw new Unreadable();
}

/** `const { openAsBlob } = …` and `const form = new FormData()` with its `append` lines. */
function readStatements(reader: Reader, forms: Map<string, HttpPart[]>): void {
    reader.match(/const\s*\{\s*openAsBlob\s*\}\s*=\s*await\s+import\s*\(\s*(["'])node:fs\1\s*\)\s*;?/y);
    let form: string[] | null;
    while ((form = reader.match(/const\s+([\w$]+)\s*=\s*new\s+FormData\s*\(\s*\)\s*;?/y))) {
        const name = form[1];
        const parts: HttpPart[] = [];
        forms.set(name, parts);
        while (reader.match(new RegExp(`${name.replace(/\$/g, "\\$")}\\.append\\s*\\(`, "y"))) {
            const field = reader.string();
            reader.expect(",");
            const content = reader.value();
            const fileName = reader.eat(",") && !reader.atSeparator() ? reader.string() : undefined;
            reader.expect(")");
            reader.eat(";");
            if (typeof content === "string") parts.push({ name: field, value: content, isFile: false });
            else if (content !== null && typeof content === "object" && "file" in content) {
                parts.push({ name: field, value: content.file, isFile: true, contentType: "application/octet-stream", fileName });
            } else throw new Unreadable();
        }
    }
}

/** The options object; an option that changes the request and cannot be read fails the whole read. */
function readRequestOptions(reader: Reader, ignored: string[]) {
    let method = "GET";
    let headers: HttpHeader[] = [];
    let body: HttpBody = { kind: "none" };
    let referrer = "";
    reader.expect("{");
    while (!reader.eat("}")) {
        const key = reader.key();
        let value: Value;
        let readable = true;
        if (reader.eat(":")) {
            const start = reader.pos;
            try {
                value = reader.value();
                if (!reader.atSeparator()) throw new Unreadable();
            } catch (error) {
                if (!(error instanceof Unreadable)) throw error;
                reader.pos = start;
                reader.skipExpression();
                readable = false;
            }
        } else {
            readable = false;   // shorthand: the value is a variable
        }
        if (key === "method" || key === "headers" || key === "body") {
            if (!readable) throw new Unreadable();
            if (key === "headers") headers = readHeaders(value);
            else if (key === "body") body = readBody(value);
            else if (typeof value === "string") method = value.toUpperCase();
            else throw new Unreadable();
        } else if (key === "referrer") {
            if (typeof value === "string") referrer = value;
        } else if (!SILENT_KEYS.has(key)) {
            ignored.push(key);
        }
        if (!reader.eat(",")) { reader.expect("}"); break; }
    }
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(referrer) && !findHeader(headers, "referer")) {
        headers.push({ name: "Referer", value: referrer });
    }
    return { method, headers, body };
}

/** null: the text is not a fetch call that can be read whole. */
export function readFetch(source: string): ParsedHttpCommand | null {
    const forms = new Map<string, HttpPart[]>();
    const reader = new Reader(source, forms);
    const ignored: string[] = [];
    try {
        readStatements(reader, forms);
        if (!reader.match(/(?:(?:const|let|var)\s+[\w$]+\s*=\s*)?(?:await\s+)?fetch\s*\(/y)) return null;
        const url = reader.string();
        const request = reader.eat(",") && !reader.eat(")")
            ? readRequestOptions(reader, ignored)
            : { method: "GET", headers: [], body: { kind: "none" } as HttpBody };
        reader.eat(",");
        reader.eat(")");
        reader.eat(";");
        if (!reader.atEnd()) ignored.push(reader.remaining().trim().split(/\s+/, 2).join(" ").slice(0, 40));
        return { command: { url, ...request }, ignored, unreadFiles: [] };
    } catch (error) {
        if (error instanceof Unreadable) return null;
        throw error;
    }
}
