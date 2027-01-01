import "./lib/ui-kit-present.mjs";
import "./check-capability-contract.mjs";
/**
 * Production build script for electron-builder.
 *
 * Replicates the output structure produced by Forge's VitePlugin so that
 * package.json "main" field (.vite/build/main.js) works for both dev and prod.
 *
 * Output:
 *   .vite/module-service-host/module-service-host.mjs - module-service utility process (Node ESM)
 *   .vite/build/main.js           – main process (CJS)
 *   .vite/build/preload.js        – preload script (CJS)
 *   .vite/build/preload-webview.js – webview preload (CJS)
 *   .vite/build/preload-dns-opt-out.js – preload of browser sessions (CJS)
 *   .vite/build/board-shim.js     – board bridge shim (IIFE, inlined into board HTML)
 *   .vite/build/site-extension-runtime.js – site-extension AiVision runtime (IIFE, EPIC-120 PoC)
 *   .vite/build/search-worker.js  – file-search worker thread (CJS, run via eval)
 *   .vite/renderer/main_window/   – renderer (ESM, HTML entry)
 */

import { build } from "vite";
import { builtinModules } from "node:module";
import { exitIfDevServerRuns } from "./lib/dev-build-guard.mjs";
import { buildUiKitAssets } from "./lib/ui-kit-assets.mjs";

const nodeExternals = [
    "electron",
    ...builtinModules,
    ...builtinModules.map((m) => `node:${m}`),
];

// Shared resolve config for main-process / preload targets.
// Forces Vite to pick "node" export conditions (e.g. when-exit ships
// separate browser/node builds; the browser build uses `window`).
const nodeResolve = {
    conditions: ["node"],
};

function nodeEsmEntryConfig(name, input, outDir, { bundleDependencies = false } = {}) {
    return {
        configFile: false,
        resolve: nodeResolve,
        ssr: { target: "node", ...(bundleDependencies ? { noExternal: true } : {}) },
        build: {
            ssr: true,
            outDir,
            emptyOutDir: true,
            minify: false,
            rollupOptions: {
                input,
                output: { format: "es", entryFileNames: `${name}.mjs`, inlineDynamicImports: true },
                external: nodeExternals,
            },
        },
    };
}

await exitIfDevServerRuns("the build");

// ── 0. The UI kit for boards: assets/ui-kit/ and its guides ──────────

console.log("\n🔨 Building the UI kit for boards...");
await buildUiKitAssets();

// ── 1. Main process ──────────────────────────────────────────────────

console.log("\n🔨 Building main process...");
await build({
    configFile: false,
    resolve: nodeResolve,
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
        emptyOutDir: true,
        minify: false,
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
        MAIN_WINDOW_VITE_DEV_SERVER_URL: "undefined",
        MAIN_WINDOW_VITE_NAME: JSON.stringify("main_window"),
        AUDIO_WINDOW_VITE_DEV_SERVER_URL: "undefined",
    },
});

// ── 2. Preload ───────────────────────────────────────────────────────

console.log("\n🔨 Building preload...");
await build({
    configFile: false,
    build: {
        outDir: ".vite/build",
        emptyOutDir: false,
        minify: false,
        rollupOptions: {
            input: { preload: "src/preload.ts" },
            output: {
                format: "cjs",
                entryFileNames: "[name].js",
                chunkFileNames: "[name].js",
            },
            external: nodeExternals,
        },
    },
});

// ── 3. Preload-webview ───────────────────────────────────────────────

console.log("\n🔨 Building preload-webview...");
await build({
    configFile: false,
    build: {
        outDir: ".vite/build",
        emptyOutDir: false,
        minify: false,
        rollupOptions: {
            input: { "preload-webview": "src/preload-webview.ts" },
            output: {
                format: "cjs",
                entryFileNames: "[name].js",
                chunkFileNames: "[name].js",
            },
            external: nodeExternals,
        },
    },
});

// ── 3a. Preload of browser sessions ───────────────────────────────────

