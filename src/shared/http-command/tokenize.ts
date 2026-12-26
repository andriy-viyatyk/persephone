// Shell quoting, reading. The command ends at an unquoted separator; `rest` holds the first words after it.
// Nothing is evaluated: $VAR, $( ) and %VAR% stay as text.

export interface Tokens { words: string[]; rest: string }

/** `&` inside an unquoted URL stays; `>` ends the command only where a redirection can start. */
function endsCommand(char: string, next: string, word: string | undefined, separators: string): boolean {
    if (char === "\n" || separators.includes(char)) return true;
    if (char === "&") return word === undefined || /^(?:$|[\s&|])/.test(next);
    if (char === ">" || char === "<") return word === undefined || /^\d+$/.test(word);
    return false;
}

const restWords = (text: string) => text.replace(/^[\s;&|]+/, "").trim().split(/\s+/, 2).join(" ").slice(0, 40);

/** null: a quote is not closed. */
export function tokenizeBash(text: string): Tokens | null {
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
                if (text[i] === "\\" && '\\"$`\n'.includes(text[i + 1] ?? " ")) {
                    i++;
                    if (text[i] === "\n") continue;
                }
                add(text[i]);
            }
        } else if (c === " " || c === "\t") {
            finish();
        } else if (endsCommand(c, text.slice(i + 1, i + 2), word, "|;")) {
            if ((c === ">" || c === "<") && word !== undefined) word = undefined;   // the 2 of 2>&1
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
    const flush = () => {
        if (bytes.length) value += decoder.decode(new Uint8Array(bytes));
        bytes = [];
    };
    for (let i = start; i < text.length; i++) {
        if (text[i] === "'") { flush(); return { value, end: i }; }
        if (text[i] !== "\\") { flush(); value += text[i]; continue; }
        const m = /^\\(?:x([\da-fA-F]{1,2})|([0-7]{1,3})|u([\da-fA-F]{1,4})|U([\da-fA-F]{1,8})|c([\s\S])|([\s\S]))/.exec(text.slice(i, i + 10));
        if (!m) return null;
        const [all, hex, octal, u4, u8, control, other] = m;
        if (hex || octal) {
            bytes.push(parseInt(hex || octal, hex ? 16 : 8) & 0xff);
        } else {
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

/** Two programs read a cmd line, so two steps: cmd.exe, then the C runtime of curl.exe. */
export function tokenizeCmd(text: string): Tokens | null {
    // cmd.exe: ^ escapes outside quotes; ^ + 1 line break continues, ^ + 2 is a line break.
    let line = "";
    let rest = "";
    let quoted = false;
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (c === "^" && !quoted) {
            if (text[i + 1] !== "\n") {
                line += text[++i] ?? "";
            } else {
                line += text[i + 2] ?? "";   // the third character is literal; a second LF gives LF
                i += 2;
            }
            continue;
        }
        if (c === '"') {
            quoted = !quoted;
        } else if (!quoted && endsCommand(c, text.slice(i + 1, i + 2), /[^ \t\n]+$/.exec(line)?.[0], "|")) {
            if (c === ">" || c === "<") line = line.replace(/(^|\s)\d+$/, "$1");
            rest = restWords(text.slice(i));
            break;
        }
        line += c;   // a line break inside quotes is kept (lenient)
    }
    const words = splitArguments(line);
    return words && { words, rest };
}

/** The C runtime rule: `\"` is a quote, 2n backslashes before a quote are n, `""` inside quotes is a quote. */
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

const POWERSHELL_ESCAPES: Record<string, string> = { n: "\n", r: "\r", t: "\t", 0: "\0" };

/** `'{\"a\":1}'` is what Windows PowerShell 5.1 needs: when every quote of a value is escaped, the escapes are for curl. */
function unescapeForNative(word: string): string {
    const quotes = word.match(/\\*"/g);
    // A match includes the quote, so an even length is an odd number of backslashes.
    if (!quotes || quotes.some((quote) => quote.length % 2 === 1)) return word;
    return word.replace(/(\\*)\\"/g, (_, slashes: string) => `${"\\".repeat(slashes.length / 2)}"`);
}

export function tokenizePowerShell(text: string): Tokens | null {
    const words: string[] = [];
    let word: string | undefined;
    let rest = "";
    const add = (part: string) => { word = (word ?? "") + part; };
    const finish = () => {
        if (word !== undefined && word !== "--%") words.push(unescapeForNative(word));
        word = undefined;
    };
    const escaped = (char: string) => POWERSHELL_ESCAPES[char] ?? char;
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (c === "`") {
            if (text[i + 1] !== "\n") add(escaped(text[i + 1] ?? ""));
            i++;
        } else if (c === "@" && (text[i + 1] === "'" || text[i + 1] === '"') && text[i + 2] === "\n") {
            const end = text.indexOf(`\n${text[i + 1]}@`, i + 2);
            if (end < 0) return null;
            add(text.slice(i + 3, end));
            i = end + 2;
        } else if (c === "'" || c === '"') {
            add("");
            for (i++; ; i++) {
                if (i >= text.length) return null;
                if (text[i] === c) {
                    if (text[i + 1] !== c) break;
                    i++;   // a doubled quote is one quote
                } else if (c === '"' && text[i] === "`") {
                    i++;
                    add(escaped(text[i] ?? ""));
                    continue;
                }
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
