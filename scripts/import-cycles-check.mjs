#!/usr/bin/env node
/**
 * Fails on a runtime import cycle in `src/`.
 *
 *   node scripts/import-cycles-check.mjs [dir] [--min-files N] [--min-edges N]
 *
 * The edges are the ones that stay in the built code:
 * - esbuild removes the types of one file first, so `import type` and an import used only as a type are no edge
 *   (tsconfig has no `verbatimModuleSyntax`, so TypeScript removes them too);
 * - static imports, side-effect imports, re-exports and `import x = require` are edges;
 * - a lazy `import()` is not an edge.
 * Only relative specifiers are followed: the project has no path aliases. A specifier with a query (`?raw`,
 * `?worker`) is not a module of the importing bundle. Re-export a type with `export type`.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";
import { parseSync } from "vite";

const projectRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Under these numbers the scan itself is broken, so a clean result would mean nothing. */
const SOURCE_MIN_FILES = 1500;
const SOURCE_MIN_EDGES = 5000;

const SOURCE_FILE = /\.tsx?$/;
const DECLARATION_FILE = /\.d\.ts$/;
const IMPORT_REQUIRE = /^[ \t]*(?:export[ \t]+)?import[ \t]+(?!type\b)\w+[ \t]*=[ \t]*require\(\s*["'](\.[^"']*)["']\s*\)/gm;

function parseArguments(argv) {
    const options = { dir: undefined, minFiles: undefined, minEdges: undefined };
    for (let i = 0; i < argv.length; i++) {
        if (argv[i] === "--min-files") options.minFiles = Number(argv[++i]);
        else if (argv[i] === "--min-edges") options.minEdges = Number(argv[++i]);
        else options.dir = argv[i];
    }
    const whole = options.dir === undefined;
    return {
        dir: path.resolve(options.dir ?? path.join(projectRoot, "src")),
        minFiles: options.minFiles ?? (whole ? SOURCE_MIN_FILES : 1),
        minEdges: options.minEdges ?? (whole ? SOURCE_MIN_EDGES : 0),
    };
}

function listSourceFiles(dir, out = []) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) listSourceFiles(file, out);
        else if (SOURCE_FILE.test(entry.name) && !DECLARATION_FILE.test(entry.name)) out.push(file);
    }
    return out;
}

/** The specifiers that the file still imports after its types are removed. */
async function runtimeSpecifiers(file, source) {
    const { code } = await esbuild.transform(source, {
        loader: file.endsWith(".tsx") ? "tsx" : "ts",
        sourcefile: file,
    });
    const { module } = parseSync("module.js", code);
    const specifiers = new Set();
    for (const item of module.staticImports) specifiers.add(item.moduleRequest.value);
    for (const statement of module.staticExports) {
        for (const entry of statement.entries) {
            if (entry.moduleRequest) specifiers.add(entry.moduleRequest.value);
        }
    }
    for (const match of source.matchAll(IMPORT_REQUIRE)) specifiers.add(match[1]);
    return specifiers;
}

/** The source file that a relative specifier means; undefined for a style, data or declaration file. */
function resolveSpecifier(from, specifier, sources) {
    const base = path.resolve(path.dirname(from), specifier);
    const candidates = [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts"), path.join(base, "index.tsx"),
        base.replace(/\.js$/, ".ts")];
    const found = candidates.find((candidate) => sources.has(candidate));
    if (found) return found;
    if (fs.existsSync(base) || fs.existsSync(`${base}.d.ts`) || fs.existsSync(`${base}.js`)) return undefined;
    throw new Error(`Cannot resolve "${specifier}" from ${display(from)}`);
}

async function buildGraph(files) {
    const sources = new Set(files);
    const graph = new Map();
    await Promise.all(files.map(async (file) => {
        const source = fs.readFileSync(file, "utf8");
        const targets = new Map();
        for (const specifier of await runtimeSpecifiers(file, source)) {
            if (!specifier.startsWith(".") || specifier.includes("?")) continue;
            const target = resolveSpecifier(file, specifier, sources);
            if (target) targets.set(target, specifier);
        }
        graph.set(file, targets);
    }));
    return graph;
}

