# US-2609: cURL and fetch commands have one owner

Epic: [EPIC-281](../../epics/EPIC-281.md). Findings: BRD-4, BRD-B10, BRD-B11, BRD-6 and the rest of EPIC-272
([13-bundled-boards.md](../../reviews/code-review-2026-12-24/13-bundled-boards.md)). Status: Planned.

## Goal

One module reads and writes cURL and fetch commands for the app and the REST Client board. A copied command imports as the same request, and a
pasted or copied command never runs, reads or sends something that the user did not name.

## Background

### Today (verified in the code)

| File | What it does | Problems |
|---|---|---|
| `assets/boards/rest-client/src/request-parser.js` | paste into the URL field (`request-builder.js`) | BRD-B11; `parseRelaxedJSON` cannot read unquoted keys, so the board's own "Copy as fetch" (`method: "POST"`) imports as a GET without headers; `const res = await fetch(` is not recognized; an unknown option's value becomes the URL; `-d` overwrites |
| `src/renderer/core/utils/curl-parser.ts` | app: `content/parsers.ts` (open a command), `editors/video/VideoEditor.ts` `submitUrl` | second copy; same tokenizer bugs (`'it'\''s'`, `$'…'`, `^`, CRLF after `\`); headers are a record |
| `assets/boards/rest-client/src/request-copy.js` | four "Copy as" formats; `ai-vision-model.js` `copyAs` calls the same functions | no multipart and no binary body (BRD-B10); bash output has no `-g`, no refusals, sends a default content type for a raw body |
| `src/renderer/editors/browser/network-log-links.ts` `buildCurl` | third bash writer (Show Resources) | GET with a body is written without `-X GET`, so curl sends POST |
| `assets/boards/rest-client/board-base.css` | copy of `assets/board-base.css` | misses `.p-btn[hidden] { display: none; }` |

`src/shared/` may import only `shared/` and `ipc/`, and is in the `strictNullChecks` list. The board is a sandboxed page: it can import only files
of its own folder, so the module is bundled into `lib/` (`.gitattributes`: `assets/boards/*/lib/** -text`). `eslint.config.mjs` ignores `*.js`.
`persephone.fetch` adds no headers of its own (`src/renderer/api/node-fetch.ts`).

### Measured with `curl.exe` 8.23.0 and a loopback server

| Command | What arrived |
|---|---|
| `-d a=1` | adds `Content-Type: application/x-www-form-urlencoded`; with `-H 'Content-Type:'` none |
| `-H 'Name:'` or `'Name:   '` | header removed; `'Name;'` sends it empty; a `-H` without `:` or `;` is dropped |
| `--json` twice | values joined with nothing; adds `Content-Type` and `Accept: application/json` |
| `-G -d a=1 -d b=2` | `?z=1&a=1&b=2` |
| `--data-urlencode` | space becomes `+`; `name=text`, `=text`, `text`, `@file`, `name@file` |
| `-d @file` / `--data-binary @file` / `--data-raw @file` | CR and LF removed / bytes as they are / the literal text |
| `-X HEAD` | never returns (killed after 4 s); `--head` returns; `--head --data-raw x` exits 2 |
| `-F 'f=@"C:\dir\a;b,c.txt";type=application/octet-stream` | one file, name `a;b,c.txt`; escaped `\\` gives the same |
| `-F f=@f.txt` | `Content-Type: text/plain` chosen from the extension; `;type=` and `;filename=` replace type and name |
| `--form-string 't=@x;type=a/b "q" \ <z\nL2'` | literal text, line break kept; `a=b=c` gives name `a`, value `b=c` |
| `--form-string` with `-H 'Content-Type: multipart/form-data; boundary=zzz'` | header gets two boundaries: the user's content type must not be copied |
| `-d` together with `-F` | exit 2 |
| `-r 0-5` | `Range: bytes=0-5` |
| `-T f.txt url/dir/` | `PUT /dir/f.txt`; without the final `/` the URL is unchanged |
| `--url @f.txt` | curl reads URLs from the file |
| `--header=X-A: 1`, `-XPUT`, `-HX-A: 2` | accepted |

Quoting, from a script typed into the real shell:

- **Git bash** (`--noprofile --norc`): the plain `'…'` / `$'…'` rule below delivered quotes, `$( )`, backticks, `\`, `!`, TAB, CR, LF, ESC, U+0085
  and non-ASCII byte for byte with the Windows `curl.exe`; no marker command ran. With Git's own `/mingw64/bin/curl` (8.21.0, what `curl` finds
  there) non-ASCII characters arrive as `?`: a limit of that program, so the bash test uses ASCII.
- **cmd** (`/d /q`): `-d "{\"p\":\"C:\\temp\",\"q\":""z""}"` arrived as `{"p":"C:\\temp","q":"z"}` (two backslashes: cmd does not halve them; bash would).
- **Windows PowerShell 5.1**: `'{\"a\":1}'` sends `{"a":1}`, `'{"a":1}'` sends `{a:1}`, `'it''s'` sends `it's`. PowerShell 7.3+ passes the
  quotes through. The reader gives what the author meant (see `tokenizePowerShell`).

US-2557 ([README](../US-2557-curl-cmd-quoting/README.md)) measured what `cmd.exe` cannot carry and the `^` rules; those functions move unchanged.

### Owners after this task

| Rule | Owner |
|---|---|
| Is this text a command; which shell wrote it | `shared/http-command/recognize.ts` |
| Shell quoting, reading | `shared/http-command/tokenize.ts` |
| curl options | `shared/http-command/curl-options.ts`, `read-curl.ts` |
| fetch source | `shared/http-command/read-fetch.ts`, `write-fetch.ts` |
| curl argument list and its refusals | `shared/http-command/write-curl.ts` |
| Bytes of an `x-www-form-urlencoded` table, and when text is such a table | `shared/http-command/form-body.ts` (also used by `request-execution.js`) |
| Board request fields ↔ `HttpCommand`, refusal texts | `assets/boards/rest-client/src/http-command-adapter.js` |
| App header record, "needs a local file" | `src/renderer/core/utils/http-request.ts` |
| Built library and copied board styles are current | `scripts/bundled-boards-check.mjs` |

## Implementation plan

### 0. Corrections of the plan review (they win over the code below)

- **`-d ''` is a POST.** `readCurl` remembers that a data option (`-d`, `--data-*`, `--json`) was given, also with an empty value: without `-X`, `-G` and
  `-I` the method is then `POST`, although the body is `none`.
- **No marker, and cmd cannot read it.** When `detectShell` reached its last line (nothing named the shell) and `tokenizeCmd` returns `null`, `readCurl`
  reads the text with `tokenizeBash`. Example: `-d "{\"q\":\"a|b\"}"` is whole in bash, and cut at `|` in cmd. `detectShell` returns
  `{ shell, certain }` for this.
- **The address:** `curlArguments` uses `url.trim()` with every space written as `%20` (curl refuses a space; the board's own request encodes it), and checks
  this text for `-` and `@`.
- **A line break is `\r` or `\n`** in `checkCommand`, for the URL, the method, header names and values, part names and file paths.
- **Repeated header names have one owner:** `headers.ts` exports `headerRecord(headers)` (names compared in lower case, the first spelling wins, values
  joined with `, `, `Cookie` with `; `). The app's `http-request.ts` uses it, and so does `executeRequest` of the board, which today sends only
  the last of two equal names, so that a copied command and Send give the same request. Test 2 of step 15 sends the request with two equal names to the
  loopback server.

### 1. [x] `src/shared/http-command/types.ts`

```ts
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
```

`headers.ts`: `findHeader(headers, name): HttpHeader | undefined` (names compared in lower case). Used by both readers, both writers and both adapters.

### 2. [x] `http-command.ts` (public entry, and the esbuild entry)

```ts
export * from "./types";
export { looksLikeHttpCommand } from "./recognize";
export { encodeFormFields, decodeFormFields } from "./form-body";
export { findHeader } from "./headers";

/** null: not a command, or one that cannot be read. */
export function parseHttpCommand(text: string): ParsedHttpCommand | null {
    const source = text.replace(/\r\n?/g, "\n").trim();   // Windows clipboard text is CRLF
    if (!looksLikeHttpCommand(source)) return null;
    return isCurlCommand(source) ? readCurl(source, detectShell(source)) : readFetch(source);
}

export function writeHttpCommand(command: HttpCommand, format: HttpCommandFormat, options?: { lineBreaks?: boolean }): string {
    checkCommand(command);   // nul; lineBreak in URL, method, header name or value, part name, file path
    if (format === "fetch") return writeFetch(command, false);
    if (format === "fetch-node") return writeFetch(command, true);
    return format === "curl-bash" ? writeBash(command, options?.lineBreaks ?? true) : writeCmd(command);
}
```

### 3. [x] `recognize.ts`

```ts
export type Shell = "bash" | "cmd" | "powershell";

export const isCurlCommand = (text: string) => /^curl(\.exe)?\s/i.test(text.trimStart());

export function looksLikeHttpCommand(text: string): boolean {
    const source = text.trimStart();
    return isCurlCommand(source)
        || /^(?:(?:const|let|var)\s+[\w$]+\s*=\s*)?(?:await\s+)?fetch\s*\(/.test(source)
        || /^const\s+[\w$]+\s*=\s*new\s+FormData\s*\(/.test(source)
        || /^const\s*\{\s*openAsBlob\s*\}/.test(source);
}

/** First rule that applies. `text` has LF line ends and is trimmed. */
export function detectShell(text: string): Shell {
    // 1. How the first line continues. Both browsers and our writers break after the URL at the latest.
    const firstLine = text.split("\n", 1)[0].trimEnd();
    if (/\s\\$/.test(firstLine)) return "bash";
    if (/\s\^$/.test(firstLine)) return "cmd";
    if (/\s`$/.test(firstLine)) return "powershell";
    // 2. The first quote that opens a word. curl.exe is what PowerShell users type.
    const exe = /^curl\.exe\s/i.test(text);
    const first = /(?:^|\s)(\^"|\$'|'|")/.exec(text)?.[1];
    if (first === '^"') return "cmd";
    if (first === "$'") return "bash";
    if (first === "'") return exe ? "powershell" : "bash";
    // 3. Double quotes or none.
    if (/`["$`\n]/.test(text)) return "powershell";
    const outside = text.replace(/"(?:\\[\s\S]|[^"\\])*"/g, '""');
    if (/(?:^|\s)\$'/.test(outside)) return "bash";
    if (/(?:^|\s)'/.test(outside)) return exe ? "powershell" : "bash";
    if (!text.includes("^") && /"[^"\n]*\n/.test(text)) return "bash";   // cmd cannot break a line inside quotes
    return "cmd";   // the app is mostly used on Windows; the shells read a plain command in the same way
}
```

### 4. [x] `tokenize.ts`

Each tokenizer returns `{ words: string[]; rest: string } | null` (`null`: an unterminated quote). The command ends at an unquoted separator;
`rest` holds the first two words after it (at most 40 characters), `""` when nothing follows. Nothing is evaluated: `$VAR`, `$( )` and `%VAR%` stay as text.

```ts
/** `&` inside an unquoted URL stays; `>` ends the command only where a redirection can start. */
function endsCommand(char: string, next: string, word: string | undefined, separators: string): boolean {
    if (char === "\n" || separators.includes(char)) return true;
    if (char === "&") return word === undefined || /^(?:$|[\s&|])/.test(next);
    if (char === ">" || char === "<") return word === undefined || /^\d+$/.test(word);
    return false;
}

const restWords = (text: string) => text.replace(/^[\s;&|]+/, "").trim().split(/\s+/, 2).join(" ").slice(0, 40);
```

A digit word before `>` (`2>&1`) is dropped.

`tokenizeBash` (separators `|;`):

```ts
export function tokenizeBash(text: string) {
    const words: string[] = [];
    let word: string | undefined;
    let rest = "";
    const add = (part: string) => { word = (word ?? "") + part; };
    const finish = () => { if (word !== undefined) words.push(word); word = undefined; };
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (c === "\\") {
            if (text[i + 1] !== "\n") add(text[i + 1] ?? "");
            i++;
        } else if (c === "'") {
            const end = text.indexOf("'", i + 1);
            if (end < 0) return null;
            add(text.slice(i + 1, end));
            i = end;
        } else if (c === "$" && text[i + 1] === "'") {
            const quoted = readAnsiC(text, i + 2);
            if (!quoted) return null;
            add(quoted.value);
            i = quoted.end;
        } else if (c === '"') {
            add("");
            for (i++; text[i] !== '"'; i++) {
                if (i >= text.length) return null;
                if (text[i] === "\\" && '\\"$`\n'.includes(text[i + 1] ?? " ")) { i++; if (text[i] === "\n") continue; }
                add(text[i]);
            }
        } else if (c === " " || c === "\t") {
            finish();
        } else if (endsCommand(c, text.slice(i + 1, i + 2), word, "|;")) {
            if ((c === ">" || c === "<") && word !== undefined) word = undefined;
            rest = restWords(text.slice(i));
            break;
        } else {
            add(c);
        }
    }
    finish();
    return { words, rest };
}

/** The inside of $'…'. `\x` and octal escapes are bytes of UTF-8. Returns the index of the closing quote. */
function readAnsiC(text: string, start: number): { value: string; end: number } | null {
    const SIMPLE: Record<string, string> = { n: "\n", r: "\r", t: "\t", a: "\x07", b: "\b", e: "\x1b", E: "\x1b", f: "\f", v: "\v" };
    const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
    let value = "";
    let bytes: number[] = [];
    const flush = () => { if (bytes.length) value += decoder.decode(new Uint8Array(bytes)); bytes = []; };
    for (let i = start; i < text.length; i++) {
        if (text[i] === "'") { flush(); return { value, end: i }; }
        if (text[i] !== "\\") { flush(); value += text[i]; continue; }
        const m = /^\\(?:x([\da-fA-F]{1,2})|([0-7]{1,3})|u([\da-fA-F]{1,4})|U([\da-fA-F]{1,8})|c([\s\S])|([\s\S]))/.exec(text.slice(i, i + 10));
        if (!m) return null;
        const [all, hex, octal, u4, u8, control, other] = m;
        if (hex || octal) bytes.push(parseInt(hex || octal, hex ? 16 : 8) & 0xff);
        else {
            flush();
            const code = u4 || u8;
            if (code) value += String.fromCodePoint(Math.min(parseInt(code, 16), 0x10ffff));
            else if (control) value += String.fromCharCode(control.charCodeAt(0) & 0x1f);
            else value += SIMPLE[other] ?? ("\\'\"?".includes(other) ? other : `\\${other}`);
        }
        i += all.length - 1;
    }
    return null;
}
```

`tokenizeCmd`: two programs read the line, so two steps.

```ts
export function tokenizeCmd(text: string) {
    // Step 1, cmd.exe: ^ escapes outside quotes; ^ + 1 line break continues, ^ + 2 is a line break.
    let line = "";
    let rest = "";
    let quoted = false;
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (c === "^" && !quoted) {
            if (text[i + 1] !== "\n") line += text[++i] ?? "";
            else { line += text[i + 2] ?? ""; i += 2; }   // the third character is literal; a second LF gives LF
            continue;
        }
        if (c === '"') quoted = !quoted;
        else if (!quoted && endsCommand(c, text.slice(i + 1, i + 2), /[^ \t\n]+$/.exec(line)?.[0], "|")) {
            if (c === ">" || c === "<") line = line.replace(/(^|\s)\d+$/, "$1");
            rest = restWords(text.slice(i));
            break;
        }
        line += c;   // a line break inside quotes is kept (lenient)
    }
    const words = splitArguments(line);
    return words && { words, rest };
}

/** Step 2: the C runtime rule of curl.exe. `\"` is a quote, 2n backslashes before a quote are n, `""` inside quotes is a quote. */
function splitArguments(line: string): string[] | null {
    const words: string[] = [];
    let word: string | undefined;
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
        const c = line[i];
        if (c === "\\") {
            let count = 1;
            while (line[i + count] === "\\") count++;
            const beforeQuote = line[i + count] === '"';
            word = (word ?? "") + "\\".repeat(beforeQuote ? count >> 1 : count);
            i += count - 1;
            if (beforeQuote && count % 2) { word += '"'; i++; }
        } else if (c === '"') {
            if (quoted && line[i + 1] === '"') { word += '"'; i++; }
            else { quoted = !quoted; word = word ?? ""; }
        } else if (!quoted && (c === " " || c === "\t" || c === "\n")) {
            if (word !== undefined) words.push(word);
            word = undefined;
        } else {
            word = (word ?? "") + c;
        }
    }
    if (quoted) return null;
    if (word !== undefined) words.push(word);
    return words;
}
```

`tokenizePowerShell` (separators `|;`), same loop shape as bash:

- `` ` `` + LF continues the line; `` `n `r `t `0 `` give the character; `` ` `` + any other character gives that character.
- `'…'` with `''` for one quote. `"…"` with backtick escapes and `""` for one quote.
- Here-string: `@'` or `@"` at the end of a line, closed by `'@` / `"@` at the start of a line; the lines between are the value.
- `--%` is dropped.
- At the end, each word goes through:

```ts
/** `'{\"a\":1}'` is what Windows PowerShell 5.1 needs: when every quote of a value is escaped, the escapes are for curl. */
function unescapeForNative(word: string): string {
    const quotes = word.match(/\\*"/g);
    if (!quotes || quotes.some((quote) => quote.length % 2 === 1)) return word;
    return word.replace(/(\\*)\\"/g, (_, slashes: string) => `${"\\".repeat(slashes.length / 2)}"`);
}
```

(`quote` includes the `"`, so an even length means an odd number of backslashes.)

### 5. [x] `curl-options.ts`

```ts
/** Short letter → long name. */
export const CURL_SHORT: Record<string, string> = {
    // with a value
    A: "user-agent", b: "cookie", c: "cookie-jar", C: "continue-at", d: "data", D: "dump-header", e: "referer", E: "cert",
    F: "form", h: "help", H: "header", K: "config", m: "max-time", o: "output", P: "ftp-port", Q: "quote", r: "range",
    t: "telnet-option", T: "upload-file", u: "user", U: "proxy-user", w: "write-out", x: "proxy", X: "request",
    y: "speed-time", Y: "speed-limit", z: "time-cond",
    // without
    a: "append", B: "use-ascii", f: "fail", g: "globoff", G: "get", i: "show-headers", I: "head", j: "junk-session-cookies",
    J: "remote-header-name", k: "insecure", l: "list-only", L: "location", M: "manual", n: "netrc", N: "no-buffer",
    O: "remote-name", p: "proxytunnel", q: "disable", R: "remote-time", s: "silent", S: "show-error", v: "verbose",
    V: "version", Z: "parallel", ":": "next", "#": "progress-bar", "0": "http1.0", "1": "tlsv1", "2": "sslv2",
    "3": "sslv3", "4": "ipv4", "6": "ipv6",
};
```

`CURL_VALUE_OPTIONS = new Set("…".split(" "))`, all 146 value options of `curl.exe --help all` (8.23.0):

```
abstract-unix-socket alt-svc aws-sigv4 cacert capath cert cert-type ciphers config connect-timeout connect-to continue-at cookie cookie-jar
create-file-mode crlfile curves data data-ascii data-binary data-raw data-urlencode delegation dns-interface dns-ipv4-addr dns-ipv6-addr
dns-servers doh-url dump-header ech egd-file engine etag-compare etag-save expect100-timeout form form-string ftp-account
ftp-alternative-to-user ftp-method ftp-port ftp-ssl-ccc-mode happy-eyeballs-timeout-ms haproxy-clientip header help hostpubmd5 hostpubsha256
hsts interface ip-tos ipfs-gateway json keepalive-cnt keepalive-time key key-type knownhosts krb libcurl limit-rate local-port login-options
mail-auth mail-from mail-rcpt max-filesize max-redirs max-time netrc-file noproxy oauth2-bearer output output-dir parallel-max
parallel-max-host pass pinnedpubkey preproxy proto proto-default proto-redir proxy proxy-cacert proxy-capath proxy-cert proxy-cert-type
proxy-ciphers proxy-crlfile proxy-header proxy-key proxy-key-type proxy-pass proxy-pinnedpubkey proxy-service-name proxy-tls13-ciphers
proxy-tlsauthtype proxy-tlspassword proxy-tlsuser proxy-user proxy1.0 pubkey quote random-file range rate referer request request-target
resolve retry retry-delay retry-max-time sasl-authzid service-name sigalgs socks4 socks4a socks5 socks5-gssapi-service socks5-hostname
speed-limit speed-time ssl-sessions stderr telnet-option tftp-blksize time-cond tls-max tls13-ciphers tlsauthtype tlspassword tlsuser trace
trace-ascii trace-config unix-socket upload-file upload-flags url url-query user user-agent variable vlan-priority write-out
```

`CURL_SILENT`: options that do not change the request that the app or the board sends (output, progress, timing, retries, protocol version):

```
alt-svc basic ciphers compressed connect-timeout cookie-jar create-dirs create-file-mode curves disable dump-header etag-save
expect100-timeout fail fail-early fail-with-body globoff happy-eyeballs-timeout-ms hsts http1.1 http2 http3 include ip-tos ipv4 ipv6
keepalive-cnt keepalive-time libcurl limit-rate location max-filesize max-redirs max-time no-alpn no-buffer no-clobber no-keepalive
no-progress-meter no-sessionid out-null output output-dir parallel parallel-max parallel-max-host progress-bar remote-header-name
remote-name remote-name-all remote-time remove-on-error retry retry-all-errors retry-connrefused retry-delay retry-max-time show-error
show-headers silent speed-limit speed-time stderr styled-output suppress-connect-headers tcp-fastopen tcp-nodelay tls-max tls13-ciphers
tlsv1 tlsv1.0 tlsv1.1 tlsv1.2 tlsv1.3 trace trace-ascii trace-config verbose vlan-priority write-out xattr
```

Every other option that the reader does not apply is **named** in `ignored`, as written: for example `-x`/`--proxy` and all `--proxy-*`,
`--socks*`, `--noproxy`, `-k`/`--insecure`, `--cacert`, `--capath`, `-E`/`--cert`, `--key`, `--resolve`, `--connect-to`, `--unix-socket`,
`--interface`, `--digest`, `--ntlm`, `--negotiate`, `--anyauth`, `--aws-sigv4`, `-n`/`--netrc*`, `--location-trusted`, `-0`/`--http1.0`,
`--path-as-is`, `--request-target`, `-C`, `-z`, and an option that this table does not know.

### 6. [x] `read-curl.ts`

`readCurl(source, shell): ParsedHttpCommand | null`. Tokenize with the shell's tokenizer; `words[0]` must be `curl` or `curl.exe`. `rest` goes into `ignored`.

Option walk (long, `--name=value`, short clusters `-sSLo file` / `-XPOST`, `--` ends options, `-:`/`--next` stops and is named):

```ts
for (let i = 1; i < words.length; i++) {
    const word = words[i];
    if (!optionsEnded && word === "--") { optionsEnded = true; continue; }
    if (optionsEnded || word.length < 2 || word[0] !== "-") { candidates.push(word); continue; }
    if (word.startsWith("--")) {
        const eq = word.indexOf("=");
        const name = word.slice(2, eq < 0 ? undefined : eq);
        const value = !CURL_VALUE_OPTIONS.has(name) ? undefined : eq < 0 ? words[++i] : word.slice(eq + 1);
        if (name === "next") { ignored.push(word); break; }
        apply(name, value, `--${name}`);
        continue;
    }
    for (let j = 1; j < word.length; j++) {
        const name = CURL_SHORT[word[j]] ?? word[j];
        if (!CURL_VALUE_OPTIONS.has(name)) { apply(name, undefined, `-${word[j]}`); continue; }
        apply(name, word.slice(j + 1) || words[++i], `-${word[j]}`);
        break;
    }
}
```
(`-:` is handled like `--next`.) A value option without a value does nothing.

`apply(name, value, written)`:

| name | action |
|---|---|
| `header` | `@file` → `unreadFiles`. `Name: value` (value trimmed) → append to the list (repeats are kept). `Name:` with an empty value → add the lower-case name to `removed`. No `:` and a final `;` → empty value. Anything else: nothing, as curl does |
| `request` | `method = value.toUpperCase()` |
| `url` | `@file` → `unreadFiles`; else `explicitUrl = value` |
| `data`, `data-ascii`, `data-binary` | `@file` → data piece `{ file }`; `@-` → named; else `{ text }` |
| `data-raw` | `{ text }` |
| `data-urlencode` | `encodeData(value)` below |
| `json` | as `data`, into the `json` list |
| `url-query` | `+literal`, else `encodeData`; added to the URL at the end; a file → `unreadFiles` |
| `form` | `readFormPart(value)` below |
| `form-string` | name before the first `=`, value after it, literal text part |
| `upload-file` | `upload = value`; `-` or `.` (stdin) → named |
| `get` / `head` | `asQuery` / `head` |
| `cookie` | holds `=` → `cookies.push`; else `unreadFiles` |
| `user` (`name` gets `:` added), `oauth2-bearer`, `user-agent`, `referer` (cut `;auto`), `range` | remembered |
| `config` | `unreadFiles` |
| in `CURL_SILENT` | nothing |
| everything else | `ignored.push(written)` (once per spelling) |

```ts
/** `name=text` keeps the name; `=text` and `text` are encoded whole; `@file` and `name@file` need the file. */
function encodeData(value: string): { text: string } | { file: string } {
    const at = value.search(/[=@]/);
    if (at < 0) return { text: encodeURIComponent(value) };
    if (value[at] === "@") return { file: value.slice(at + 1) };
    const name = value.slice(0, at);
    return { text: `${name ? `${name}=` : ""}${encodeURIComponent(value.slice(at + 1))}` };
}

/** `name=text`, `name=@path` or `name=@"pa\"th";type=a/b;filename=x`. `<file` (content from a file) is not read. */
function readFormPart(value: string): HttpPart | { file: string } | null {
    const eq = value.indexOf("=");
    if (eq < 1) return null;                       // named as `-F`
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
    const param = (key: string) => new RegExp(`;\\s*${key}=("[^"]*"|[^;]*)`).exec(tail)?.[1].replace(/^"|"$/g, "");
    return { name, value: main, isFile: marker === "@", contentType: param("type"), fileName: param("filename") };
}
```
A second file in one field (`@a,b`) and `;headers=` are named.

After the walk:

1. URL: `explicitUrl`, else the first candidate with a scheme, else the first that looks like a host, else the first candidate (today's three
   regular expressions). Other candidates are named. No URL → `null`.
2. Body, in this order: `parts` non-empty → `multipart` (data pieces are then named `-d`, `upload` named `-T`); `upload` → `file`, and a URL path
   that ends with `/` gets the file's base name (`encodeURIComponent`); `json` (joined with `""`) or `data` (joined with `&`): a single `{ file }`
   piece → `file` (with `-d`, also name `-d @file`: curl removes line breaks, the board sends the bytes); a `{ file }` among other pieces →
   `unreadFiles`, the rest is the text; else `text`, or `none` when empty.
3. `asQuery` with text: append to the URL with `?` or `&`, body `none` (a file with `-G` → `unreadFiles`). Then `--url-query` parts.
4. Implied headers, each only when the list has no such name and `removed` does not hold it: `Authorization` (`Basic` + base64 of the UTF-8
   bytes, `btoa(String.fromCharCode(...new TextEncoder().encode(user)))`; or `Bearer`), `User-Agent`, `Referer`, `Range: bytes=<r>`, `Cookie`
   (`cookies.join("; ")`); for `json`: `Content-Type: application/json`, `Accept: application/json`; else for a `text` or `file` body from
   `-d`: `Content-Type: application/x-www-form-urlencoded`.
5. A `multipart` body drops a `multipart/…` `Content-Type` header (its boundary belongs to the sender).
6. `method = method || (head ? "HEAD" : asQuery ? "GET" : upload ? "PUT" : body.kind !== "none" ? "POST" : "GET")`.

### 7. [x] `read-fetch.ts`: JavaScript literals, nothing is evaluated

Accepted program (the writer's shapes and the browsers' "Copy as fetch"):

```
[ const { openAsBlob } = await import("node:fs"); ]
[ const NAME = new FormData();  { NAME.append(<string>, <part>[, <string>]); } ]
[ const|let|var NAME = ] [ await ] fetch(<string> [, <object>] ) [;]
```

Text after the call is named in `ignored`. Values: strings in `'…'`, `"…"` and `` `…` `` without `${`, with all JavaScript escapes
(`\n \r \t \b \f \v \0 \xHH \uHHHH \u{…}`, escaped line end); numbers; `true`, `false`, `null`, `undefined`; arrays; objects with identifier,
string or number keys; trailing commas; `//` and `/* */` comments; `JSON.stringify(<value>)` (only the one-argument form); a declared FormData
name; `selectedFile(<string>)` and `await openAsBlob(<string>)` (a local file).

```ts
type Value =
    | string | number | boolean | null | undefined | Value[]
    | { object: [string, Value][] }
    | { file: string }
    | { form: HttpPart[] };

class Unreadable extends Error {}

class Reader {
    pos = 0;
    constructor(private readonly text: string, private readonly forms: Map<string, HttpPart[]>) {}
    skipSpace(): void;                       // whitespace and comments
    eat(token: string): boolean;             // after skipSpace
    expect(token: string): void;             // or throw Unreadable
    match(pattern: RegExp): string[] | null; // sticky pattern at pos, after skipSpace
    string(): string;
    value(): Value;
    /** Moves past one unreadable expression: up to a `,` or a closing bracket at depth 0, over strings and comments. */
    skipExpression(): void;
    atSeparator(): boolean;                  // next is `,`, `}`, `]` or `)`
}
```

