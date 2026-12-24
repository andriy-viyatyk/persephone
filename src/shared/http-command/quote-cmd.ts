import { curlArguments } from "./write-curl";
import { HttpCommandError, type HttpCommand } from "./types";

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
function quoteCmdArgument(value: string): string {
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
function wrapCmdLines(command: string): string {
    let wrapped = "";
    let length = 0;
    for (const token of command.match(/\^\n\n|\^?\n|\^?[^\n]/gu) ?? []) {
        if (token.endsWith("\n")) { wrapped += token; length = 0; continue; }
        if (length + token.length > CMD_LINE_LIMIT && token !== "%") {
            const character = token.startsWith("^") && token.length > 1 ? token.slice(1) : token;
            wrapped += `^\n${character}`;
            length = character.length;
            continue;
        }
        wrapped += token;
        length += token.length;
        if (length > CMD_LINE_MAX) throw new HttpCommandError("tooLong");
    }
    return wrapped;
}

// A tab or a carriage return can stand only between the tokens of valid JSON, where any whitespace means the same.
function plainJsonWhitespace(body: string): string {
    if (!/[\t\r]/.test(body)) return body;
    try { JSON.parse(body); } catch { return body; }
    return body.replace(/\r\n?/g, "\n").replace(/\t/g, "  ");
}

export function writeCmd(command: HttpCommand): string {
    const body = command.body.kind === "text"
        ? { ...command.body, text: plainJsonWhitespace(command.body.text) }
        : command.body;
    const args = curlArguments({ ...command, body });
    // Typed or pasted, a control character acts as a key; a line break can stand only in data.
    for (const { value, multiline } of args) {
        if (value === undefined) continue;
        // eslint-disable-next-line no-control-regex -- finding control characters is the point
        if (/[\x00-\x09\x0b-\x1f\x7f]/.test(value) || (!multiline && value.includes("\n"))) {
            throw new HttpCommandError("controlChar");
        }
    }
    // What curl gets: the values, a backslash for each quote, and a few characters around each.
    const size = args.reduce((sum, { value = "" }) => sum + value.length + (value.match(/["\\]/g)?.length ?? 0) + 16, 0);
    if (size > CMD_ARGS_LIMIT) throw new HttpCommandError("tooLong");
    const parts = args.map(({ option, value }) =>
        [option, value === undefined ? undefined : quoteCmdArgument(value)].filter(Boolean).join(" "));
    return wrapCmdLines(["curl", ...parts].join(" ^\n  "));
}
