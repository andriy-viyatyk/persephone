import { t } from "./i18n.js";

// cmd.exe reads at most 8190 characters of one line and runs the rest as new commands.
const CMD_LINE_LIMIT = 8000;
const CMD_LINE_MAX = 8190;
// Windows starts no process with a command line over 32767 characters.
const CMD_ARGS_LIMIT = 32000;

/**
 * One argument of a command that is pasted into cmd.exe. Two programs read it, so it is quoted twice, inside out.
 *
 * 1. curl splits its command line by the rules of the C runtime: the argument stands in "...", a quote is \",
 *    and backslashes are doubled only where a quote follows them (also the closing one).
 * 2. cmd.exe reads the line first. ^ before every special character, the quotes too, so cmd never enters its
 *    quoted mode, where ^ does nothing and a quote of the value would end the mode and let the rest run as a
 *    command. A line break is ^ + two line breaks. A % is left as it is, and the character after it gets a ^: no
 *    text between two % is then the name of a variable. No ^ stands before a %, so a batch file, which removes
 *    single % characters, cannot strip a ^ from the character it protects.
 */
function quoteCmdArgument(value) {
    const argument = `"${value.replace(/(\\*)"/g, '$1$1\\"').replace(/\\+$/, "$&$&")}"`;
    let quoted = "";
    let afterPercent = false;
    for (const character of argument) {
        if (character === "\n") quoted += "^\n\n";
        else if (character === "%") quoted += "%";
        else if (afterPercent || "^&|<>()!\"".includes(character)) quoted += `^${character}`;
        else quoted += character;
        afterPercent = character === "%";
    }
    return quoted;
}

// Continues a long line with ^ + line break, which cmd removes. The first character of the next line is escaped
// by that ^, so it loses its own. No break before a %: see quoteCmdArgument.
function wrapCmdLines(command) {
    let wrapped = "";
    let length = 0;
    for (const token of command.match(/\^\n\n|\^?\n|\^?[^\n]/gu)) {
        if (token.endsWith("\n")) { wrapped += token; length = 0; continue; }
        if (length + token.length > CMD_LINE_LIMIT && token !== "%") {
            const character = token.startsWith("^") && token.length > 1 ? token.slice(1) : token;
            wrapped += `^\n${character}`;
            length = character.length;
            continue;
        }
        wrapped += token;
        length += token.length;
        if (length > CMD_LINE_MAX) throw new Error(t("errors.copyCmdTooLong"));
    }
    return wrapped;
}

function getEnabledHeaders(request) {
    return request.headers
        .filter(header => header.enabled && header.key.trim())
        .map(header => ({ key: header.key.trim(), value: header.value }));
}

function getBodyString(request) {
    if (request.bodyType === "none") return undefined;
    if (request.bodyType === "form-urlencoded") {
        const pairs = request.formData
            .filter(field => field.enabled && field.key.trim())
            .map(field => `${encodeURIComponent(field.key.trim())}=${encodeURIComponent(field.value)}`);
        return pairs.length > 0 ? pairs.join("&") : undefined;
    }
    return request.body || undefined;
}

const quoteBash = value => `'${value.replace(/'/g, "'\\''")}'`;

export function serializeAsCurlBash(request) {
    const parts = ["curl"];
    const headers = getEnabledHeaders(request);
    const body = getBodyString(request);
    parts.push(quoteBash(request.url));
    if (request.method !== "GET" || body) parts.push(`-X ${quoteBash(request.method)}`);
    for (const header of headers) parts.push(`-H ${quoteBash(`${header.key}: ${header.value}`)}`);
    if (body) parts.push(`--data-raw ${quoteBash(body)}`);
    return parts.join(" \\\n  ");
}

// A tab or a carriage return can stand only between the tokens of valid JSON, where any whitespace means the same.
function plainJsonWhitespace(body) {
    if (!body || !/[\t\r]/.test(body)) return body;
    try { JSON.parse(body); } catch { return body; }
    return body.replace(/\r\n?/g, "\n").replace(/\t/g, "  ");
}

