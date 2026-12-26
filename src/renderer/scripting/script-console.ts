/** The one `console` of a script context: native, captured (agent runs) and forwarded to the Log View. */
import { describeScriptArg } from "../../shared/script-values";
import type { ConsoleLogEntry } from "./ScriptContext";

type Level = ConsoleLogEntry["level"];
const LEVELS: readonly Level[] = ["log", "info", "warn", "error"];

export function createScriptConsole(
    consoleLogs: ConsoleLogEntry[] | undefined,
    forward: (level: Level, args: unknown[]) => void,
): Console {
    const native = globalThis.console as unknown as Record<string, unknown>;
    const result: Record<string, unknown> = {};
    for (const key of Object.keys(native)) {
        const member = native[key];
        // Bound native methods keep the DevTools source line of the caller.
        if (typeof member === "function") result[key] = member.bind(native);
    }
    for (const level of LEVELS) {
        result[level] = (...args: unknown[]) => {
            globalThis.console[level](...args);
            consoleLogs?.push({ level, args: args.map(describeScriptArg), timestamp: Date.now() });
            // A console call never throws.
            try { forward(level, args); } catch { /* the line stays in the native console */ }
        };
    }
    return result as unknown as Console;
}
