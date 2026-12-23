/**
 * Checks the developer documents against the tree:
 *  - key-files pages: cells, row and page size, paths, one row per file, backticked names;
 *  - relative links and heading anchors of the live documents, and history links into the
 *    architecture, standards and guide pages;
 *  - repository paths written in backticks in the architecture and standards pages.
 *
 * The file list comes from git, so path compares are case-sensitive on every platform and
 * generated folders are never read.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { posix } from "node:path";

const PURPOSE_LIMIT = 180;
const PAGE_LIMIT = 20_000;
const SIZE_LIMITS = { "doc/architecture/key-files.md": 6_000, "doc/architecture/folder-structure.md": 25_000 };
const ROUTER = "doc/architecture/key-files.md";
const PAGE_DIR = "doc/architecture/key-files/";

// One git call: "-t" tags each entry, and "R" marks a file that is deleted but still in the index.
const listed = execFileSync("git", ["ls-files", "-z", "-t", "--cached", "--deleted", "--others", "--exclude-standard"], { encoding: "utf8", maxBuffer: 1e8 })
    .split("\0")
    .filter(Boolean)
    .map((entry) => ({ tag: entry[0], file: entry.slice(2) }));
const deleted = new Set(listed.filter((entry) => entry.tag === "R").map((entry) => entry.file));
const files = [...new Set(listed.map((entry) => entry.file))].filter((file) => !deleted.has(file));
const fileSet = new Set(files);
const directories = new Set([""]);
for (const file of files) {
    for (let dir = posix.dirname(file); dir !== "." && !directories.has(dir); dir = posix.dirname(dir)) directories.add(dir);
}

const cache = new Map();
/** LF-normalized text of a file. */
function read(file) {
    if (!cache.has(file)) cache.set(file, readFileSync(file, "utf8").replace(/\r\n/g, "\n"));
    return cache.get(file);
}

const failures = [];
const fail = (file, line, message) => failures.push(`${file}:${line} ${message}`);

/** Calls `visit(line, number)` for every line outside fenced code. */
function eachLine(file, visit) {
    let fence = null;
    read(file).split("\n").forEach((line, index) => {
        const mark = line.match(/^\s*(```+|~~~+)/)?.[1];
        if (mark && (fence === null || mark.startsWith(fence))) {
            fence = fence === null ? mark : null;
            return;
        }
        if (fence === null) visit(line, index + 1);
    });
}

// ---- key-files pages -------------------------------------------------------------------------

/** The files a path of a row stands for: a file, a folder (trailing `/`) or a glob. */
function expand(path) {
    if (path.endsWith("/")) return files.filter((file) => file.startsWith(path));
    if (path.includes("*")) {
        const pattern = new RegExp(`^${path.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join("[^/]*")}$`);
        return files.filter((file) => pattern.test(file));
    }
    return fileSet.has(path) ? [path] : [];
}

const NAME = /^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*(\(\))?$/;
const hasWord = (text, word) => new RegExp(`(?<![\\w$])${word.replace(/\$/g, "\\$")}(?![\\w$])`).test(text);

function checkKeyFiles() {
    const owners = new Map();
    const router = read(ROUTER);
    for (const page of files.filter((file) => file.startsWith(PAGE_DIR) && file.endsWith(".md"))) {
        if (!router.includes(`(key-files/${posix.basename(page)})`)) fail(page, 1, "the page is not linked from key-files.md");
        eachLine(page, (line, number) => {
            if (!line.startsWith("|") || /^\|\s*(Purpose\s*\||-{3})/.test(line)) return;
            const cells = line.replace(/^\|/, "").replace(/\|\s*$/, "").split(/(?<!\\)\|/).map((cell) => cell.trim());
            if (cells.length !== 2) return fail(page, number, `a row has ${cells.length} cells, not 2 (escape "|" as "\\|")`);
            const [purpose, pathCell] = cells;
            if (purpose.length > PURPOSE_LIMIT) fail(page, number, `purpose is ${purpose.length} characters, over ${PURPOSE_LIMIT}`);
            const paths = [...pathCell.matchAll(/`([^`]+)`/g)].map((match) => match[1]);
            if (paths.length === 0) fail(page, number, "the row names no path");
            const rowFiles = [];
            for (const written of paths) {
                const path = written.replace(/^\//, "");
                const found = expand(path);
                if (!written.startsWith("/") || found.length === 0) fail(page, number, `no such path: ${written}`);
                rowFiles.push(...found);
                if (path.endsWith("/") || path.includes("*")) continue;
                if (owners.has(path)) fail(page, number, `${written} already has a row in ${owners.get(path)}`);
                else owners.set(path, `${page}:${number}`);
            }
            if (rowFiles.length === 0) return;
            const text = `${rowFiles.map(read).join("\n")}\n${rowFiles.join("\n")}`;
            for (const [, name] of purpose.matchAll(/`([^`]+)`/g)) {
                if (!NAME.test(name)) continue;
                if (!name.replace(/\(\)$/, "").split(".").every((part) => hasWord(text, part))) {
                    fail(page, number, `\`${name}\` is not in the row's files (remove the backticks if it is not a name)`);
                }
            }
        });
    }
}