export function serializeAsCurlCmd(request) {
    const headers = getEnabledHeaders(request);
    const body = plainJsonWhitespace(getBodyString(request));
    // Typed or pasted, these act as keys (Enter, Tab completion, Esc, Backspace) or end the input.
    const lines = [request.url, request.method, ...headers.flatMap(header => [header.key, header.value])];
    if ([...lines, body ?? ""].some(value => /[\x00-\x09\x0b-\x1f\x7f]/.test(value))
        || lines.some(value => value.includes("\n"))) {
        throw new Error(t("errors.copyCmdControlChar"));
    }
    // curl reads these as an option or as the name of a local file to read.
    if (/^[-@]/.test(request.url) || headers.some(header => header.key.startsWith("@"))) {
        throw new Error(t("errors.copyCmdFileOrOption"));
    }
    const values = [request.url];
    const parts = ["curl", quoteCmdArgument(request.url)];
    // Without -g, curl expands [1-3] and {a,b} in the address.
    if (/[[\]{}]/.test(request.url)) parts.push("-g");
    if (request.method !== "GET" || body) {
        parts.push(`-X ${quoteCmdArgument(request.method)}`);
        values.push(request.method);
    }
    for (const header of headers) {
        // "Name:" removes a header in curl; "Name;" sends it empty.
        const line = header.value.trim() ? `${header.key}: ${header.value}` : `${header.key};`;
        parts.push(`-H ${quoteCmdArgument(line)}`);
        values.push(line);
    }
    if (body) {
        parts.push(`--data-raw ${quoteCmdArgument(body)}`);
        values.push(body);
    }
    // What curl gets: the values, a backslash for each quote, and a few characters around each.
    const size = values.reduce((sum, value) => sum + value.length + (value.match(/["\\]/g)?.length ?? 0) + 16, 0);
    if (size > CMD_ARGS_LIMIT) throw new Error(t("errors.copyCmdTooLong"));
    return wrapCmdLines(parts.join(" ^\n  "));
}

export function serializeAsFetch(request) {
    return serializeFetch(request, false);
}

export function serializeAsFetchNodeJs(request) {
    return serializeFetch(request, true);
}

function serializeFetch(request, nodeJs) {
    const headers = getEnabledHeaders(request);
    const body = getBodyString(request);
    const options = [];
    if (request.method !== "GET") options.push(`  method: ${JSON.stringify(request.method)}`);
    if (headers.length > 0) {
        const entries = headers
            .map(header => `    ${JSON.stringify(header.key)}: ${JSON.stringify(header.value)}`)
            .join(",\n");
        options.push(`  headers: {\n${entries}\n  }`);
    }
    if (body) options.push(`  body: ${JSON.stringify(body)}`);
    const prefix = nodeJs ? "const res = await fetch" : "fetch";
    if (options.length === 0) return `${prefix}(${JSON.stringify(request.url)});`;
    return `${prefix}(${JSON.stringify(request.url)}, {\n${options.join(",\n")}\n});`;
}

const COPY_FORMATS = [
    ["request.copyAs.curlBash", serializeAsCurlBash],
    ["request.copyAs.curlCmd", serializeAsCurlCmd],
    ["request.copyAs.fetch", serializeAsFetch],
    ["request.copyAs.fetchNode", serializeAsFetchNodeJs],
];

export function createCopyMenu(model, anchor) {
    const menu = document.createElement("div");
    menu.className = "request-copy-menu";
    menu.setAttribute("role", "menu");
    for (const [label, serialize] of COPY_FORMATS) {
        const item = document.createElement("button");
        item.type = "button";
        item.textContent = t(label);
        item.setAttribute("role", "menuitem");
        item.addEventListener("click", async () => {
            try {
                const request = model.selectedRequest;
                if (request) await persephone.clipboard.writeText(serialize(request));
            } catch (error) {
                persephone.notify(error?.message || t("errors.copyRequest"), "error");
            }
            close();
        });
        menu.append(item);
    }
    const dismiss = event => { if (!menu.contains(event.target) && !anchor.contains(event.target)) close(); };
    const dismissKey = event => { if (event.key === "Escape") close(); };
    // Remove the listeners together with the menu, whoever removes it.
    const remove = menu.remove.bind(menu);
    function close() { document.removeEventListener("pointerdown", dismiss); document.removeEventListener("keydown", dismissKey); remove(); }
    menu.remove = close;
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", dismissKey);
    document.body.append(menu);
    const bounds = anchor.getBoundingClientRect();
    const menuBounds = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(4, Math.min(bounds.left, innerWidth - menuBounds.width - 4))}px`;
    menu.style.top = `${Math.max(4, Math.min(bounds.bottom, innerHeight - menuBounds.height - 4))}px`;
    return menu;
}