A property value of the options object is read with `value()` followed by a check of `atSeparator()`; on `Unreadable` the reader goes back to
the start of the value, calls `skipExpression()` and records the key. An unreadable `method`, `headers` or `body` → the whole parse returns
`null` (a request without them would be another request). Any other unreadable key is named.

Mapping: `method` (upper case, default `GET`); `headers` as an object or as an array of pairs (repeats kept); `referrer` (a non-empty URL) →
`Referer` header unless present; `body`: string → `text`, `{ form }` → `multipart`, `{ file }` → `file`, `null`/`undefined`/`""` → none,
`JSON.stringify` result → `text`. Silent keys: `mode credentials referrerPolicy cache redirect keepalive signal priority integrity duplex window`.
Every other key is named. A `FormData` file part has `contentType: "application/octet-stream"`. A first argument that is not a string → `null`.

### 8. [x] `form-body.ts`

```ts
export interface FormField { key: string; value: string }

/** The bytes that the board sends for a form table. */
export const encodeFormFields = (fields: FormField[]): string =>
    fields.map((f) => `${encodeURIComponent(f.key)}=${encodeURIComponent(f.value)}`).join("&");

const ENCODED = /^(?:[A-Za-z0-9\-._~!'()*+]|%[\dA-Fa-f]{2})*$/;

/** The table of a form body, or null when a table would not send the same data: the text then stays raw. `+` is a space. */
export function decodeFormFields(text: string): FormField[] | null {
    const fields: FormField[] = [];
    for (const pair of text.split("&")) {
        const eq = pair.indexOf("=");
        const [key, value] = [pair.slice(0, eq), pair.slice(eq + 1)];
        if (eq < 1 || !ENCODED.test(key) || !ENCODED.test(value)) return null;
        try {
            const decode = (s: string) => decodeURIComponent(s.replace(/\+/g, "%20"));
            fields.push({ key: decode(key), value: decode(value) });
        } catch { return null; }
    }
    return fields.every((f) => f.key === f.key.trim() && f.key) ? fields : null;
}
```

