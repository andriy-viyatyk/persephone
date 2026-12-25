import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { validateRequirements } from "./context.mjs";
import { HTTP_FIXTURE_ROOT, RUNNER_ROOT, TEST_ROOT } from "./config.mjs";

/** What the whole computer shares. A test file that uses one of these exports `alone = "<value>"`. */
export const ALONE_VALUES = Object.freeze(["clipboard", "foreground", "native-dialog", "port-80", "time", "virtual-desktop"]);
/** A test file that imports one of these helpers, also through other modules, must declare `alone`. */
const SHARED_HELPERS = Object.freeze({ "tests/helpers/clipboard.mjs": "clipboard", "tests/helpers/native-box.mjs": "native-dialog" });
const LISTENS_ON_PORT_80 = /\.listen\(\s*80(?!\d)/;
const RELATIVE_IMPORT = /^[ \t]*(?:import|export)\b(?:[^'";()]*?\bfrom)?[ \t]*["'](\.{1,2}\/[^"'\n]+)["']/gm;
// A test or fixture page that writes one of these works on worker 1 only.
const WORKER_LITERALS = Object.freeze([
    { pattern: /(?<!\d)(1786[5-8]|17700|19052)(?!\d)/, what: (match) => `the port ${match[1]}` },
    { pattern: /(?<![A-Za-z0-9_])uitest(?![A-Za-z0-9_@-])/, what: () => "the profile name uitest" },
    { pattern: /["'`/\\]\.profile(?![\w-])/, what: () => "the profile folder .profile" },
]);

async function listFiles(directory, extension) {
    const files = [];
    for (const entry of (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
        const absolute = path.join(directory, entry.name);
        if (entry.isDirectory()) files.push(...await listFiles(absolute, extension));
        else if (entry.isFile() && entry.name.endsWith(extension)) files.push(absolute);
    }
    return files;
}

const runnerPath = (file) => path.relative(RUNNER_ROOT, file).replaceAll("\\", "/");

/** Text of a module and its static relative imports, each file read once; undefined for a file that does not exist. */
function createSourceReader() {
    const cache = new Map();
    return (file) => {
        if (!cache.has(file)) {
            cache.set(file, readFile(file, "utf8").then((text) => ({
                text,
                imports: [...text.matchAll(RELATIVE_IMPORT)].map((match) => path.resolve(path.dirname(file), match[1])),
            }), (error) => {
                if (error.code === "ENOENT") return undefined;
                throw error;
            }));
        }
        return cache.get(file);
    };
}

/** What a test file must declare because of what it imports: itself and every module that it reaches. */
async function findSharedUse(file, read) {
    const seen = new Set([file]);
    const queue = [file];
    while (queue.length) {
        const current = queue.shift();
        const helper = SHARED_HELPERS[runnerPath(current)];
        if (helper) return { value: helper, reason: `reaches ${runnerPath(current)}` };
        const source = await read(current);
        if (!source) continue;
        if (LISTENS_ON_PORT_80.test(source.text)) return { value: "port-80", reason: "listens on port 80" };
        for (const imported of source.imports) {
            if (seen.has(imported)) continue;
            seen.add(imported);
            queue.push(imported);
        }
    }
    return undefined;
}

async function findWorkerLiterals() {
    const problems = [];
    for (const file of [...await listFiles(TEST_ROOT, ".mjs"), ...await listFiles(HTTP_FIXTURE_ROOT, ".html")]) {
        const lines = (await readFile(file, "utf8")).split("\n");
        for (const [index, line] of lines.entries()) {
            for (const { pattern, what } of WORKER_LITERALS) {
                const match = line.match(pattern);
                if (match) problems.push(`${runnerPath(file)}:${index + 1} writes ${what(match)}. Use the constants of lib/config.mjs.`);
            }
        }
    }
    return problems;
}

export async function discoverTests() {
    const files = await listFiles(TEST_ROOT, ".test.mjs");
    files.sort((a, b) => path.relative(TEST_ROOT, a).localeCompare(path.relative(TEST_ROOT, b)));
    const descriptors = [];
    const ids = new Set();
    const problems = [];
    const read = createSourceReader();
    for (const file of files) {
        const module = await import(pathToFileURL(file).href);
        if (/\b(navigator|electron)\.clipboard\.read(Text)?\s*\(/.test((await read(file)).text)) {
            throw new Error(`Test module ${file} reads the system clipboard; use tests/helpers/clipboard.mjs.`);
        }
        const exported = module.default;
        const list = Array.isArray(exported) ? exported : [exported];
        if (!list.length) throw new Error(`Test module ${file} exports an empty list.`);
        const relativeFile = runnerPath(file);
        const fileTests = [];
        for (const descriptor of list) {
            if (!descriptor || typeof descriptor.name !== "string" || !descriptor.name.trim() || typeof descriptor.run !== "function") {
                throw new Error(`Malformed test descriptor in ${relativeFile}; expected { name, run }.`);
            }
            const requirements = validateRequirements(descriptor.requires, `Test '${descriptor.name}' in ${relativeFile}`);
            const id = `${relativeFile}\0${descriptor.name}`;
            if (ids.has(id)) throw new Error(`Duplicate integration test ID: ${relativeFile} — ${descriptor.name}`);
            ids.add(id);
            const segments = relativeFile.split("/");
            if (segments.length < 4 || segments[0] !== "tests") {
                throw new Error(`Test ${relativeFile} must be under tests/<area>/<module>/<feature>.test.mjs.`);
            }
            fileTests.push({ ...descriptor, requires: requirements, file: relativeFile, absoluteFile: file, area: segments.slice(1, -1).join("/") });
        }
        if (module.alone !== undefined && !ALONE_VALUES.includes(module.alone)) {
            problems.push(`${relativeFile} exports alone = ${JSON.stringify(module.alone)}. Allowed values: ${ALONE_VALUES.join(", ")}.`);
        }
        if (module.alone === undefined) {
            const use = await findSharedUse(file, read);
            if (use) problems.push(`${relativeFile} ${use.reason}. Add: export const alone = "${use.value}";`);
        }
        // Aloneness is per file: tests of one file depend on each other.
        const alone = module.alone ?? (fileTests.some((test) => test.requires.includes("desktop")) ? "foreground" : undefined);
        descriptors.push(...fileTests.map((test) => ({ ...test, alone })));
    }
    problems.push(...await findWorkerLiterals());
    if (problems.length) throw new Error(problems.join("\n"));
    return descriptors;
}
