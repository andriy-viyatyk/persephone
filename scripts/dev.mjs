import "./lib/ui-kit-present.mjs";
import "./check-capability-contract.mjs";
/**
 * Development script — Forge-free replacement for `electron-forge start`.
 *
 * Replicates what @electron-forge/plugin-vite did at dev time, using the Vite
 * JS API directly (the same way scripts/build-prod.mjs drives production):
 *
 *   1. Start a Vite dev server for the renderer (HMR).
 *   2. Build main / preload / preload-webview / board-shim / search-worker in watch mode,
 *      injecting the dev-server URL so the main process loads the renderer
 *      over http:// (see src/main/windows/open-window.ts).
 *   3. Launch Electron; restart it whenever a main/preload bundle changes.
 *      Renderer edits are picked up by Vite HMR — no Electron restart.
 *
 * Output layout matches build-prod.mjs and package.json "main":
 *   .vite/build/main.js, preload.js, preload-webview.js, preload-dns-opt-out.js, board-shim.js, search-worker.js
 *   renderer served from the dev server at MAIN_WINDOW_VITE_DEV_SERVER_URL
 */

import { createServer, build } from "vite";
import { spawn } from "node:child_process";
import { builtinModules } from "node:module";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import electronPath from "electron";
import { FuseV1Options, FuseVersion, flipFuses, getCurrentFuseWire } from "@electron/fuses";
import { exitIfDevServerRuns } from "./lib/dev-build-guard.mjs";
import { buildUiKitAssets } from "./lib/ui-kit-assets.mjs";

const nodeExternals = [
    "electron",
    ...builtinModules,
    ...builtinModules.map((m) => `node:${m}`),
];

// ── Build configs (mirror build-prod.mjs, but watch mode + dev define) ──────

function mainConfig(devServerUrl, audioWindowUrl) {
    return {
        configFile: false,
        mode: "development",
        resolve: { conditions: ["node"] },
        // Mark this as a Node build. Without it Vite treats the main process as a browser
        // bundle and statically replaces every `process.env` with `{}`, so main-process
        // environment reads silently become undefined and `{ ...process.env }` spreads to
        // nothing — which stripped the parent environment from every spawned child process.
        // Found by EPIC-090's gate, where PERSEPHONE_MCP_CALL_ONLY could never turn on.
        // `ai-vision` must be BUNDLED, not externalized. An SSR build externalizes every
        // node_modules dependency by default, and the package is ESM-only with no `require`
        // condition, so an externalized `require("ai-vision")` fails at Electron startup with
        // ERR_PACKAGE_PATH_NOT_EXPORTED (EPIC-097, US-1389).
        ssr: { target: "node", noExternal: ["ai-vision"] },
        build: {
            ssr: true,
            outDir: ".vite/build",
            emptyOutDir: false,
            minify: false,
            sourcemap: true,
            watch: {},
            rollupOptions: {
                input: { main: "src/main.ts" },
                output: {
                    format: "cjs",
                    entryFileNames: "[name].js",
                    chunkFileNames: "[name].js",
                },
                external: nodeExternals,
            },
        },
        define: {
            MAIN_WINDOW_VITE_DEV_SERVER_URL: JSON.stringify(devServerUrl),
            MAIN_WINDOW_VITE_NAME: JSON.stringify("main_window"),
            AUDIO_WINDOW_VITE_DEV_SERVER_URL: JSON.stringify(audioWindowUrl),
        },
    };
}

function preloadConfig(input) {
    return {
        configFile: false,
        mode: "development",
        build: {
            outDir: ".vite/build",
            emptyOutDir: false,
            minify: false,
            sourcemap: true,
            watch: {},
            rollupOptions: {
                input,
                output: {
                    format: "cjs",
                    entryFileNames: "[name].js",
                    chunkFileNames: "[name].js",
                },
                external: nodeExternals,
            },
        },
    };
}

function iifeConfig(input) {
    return {
        configFile: false,
        mode: "development",
        build: {
            outDir: ".vite/build",
            emptyOutDir: false,
            minify: false,
            sourcemap: true,
            watch: {},
            rollupOptions: {
                input,
                output: {
                    format: "iife",
                    entryFileNames: "[name].js",
                    chunkFileNames: "[name].js",
                },
            },
        },
    };
}

// The search walk runs in a worker_thread. search-service.ts reads this bundle as
// SOURCE and runs it with `{ eval: true }`, so every surviving require() must be a
// node builtin — npm deps (picomatch) MUST stay bundled in. Do not widen `external`.
function searchWorkerConfig() {
    return {
        configFile: false,
        mode: "development",
        resolve: { conditions: ["node"] },
        build: {
            outDir: ".vite/build",
            emptyOutDir: false,
            minify: false,
            sourcemap: true,
            watch: {},
            rollupOptions: {
                input: { "search-worker": "src/main/processes/search-worker.ts" },
                output: {
                    format: "cjs",
                    entryFileNames: "[name].js",
                    chunkFileNames: "[name].js",
                },
                external: nodeExternals,
            },
        },
    };
}