So `-d '{"a":1}'` (curl's default form content type) stays raw, and `q=hello+world` is the value `hello world`.

### 9. [x] `write-curl.ts`, `quote-bash.ts`, `quote-cmd.ts`

One argument list for all shells:

```ts
export interface CurlArgument { option?: string; value?: string; /** a line break is data here */ multiline?: boolean }

export function curlArguments({ method, url, headers, body }: HttpCommand): CurlArgument[] {
    // curl reads these as an option or as the name of a local file.
    if (/^[-@]/.test(url) || headers.some((h) => h.name.startsWith("@"))) throw new HttpCommandError("fileOrOption");
    if (headers.some((h) => !h.name || /[:;]/.test(h.name))) throw new HttpCommandError("headerName");
    const args: CurlArgument[] = [{ value: url }];
    if (/[[\]{}]/.test(url)) args.push({ option: "-g" });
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
            if (!part.isFile) { args.push({ option: "--form-string", value: `${part.name}=${part.value}`, multiline: true }); continue; }
            if (part.value === "-") throw new HttpCommandError("filePath");
            const path = part.value.replace(/[\\"]/g, "\\$&");
            args.push({ option: "-F", value: `${part.name}=@"${path}";type=${part.contentType ?? "application/octet-stream"}` });
        }
    }
    return args;
}
```

`quote-bash.ts` (Chrome's rule):

```ts
/** A control character or `!` would act as a key press or as history expansion in a paste: write it as an escape. */
export function quoteBash(value: string): string {
    if (!/[\x00-\x1f\x7f-\x9f!]/.test(value)) return `'${value.replace(/'/g, "'\\''")}'`;
    const hex = (c: string) => Array.from(new TextEncoder().encode(c), (b) => `\\x${b.toString(16).padStart(2, "0")}`).join("");
    return `$'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\n/g, "\\n").replace(/\r/g, "\\r")
        .replace(/\t/g, "\\t").replace(/[\x00-\x1f\x7f-\x9f!]/g, hex)}'`;
}

