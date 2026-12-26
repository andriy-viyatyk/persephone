// Refuses a test helper that is written twice with the same body. See doc/standards/integration-tests.md.
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const repository = fileURLToPath(new URL("..", import.meta.url));
const ts = createRequire(path.join(repository, "package.json"))("typescript");
const testRoot = path.join(repository, "integration-test", "tests");
const skipped = ["tools/catalog/", "tools/tools-hub/", "boards/catalog/", "browser/site-extensions/"];
const MIN_TOKENS = 40; // one-line wrappers may repeat

const files = readdirSync(testRoot, { recursive: true }).map((file) => file.replaceAll("\\", "/"))
    .filter((file) => file.endsWith(".mjs") && !skipped.some((folder) => file.startsWith(folder)));

function tokens(node, source) {
    const out = [];
    (function walk(current) {
        if (current.kind >= ts.SyntaxKind.FirstJSDocNode && current.kind <= ts.SyntaxKind.LastJSDocNode) return;
        const children = current.getChildren(source);
        if (children.length) children.forEach(walk);
        else if (current.getText(source)) out.push(current.getText(source));
    })(node);
    return out.filter((token, i) => token !== ";" && token !== "export" && !(token === "," && /^[)\]}]$/.test(out[i + 1])));
}

/** The names of the file's own top level that a function reads: not its parameters or locals, not property names. */
function freeNames(node) {
    const read = new Set();
    const local = new Set();
    (function walk(current) {
        if ((ts.isParameter(current) || ts.isVariableDeclaration(current) || ts.isBindingElement(current))
            && ts.isIdentifier(current.name) && current !== node) local.add(current.name.text);
        if (ts.isIdentifier(current)) {
            const parent = current.parent;
            const property = (ts.isPropertyAccessExpression(parent) || ts.isPropertyAssignment(parent)) && parent.name === current;
            if (!property) read.add(current.text);
        }
        ts.forEachChild(current, walk);
    })(node);
    return [...read].filter((name) => !local.has(name)).sort();
}

const copies = new Map();
for (const file of files) {
    const absolute = path.join(testRoot, file);
    const source = ts.createSourceFile(file, readFileSync(absolute, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const declared = new Map(); // name -> text that says what the name means in this file
    const functions = [];
    for (const statement of source.statements) {
        if (ts.isImportDeclaration(statement)) {
            const bindings = statement.importClause?.namedBindings;
            const specifier = statement.moduleSpecifier.text;
            const from = specifier.startsWith(".") ? path.resolve(path.dirname(absolute), specifier) : specifier;
            if (statement.importClause?.name) declared.set(statement.importClause.name.text, `default ${from}`);
            for (const element of bindings?.elements ?? []) declared.set(element.name.text, `${(element.propertyName ?? element.name).text} ${from}`);
        } else if (ts.isFunctionDeclaration(statement) && statement.name) {
            functions.push([statement.name.text, statement]);
            declared.set(statement.name.text, tokens(statement, source).join(" "));
        } else if (ts.isVariableStatement(statement)) {
            for (const declaration of statement.declarationList.declarations) {
                if (!ts.isIdentifier(declaration.name) || !declaration.initializer) continue;
                const value = declaration.initializer;
                if (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) functions.push([declaration.name.text, statement]);
                declared.set(declaration.name.text, tokens(declaration, source).join(" "));
            }
        }
    }
    for (const [name, node] of functions) {
        const body = tokens(node, source);
        if (body.length < MIN_TOKENS) continue;
        const fn = ts.isFunctionDeclaration(node) ? node : node.declarationList.declarations[0].initializer;
        const uses = freeNames(fn).filter((used) => used !== name && declared.has(used)).map((used) => declared.get(used));
        const key = JSON.stringify([name, body, uses]);
        const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
        copies.set(key, [...copies.get(key) ?? [], { name, at: `${file}:${line}` }]);
    }
}

const repeated = [...copies.values()].filter((list) => list.length > 1);
for (const list of repeated) console.error(`${list[0].name}: ${list.map((copy) => copy.at).join(", ")}`);
if (repeated.length) {
    console.error(`test-helpers-check: ${repeated.length} helper(s) written twice. Move each to a helpers module.`);
    process.exit(1);
}
console.log("test-helpers-check: OK");
