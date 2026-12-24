/** Build the manually committed Terminal board xterm browser runtime and attribution files. */

import { build } from "esbuild";
import { access, cp, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const modules = path.join(root, "node_modules");
const lib = path.join(root, "assets/boards/terminal/lib");
const lock = JSON.parse(await readFile(path.join(root, "package-lock.json"), "utf8"));
await mkdir(lib, { recursive: true });

await build({
    entryPoints: [path.join(root, "scripts/terminal-xterm-entry.js")],
    outfile: path.join(lib, "terminal-vendors.js"),
    bundle: true,
    format: "iife",
    minify: true,
    platform: "browser",
    target: "chrome120",
    legalComments: "none",
    logLevel: "info",
});
await cp(path.join(modules, "@xterm/xterm/css/xterm.css"), path.join(lib, "xterm.css"));

const packages = [
    ["@xterm/xterm", "LICENSE"],
    ["@xterm/addon-fit", "LICENSE"],
    ["@xterm/addon-webgl", "LICENSE"],
    ["@xterm/addon-search", "LICENSE"],
    ["@xterm/addon-web-links", "LICENSE"],
    ["@xterm/addon-unicode11", "LICENSE"],
];
const versionLines = ["Terminal browser runtime build", "", "Pinned direct packages:"];
for (const [name, license] of packages) {
    const packageJson = JSON.parse(await readFile(path.join(modules, name, "package.json"), "utf8"));
    const stem = name.split("/").at(-1);
    const licensePath = path.join(modules, name, license);
    let sourceLicense = licensePath;
    try {
        await access(licensePath);
    } catch {
        if (packageJson.license !== "MIT") throw new Error(`Missing license text for ${name}`);
        sourceLicense = path.join(modules, "@xterm/xterm/LICENSE");
    }
    await cp(sourceLicense, path.join(lib, `LICENSE-${stem}`));
    versionLines.push(`- ${name}@${packageJson.version} (${packageJson.license})`);
}
// Only the bundled packages: the root lock also lists every Persephone dependency.
versionLines.push("", "Locked versions (package-lock.json):");
const bundled = new Set(packages.map(([name]) => `node_modules/${name}`));
for (const [key, meta] of Object.entries(lock.packages)) {
    if (bundled.has(key) && meta.version) versionLines.push(`- ${key.slice("node_modules/".length)}@${meta.version}`);
}
await writeFile(path.join(lib, "VERSION.txt"), `${versionLines.join("\n")}\n`, "utf8");
console.log(`Built Terminal xterm runtime and attribution files in ${path.relative(root, lib)}`);
