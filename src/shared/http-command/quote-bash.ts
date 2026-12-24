import { curlArguments } from "./write-curl";
import type { HttpCommand } from "./types";

const hex = (c: string) => Array.from(new TextEncoder().encode(c), (b) => `\\x${b.toString(16).padStart(2, "0")}`).join("");

/** A control character or `!` would act as a key press or as history expansion in a paste: write it as an escape. */
export function quoteBash(value: string): string {
    // eslint-disable-next-line no-control-regex -- finding control characters is the point
    if (!/[\x00-\x1f\x7f-\x9f!]/.test(value)) return `'${value.replace(/'/g, "'\\''")}'`;
    const escaped = value.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\n/g, "\\n").replace(/\r/g, "\\r")
        // eslint-disable-next-line no-control-regex -- as above
        .replace(/\t/g, "\\t").replace(/[\x00-\x1f\x7f-\x9f!]/g, hex);
    return `$'${escaped}'`;
}

export function writeBash(command: HttpCommand, lineBreaks: boolean): string {
    const parts = curlArguments(command).map(({ option, value }) =>
        [option, value === undefined ? undefined : quoteBash(value)].filter(Boolean).join(" "));
    return ["curl", ...parts].join(lineBreaks ? " \\\n  " : " ");
}
