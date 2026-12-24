/**
 * Parse HTTP requests from clipboard text (cURL bash/cmd, fetch, fetch Node.js).
 *
 * Shared utility used by:
 * - Content pipeline cURL parser (Layer 1 on openRawLink)
 * - REST Client board request parsing
 */

export interface ParsedHttpRequest {
    url: string;
    method: string;
    headers: Record<string, string>;
    body: string;
}

/**
 * Auto-detect format and parse clipboard text into an HTTP request.
 * Returns null if the text doesn't match any known format.
 *
 * Supported formats:
 * - Copy as cURL (bash): `curl 'URL' -H 'key: value' ...`
 * - Copy as cURL (cmd): `curl "URL" -H "key: value" ...` with ^ escaping
 * - Copy as fetch: `fetch("URL", { headers: { ... } })`
 * - Copy as fetch (Node.js): same as fetch
 */
export function parseHttpRequest(text: string): ParsedHttpRequest | null {
    const trimmed = text.trim();
    if (trimmed.startsWith("fetch(")) return parseFetch(trimmed);
    if (/^curl\s/i.test(trimmed)) return parseCurl(trimmed);
    return null;
}

// =============================================================================
// cURL parser
// =============================================================================

/** curl options that take a value: the value is never the address. */
const CURL_SHORT_VALUE_OPTIONS: Record<string, string> = {
    H: "header", X: "request", d: "data", b: "cookie", u: "user", A: "user-agent", e: "referer",
    o: "output", x: "proxy", U: "proxy-user", m: "max-time", F: "form", T: "upload-file", c: "cookie-jar",
    E: "cert", K: "config", D: "dump-header", w: "write-out", r: "range", C: "continue-at",
    y: "speed-time", Y: "speed-limit", z: "time-cond", P: "ftp-port", Q: "quote", t: "telnet-option",
};
const CURL_LONG_VALUE_OPTIONS = new Set([
    ...Object.values(CURL_SHORT_VALUE_OPTIONS),
    "url", "url-query", "data-raw", "data-binary", "data-ascii", "data-urlencode", "json", "form-string",
    "oauth2-bearer", "connect-timeout", "retry", "retry-delay", "retry-max-time", "max-redirs", "max-filesize",
    "limit-rate", "resolve", "connect-to", "interface", "unix-socket", "noproxy", "dns-servers", "local-port",
    "keepalive-time", "cacert", "capath", "key", "pass", "cert-type", "key-type", "ciphers", "output-dir",
    "stderr", "trace", "trace-ascii",
]);

