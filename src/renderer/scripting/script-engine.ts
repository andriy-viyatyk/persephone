import type { ScriptContext } from "./ScriptContext";
import { SCRIPT_PREFIX } from "./script-globals";
import { scriptLibrary } from "./ScriptLibrary";

/** `sourceURL` of a compiled script, so its stack frames can be told from the host's. */
export const SCRIPT_SOURCE_NAME = "persephone-script";
/** Lines in front of the script in a stack frame: 2 from `new Function` and 1 from the wrapper. */
export const SCRIPT_LINE_OFFSET = 3;

// The script starts on the line after the prefix; adding a line here changes SCRIPT_LINE_OFFSET.
const wrap = (body: string): string =>
    `return (async function() { ${SCRIPT_PREFIX.trimEnd()}\n${body}\n});\n//# sourceURL=${SCRIPT_SOURCE_NAME}`;

interface CompiledScript {
    script: string;
    hasStatements: boolean;
}

/**
 * Compile top-level scripts for execution with a ScriptContext.
 * Context globals are injected via SCRIPT_PREFIX reading from `this` (context).
 *
 * Two injection mechanisms:
 * - Top-level scripts (here): fn.call(context) with SCRIPT_PREFIX reading from `this`
 * - Library modules (`library-require.ts`): the extension handler reads
 *   globalThis.__activeScriptContext__ (set by ScriptContext.customRequire before native require)
 */
class ScriptEngine {
    compile(script: string): CompiledScript {
        // Check if script contains statement keywords at the start
        const trimmedScript = script.trim();
        const statementKeywords =
            /^(const|let|var|if|for|while|do|switch|function|class|try|throw|return)\s/;
        const hasStatements = statementKeywords.test(trimmedScript);
        return { script, hasStatements };
    }

    /**
     * Execute a prepared (already transpiled) script string with a given context.
     * Context globals are injected via SCRIPT_PREFIX reading from `this` (context).
     * Handles expression/statement detection, implicit return, and async await.
     */
    async execute(compiled: CompiledScript, context: ScriptContext): Promise<unknown> {
        const { script, hasStatements } = compiled;
        if (!hasStatements) {
            // Try as expression first (for simple cases like "5 + 5" or "'hello'")
            // `return (` shares the script's first line to keep line numbers; `)` gets its own line so a
            // trailing `// comment` cannot swallow it.
            const expressionScript = wrap(`return (${script}\n);`);

            // Only a compile error means "not an expression". A runtime error must reach the
            // caller: falling through would run the script a second time (US-2370).
            let fn: ((this: ScriptContext) => unknown) | undefined;
            try {
                fn = new Function(expressionScript) as (this: ScriptContext) => unknown;
            } catch {
                // Not an expression: fall through to statement handling
            }
            if (fn) {
                const scriptResult = this.run(fn, context);
                return this.isPromiseLike(scriptResult)
                    ? await scriptResult
                    : scriptResult;
            }
        }

        // Try to extract the last expression and make it return
        const statementScript = this.wrapScriptWithImplicitReturn(script);
        let fn: (this: ScriptContext) => unknown;
        try {
            fn = new Function(statementScript) as (this: ScriptContext) => unknown;
        } catch (error) {
            // V8 gives a `new Function` syntax error no position.
            if (error instanceof SyntaxError) {
                const position = scriptLibrary.findSyntaxErrorPosition(script);
                if (position) error.message += ` ${position}`;
            }
            throw error;
        }
        const scriptResult = this.run(fn, context);
        return this.isPromiseLike(scriptResult)
            ? await scriptResult
            : scriptResult;
    }

    /** The compiled wrapper returns the script's async function; both calls bind `this` to the context. */
    private run(fn: (this: ScriptContext) => unknown, context: ScriptContext): unknown {
        return (fn.call(context) as (this: ScriptContext) => unknown).call(context);
    }

