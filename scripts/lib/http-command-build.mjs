// The REST Client board is a sandboxed page, so it gets src/shared/http-command/ as one bundled file.
import { build } from "esbuild";
import { resolve } from "node:path";

export const HTTP_COMMAND_LIB = "assets/boards/rest-client/lib/http-command.js";

export async function buildHttpCommandLib(root) {
    const result = await build({
        absWorkingDir: root,
        entryPoints: ["src/shared/http-command/http-command.ts"],
        outfile: resolve(root, HTTP_COMMAND_LIB),
        bundle: true, format: "esm", platform: "browser", target: "es2022", minify: false, charset: "utf8", write: false,
        banner: { js: "// Generated from src/shared/http-command/. Do not edit: npm run build-rest-client-lib" },
        logLevel: "silent",
    });
    return result.outputFiles[0].text;
}