function nodeEsmEntryConfig(name, input, outDir, { bundleDependencies = false } = {}) {
    return {
        configFile: false,
        mode: "development",
        resolve: { conditions: ["node"] },
        ssr: { target: "node", ...(bundleDependencies ? { noExternal: true } : {}) },
        build: {
            ssr: true,
            outDir,
            emptyOutDir: false,
            minify: false,
            sourcemap: true,
            watch: {},
            rollupOptions: {
                input,
                output: {
                    format: "es",
                    entryFileNames: `${name}.mjs`,
                    inlineDynamicImports: true,
                },
                external: nodeExternals,
            },
        },
    };
}

// ── Electron process lifecycle ──────────────────────────────────────────────

let electronProc = null;
let restarting = false;
let restartTimer = null;
let shuttingDown = false;
const watchers = [];
let server = null;
const devServerMarker = join(process.cwd(), ".vite", "dev-server.json");

function removeOwnDevServerMarker() {
    try {
        const marker = JSON.parse(readFileSync(devServerMarker, "utf8"));
        if (marker.pid === process.pid) rmSync(devServerMarker, { force: true });
    } catch {
        // A missing or unreadable marker needs no cleanup.
    }
}

process.on("exit", removeOwnDevServerMarker);

function startElectron() {
    // Arguments after `npm start --` reach the app as a cold-start file or URL.
    electronProc = spawn(electronPath, [".", ...process.argv.slice(2)], {
        stdio: "inherit",
        env: { ...process.env },
    });
    electronProc.on("close", (code) => {
        electronProc = null;
        // If Electron exited on its own (user closed the app) — not because we
        // killed it to restart — tear everything down.
        if (!restarting && !shuttingDown) {
            shutdown(code ?? 0);
        }
    });
}

function restartElectron() {
    // Only a running app is restarted. Before the first launch, and while the old app is stopping, the launch that
    // follows reads the newest files from disk.
    if (shuttingDown || restarting || !electronProc) return;
    restarting = true;
    electronProc.once("close", () => {
        restarting = false;
        if (!shuttingDown) startElectron();
    });
    electronProc.kill();
}

// Multiple watchers may rebuild for a single edit — debounce the restart.
function scheduleRestart() {
    if (shuttingDown) return;
    if (restartTimer) clearTimeout(restartTimer);
    restartTimer = setTimeout(() => {
        restartTimer = null;
        console.log("\x1b[36m[dev]\x1b[0m main/preload changed — restarting Electron");
        restartElectron();
    }, 150);
}

// Start a watch-mode build. Resolves once the initial bundle is written.
// `restartOnChange` triggers an Electron restart on subsequent rebuilds.
function watchBuild(name, config, { restartOnChange }) {
    return new Promise((resolve) => {
        let firstDone = false;
        const done = () => {
            if (!firstDone) {
                firstDone = true;
                resolve();
            }
        };
        build(config).then((watcher) => {
            watchers.push(watcher);
            watcher.on("event", (event) => {
                if (event.code === "BUNDLE_END") {
                    event.result?.close?.();
                } else if (event.code === "END") {
                    if (firstDone && restartOnChange) scheduleRestart();
                    done();
                } else if (event.code === "ERROR") {
                    console.error(
                        `\x1b[31m[dev]\x1b[0m ${name} build error: ${event.error?.message ?? event.error}`,
                    );
                    done();
                }
            });
        });
    });
}