    private wrapScriptWithImplicitReturn(script: string): string {
        // Leading lines stay, so reported line numbers match the submitted script.
        const lines = script.trimEnd().split("\n");

        // If there's a top-level return statement, use as-is
        if (this.hasTopLevelReturn(script)) {
            return wrap(script);
        }

        // Try to make the last line/statement return its value
        const lastLine = lines[lines.length - 1].trim();
        // A closing comment line has no value to return, and `return (// ...)` does not compile.
        if (lastLine.startsWith("//")) return wrap(script);
        const beforeLast = lines.slice(0, -1).join("\n");
        // No line is added in front of a one-line script.
        const head = lines.length > 1 ? beforeLast + "\n" : "";

        // Check if last line looks like an expression (not a statement or block closer)
        const isStatement =
            /^(const|let|var|if|for|while|do|switch|function|class|try|throw|return)\s/.test(
                lastLine
            );
        const isBlockCloser = /^[}\]]/.test(lastLine);

        if (
            !isStatement &&
            !isBlockCloser &&
            lastLine &&
            !lastLine.endsWith(";") &&
            !lastLine.endsWith("}")
        ) {
            // Last line looks like an expression, make it return
            return wrap(`${head}return (${lastLine});`);
        } else if (!isStatement && !isBlockCloser && lastLine && lastLine.endsWith(";")) {
            // Remove trailing semicolon and return
            const expressionPart = lastLine.slice(0, -1);
            return wrap(`${head}return (${expressionPart});`);
        }

        // If the last line is a statement/block but has a trailing expression after the
        // last '}', extract it as the return value.
        // e.g., "function foo() { return 1; } foo();" → return foo()
        if ((isStatement || isBlockCloser) && /\}\s*\S/.test(lastLine)) {
            const lastBraceIdx = lastLine.lastIndexOf("}");
            const trailing = lastLine.substring(lastBraceIdx + 1).trim().replace(/;$/, "").trim();
            if (trailing &&
                !/^[}\]]/.test(trailing) &&
                !/^(const|let|var|if|for|while|do|switch|function|class|try|throw|return)\s/.test(trailing)
            ) {
                const declPart = head + lastLine.substring(0, lastBraceIdx + 1);
                return wrap(`${declPart};return (${trailing});`);
            }
        }

        // Default: execute as-is (will return undefined)
        return wrap(script);
    }

    /**
     * Check if a value is a genuine Promise-like object (not just any object with a .then method).
     * StyledLogBuilder has a .then() method for chaining styled text segments — it is NOT a Promise.
     */
    private isPromiseLike(value: unknown): boolean {
        if (value instanceof Promise) return true;
        if (!value || typeof value !== "object") return false;
        const v = value as { then?: unknown; catch?: unknown };
        return typeof v.then === "function" && typeof v.catch === "function";
    }

    /** Check if script has a top-level `return` (not inside a function/arrow body). */
    private hasTopLevelReturn(script: string): boolean {
        if (!/\breturn\b/.test(script)) return false;

        let funcDepth = 0;
        const tokens = script.match(
            /\/\/[^\n]*|\/\*[\s\S]*?\*\/|'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`|\b(?:return|function)\b|=>|\{|\}/g
        ) || [];

        let expectFuncBody = false;
        for (const token of tokens) {
            if (token.startsWith("//") || token.startsWith("/*") ||
                token.startsWith("'") || token.startsWith('"') || token.startsWith("`")) {
                continue;
            }
            if (token === "function") { expectFuncBody = true; continue; }
            if (token === "=>") { expectFuncBody = true; continue; }
            if (token === "{") {
                if (expectFuncBody) funcDepth++;
                expectFuncBody = false;
            } else if (token === "}") {
                if (funcDepth > 0) funcDepth--;
                expectFuncBody = false;
            } else if (token === "return" && funcDepth === 0) {
                return true;
            } else {
                expectFuncBody = false;
            }
        }
        return false;
    }
}

export const scriptEngine = new ScriptEngine();