function parseCurl(text: string): ParsedHttpRequest | null {
    try {
        // Normalize: remove line continuations (bash \ and cmd ^)
        const normalized = /^curl\s+(\^\r?\n\s*)?\^"/i.test(text)
            // Read as cmd.exe does: ^ + 2 line breaks is a line break, ^ + 1 continues the line, ^x is x.
            ? text.replace(/\r\n/g, "\n").replace(/\^(\n\n|\n([\s\S])|[\s\S])/g,
                (_, rest, first) => rest === "\n\n" ? "\n" : first ?? rest)
            : text
                .replace(/\^\n/g, " ")
                .replace(/\\\n/g, " ")
                .replace(/\^"/g, '"')
                .replace(/\^\^/g, "^");

        const tokens = tokenize(normalized);
        if (tokens.length < 2 || tokens[0].toLowerCase() !== "curl") return null;

        return readCurlTokens(tokens);
    } catch {
        return null;
    }
}

/** Read the options and the address from the tokens of a cURL command. */
function readCurlTokens(tokens: string[]): ParsedHttpRequest | null {
    let explicitUrl: string | undefined;
    const candidates: string[] = [];
    let method = "";
    const headers: Record<string, string> = {};
    const data: string[] = [];
    const json: string[] = [];
    const cookies: string[] = [];
    let user: string | undefined;
    let bearer: string | undefined;
    let userAgent: string | undefined;
    let referer: string | undefined;
    let asQuery = false;
    let head = false;

    const apply = (name: string, value?: string): void => {
        // Flags without a value.
        if (name === "get" || name === "G") { asQuery = true; return; }
        if (name === "head" || name === "I") { head = true; return; }
        if (value === undefined) return;
        switch (name) {
            case "header": {
                const colonIdx = value.indexOf(":");
                if (colonIdx < 0 && value.endsWith(";")) headers[value.slice(0, -1).trim()] = "";
                if (colonIdx > 0) headers[value.substring(0, colonIdx).trim()] = value.substring(colonIdx + 1).trim();
                break;
            }
            case "request": method = value.toUpperCase(); break;
            case "url": explicitUrl = value; break;
            case "data":
            case "data-raw":
            case "data-binary":
            case "data-ascii": data.push(value); break;
            case "data-urlencode": data.push(urlEncodeData(value)); break;
            case "json": json.push(value); break;
            // Without `=` curl reads a cookie file.
            case "cookie": if (value.includes("=")) cookies.push(value); break;
            case "user": user = value; break;
            case "oauth2-bearer": bearer = value; break;
            case "user-agent": userAgent = value; break;
            case "referer": referer = value.replace(/;auto$/, ""); break;
        }
    };

    for (let i = 1; i < tokens.length; i++) {
        const token = tokens[i];
        if (token.startsWith("--") && token.length > 2) {
            const eq = token.indexOf("=");
            const name = eq < 0 ? token.slice(2) : token.slice(2, eq);
            if (!CURL_LONG_VALUE_OPTIONS.has(name)) apply(name);
            else apply(name, eq < 0 ? tokens[++i] : token.slice(eq + 1));
        } else if (token.startsWith("-") && token.length > 1) {
            // Combined short flags: `-sSLo file`, `-XPOST`, `-ufoo:bar`.
            for (let j = 1; j < token.length; j++) {
                const name = CURL_SHORT_VALUE_OPTIONS[token[j]];
                if (!name) { apply(token[j]); continue; }
                apply(name, token.slice(j + 1) || tokens[++i]);
                break;
            }
        } else {
            candidates.push(token);
        }
    }

    let url = explicitUrl
        ?? candidates.find((item) => /^[a-z][a-z\d+.-]*:\/\//i.test(item))
        ?? candidates.find((item) => /^(localhost|\[[\da-f:.]+\]|[^\s/:@]+\.[^\s/:@]+)(:\d+)?([/?#]|$)/i.test(item))
        ?? candidates[0];
    if (!url) return null;

    // curl joins `-d` values with `&` and `--json` values with nothing.
    let body = json.length ? json.join("") : data.join("&");
    if (asQuery && body) {
        url += (url.includes("?") ? "&" : "?") + body;
        body = "";
    }

    const addHeader = (name: string, value: string): void => {
        const lower = name.toLowerCase();
        if (!Object.keys(headers).some((key) => key.toLowerCase() === lower)) headers[name] = value;
    };
    if (user !== undefined) {
        const credentials = user.includes(":") ? user : `${user}:`;
        addHeader("Authorization", `Basic ${Buffer.from(credentials, "utf8").toString("base64")}`);
    }
    if (bearer !== undefined) addHeader("Authorization", `Bearer ${bearer}`);
    if (userAgent !== undefined) addHeader("User-Agent", userAgent);
    if (referer) addHeader("Referer", referer);
    if (body && json.length) {
        addHeader("Content-Type", "application/json");
        addHeader("Accept", "application/json");
    } else if (body) {
        addHeader("Content-Type", "application/x-www-form-urlencoded");
    }
    if (cookies.length) headers["Cookie"] = cookies.join("; ");

    method = method || (head ? "HEAD" : asQuery ? "GET" : body ? "POST" : "GET");
    return { url, method, headers, body };
}

/** The value of `--data-urlencode`: `name=text` keeps the name; `=text` and plain text are encoded whole. */
function urlEncodeData(value: string): string {
    const eq = value.indexOf("=");
    if (eq > 0) return `${value.slice(0, eq)}=${encodeURIComponent(value.slice(eq + 1))}`;
    return encodeURIComponent(value.slice(eq + 1));
}

// =============================================================================
// Fetch parser
// =============================================================================

function parseFetch(text: string): ParsedHttpRequest | null {
    try {
        const urlMatch = text.match(/^fetch\(\s*["'](.*?)["']/);
        if (!urlMatch) return null;
        const url = urlMatch[1];

        let method = "GET";
        const headers: Record<string, string> = {};
        let body = "";

        const optionsStart = text.indexOf("{", text.indexOf(urlMatch[0]) + urlMatch[0].length);
        if (optionsStart !== -1) {
            const optionsStr = extractBalancedBraces(text, optionsStart);
            if (optionsStr) {
                const options = parseRelaxedJSON(optionsStr);
                if (options) {
                    if (options.method) method = String(options.method).toUpperCase();
                    if (options.headers && typeof options.headers === "object") {
                        for (const [key, value] of Object.entries(options.headers)) {
                            headers[key] = String(value);
                        }
                    }
                    if (options.body && options.body !== "null") {
                        body = String(options.body);
                    }
                }
            }
        }

        return { url, method, headers, body };
    } catch {
        return null;
    }
}

// =============================================================================
// Shared utilities
// =============================================================================

/** Tokenize a command string respecting single and double quotes. */
function tokenize(text: string): string[] {
    const tokens: string[] = [];
    let current = "";
    let inQuote = false;
    let quoteChar = "";
    let escaped = false;

    for (let i = 0; i < text.length; i++) {
        const ch = text[i];

        if (escaped) {
            if (quoteChar === "'") current += "\\";
            current += ch;
            escaped = false;
            continue;
        }

        if (ch === "\\" && quoteChar !== "'") {
            escaped = true;
            continue;
        }

        if (inQuote) {
            if (ch === quoteChar) {
                // Reset so a backslash after a closed '…' escapes the next character, as in bash
                // (the `'\''` idiom the network-log cURL builder writes for a quote).
                inQuote = false;
                quoteChar = "";
            } else {
                current += ch;
            }
            continue;
        }

        if (ch === '"' || ch === "'") {
            inQuote = true;
            quoteChar = ch;
            continue;
        }

        if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
            if (current) {
                tokens.push(current);
                current = "";
            }
            continue;
        }

        current += ch;
    }

    if (current) tokens.push(current);
    return tokens;
}

/** Extract a balanced { ... } substring starting at the given index. */
function extractBalancedBraces(text: string, start: number): string | null {
    if (text[start] !== "{") return null;
    let depth = 0;
    let inString = false;
    let stringChar = "";
    let escaped = false;

    for (let i = start; i < text.length; i++) {
        const ch = text[i];

        if (escaped) { escaped = false; continue; }
        if (ch === "\\") { escaped = true; continue; }

        if (inString) {
            if (ch === stringChar) inString = false;
            continue;
        }

        if (ch === '"' || ch === "'") {
            inString = true;
            stringChar = ch;
            continue;
        }

        if (ch === "{") depth++;
        if (ch === "}") {
            depth--;
            if (depth === 0) return text.substring(start, i + 1);
        }
    }
    return null;
}

/** Parse a JSON-like object that may have unquoted keys or trailing commas. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function parseRelaxedJSON(text: string): any {
    try {
        return JSON.parse(text);
    } catch {
        try {
            const fixed = text
                .replace(/'/g, '"')
                .replace(/,\s*([}\]])/g, "$1");
            return JSON.parse(fixed);
        } catch {
            return null;
        }
    }
}