function shutdown(code) {
    if (shuttingDown) return;
    shuttingDown = true;
    removeOwnDevServerMarker();
    if (restartTimer) clearTimeout(restartTimer);
    for (const w of watchers) {
        try {
            w.close();
        } catch {
            /* ignore */
        }
    }
    if (server) server.close().catch(() => {});
    if (electronProc) {
        try {
            electronProc.kill();
        } catch {
            /* ignore */
        }
    }
    process.exit(code);
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

// ── Main ──────────────────────────────────────────────────────────────────

await exitIfDevServerRuns("npm start");
await buildUiKitAssets();

console.log("\x1b[36m[dev]\x1b[0m Starting renderer dev server...");
try {
    server = await createServer({
        configFile: "vite.renderer.config.ts",
        mode: "development",
    });
    await server.listen();
} catch (error) {
    console.error(
        `\x1b[31m[dev]\x1b[0m Cannot start the renderer dev server: ${error.message}\n`
        + "The build folder was not changed. If the port is taken, stop the program that uses it, then run npm start again.",
    );
    process.exit(1);
}
server.printUrls();

const devServerUrl = server.resolvedUrls?.local?.[0] ?? "http://localhost:5273/";
mkdirSync(".vite", { recursive: true });
writeFileSync(devServerMarker, JSON.stringify({
    url: devServerUrl,
    pid: process.pid,
    startedAt: new Date().toISOString(),
}), "utf8");

// Only the server that owns the port cleans the build. Once, because concurrent watchers can't share emptyOutDir.
rmSync(".vite/build", { recursive: true, force: true });
rmSync(".vite/module-service-host", { recursive: true, force: true });
rmSync(".vite/node-script-host", { recursive: true, force: true });
rmSync(".vite/terminal-host", { recursive: true, force: true });
rmSync(".vite/test-host", { recursive: true, force: true });

const audioWindowUrl = new URL("audio.html", devServerUrl).href;
console.log(`\x1b[36m[dev]\x1b[0m Renderer at ${devServerUrl}`);

console.log("\x1b[36m[dev]\x1b[0m Building main / preload / board-shim / site-extension-runtime / search-worker / module-service-host (watch)...");
await Promise.all([
    watchBuild("main", mainConfig(devServerUrl, audioWindowUrl), { restartOnChange: true }),
    watchBuild("preload", preloadConfig({ preload: "src/preload.ts" }), { restartOnChange: true }),
    watchBuild("preload-webview", preloadConfig({ "preload-webview": "src/preload-webview.ts" }), { restartOnChange: true }),
    watchBuild("preload-dns-opt-out", preloadConfig({ "preload-dns-opt-out": "src/preload-dns-opt-out.ts" }), { restartOnChange: true }),
    // board-shim is read fresh from disk by the board:// handler on each board
    // load, so a rebuild does not require an Electron restart.
    watchBuild("board-shim", iifeConfig({ "board-shim": "src/board-shim.ts" }), { restartOnChange: false }),
    // Site-extension runtime (EPIC-120 PoC): read from disk per injection, like board-shim.
    watchBuild("site-extension-runtime", iifeConfig({ "site-extension-runtime": "src/site-extension-runtime.ts" }), { restartOnChange: false }),
    // search-worker is likewise re-read from disk per search in dev (getWorkerSource
    // only caches when packaged), so a rebuild needs no Electron restart either.
    watchBuild("search-worker", searchWorkerConfig(), { restartOnChange: false }),
    // Each new service process reads the current external host entry from disk.
    watchBuild("module-service-host", nodeEsmEntryConfig("module-service-host", "src/module-service-host/index.ts", ".vite/module-service-host"), { restartOnChange: false }),
    watchBuild("node-script-host", nodeEsmEntryConfig("node-script-host", "src/node-script-host/index.ts", ".vite/node-script-host"), { restartOnChange: false }),
    watchBuild("terminal-host", nodeEsmEntryConfig("terminal-host", "src/terminal-host/index.ts", ".vite/terminal-host", { bundleDependencies: true }), { restartOnChange: false }),
    watchBuild("test-host", nodeEsmEntryConfig("test-host", "src/test-host/index.ts", ".vite/test-host", { bundleDependencies: true }), { restartOnChange: false }),
]);

await ensureDevCookieEncryption();
console.log("\x1b[36m[dev]\x1b[0m Launching Electron...");
startElectron();

// The release exe has the EnableCookieEncryption fuse on (electron-builder.yml), and dev shares
// its userData folder. A dev electron.exe with the fuse off cannot read those encrypted cookies:
// it drops them and every site signs out. Turning the fuse on here keeps both builds on the same
// DPAPI-encrypted cookie store. Changing the exe invalidates its Widevine VMP signature
// (electron.exe.sig), so DRM playback does not work in dev. An Electron reinstall resets the
// fuse, and the next `npm start` turns it on again.
async function ensureDevCookieEncryption() {
    try {
        const wire = await getCurrentFuseWire(electronPath);
        if (wire[FuseV1Options.EnableCookieEncryption] === "1".charCodeAt(0)) return;
        await flipFuses(electronPath, {
            version: FuseVersion.V1,
            [FuseV1Options.EnableCookieEncryption]: true,
        });
        console.log("\x1b[36m[dev]\x1b[0m Turned on cookie encryption in the dev electron.exe (matches the release build)");
    } catch (error) {
        console.warn(
            `\x1b[33m[dev]\x1b[0m Could not turn on cookie encryption in the dev electron.exe; ` +
            `sites signed in from the release build will sign out here: ${error?.message ?? error}`,
        );
    }
}
