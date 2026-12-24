/** Build the manually committed REST Client board CodeMirror browser module. */

import { build } from "esbuild";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildHttpCommandLib, HTTP_COMMAND_LIB } from "./lib/http-command-build.mjs";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const boardRoot = resolve(repositoryRoot, "assets/boards/rest-client");
const outputFile = resolve(boardRoot, "lib/codemirror.js");

await mkdir(dirname(outputFile), { recursive: true });
await build({
    entryPoints: [resolve(boardRoot, "src/codemirror-entry.js")],
    outfile: outputFile,
    bundle: true,
    format: "esm",
    minify: true,
    platform: "browser",
    target: "es2022",
    logLevel: "info",
});
await writeFile(resolve(repositoryRoot, HTTP_COMMAND_LIB), await buildHttpCommandLib(repositoryRoot), "utf8");
