// The REST Client board carries a file built from Persephone's source (run by `npm run lint`): it must be up to date.
import { existsSync, readFileSync } from "node:fs";
import { buildHttpCommandLib, HTTP_COMMAND_LIB } from "./lib/http-command-build.mjs";

const root = process.cwd();
// core.autocrlf=true: a text file is CRLF in one checkout and LF in another.
const lf = (text) => text.replace(/\r\n/g, "\n");
const read = (file) => lf(readFileSync(file, "utf8"));
const failures = [];

if (!existsSync(HTTP_COMMAND_LIB) || read(HTTP_COMMAND_LIB) !== lf(await buildHttpCommandLib(root))) {
    failures.push(`${HTTP_COMMAND_LIB} is out of date: run npm run build-rest-client-lib`);
}
if (failures.length) {
    console.error(failures.join("\n"));
    process.exitCode = 1;
}