function checkSizes() {
    const pages = files.filter((file) => file.startsWith(PAGE_DIR));
    for (const file of [...pages, ...Object.keys(SIZE_LIMITS)]) {
        const limit = SIZE_LIMITS[file] ?? PAGE_LIMIT;
        const size = Buffer.byteLength(read(file));
        if (size > limit) fail(file, 1, `${size} bytes, over the ${limit} limit (split it)`);
    }
}

// ---- links and anchors -----------------------------------------------------------------------

const HISTORY = /^(doc\/(epics|tasks|reviews)|qa\/runs)\//;
const LIVE = /^(doc\/|qa\/|assets\/guides\/|\.agents\/skills\/|\.claude\/(skills|rules)\/)[^]*\.md$|^src\/([^]*\/)?CLAUDE\.md$|^(CLAUDE|AGENTS)\.md$|(^|\/)README\.md$/;
/** History links are checked only when they point into these folders. */
const HISTORY_TARGETS = /^(doc\/(architecture|standards)|assets\/guides)\//;

const slugCache = new Map();
/** GitHub heading anchors of a Markdown file, plus explicit `<a id>` anchors. */
function anchors(file) {
    if (slugCache.has(file)) return slugCache.get(file);
    const set = new Set();
    const seen = new Map();
    eachLine(file, (line) => {
        for (const [, id] of line.matchAll(/<a\s+(?:name|id)="([^"]+)"/g)) set.add(id);
        const heading = line.match(/^#{1,6}\s+(.*?)(?:\s+#+)?\s*$/)?.[1];
        if (heading === undefined) return;
        // Code spans keep their text; HTML tags outside them are dropped.
        const text = heading.split("`")
            .map((part, index) => index % 2 ? part : part.replace(/<[^>]*>/g, "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1"))
            .join("");
        const slug = text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, "").replace(/ /g, "-");
        const count = seen.get(slug) ?? 0;
        seen.set(slug, count + 1);
        set.add(count ? `${slug}-${count}` : slug);
    });
    slugCache.set(file, set);
    return set;
}

function checkLink(source, line, href, history) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.includes("installed-boards/") || href.includes("US-XXX")) return;
    const [path, anchor] = href.split("#");
    let target = source;
    if (path) {
        const decoded = decodeURI(path);
        target = posix.normalize(decoded.startsWith("/") ? decoded.slice(1) : posix.join(posix.dirname(source), decoded))
            .replace(/\/$/, "");
        if (target === ".") target = "";
    }
    if (history && !HISTORY_TARGETS.test(target)) return;
    if (!fileSet.has(target) && !directories.has(target)) {
        // guides:check owns missing pages inside the guides.
        if (source.startsWith("assets/guides/") && target.startsWith("assets/guides/") && target.endsWith(".md")) return;
        return fail(source, line, `broken link: ${href}`);
    }
    if (anchor && target.endsWith(".md") && !anchors(target).has(decodeURIComponent(anchor))) {
        fail(source, line, `no such heading: ${href}`);
    }
}

function checkLinks() {
    for (const file of files) {
        const history = HISTORY.test(file);
        if (!file.endsWith(".md") || file.startsWith("assets/vendor/") || (file.startsWith("integration-test/") && file !== "integration-test/README.md")) continue;
        if (!history && !LIVE.test(file)) continue;
        eachLine(file, (line, number) => {
            const text = line.replace(/`[^`]*`/g, "`x`");
            for (const [, href] of text.matchAll(/\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)) checkLink(file, number, href, history);
            const reference = text.match(/^\s*\[[^\]]+\]:\s*<?([^\s>]+)/)?.[1];
            if (reference) checkLink(file, number, reference, history);
        });
    }
}

// ---- repository paths in prose ---------------------------------------------------------------

function checkProsePaths() {
    for (const file of files) {
        if (!/^doc\/(architecture|standards)\/.*\.md$/.test(file) || file.startsWith(PAGE_DIR)) continue;
        eachLine(file, (line, number) => {
            for (const [, written] of line.matchAll(/`(\/?(?:src|scripts|doc)\/[^`\s]*)`/g)) {
                // Placeholders and examples are not paths.
                if (/[*<>{}[\]…]|\.\.\.|XXX|Xxx|\/My[A-Z]|\/my-/.test(written)) continue;
                const path = written.replace(/^\//, "").replace(/:\d+(-\d+)?$/, "").replace(/\/$/, "");
                if (!fileSet.has(path) && !directories.has(path)) fail(file, number, `no such path: ${written}`);
            }
        });
    }
}

checkKeyFiles();
checkSizes();
checkLinks();
checkProsePaths();

if (failures.length > 0) {
    console.error(`docs-check found ${failures.length} problem(s):`);
    for (const failure of failures) console.error(`  - ${failure}`);
    process.exitCode = 1;
} else {
    console.log("docs-check passed.");
}
