// What boards and the agents that build them get from persephone-ui-kit: the files for boards in assets/ui-kit/, and its documentation among the
// guides for agents. Both folders are generated and never committed, so they always belong to the commit of the submodule.
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const root = fileURLToPath(new URL("../..", import.meta.url));
const kit = join(root, "ui-kit");
const filesDir = join(root, "assets/ui-kit");
const guidesDir = join(root, "assets/guides/agents/ui-kit");

/** `packages/dates/docs/index.md` of the kit is `dates/index.md` among the guides. */
const DOC_PATH = /^packages\/([^/]+)\/docs\/(.+)$/;

/** Links to other pages follow them to their new place; those to anything else in the repository lead to GitHub. */
function withNewLinks(text, page, { repository, commit }) {
    const [, pkg, rest] = page.match(DOC_PATH);
    const from = posix.dirname(`${pkg}/${rest}`);
    let isCode = false;
    return text
        .split("\n")
        .map((line) => {
            if (line.startsWith("```")) isCode = !isCode;
            if (isCode) return line;
            return line.replace(/\]\((?!https?:|#)([^)#\s]+)(#[^)\s]*)?\)/g, (all, link, anchor = "") => {
                const target = posix.join(posix.dirname(page), link);
                if (!existsSync(join(kit, target))) return all;
                const doc = target.match(DOC_PATH);
                return `](${doc ? posix.relative(from, `${doc[1]}/${doc[2]}`) : `${repository}/blob/${commit}/${target}`}${anchor})`;
            });
        })
        .join("\n");
}

function copyGuides(version) {
    rmSync(guidesDir, { recursive: true, force: true });
    const packages = readdirSync(join(kit, "packages")).filter((name) => existsSync(join(kit, "packages", name, "docs")));
    for (const name of packages) {
        const docs = join(kit, "packages", name, "docs");
        for (const file of readdirSync(docs, { recursive: true }).filter((path) => path.endsWith(".md"))) {
            const page = `packages/${name}/docs/${file.replaceAll("\\", "/")}`;
            const text = readFileSync(join(docs, file), "utf8").replaceAll("\r\n", "\n");
            // A guide says for whom it is; the kit has pages for agents only. And its front matter has no escaped quotes.
            const withAudience = text.replace(/^---\n(title: .*)\n(summary: .*)\n---\n/, (_, title, summary) =>
                `---\n${title}\naudience: agent\n${summary}\n---\n`.replaceAll('\\"', "'"));
            if (withAudience === text) throw new Error(`${page} has no title and summary at its beginning`);
            const target = resolve(guidesDir, name, file);
            mkdirSync(dirname(target), { recursive: true });
            writeFileSync(target, withNewLinks(withAudience, page, version));
        }
    }
}

export async function buildUiKitAssets() {
    // The kit's build refuses a folder with files that it doesn't make, such as one that an older commit had.
    rmSync(filesDir, { recursive: true, force: true });
    mkdirSync(filesDir, { recursive: true });
    await promisify(execFile)(process.execPath, [join(kit, "scripts/board/build.mjs"), filesDir]);
    copyGuides(JSON.parse(readFileSync(join(filesDir, "packages.json"), "utf8")));
}
