// Bundled boards carry generated and copied files (run by `npm run lint`): each must equal its source.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { buildHttpCommandLib, HTTP_COMMAND_LIB } from "./lib/http-command-build.mjs";

const root = process.cwd();
// core.autocrlf=true: a text file is CRLF in one checkout and LF in another.
const lf = (text) => text.replace(/\r\n/g, "\n");
const read = (file) => lf(readFileSync(file, "utf8"));
const failures = [];

if (!existsSync(HTTP_COMMAND_LIB) || read(HTTP_COMMAND_LIB) !== lf(await buildHttpCommandLib(root))) {
    failures.push(`${HTTP_COMMAND_LIB} is out of date: run npm run build-rest-client-lib`);
}
const COPIES = [["board-base.css", "assets/board-base.css"], ["styles/dialog.css", "boards-assets/dialog.css"]];
for (const board of readdirSync("assets/boards")) {
    for (const [name, source] of COPIES) {
        const copy = `assets/boards/${board}/${name}`;
        if (existsSync(copy) && read(copy) !== read(source)) failures.push(`${copy} differs from ${source}`);
    }
}
if (failures.length) {
    console.error(failures.join("\n"));
    process.exitCode = 1;
}
