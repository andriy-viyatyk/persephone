import { execFile } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { REPOSITORY_ROOT } from "../../../lib/config.mjs";
import { test } from "../../../lib/context.mjs";

/** A made-up build folder for a script to work on. The scripts use only paths relative to their working directory. */
const OLD_BUILD = "// made-up old build\n";
const CONTRACT_FILES = {
    // Vite keeps its cache beside the nearest package.json. Without this one it would clear the cache of the running dev server.
    "package.json": '{ "private": true }\n',
    "src/shared/capability-constants.ts": 'export const CAPABILITY_ERROR_CODES = ["failed"] as const;\n',
    "src/renderer/api/types/capabilities.d.ts": 'export type CapabilityErrorCode = "failed";\n',
    "src/shared/capability-limits.ts": "export const SERVICE_CHANNEL_ACK_BATCH = 1;\nexport const MAX_SERVICE_CHANNEL_IN_FLIGHT = 2;\n",
};
const REFUSAL = "development server is using";

const mainPath = (folder) => path.join(folder, ".vite", "build", "main.js");
const markerPath = (folder) => path.join(folder, ".vite", "dev-server.json");

async function makeFolder(ctx, name, { marker, files = {} } = {}) {
    const folder = ctx.fixture(`dev-build/${name}`);
    await rm(folder, { recursive: true, force: true });
    const all = { ...CONTRACT_FILES, ".vite/build/main.js": OLD_BUILD, ...files };
    if (marker !== undefined) all[".vite/dev-server.json"] = marker;
    for (const [relative, text] of Object.entries(all)) {
        const file = path.join(folder, relative);
        await mkdir(path.dirname(file), { recursive: true });
        await writeFile(file, text, "utf8");
    }
    return folder;
}

const markerText = (pid, url) => JSON.stringify({ url, pid, startedAt: "2000-01-01T00:00:00.000Z" });

function runScript(script, folder) {
    // The scripts delete and rebuild `.vite/` of their working directory: it must never be the repository.
    if (path.relative(REPOSITORY_ROOT, folder) === "" || !folder.includes("dev-build")) {
        throw new Error(`Refusing to run ${script} in ${folder}`);
    }
    // No app can start: the `electron` package then returns a path that does not exist.
    const env = { ...process.env, ELECTRON_OVERRIDE_DIST_PATH: path.join(folder, "no-electron") };
    return new Promise((resolve) => {
        execFile("node", [path.join(REPOSITORY_ROOT, "scripts", script)], { cwd: folder, env, timeout: 60000 },
            (error, stdout, stderr) => resolve({ code: error ? error.code ?? "killed" : 0, output: `${stdout}${stderr}` }));
    });
}

async function withServer(handler, run) {
    const server = createServer(handler);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
        await run(server.address().port);
    } finally {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
    }
}

const answer = (_request, response) => response.end("ok");

async function expectUntouched(ctx, folder, marker) {
    ctx.expect(await readFile(mainPath(folder), "utf8").catch(() => "deleted")).toBe(OLD_BUILD);
    if (marker !== undefined) ctx.expect(await readFile(markerPath(folder), "utf8")).toBe(marker);
}

async function expectRefusal(ctx, script, folder, marker) {
    const { code, output } = await runScript(script, folder);
    ctx.log(output.trim());
    await expectUntouched(ctx, folder, marker);
    ctx.expect(code).not.toBe(0);
    ctx.expect(output).toContain(REFUSAL);
    ctx.expect(output).toContain(`process ${process.pid}`);
}

/** Markers that a dev server left behind: a process that ended, an address nobody answers on, and a broken file. */
async function leftoverMarkers() {
    const ended = await new Promise((resolve) => {
        const child = execFile("node", ["-e", ""], () => resolve(child.pid));
    });
    let closedPort;
    await withServer(answer, async (port) => { closedPort = port; });
    return {
        "ended-process": markerText(ended, `http://127.0.0.1:${closedPort}/`),
        "closed-port": markerText(process.pid, `http://127.0.0.1:${closedPort}/`),
        "broken": "not json",
    };
}

const MAIN_SOURCE = { "src/main.ts": "export const made = 'up';\n" };

export default [
    test("npm start refuses while a dev server uses the folder", async (ctx) => {
        await withServer(answer, async (port) => {
            const marker = markerText(process.pid, `http://127.0.0.1:${port}/`);
            const folder = await makeFolder(ctx, "start-refused", { marker });
            await expectRefusal(ctx, "dev.mjs", folder, marker);
        });
    }),
    test("a production build refuses while a dev server uses the folder", async (ctx) => {
        await withServer(answer, async (port) => {
            const marker = markerText(process.pid, `http://127.0.0.1:${port}/`);
            const folder = await makeFolder(ctx, "build-refused", { marker, files: MAIN_SOURCE });
            await expectRefusal(ctx, "build-prod.mjs", folder, marker);
        });
    }),
    test("a server that holds its port without answering blocks", async (ctx) => {
        await withServer(() => {}, async (port) => {
            const marker = markerText(process.pid, `http://127.0.0.1:${port}/`);
            const folder = await makeFolder(ctx, "silent-server", { marker, files: MAIN_SOURCE });
            await expectRefusal(ctx, "build-prod.mjs", folder, marker);
        });
    }),
    test("a taken port keeps the old build", async (ctx) => {
        await withServer(answer, async (port) => {
            const config = `export default { server: { host: "127.0.0.1", port: ${port}, strictPort: true } };\n`;
            const folder = await makeFolder(ctx, "taken-port", { files: { "vite.renderer.config.ts": config } });
            const { code, output } = await runScript("dev.mjs", folder);
            ctx.log(output.trim());
            await expectUntouched(ctx, folder);
            ctx.expect(code).not.toBe(0);
            ctx.expect(output).toContain("is already in use");
            ctx.expect(output).toContain("build folder was not changed");
        });
    }),
    test("a marker left behind does not block npm start", async (ctx) => {
        for (const [name, marker] of Object.entries(await leftoverMarkers())) {
            const folder = await makeFolder(ctx, `start-${name}`, { marker });
            const { code, output } = await runScript("dev.mjs", folder);
            ctx.log(`${name}: ${output.trim()}`);
            await expectUntouched(ctx, folder, marker);
            ctx.expect(code).not.toBe(0);
            ctx.expect(output).toContain("vite.renderer.config.ts");
            ctx.expect(output).not.toContain(REFUSAL);
        }
    }),
    // Guard: a build with a leftover marker reaches its first step.
    test("a marker left behind does not block a production build", async (ctx) => {
        for (const [name, marker] of Object.entries(await leftoverMarkers())) {
            const folder = await makeFolder(ctx, `build-${name}`, { marker });
            const { output } = await runScript("build-prod.mjs", folder);
            ctx.log(`${name}: ${output.trim()}`);
            await expectUntouched(ctx, folder, marker);
            ctx.expect(output).toContain("Cannot resolve entry module src/main.ts");
            ctx.expect(output).not.toContain(REFUSAL);
        }
    }),
];