/** Tarjan: the strongly connected groups that hold a cycle. */
function cyclicGroups(files, graph) {
    let counter = 0;
    const index = new Map();
    const low = new Map();
    const stack = [];
    const onStack = new Set();
    const groups = [];
    const visit = (file) => {
        index.set(file, counter);
        low.set(file, counter++);
        stack.push(file);
        onStack.add(file);
        for (const target of graph.get(file).keys()) {
            if (!index.has(target)) {
                visit(target);
                low.set(file, Math.min(low.get(file), low.get(target)));
            } else if (onStack.has(target)) {
                low.set(file, Math.min(low.get(file), index.get(target)));
            }
        }
        if (low.get(file) !== index.get(file)) return;
        const group = [];
        let member;
        do {
            member = stack.pop();
            onStack.delete(member);
            group.push(member);
        } while (member !== file);
        if (group.length > 1 || graph.get(file).has(file)) groups.push(group.sort());
    };
    for (const file of files) if (!index.has(file)) visit(file);
    return groups.sort((a, b) => b.length - a.length || a[0].localeCompare(b[0]));
}

/** Breadth first from every member: the shortest way back to itself. */
function shortestCycle(group, graph) {
    const members = new Set(group);
    let best;
    for (const start of group) {
        const previous = new Map();
        const queue = [start];
        search: for (let i = 0; i < queue.length; i++) {
            for (const target of graph.get(queue[i]).keys()) {
                if (target === start) {
                    const cycle = [queue[i]];
                    while (cycle[0] !== start) cycle.unshift(previous.get(cycle[0]));
                    if (!best || cycle.length < best.length) best = cycle;
                    break search;
                }
                if (members.has(target) && !previous.has(target)) {
                    previous.set(target, queue[i]);
                    queue.push(target);
                }
            }
        }
    }
    return best;
}

function display(file) {
    return path.relative(projectRoot, file).replace(/\\/g, "/");
}

/** `file:line  source line` of the statement that imports `specifier`. */
function importLine(file, specifier) {
    const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
    const at = lines.findIndex((line) => (line.includes(`"${specifier}"`) || line.includes(`'${specifier}'`))
        && !/^\s*(import|export)\s+type\b/.test(line));
    return at < 0 ? display(file) : `${display(file)}:${at + 1}  ${lines[at].trim()}`;
}

async function main() {
    const { dir, minFiles, minEdges } = parseArguments(process.argv.slice(2));
    const files = listSourceFiles(dir).sort();
    const graph = await buildGraph(files);
    const edges = [...graph.values()].reduce((sum, targets) => sum + targets.size, 0);
    if (files.length < minFiles || edges < minEdges) {
        console.error(`import-cycles: suspicious scan of ${display(dir)}: ${files.length} files, ${edges} imports `
            + `(expected at least ${minFiles} and ${minEdges}).`);
        process.exitCode = 1;
        return;
    }
    const groups = cyclicGroups(files, graph);
    if (groups.length === 0) {
        console.log(`import-cycles: no cycle (${files.length} files, ${edges} imports).`);
        return;
    }
    console.error(`import-cycles: ${groups.length} group(s) of files that import each other.`);
    for (const group of groups) {
        const cycle = shortestCycle(group, graph);
        console.error(`\n${group.length} files; shortest cycle:`);
        cycle.forEach((file, i) => {
            const next = cycle[(i + 1) % cycle.length];
            console.error(`  ${importLine(file, graph.get(file).get(next))}`);
        });
    }
    console.error("\nMove the code to its owner, or pass the dependency in where the object is made. "
        + "Do not hide the edge with import().");
    process.exitCode = 1;
}

await main();
