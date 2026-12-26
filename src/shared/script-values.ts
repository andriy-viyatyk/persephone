/** How a script value becomes text: script results, console arguments, main-process script logs. */
import { errMessage } from "./utils";

/** JSON replacer: BigInt → text, Map → [key, value] pairs, Set → array, a real cycle → a marker. One per stringify call. */
export function scriptValueReplacer(): (this: unknown, key: string, value: unknown) => unknown {
    // The path to the value in hand: `shown` is what stringify walks, `source` what the script holds.
    const ancestors: { shown: unknown; source: object }[] = [];
    return function (this: unknown, _key, value) {
        if (typeof value === "bigint") return String(value);
        if (typeof value !== "object" || value === null) return value;
        while (ancestors.length && ancestors[ancestors.length - 1].shown !== this) ancestors.pop();
        if (ancestors.some((ancestor) => ancestor.source === value)) return "[Circular Reference]";
        const shown = value instanceof Map || value instanceof Set ? Array.from(value) : value;
        ancestors.push({ shown, source: value });
        return shown;
    };
}

/** One console argument as text. */
export function describeScriptArg(arg: unknown): string {
    if (typeof arg === "string") return arg;
    if (arg === undefined) return "undefined";
    if (arg === null) return "null";
    if (typeof arg === "number" || typeof arg === "boolean" || typeof arg === "bigint") return String(arg);
    if (arg instanceof Error) return `${arg.name}: ${arg.message}`;
    try {
        return JSON.stringify(arg, scriptValueReplacer()) ?? String(arg);
    } catch (error) {
        return errMessage(error, "Unserializable value");
    }
}