console.log("\n🔨 Building preload-dns-opt-out...");
await build({
    configFile: false,
    build: {
        outDir: ".vite/build",
        emptyOutDir: false,
        minify: false,
        rollupOptions: {
            input: { "preload-dns-opt-out": "src/preload-dns-opt-out.ts" },
            output: {
                format: "cjs",
                entryFileNames: "[name].js",
                chunkFileNames: "[name].js",
            },
            external: nodeExternals,
        },
    },
});

// ── 3b. Board shim ───────────────────────────────────────────────────
//
// The board bridge shim (EPIC-037 / US-771) runs in a plain browser context
// inside the board iframe — the board:// handler inlines it as a classic
// <script> before the first author script. It must be a self-contained IIFE
// (no CJS require/exports, no node/electron externals) so it runs as-is when
// inlined.

console.log("\n🔨 Building board-shim...");
await build({
    configFile: false,
    build: {
        outDir: ".vite/build",
        emptyOutDir: false,
        minify: false,
        rollupOptions: {
            input: { "board-shim": "src/board-shim.ts" },
            output: {
                format: "iife",
                entryFileNames: "[name].js",
                chunkFileNames: "[name].js",
            },
        },
    },
});

// ── 3b'. Site-extension runtime ─────────────────────────────────────
//
// EPIC-120 PoC: `ai-vision/remote` + `ai-vision/dom` as a self-contained IIFE, evaluated in a web
// page's main world ahead of a site-extension script. Same constraints as the board shim.

console.log("\n🔨 Building site-extension-runtime...");
await build({
    configFile: false,
    build: {
        outDir: ".vite/build",
        emptyOutDir: false,
        minify: true,
        rollupOptions: {
            input: { "site-extension-runtime": "src/site-extension-runtime.ts" },
            output: {
                format: "iife",
                entryFileNames: "[name].js",
                chunkFileNames: "[name].js",
            },
        },
    },
});

// ── 3c. Search worker ────────────────────────────────────────────────
//
// The file-content search walk runs in a worker_thread so it never blocks the
// main-process event loop. search-service.ts reads this bundle as SOURCE and
// runs it with `{ eval: true }` (the packaged app is an asar archive, which a
// worker's own module loader cannot be relied on to read).
//
// Because there is no meaningful module resolution base under `eval: true`,
// every surviving require() must be a node builtin — so npm dependencies
// (picomatch) MUST stay bundled in. Do not widen `external` here.

console.log("\n🔨 Building search-worker...");
await build({
    configFile: false,
    resolve: nodeResolve,
    build: {
        outDir: ".vite/build",
        emptyOutDir: false,
        minify: false,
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
});

// ── 4. Renderer ──────────────────────────────────────────────────────
//
// The renderer runs in Electron with nodeIntegration: true, so runtime
// require() calls (e.g. require("path"), require("fs")) work at runtime.
// Vite leaves CJS require() calls untouched in ESM output.
//
// Dependencies that use `import "buffer"` or `import "string_decoder"`
// resolve to npm polyfill packages in node_modules — no special handling
// needed. We do NOT externalize node builtins here (unlike main/preload)
// because ESM bare imports like `import "fs"` would fail in Chromium.

console.log("\n🔨 Building module-service-host...");
await build(nodeEsmEntryConfig("module-service-host", "src/module-service-host/index.ts", ".vite/module-service-host"));

console.log("\nBuilding node-script-host...");
await build(nodeEsmEntryConfig("node-script-host", "src/node-script-host/index.ts", ".vite/node-script-host"));

console.log("\nBuilding terminal-host...");
// The host file ships outside the asar with no node_modules, so xterm is bundled in (node-pty is loaded by createRequire).
await build(nodeEsmEntryConfig("terminal-host", "src/terminal-host/index.ts", ".vite/terminal-host", { bundleDependencies: true }));

console.log("\nBuilding test-host...");
await build(nodeEsmEntryConfig("test-host", "src/test-host/index.ts", ".vite/test-host", { bundleDependencies: true }));

console.log("\n🔨 Building renderer...");
await build({
    configFile: "vite.renderer.config.ts",
    root: ".",
    base: "./",
    build: {
        outDir: ".vite/renderer/main_window",
        emptyOutDir: true,
        target: "esnext",
        rollupOptions: { input: { main: "index.html", audio: "audio.html" } },
    },
});

console.log("\n✅ Production build complete.");
