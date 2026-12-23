import type { ScriptContext } from "./ScriptContext";

export const SCRIPT_GLOBALS = [
    ["app", "app"],
    ["page", "page"],
    ["io", "io"],
    ["styledText", "styledText"],
    ["preventOutput", "preventOutput"],
    ["require", "customRequire", "require"],
    ["console", "console", "console"],
] as const satisfies readonly (readonly [string, keyof ScriptContext, string?])[];

/**
 * Prefix for top-level scripts executed via fn.call(context).
 * Reads context properties from `this` (the ScriptContext instance).
 * `ui` is not in this list: see SCRIPT_UI_PREFIX.
 */
export const SCRIPT_PREFIX = `var ${SCRIPT_GLOBALS.map(([name, property]) => `${name}=this.${property}`).join(",")};\n`;

/** `ui` sits one function further out than the other globals, so a script may declare its own. */
export const SCRIPT_UI_PREFIX = "var ui=this.ui;";

/**
 * Prefix injected at the top of every library module loaded via require().
 * Reads context from globalThis.__activeScriptContext__ which is set by
 * ScriptContext.customRequire() before calling native require().
 *
 * `ui` is not in this list: see wrapModuleCode.
 */
export const MODULE_CONTEXT_PREFIX = "var __ctx=globalThis.__activeScriptContext__," +
    SCRIPT_GLOBALS.map((entry) => {
        const [name, property] = entry;
        // A module's own `require` (the CommonJS wrapper parameter) still resolves relative ids against
        // the module file, so the context wraps it instead of replacing it (ScriptContext.moduleRequire).
        if (name === "require") return "require=__ctx?__ctx.moduleRequire(require):require";
        const fallback = entry.length === 3 ? entry[2] : undefined;
        return `${name}=__ctx?.${property}${fallback ? `||${fallback}` : ""}`;
    }).join(",") + ";";

/** Name of the function a library module body runs in; `script-utils.ts` tells its frames by it. */
export const MODULE_WRAPPER_NAME = "__persephoneModule";

/**
 * The source compiled for a library module. The body gets its own function so it may declare its own
 * `ui`; it receives Node's wrapper parameters, `this` and `arguments`. No newline goes in front.
 */
export function wrapModuleCode(code: string): string {
    return "var ui=globalThis.__activeScriptContext__?.ui;" +
        `return Reflect.apply(function ${MODULE_WRAPPER_NAME}(exports,require,module,__filename,__dirname){` +
        MODULE_CONTEXT_PREFIX + code + "\n},this,arguments);";
}
