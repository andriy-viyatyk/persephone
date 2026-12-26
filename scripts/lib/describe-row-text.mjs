// The text rules of the describe tables (US-2670), part of `describe-tables-check.mjs`: a `$help` of a member is enough to
// use the member. A type name in a signature is explained, and every option name of `call-options.ts` is printed.
// AST only. See doc/standards/ai-vision-descriptors.md.
import { readdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

// The one option that the help of a node may explain for its members (an inner tab, a pop-up or a board frame).
const NODE_EXPLAINED_OPTIONS = new Set(["tabId"]);
// `method(name, signature, summary)` and `property(name, summary)` of this file build rows.
const ROW_HELPER_FILE = "src/renderer/scripting/api-wrapper/board-editor-facade-definitions.ts";
// Fewer rows than this means that the shape of the tables changed and the rules no longer see them.
const MIN_MEMBER_ROWS = 900;

export function createRowTextRules({ ts, files, source, declarationsByName, resolveImport }) {
    const propertyOf = (node, name) => node.properties.find((item) => item.name
        && (ts.isIdentifier(item.name) || ts.isStringLiteral(item.name)) && item.name.text === name);
    const valueOf = (item) => !item ? undefined
        : ts.isPropertyAssignment(item) ? item.initializer : ts.isShorthandPropertyAssignment(item) ? item.name : undefined;

    /** The initializer of a top-level constant of `file`, or of one that it imports from a relative path. */
    function constant(name, file) {
        const local = declarationsByName(file).get(name);
        if (local) return { expression: local, file };
        const imported = resolveImport(file, name);
        const declared = imported && declarationsByName(imported.file).get(imported.importedName);
        return declared ? { expression: declared, file: imported.file } : undefined;
    }

    /** The text that the source spells out; an unknown part is "" and makes `complete` false. */
    function staticText(expression, file, active = new Set()) {
        const unknown = { text: "", complete: false };
        if (!expression) return unknown;
        const read = (node) => staticText(node, file, active);
        const join = (parts, separator = "") => ({ text: parts.map((part) => part.text).join(separator), complete: parts.every((part) => part.complete) });
        if (ts.isStringLiteral(expression) || ts.isNoSubstitutionTemplateLiteral(expression)) return { text: expression.text, complete: true };
        if (ts.isTemplateExpression(expression)) {
            return join([{ text: expression.head.text, complete: true }, ...expression.templateSpans.flatMap((span) =>
                [read(span.expression), { text: span.literal.text, complete: true }])]);
        }
        if (ts.isParenthesizedExpression(expression) || ts.isAsExpression(expression) || ts.isSatisfiesExpression(expression)) return read(expression.expression);
        if (ts.isBinaryExpression(expression) && expression.operatorToken.kind === ts.SyntaxKind.PlusToken) return join([read(expression.left), read(expression.right)]);
        if (ts.isConditionalExpression(expression)) return join([read(expression.whenTrue), read(expression.whenFalse)], " ");
        if (ts.isArrayLiteralExpression(expression)) return join(expression.elements.map(read), " ");
        // `text.trim()`, `lines.join()`, `wrap("Names: ", list)`: the receiver and the arguments hold the words.
        if (ts.isCallExpression(expression)) {
            const receiver = ts.isPropertyAccessExpression(expression.expression) ? [expression.expression.expression] : [];
            return { text: join([...receiver, ...expression.arguments].map(read), " ").text, complete: false };
        }
        if (ts.isIdentifier(expression)) {
            const found = constant(expression.text, file);
            const key = found && `${found.file}:${expression.text}`;
            if (!found || active.has(key)) return unknown;
            active.add(key);
            const result = staticText(found.expression, found.file, active);
            active.delete(key);
            return result;
        }
        return unknown;
    }

    /** Row node -> its texts, over every member table of `files`. */
    let rowCache;
    function memberRows(diagnostics) {
        if (rowCache) return rowCache;
        const rows = new Map();
        for (const file of files) {
            const add = (node, name, parts) => {
                const signature = parts.signature ? staticText(parts.signature, file) : { text: "", complete: true };
                if (!signature.complete) {
                    // A builder of page-authored rows has a computed name and no text of ours.
                    if (name) diagnostics.push(`${file}: ${name}: signature is not static text`);
                    return;
                }
                rows.set(node, {
                    file, name: name ?? "(computed name)", hidden: parts.hidden?.kind === ts.SyntaxKind.TrueKeyword,
                    signature: signature.text, summary: staticText(parts.summary, file).text, help: staticText(parts.help, file).text,
                });
            };
            (function visit(node) {
                if (ts.isObjectLiteralExpression(node)) {
                    const value = (name) => valueOf(propertyOf(node, name));
                    let kind = value("kind");
                    if (kind && ts.isAsExpression(kind)) kind = kind.expression; // `kind: "method" as const`
                    const name = value("name");
                    if (name && kind && ts.isStringLiteral(kind) && (kind.text === "method" || kind.text === "property")
                        && (value("summary") || value("signature"))) {
                        add(node, ts.isStringLiteral(name) ? name.text : undefined,
                            { signature: value("signature"), summary: value("summary"), help: value("help"), hidden: value("hidden") });
                    }
                } else if (file === ROW_HELPER_FILE && ts.isCallExpression(node) && ts.isIdentifier(node.expression)
                    && (node.expression.text === "method" || node.expression.text === "property")
                    && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) {
                    const [name, second, third] = node.arguments;
                    add(node, name.text, node.expression.text === "method" ? { signature: second, summary: third } : { summary: second });
                }
                ts.forEachChild(node, visit);
            })(source(file));
        }
        rowCache = rows;
        return rows;
    }

    /** The help of a descriptor literal: its own `help`, else the one of a constant object that it spreads. */
    function descriptorHelp(node, file) {
        const own = propertyOf(node, "help");
        if (own) return staticText(valueOf(own), file).text;
        for (const item of node.properties) {
            if (!ts.isSpreadAssignment(item) || !ts.isIdentifier(item.expression)) continue;
            const found = constant(item.expression.text, file);
            let expression = found?.expression;
            while (expression && (ts.isAsExpression(expression) || ts.isSatisfiesExpression(expression))) expression = expression.expression;
            if (expression && ts.isObjectLiteralExpression(expression)) return descriptorHelp(expression, found.file);
        }
        return "";
    }

    /**
     * Row node -> the help of every node that lists it. A form that is not followed here gives no body, which only makes
     * the rules stricter: the member's own text must then explain.
     */
    function nodeBodies(rows) {
        const bodies = new Map();
        const follow = (expression, file, help, active) => {
            if (!expression) return;
            if (rows.has(expression)) {
                bodies.set(expression, [...(bodies.get(expression) ?? []), help]);
                return;
            }
            const next = (node) => follow(node, file, help, active);
            if (ts.isArrayLiteralExpression(expression)) expression.elements.forEach(next);
            else if (ts.isSpreadElement(expression) || ts.isParenthesizedExpression(expression)
                || ts.isAsExpression(expression) || ts.isSatisfiesExpression(expression)) next(expression.expression);
            else if (ts.isConditionalExpression(expression)) { next(expression.whenTrue); next(expression.whenFalse); }
            else if (ts.isCallExpression(expression) && ts.isPropertyAccessExpression(expression.expression)
                && expression.expression.name.text === "map") next(expression.expression.expression);
            else if (ts.isIdentifier(expression)) {
                const found = constant(expression.text, file);
                const key = found && `${found.file}:${expression.text}`;
                if (!found || active.has(key)) return;
                active.add(key);
                follow(found.expression, found.file, help, active);
                active.delete(key);
            }
        };
        for (const file of files) {
            (function visit(node) {
                if (ts.isObjectLiteralExpression(node)) {
                    const members = valueOf(propertyOf(node, "members"));
                    if (members && (propertyOf(node, "help") || propertyOf(node, "kind") || node.properties.some(ts.isSpreadAssignment))) {
                        follow(members, file, descriptorHelp(node, file), new Set());
                    }
                }
                ts.forEachChild(node, visit);
            })(source(file));
        }
        return bodies;
    }

    let bodyCache;
    const bodiesOf = (rows) => bodyCache ??= nodeBodies(rows);

    const mentions = (text, word) => new RegExp(`(?<![\\w$])${word}(?![\\w$])`).test(text);

    /** The names that JavaScript declares; the DOM libraries stay out, their names could collide with ours. */
    function builtInNames() {
        const folder = dirname(ts.getDefaultLibFilePath({}));
        const names = new Set();
        for (const entry of readdirSync(folder)) {
            if (!/^lib\.es.*\.d\.ts$/.test(entry)) continue;
            const library = ts.createSourceFile(entry, readFileSync(`${folder}/${entry}`, "utf8"), ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
            for (const statement of library.statements) {
                const declared = ts.isVariableStatement(statement) ? statement.declarationList.declarations : [statement];
                for (const item of declared) if (item.name && ts.isIdentifier(item.name)) names.add(item.name.text);
            }
        }
        return names;
    }

    const typeNames = (signature) => new Set(signature.replace(/'[^']*'|"[^"]*"/g, "").match(/(?<![\w$.])[A-Z]\w*/g) ?? []);

    /** Every type name of a visible signature is explained. Returns the number of member rows read. */
    function checkTypeNames(diagnostics) {
        const rows = memberRows(diagnostics);
        const bodies = bodiesOf(rows);
        const builtIn = builtInNames();
        for (const [node, row] of rows) {
            if (row.hidden) continue;
            for (const name of typeNames(row.signature)) {
                if (builtIn.has(name) || mentions(`${row.summary}\n${row.help}`, name)) continue;
                // A shared row is read on every host, so the help of each node that lists it must explain the name.
                if (bodies.get(node)?.every((body) => mentions(body, name))) continue;
                diagnostics.push(`${row.file}: ${row.name}: signature names "${name}", which neither the member nor its node's help explains; `
                    + `print the values, add "${name}: { … }" to the help, or drop the name`);
            }
        }
        if (rows.size < MIN_MEMBER_ROWS) {
            diagnostics.push(`scripts/lib/describe-row-text.mjs: found ${rows.size} member rows, expected at least ${MIN_MEMBER_ROWS} (table shape changed; update the check)`);
        }
        return rows.size;
    }

    /** `optionRows`: row node -> { row, names }, the option names that `call-options.ts` has for that row. */
    function checkOptionNames(optionRows, diagnostics) {
        const rows = memberRows(diagnostics);
        const bodies = bodiesOf(rows);
        for (const [node, { row, names }] of optionRows) {
            if (row.hidden) continue;
            const text = rows.get(node);
            if (!text) {
                diagnostics.push(`${row.file}: ${row.name}: has options, but its row text is not readable`);
                continue;
            }
            const own = `${text.signature}\n${text.summary}\n${text.help}`;
            for (const name of names) {
                if (mentions(own, name)) continue;
                // One node is enough: a shared row takes `tabId` on browser pages, and window.screen has no tabs.
                if (NODE_EXPLAINED_OPTIONS.has(name) && bodies.get(node)?.some((body) => mentions(body, name))) continue;
                diagnostics.push(`${row.file}: ${row.name}: option "${name}" (call-options.ts) is not in its signature, summary or help`);
            }
        }
    }

    return { checkTypeNames, checkOptionNames };
}
