import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Runs the product test runner from inside a suite test, on test files the suite test writes. */

const REPOSITORY_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const RUN_TIMEOUT_MS = 120_000;

/**
 * Write `files` (path relative to the tests folder -> text) and run them with `--test`. A second call with the same
 * `name` reuses the folder, so it sees the reports of the first. The nested app has its own profile and MCP port.
 * @returns the exit `code`, the JSON-lines `events` of stdout, and the tests `folder` (reports are in its
 *  `test-results/`).
 */
export async function runProduct(ctx, name, files, args = []) {
    const root = ctx.fixture(`test-runner/${name}`);
    // The profile is a sibling of the tests folder, so discovery does not walk into it.
    const folder = path.join(root, "tests");
    await mkdir(folder, { recursive: true });
    for (const [relative, text] of Object.entries(files)) {
        const file = path.join(folder, relative);
        await mkdir(path.dirname(file), { recursive: true });
        await writeFile(file, text, "utf8");
    }
    const electron = path.basename(process.execPath).toLowerCase().startsWith("electron");
    const commandLine = [
        ...(electron ? [path.join(REPOSITORY_ROOT, ".vite", "build", "main.js")] : []),
        "--test", folder,
        "--profile", `rt-${randomBytes(4).toString("hex")}`,
        "--profile-dir", path.join(root, "profile"),
        "--reporter", "json-lines",
        ...args,
    ];
    const env = { ...process.env };
    delete env.CHROME_DESKTOP;
    const { code, stdout, stderr } = await new Promise((resolve, reject) => {
        execFile(process.execPath, commandLine, { cwd: folder, env, timeout: RUN_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
            if (error && typeof error.code !== "number") {
                reject(new Error(`The nested product run did not exit normally: ${error.message}\n${stderr.slice(-4000)}`));
            } else resolve({ code: error ? error.code : 0, stdout, stderr });
        });
    });
    const events = stdout.split(/\r?\n/).filter((line) => line.startsWith("{")).map((line) => JSON.parse(line));
    if (!events.some((event) => event.event === "run-end")) throw new Error(`The nested product run ended without run-end (code ${code}).\n${stderr.slice(-4000)}`);
    return { code, events, folder };
}