export function writeBash(command: HttpCommand, lineBreaks: boolean): string {
    const parts = curlArguments(command).map(({ option, value }) =>
        [option, value === undefined ? undefined : quoteBash(value)].filter(Boolean).join(" "));
    return ["curl", ...parts].join(lineBreaks ? " \\\n  " : " ");
}
```
NUL is refused earlier by `checkCommand`. Add `eslint-disable-next-line no-control-regex` with the reason.

`quote-cmd.ts`: move `CMD_LINE_LIMIT`, `CMD_LINE_MAX`, `CMD_ARGS_LIMIT`, `quoteCmdArgument`, `wrapCmdLines` and `plainJsonWhitespace` from
`request-copy.js` unchanged except types and `throw new HttpCommandError("tooLong")`.

```ts
export function writeCmd(command: HttpCommand): string {
    const body = command.body.kind === "text" ? { ...command.body, text: plainJsonWhitespace(command.body.text) } : command.body;
    const args = curlArguments({ ...command, body });
    // Typed or pasted, a control character acts as a key; a line break can stand only in data.
    for (const { value, multiline } of args) {
        if (value !== undefined && (/[\x00-\x09\x0b-\x1f\x7f]/.test(value) || (!multiline && value.includes("\n")))) {
            throw new HttpCommandError("controlChar");
        }
    }
    const size = args.reduce((sum, { value = "" }) => sum + value.length + (value.match(/["\\]/g)?.length ?? 0) + 16, 0);
    if (size > CMD_ARGS_LIMIT) throw new HttpCommandError("tooLong");
    const parts = args.map(({ option, value }) =>
        [option, value === undefined ? undefined : quoteCmdArgument(value)].filter(Boolean).join(" "));
    return wrapCmdLines(["curl", ...parts].join(" ^\n  "));
}
```

### 10. [x] `write-fetch.ts`

- Options only when needed: `method` (not `GET`), `headers`, `body`. All strings through `JSON.stringify`.
- `headers` is an object; when a name repeats (compared in lower case) it is an array of `[name, value]` pairs.
- A multipart body drops the `Content-Type` header.
- `body`: text → string; multipart → `const form = new FormData();`, one `form.append(…)` line per part, `body: form`; file → the file expression.
- File expression. Browser: `selectedFile("C:\\dir\\a.bin")` under the line `// Choose this file yourself: a page cannot read a local path.`
  Node: `await openAsBlob("C:\\dir\\a.bin")`, and the program starts with `const { openAsBlob } = await import("node:fs");`. A file part gets the
  base name of the path as third argument. `selectedFile` is not defined, so the browser form fails instead of sending an empty file.
- Call: `fetch(url, {…});`, for Node `const res = await fetch(url, {…});`.

### 11. [x] Build: `scripts/lib/http-command-build.mjs`, `scripts/build-rest-client-lib.mjs`

```js
// scripts/lib/http-command-build.mjs
import { build } from "esbuild";
import { resolve } from "node:path";

export const HTTP_COMMAND_LIB = "assets/boards/rest-client/lib/http-command.js";

export async function buildHttpCommandLib(root) {
    const result = await build({
        absWorkingDir: root,
        entryPoints: ["src/shared/http-command/http-command.ts"],
        outfile: resolve(root, HTTP_COMMAND_LIB),
        bundle: true, format: "esm", platform: "browser", target: "es2022", minify: false, charset: "utf8", write: false,
        banner: { js: "// Generated from src/shared/http-command/. Do not edit: npm run build-rest-client-lib" },
        logLevel: "silent",
    });
    return result.outputFiles[0].text;
}
```
`build-rest-client-lib.mjs` calls it after the CodeMirror build and writes the text with `writeFile`. Commit `lib/http-command.js`.

### 12. [x] `scripts/bundled-boards-check.mjs` and `package.json`

```js
// Bundled boards carry generated and copied files (run by `npm run lint`): each must equal its source.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { buildHttpCommandLib, HTTP_COMMAND_LIB } from "./lib/http-command-build.mjs";

const root = process.cwd();
// core.autocrlf=true: a text file is CRLF in one checkout and LF in another.
const read = (file) => readFileSync(file, "utf8").replace(/\r\n/g, "\n");
const failures = [];

if (!existsSync(HTTP_COMMAND_LIB) || read(HTTP_COMMAND_LIB) !== (await buildHttpCommandLib(root)).replace(/\r\n/g, "\n")) {
    failures.push(`${HTTP_COMMAND_LIB} is out of date: run npm run build-rest-client-lib`);
}
const COPIES = [["board-base.css", "assets/board-base.css"], ["styles/dialog.css", "boards-assets/dialog.css"]];
for (const board of readdirSync("assets/boards")) {
    for (const [name, source] of COPIES) {
        const copy = `assets/boards/${board}/${name}`;
        if (existsSync(copy) && read(copy) !== read(source)) failures.push(`${copy} differs from ${source}`);
    }
}
if (failures.length) {
    console.error(failures.join("\n"));
    process.exitCode = 1;
}
```
`package.json`: append ` && node scripts/bundled-boards-check.mjs` to `lint`.

`assets/boards/rest-client/board-base.css`: add, where the source has them (keep the file's CRLF):
```css
/* `.p-btn` sets `display`, which beats the user-agent `[hidden]` rule, so restore it. */
.p-btn[hidden] { display: none; }
```

### 13. [x] Board adapter: `assets/boards/rest-client/src/http-command-adapter.js` (new)

```js
import { decodeFormFields, encodeFormFields, findHeader, HttpCommandError, parseHttpCommand, writeHttpCommand } from "../lib/http-command.js";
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

function toCommand(request) {
    const headers = request.headers.filter(h => h.enabled && h.key.trim()).map(h => ({ name: h.key.trim(), value: h.value }));
    return { method: request.method, url: request.url, headers, body: toBody(request) };
}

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
    if (body.kind === "file") Object.assign(changes, { bodyType: "binary", binaryFilePath: body.path });
    else if (body.kind === "multipart") {
        changes.bodyType = "form-data";
        changes.formDataEntries = body.parts.map(p => ({ key: p.name, value: p.value, type: p.isFile ? "file" : "text", enabled: true }));
        // The table holds no type and no file name.
        if (body.parts.some(p => p.fileName || (p.contentType && !(p.isFile && p.contentType === "application/octet-stream")))) {
            ignored.push("-F type=/filename=");
        }
    } else if (body.kind === "text") {
        const fields = isForm ? decodeFormFields(body.text) : null;
        if (fields) Object.assign(changes, { bodyType: "form-urlencoded", formData: fields.map(f => ({ ...f, enabled: true })) });
        else Object.assign(changes, { bodyType: "raw", body: body.text, bodyLanguage: languageOf(contentType) });
    } else if (isForm) changes.bodyType = "form-urlencoded";
    return { changes, ignored };
}
```
`languageOf(contentType)` is today's `json` / `javascript` / `html` / `xml` / `plaintext` chain from `detectBodyType`.

Other board files:

- **Delete** `src/request-parser.js`.
- `src/request-copy.js`: keeps `createCopyMenu`; delete all serializers and quoting. `COPY_FORMATS` becomes
  `[["request.copyAs.curlBash","curl-bash"], ["request.copyAs.curlCmd","curl-cmd"], ["request.copyAs.fetch","fetch"], ["request.copyAs.fetchNode","fetch-node"]]`
  and the click handler writes `copyRequestAs(request, format)`. Menu order stays (the test selects `nth-of-type(2)`).
- `src/ai-vision-model.js` `copyAs`: replace the `serializers` map with a list of the four format ids, keep the "Unsupported" error, return
  `copyRequestAs(cloneRequest(request), format)`.
- `src/request-execution.js`: the `form-urlencoded` branch of `buildBody` becomes `return formTableBody(request.formData);`.
- `src/request-builder.js`, the paste handler only (US-2610 rewrites the file next):

```js
// before: trimmed check, parseClipboardRequest(pasted), model.updateSelected({ seven fields })
url.addEventListener("paste", event => {
    const read = readPastedRequest(event.clipboardData?.getData("text") ?? "");
    if (!read) return;                       // not a command: the text is pasted, as today
    event.preventDefault();
    model.updateSelected(read.changes);
    if (read.ignored.length) persephone.notify(t("request.paste.ignored", { options: read.ignored.join(", ") }), "warning");
});
```

- `lang/en.json` (other 17 files at epic end): remove `errors.copyCmdFileOrOption`; add:

| Key | English |
|---|---|
| `errors.copyNul` | `Cannot copy: the request contains a NUL character.` |
| `errors.copyLineBreak` | `Cannot copy: the URL, the method, a header, a field name or a file path contains a line break.` |
| `errors.copyFileOrOption` | `Cannot copy: curl would read a URL that starts with - or @, or a header name that starts with @, as an option or a local file.` |
| `errors.copyHeaderName` | `Cannot copy as cURL: a header name contains a colon or a semicolon.` |
| `errors.copyFormName` | `Cannot copy as cURL: a form field name contains "=".` |
| `errors.copyFilePath` | `Cannot copy as cURL: curl would read the file path "-" as its input.` |
| `errors.copyHeadBody` | `Cannot copy as cURL: a HEAD request cannot have a body.` |
| `request.paste.ignored` | `Ignored parts of the pasted command: {options}` |

`errors.copyCmdControlChar` and `errors.copyCmdTooLong` stay.

- `guides/index.md`: a section "Copy and paste of commands": the four formats; a paste into the URL field reads cURL (bash, cmd, PowerShell) and
  fetch; ignored options are named; a file of a command shows as the body and is read only on Send; file bodies in the fetch formats
  (`selectedFile`, `openAsBlob`). Change the `copyAs("curl-cmd") throws …` sentence to: `copyAs(format)` throws when the format cannot carry
  the request.

### 14. [x] App side

`src/renderer/core/utils/http-request.ts` (new); **delete** `curl-parser.ts`.

```ts
export interface ParsedHttpRequest { url: string; method: string; headers: Record<string, string>; body: string }   // same shape: persisted video state
export type HttpRequestRead = { kind: "request"; request: ParsedHttpRequest } | { kind: "needsFile"; file: string };

/** A command as the app sends it at once. A local file is never read here. */
export function readHttpRequest(text: string): HttpRequestRead | null;
```

- `needsFile`: a `file` body, a multipart part with `isFile`, or `unreadFiles` not empty (`file` = the first path).
- Header record: names compared in lower case, the first spelling wins; repeated values joined with `, `, `Cookie` values with `; `.
- Multipart without files: build the body here (boundary `----PersephoneFormBoundary`, or a longer one that no value contains; `\r\n` lines,
  `"` in a name written `%22` as curl does) and set `Content-Type: multipart/form-data; boundary=…`.

`src/renderer/content/parsers.ts`:

```ts
// before
if (!/^(curl\s|fetch\()/i.test(trimmed)) return;
const parsed = parseHttpRequest(trimmed);
if (!parsed) return;

// after
if (!looksLikeHttpCommand(trimmed)) return;
const read = readHttpRequest(trimmed);
if (!read) return;
if (read.kind === "needsFile") {
    data.action = { kind: "notice", message: t("api.commandNeedsFile", { file: read.file }), level: "warning" };
    return;
}
const parsed = read.request;
```

`editors/video/VideoEditor.ts` `submitUrl`: `needsFile` → `ui.notify(t("api.commandNeedsFile", …), "warning"); return;` (the text is not used
as a URL); else as today with `read?.request`.

Type import path only: `VideoEditor.ts`, `VideoStreamSession.ts`, `VideoView.ts`, `VPlayer.ts`, `video-pages.ts`, `api/pages/PagesModel.ts` (line 317).

One recognizer (guardrail 8), replacing `/^curl\s/i`: `content/link-utils.ts` `isUrlOrCurl`, `api/core-bootstrap.ts` `isLocalFileHref`,
`ui/link-menus/tree-context-menus.ts` ("Open in RestClient") use `looksLikeHttpCommand`.

`src/shared/i18n/en/api.ts`, next to `invalidFilePath` (translations at epic end):

```ts
commandNeedsFile: { message: "The command needs the local file \"{file}\", so nothing was sent. Paste the command into the URL field of the REST Client to send the file.", note: "Warning when an opened cURL or fetch command names a local file; `{file}` is its path." },
```

`editors/browser/network-log-links.ts` `buildCurl`: use the writer; delete `shellQuote` and `hasControlChar`.

```ts
function buildCurl(entry: NetworkLogEntry): string | undefined {
    const headers = Object.entries(entry.requestHeaders)
        .filter(([name]) => !name.startsWith(":"))                       // HTTP/2 pseudo-headers
        .map(([name, value]) => ({ name, value }));
    const write = (body: HttpBody) =>
        writeHttpCommand({ method: entry.method, url: entry.url, headers, body }, "curl-bash", { lineBreaks: false });
    const body: HttpBody = entry.requestBody ? { kind: "text", text: entry.requestBody } : { kind: "none" };
    try { return write(body); } catch { /* a body with NUL, or HEAD with a body: the command goes without it */ }
    try { return write({ kind: "none" }); } catch { return undefined; }  // the entry is left out of the list
}
```

### 15. [x] Tests (user level; see `.claude/skills/ui-tests/SKILL.md`)

No test reads the system clipboard. Paste is a synthetic `ClipboardEvent` on `[data-name="url-input"]`, as `copy-as.test.mjs` does; copies are
read with `editor.app.copyAs(format)`. Move `loopback`, `typeIntoCmd` and the paste step of `copy-as.test.mjs` into
`tests/boards/rest-client/helpers.mjs`.

**A. `tests/boards/rest-client/http-commands.test.mjs` (new), three tests**

1. `pasted commands of bash, cmd and PowerShell import as the request`: one open page, one table `[command, expected]`, each row with its own
   URL path; after each paste wait for that URL, then compare `method`, `url`, enabled `headers`, `bodyType`, `body`, `formData`,
   `formDataEntries`, `binaryFilePath`. Collect all differences and expect an empty list, so one run shows every failing row. Rows (all of the
   BRD-B11 table, then the rest):

| Row | Expected |
|---|---|
| `curl -X POST \` + CRLF + URL | POST, clean URL |
| Chrome cmd form with `&` in the URL and a JSON body | `?a=1&b=2`, exact JSON |
| `--data-raw 'it'\''s ok'` | raw `it's ok` |
| `$'a\nb\x21 \u00e9'` | real line break, `!`, `é` |
| `-u user:pass URL` | URL, Basic header |
| `-F a=1 -F 'f=@"C:\\x\\a;b.txt"'`; `--json '{"a":1}'` | form-data, POST; raw json with two headers |
| `-d a=1 -d b=2` | form table of two |
| `-d q=hello+world` | value `hello world` |
| `--data-urlencode 'q=100% sure'` | value `100% sure` |
| `-d '{"a":1}'` | raw, form content type |
| cmd: `-d "{\"p\":\"C:\\temp\"}"` | two backslashes |
| PowerShell: `curl.exe` with backtick lines and `'it''s'`; `'{\"a\":1}'` | `it's`; `{"a":1}` |
| unquoted `URL?x=1&y=2 \| jq .` | URL keeps `&y=2`; the notice names `jq .` |
| `-k -x http://127.0.0.1:9 -sS` | request read; notice names `-k, -x`, not `-s` |
| Chrome "Copy as fetch" with `referrer`, `credentials` | headers with `Referer`, no notice |
| hand-written `fetch(url, { method: 'post', body: JSON.stringify({a: 1}), })` | POST, `{"a":1}` |

   Unfixed: nearly every row differs (see BRD-B11); the fetch rows give GET without headers.

2. `a copied request pastes back as the same request in every format`: a collection with one request per case: raw JSON with quotes, `\`, `%`,
   `&`, `!` and line breaks; raw body without content type; form table with space, `+ & =` and `é`; multipart with text (`@x;type=y "q"`) and a
   file path with space and `;`; binary; GET with a body; HEAD; two equal header names and an empty header. For each case and each of the four
   formats: `copyAs`, paste into a second request, compare as in test 1 (`Content-Type` left out for multipart); HEAD has no body in any case.
   Unfixed: multipart and binary arrive empty, both fetch formats lose method and headers.

3. `what a command cannot carry is refused with its reason`: `copyAs` rejects for HEAD with a body (cURL), URL starting `@`, header name `a:b`,
   form field name `a=b`, a NUL in the body (all formats), `\t` in cmd; and succeeds for `\t` in bash (`$'`). Assert a part of each message.
   Unfixed: most of them return a command.

**B. `tests/boards/rest-client/copy-as.test.mjs`: one new test**, the existing three stay unchanged (the cmd control-character text is kept).

- `copied commands with file bodies reach the server from cmd` (`requires: ["windows"]`): a multipart request (text field, a file from a folder
  with a space and `;` in its name) and a binary request; `copyAs("curl-cmd")`, `typeIntoCmd`; compare the parts and bytes, marker absent.
  Unfixed: the server gets no fields and no bytes.
- `a copied bash command sends the request and runs nothing else` (`requires: ["git"]`, run with `--with git`): bash is `bash` on Linux and
  `<Git>/bin/bash.exe` on Windows, found from `git --exec-path` (`<Git>/mingw64/libexec/git-core`, three levels up). Spawn
  `bash --noprofile --norc`, command on stdin, environment as for cmd (no proxy variables, `HOME`/`CURL_HOME` in the run folder) plus
  `MSYS_NO_PATHCONV=1` and `MSYS2_ARG_CONV_EXCL=*`. ASCII values: `'`, `$(echo x>marker)`, backticks, `!!`, TAB, CR, ESC, LF followed by
  `echo x>marker`, `[1]` in the URL, a binary file and a multipart file. Expect exact body and headers, no marker.
  Unfixed: no file bodies; `[1]` makes curl fail (no `-g`).

**C. `tests/core/open-links/curl-commands.test.mjs`: two new tests**, the three existing stay.

- `curl link: bash quoting and repeated headers reach the address`: `curl $'URL' \` + CRLF, `-H 'X-A: 1' -H 'X-A: 2' --data-raw 'it'\''s'`.
  Expect `x-a: 1, 2` and body `it's`. Unfixed: no echo page or a wrong body.
- `curl link: a command that needs a local file sends nothing`: `curl -F f=@C:\x\a.txt URL` and `curl -H @h.txt URL` with
  `ctx.httpUrl("/guarded?…")` (the fixture counts requests per marker); expect the alert with `needs the local file` and a count of 0.
  Unfixed: a GET arrives.

Run only these, by name. Record results in this document. Also run `tests/browser/page-tools` "Show Resources" test by name (it matches the
`curl '<url>'` prefix, which stays) and the two video tests that submit a cURL command.

### 16. [x] Documents

`doc/architecture/key-files/app-api.md` line 88 (new owner: `src/shared/http-command/`, `core/utils/http-request.ts`);
`doc/architecture/browser-editor.md` "Show Resources" (shared writer; control characters are escaped as `$'…'`); at completion `/userdoc`
(`assets/guides/getting-started.md`, `editors/video.md`, `whats-new.md`). Remove the backlog row about the board's cURL parser if it is there.

## Concerns

Decisions taken (no open questions):

- **Shell recognition is a rule, not a proof.** A command without any marker is read as cmd; bash and cmd differ then only in unquoted or
  double-quoted `\\`, `\$` and `^`. `curl.exe` with single quotes is read as PowerShell, so a Git Bash `'it'\''s'` typed after `curl.exe` without
  a line continuation would be read wrongly.
- **PowerShell 5.1 and 7.3 differ.** A value whose quotes are all escaped is unescaped; every other value is taken as PowerShell parses it.
- **Lenient end of command.** A command whose lines are not continued loses the lines after the first; the notice names them. An opened link
  (app side) has no notice for ignored parts, as today; only a needed file stops it.
- **fetch is not curl.** Real browser `fetch` adds `text/plain` to a string body without a content type and refuses a body on GET and HEAD. Both
  texts import as the same request; only their run outside Persephone differs.
- **Git Bash on Windows** rewrites an argument that starts with `/` into a Windows path, and its own curl loses non-ASCII characters. Both are
  properties of that shell; the text is correct bash.
- **Not carried by the board's table:** a multipart part's content type and file name, `-d @file` line-break removal. They are named on paste.
- **A pasted file path** is only shown; the board reads the file on Send. The body section shows the path, so the user sees what is sent.
- `header` values are trimmed on reading (HTTP drops the spaces).

Deviations from the epic design: the fetch reader also reads the `FormData`, `openAsBlob` and `selectedFile` statements that the writer emits;
file parts in fetch are real expressions (not only a comment), so nothing wrong can be sent; `headBody`, `headerName`, `formName` and `filePath`
are refusals in addition to the listed ones.

## Acceptance criteria

- [x] `src/shared/http-command/` is the only reader and writer of cURL and fetch text; `curl-parser.ts` and `request-parser.js` are deleted, and
      `network-log-links.ts` uses the writer.
- [x] Every row of the BRD-B11 table imports correctly, in the app and in the board.
- [x] A copied request of every body type pastes back as the same request in all four formats, or is refused with a reason.
- [x] A command typed into cmd and bash sends the request with its file bodies and runs nothing else.
- [x] An opened command that needs a local file sends nothing and says so.
- [x] `npm run lint` fails when `lib/http-command.js` or a copied board style differs from its source.
- [x] `npm run typecheck`, `npm run lint` and the named tests pass; live smoke: paste a command into the board, copy it in each format.

## Files Changed

| File | Change |
|---|---|
| `src/shared/http-command/{types,headers,http-command,recognize,tokenize,curl-options,read-curl,read-fetch,form-body,write-curl,quote-bash,quote-cmd,write-fetch}.ts` | new |
| `src/renderer/core/utils/http-request.ts` | new: app adapter |
| `src/renderer/core/utils/curl-parser.ts` | delete |
| `src/renderer/content/{parsers,link-utils}.ts`, `api/core-bootstrap.ts`, `ui/link-menus/tree-context-menus.ts` | shared recognizer; notice |
| `src/renderer/editors/video/{VideoEditor,VideoStreamSession,VideoView,VPlayer,video-pages}.ts`, `api/pages/PagesModel.ts` | import path; needs-file notice |
| `src/renderer/editors/browser/network-log-links.ts` | shared writer |
| `src/shared/i18n/en/api.ts` | `commandNeedsFile` |
| `assets/boards/rest-client/lib/http-command.js` | new, generated |
| `assets/boards/rest-client/src/http-command-adapter.js` | new |
| `assets/boards/rest-client/src/request-parser.js` | delete |
| `assets/boards/rest-client/src/{request-copy,request-builder,request-execution,ai-vision-model}.js` | use the adapter |
| `assets/boards/rest-client/{lang/en.json,guides/index.md,board-base.css}` | texts, guide, `[hidden]` rule |
| `scripts/lib/http-command-build.mjs`, `scripts/bundled-boards-check.mjs` | new |
| `scripts/build-rest-client-lib.mjs`, `package.json` | build and lint |
| `integration-test/tests/boards/rest-client/{http-commands.test.mjs,copy-as.test.mjs,helpers.mjs}`, `tests/core/open-links/curl-commands.test.mjs` | tests |
| `doc/architecture/{key-files/app-api.md,browser-editor.md}` | owners |

## No change needed

- `.gitattributes` (`lib/** -text` covers the new file), `eslint.config.mjs`, `tsconfig.json`, `typecheck-strict.mjs` (`src/shared` is listed).
- `content/builtin-schemes.ts`, `content/open-actions/*`: they get the same `url`, `method`, `headers`, `body`.
- `rest-client-model.js` (`openRequestIntent`), `rest-client-types.js`, `response-*.js`, `views/*`, `components/*`, `main.js`.
- `editors/video/NodeFetchHlsLoader.ts`; `scripting/api-wrapper/VideoEditorFacade.ts`.
- `assets/boards/terminal/board-base.css` and `rest-client/styles/dialog.css` (they equal their sources); the Excalidraw board.
- "Copy headers as JSON" in the board (not a command). No "Copy as PowerShell" format.

## Test results

Run one test at a time with `--with git`; "0 skipped" in every run.

| Test | Unfixed code | Fixed code |
|---|---|---|
| pasted commands of bash, cmd and PowerShell import as the request | failed: the rows differ (URL `\r` for a CRLF continuation, `it\s`, literal `$a\nb`, `user:pass` as URL) | passed |
| a copied request pastes back as the same request in every format | failed: fetch formats lose method and headers, cmd doubles a backslash | passed |
| what a command cannot carry is refused with its reason | failed: the requests are copied | passed |
| copied commands with file bodies reach the server from cmd | failed: fields and bytes missing | passed |
| a copied bash command sends the request and runs nothing else | failed: 2 of 3 requests arrive (`[1]` without `-g`) | passed |
| curl link: bash quoting and repeated headers reach the address | failed: no echo page | passed |
| curl link: a command that needs a local file sends nothing | failed: a GET arrives | passed |

Also passed on the fixed code: the three older `copy-as` tests, the three older `curl link` tests, "Show Resources opens a Links page
with DOM and fetched resources", "Video server: dropping a request closes a source that has not answered, after a redirect" and
"Video Player keeps cURL credentials off a redirect to another origin". No separate manual smoke test: the running dev app was in use
read-only by another agent, and the tests above paste into the board and copy in each format in a test instance.

**Checked by the epic owner** with a throwaway script against a loopback server: 240,000 random round trips (four formats, LF and CRLF, quotes, `%`, `!`,
`$( )`, control characters, non-ASCII) without a difference, and 360 random commands each typed into the real Git bash and `cmd.exe`, which all arrived
byte for byte while no marker command ran.

## Differences from the plan

- `looksLikeHttpCommand` skips leading `//` lines: the browser fetch text with a file starts with a comment.
- The paste notice does not name a file part's `filename` when it is the file's own name (the fetch writer emits it).
- From the review of `read-curl.ts`: only `-d` and `--data-ascii` files are named as `-d @file`; a `--data-urlencode` file goes to
  `unreadFiles`, never to a file body; `-b ''` does nothing. The paste test has a row for each, and the round trip expects no notice.

## Changed after the epic review

`read-curl.ts`: an empty `-d` adds curl's form content type; `--json` and `-d` pieces keep their order (`&` only before a `-d` piece); `-G` puts the data before a `#` fragment (each compared with
the real curl; rows r19, r23, r25 and r26 of the paste test). `commandHeaders` in the board's adapter is used by "Copy as" and Send; `tree-context-menus.ts` calls `isUrlOrCurl`.
