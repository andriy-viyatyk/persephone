import type { ScriptContext } from "./ScriptContext";
import { SCRIPT_PREFIX, SCRIPT_UI_PREFIX } from "./script-globals";
import { compileScriptBody } from "../../shared/script-compiler";

/** `sourceURL` of a compiled script, so its stack frames can be told from the host's. */
export const SCRIPT_SOURCE_NAME = "persephone-script";
/** Lines in front of the script in a stack frame: 2 from `new Function` and 1 from the wrapper. */
export const SCRIPT_LINE_OFFSET = 3;

// The script starts on the line after the prefix; adding a line here changes SCRIPT_LINE_OFFSET.
const wrap = (body: string): string =>
    `${SCRIPT_UI_PREFIX}return (async function() { ${SCRIPT_PREFIX.trimEnd()}\n${body}\n});\n//# sourceURL=${SCRIPT_SOURCE_NAME}`;

/**
 * Run top-level scripts with a ScriptContext; `compileScriptBody` decides what they return.
 * Context globals are injected via SCRIPT_PREFIX reading from `this` (context).
 *
 * Two injection mechanisms:
 * - Top-level scripts (here): fn.call(context) with SCRIPT_PREFIX reading from `this`
 * - Library modules (`library-require.ts`): the extension handler reads
 *   globalThis.__activeScriptContext__ (set by ScriptContext.customRequire before native require)
 */
class ScriptEngine {
    /** Run an already transpiled script; its globals are read from `this` (the context). */
    async execute(script: string, context: ScriptContext): Promise<unknown> {
        const { body, errorPosition } = await compileScriptBody(script);
        let fn: (this: ScriptContext) => unknown;
        try {
            fn = new Function(wrap(body)) as (this: ScriptContext) => unknown;
        } catch (error) {
            // V8 gives a `new Function` syntax error no position.
            if (error instanceof SyntaxError && errorPosition) error.message += ` ${errorPosition}`;
            if (error instanceof SyntaxError && error.message.includes("import statement")) {
                error.message += '. Scripts cannot use import: use require("name").';
            }
            throw error;
        }
        // The compiled wrapper returns the script's async function; both calls bind `this` to the context.
        return await (fn.call(context) as (this: ScriptContext) => Promise<unknown>).call(context);
    }
}

export const scriptEngine = new ScriptEngine();
