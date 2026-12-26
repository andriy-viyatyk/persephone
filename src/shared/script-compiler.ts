/**
 * The one rule for "what a script returns", used by the renderer and main script engines.
 * The code is parsed as the body of an async function, which is what it becomes. `return (` and `)`
 * are inserted around exactly the value, so no line moves and nothing runs twice.
 */
import type { AnyNode, Statement } from "acorn";

type Acorn = typeof import("acorn");

export interface CompiledScriptBody {
    /** The text to put inside the engine's async function. */
    body: string;
    /** `(line:column)` of a syntax error, when the code does not parse. */
    errorPosition?: string;
}

const OPEN = "(async function(){\n";
const CLOSE = "\n})";
const OPTIONS = { ecmaVersion: "latest", preserveParens: true } as const;

let acornModule: Promise<Acorn> | undefined;

export async function compileScriptBody(code: string): Promise<CompiledScriptBody> {
    const acorn = await (acornModule ??= import("acorn"));
    let statements: Statement[] | undefined;
    let error: unknown;
    try {
        statements = parseBody(acorn, code);
    } catch (caught) {
        error = caught;
    }
    // The whole text is one expression (`function(){}`), or starts with `{` and reads as an object.
    if (!statements || statements[0]?.type === "BlockStatement") {
        const expression = returnedExpression(acorn, `return (${code}\n)`, 0);
        if (expression) return { body: expression.body };
    }
    if (statements) {
        if (statements.some(hasReturn)) return { body: code };
        const last = lastStatement(statements);
        const values = last ? valuesOf(last) : [];
        // From the end, so earlier offsets stay valid.
        if (values.length) return { body: values.reverse().reduce((text, value) => returnRange(text, value), code) };
    }
    const block = trailingBlock(acorn, code);
    if (block) {
        const object = returnedExpression(acorn, returnRange(code, block), block.start);
        if (object?.type === "ObjectExpression") return { body: object.body };
    }
    return { body: code, errorPosition: positionOf(error, code) };
}

/** Top-level statements of the code, with offsets into the code. Throws when it does not parse. */
function parseBody(acorn: Acorn, code: string): Statement[] {
    const source = OPEN + code + CLOSE;
    const program = acorn.parse(source, { ...OPTIONS });
    const [first] = program.body;
    const paren = first?.type === "ExpressionStatement" && first.expression.type === "ParenthesizedExpression"
        ? first.expression : undefined;
    const wrapper = paren?.expression.type === "FunctionExpression" ? paren.expression : undefined;
    // Code such as `}); other(); (function(){` closes the wrapper and is not a function body.
    if (program.body.length !== 1 || !wrapper || wrapper.end !== source.length - 1) {
        throw new SyntaxError("The code closes its wrapper.");
    }
    return wrapper.body.body;
}

/** `candidate` if its last statement returns one parenthesized expression that starts at `at`. */
function returnedExpression(acorn: Acorn, candidate: string, at: number): { body: string; type: string } | undefined {
    try {
        const last = lastStatement(parseBody(acorn, candidate));
        if (last?.type !== "ReturnStatement" || last.start !== OPEN.length + at) return undefined;
        const value = last.argument;
        // `a) + (b` parses too, but its parentheses are not the pair added here.
        if (value?.type !== "ParenthesizedExpression" || value.start !== last.start + "return ".length) return undefined;
        return { body: candidate, type: value.expression.type };
    } catch {
        return undefined;
    }
}

function lastStatement(statements: Statement[]): Statement | undefined {
    return statements.filter((statement) => statement.type !== "EmptyStatement").at(-1);
}

/** Expressions that are the statement's value: itself, or the unbraced branches of an `if`. */
function valuesOf(node: Statement): { start: number; end: number }[] {
    if (node.type === "ExpressionStatement") {
        return [{ start: node.expression.start - OPEN.length, end: node.expression.end - OPEN.length }];
    }
    if (node.type !== "IfStatement") return [];
    return [...valuesOf(node.consequent), ...(node.alternate ? valuesOf(node.alternate) : [])];
}

/** A `return` that belongs to the script itself. Only statements can hold one. */
function hasReturn(node: AnyNode | null | undefined): boolean {
    if (!node) return false;
    if (node.type === "ReturnStatement") return true;
    if (node.type === "FunctionDeclaration" || node.type === "ClassDeclaration") return false;
    const fields = node as unknown as Record<string, AnyNode | AnyNode[] | undefined>;
    return ["body", "consequent", "alternate", "block", "handler", "finalizer", "cases"]
        .some((key) => [fields[key]].flat().some(hasReturn));
}

/** The `{…}` that ends the code (semicolons and comments aside), found by tokens so it need not parse. */
function trailingBlock(acorn: Acorn, code: string): { start: number; end: number } | undefined {
    try {
        const tokens = [...acorn.tokenizer(code, { ...OPTIONS })];
        while (tokens.at(-1)?.type.label === ";") tokens.pop();
        const close = tokens.at(-1);
        if (close?.type.label !== "}") return undefined;
        let depth = 0;
        for (let index = tokens.length - 1; index >= 0; index--) {
            const { label } = tokens[index].type;
            if (label === "}") depth++;
            else if ((label === "{" || label === "${") && --depth === 0) return { start: tokens[index].start, end: close.end };
        }
    } catch {
        // Text that cannot be tokenized has no block to return.
    }
    return undefined;
}

function returnRange(code: string, { start, end }: { start: number; end: number }): string {
    const head = code.slice(0, start);
    // `else(c)` must not become `elsereturn ((c))`.
    const space = /[\w$]$/.test(head) ? " " : "";
    return `${head}${space}return (${code.slice(start, end)})${code.slice(end)}`;
}

/** acorn lines count the wrapper's first line, and its columns start at 0. */
function positionOf(error: unknown, code: string): string | undefined {
    const loc = (error as { loc?: { line: number; column: number } } | undefined)?.loc;
    if (!loc) return undefined;
    const lines = code.split(/\r\n?|\n/);
    // An unclosed bracket is reported on the wrapper's closing line: point at the end of the code.
    if (loc.line - 1 > lines.length) return `(${lines.length}:${lines[lines.length - 1].length + 1})`;
    return `(${loc.line - 1}:${loc.column + 1})`;
}
