import { settings } from "../api/settings/settings";
import { wrapModuleCode } from "./script-globals";

const fs = require("fs") as typeof import("fs");
import { fpIsInside, fpJoin, fpResolve } from "../core/utils/file-path";

let extensionsRegistered = false;

/**
 * Register custom extension handlers for Node.js require():
 * - `.ts` — transpiles TypeScript + ES module imports via sucrase
 * - `.js` — transpiles ES module imports via sucrase (for library files using export/import)
 *
 * Both handlers inject context globals so library modules have access to the
 * same context as the calling script. Context is read from
 * globalThis.__activeScriptContext__ (set by ScriptContext.customRequire).
 *
 * The `.js` handler only applies to files inside the library folder to avoid
 * breaking non-library CommonJS modules.
 *
 * Must be called after sucrase is loaded. The transform getter is supplied by
 * ScriptLibrary so this module does not depend on the library preparation owner.
 */
export function registerLibraryExtensions(
    getLibraryPath: () => string | undefined,
    getSucraseTransform: () => typeof import("sucrase").transform | undefined,
): void {
    if (extensionsRegistered) return;
    extensionsRegistered = true;

    const originalJsHandler = require.extensions[".js"];
    let lastPath = getLibraryPath();
    let normalizedLibPath = lastPath ? fpResolve(lastPath) : undefined;
    settings.watch("script-library.path", () => {
        lastPath = getLibraryPath();
        const nextPath = lastPath ? fpResolve(lastPath) : undefined;
        if (normalizedLibPath) clearLibraryRequireCache(normalizedLibPath);
        if (nextPath) clearLibraryRequireCache(nextPath);
        normalizedLibPath = nextPath;
    });

    require.extensions[".ts"] = (module: NodeModule, filename: string) => {
        const transform = getSucraseTransform();
        if (!transform || !globalThis.__activeScriptContext__) {
            originalJsHandler(module, filename);
            return;
        }

        const code = fs.readFileSync(filename, "utf-8");
        const { code: compiled } = transform(code, {
            transforms: ["typescript", "imports"],
            filePath: filename,
        });
        (module as NodeModule & { _compile(code: string, filename: string): void })._compile(wrapModuleCode(compiled), filename);
    };

    require.extensions[".js"] = (module: NodeModule, filename: string) => {
        // Only transpile .js files inside the library folder
        const transform = getSucraseTransform();
        const libraryPath = getLibraryPath();
        if (transform && globalThis.__activeScriptContext__ && libraryPath && fpIsInside(libraryPath, filename, { allowSame: false })) {
            const code = fs.readFileSync(filename, "utf-8");
            const { code: compiled } = transform(code, {
                transforms: ["imports"],
                filePath: filename,
            });
            (module as NodeModule & { _compile(code: string, filename: string): void })._compile(wrapModuleCode(compiled), filename);
            return;
        }

        // Non-library .js files use the original handler
        originalJsHandler(module, filename);
    };
}

/**
 * Drop one module from require.cache so the next require compiles it again.
 *
 * Deleting the cache entry alone is not enough: Node also lists every loaded module in its
 * parent's `module.children` and never removes it, so each re-require would keep the previous
 * compiled copy (and everything its exports hold) alive for the life of the window.
 */
export function evictRequiredModule(resolvedPath: string): void {
    const cached = require.cache[resolvedPath];
    if (!cached) return;
    delete require.cache[resolvedPath];
    // `parent` is deprecated for finding the importer, but it is the only link to the module
    // whose `children` array retains this one.
    const siblings = cached.parent?.children;
    const index = siblings ? siblings.indexOf(cached) : -1;
    if (siblings && index !== -1) siblings.splice(index, 1);
}

/**
 * Clear all require.cache entries under the library folder.
 * Called when library files change (file watcher).
 */
export function clearLibraryRequireCache(libraryPath: string): void {
    const normalizedLibPath = fpResolve(libraryPath);
    for (const key of Object.keys(require.cache)) {
        if (fpIsInside(normalizedLibPath, key, { allowSame: false })) {
            evictRequiredModule(key);
        }
    }
}

/**
 * Resolve a library module path to an absolute file path.
 * Tries: exact, .ts, .js, /index.ts, /index.js
 */
export function resolveLibraryModule(libraryPath: string, modulePath: string): string {
    const basePath = fpJoin(libraryPath, modulePath);

    // Try exact path first
    const candidates = [
        basePath,
        basePath + ".ts",
        basePath + ".js",
        fpJoin(basePath, "index.ts"),
        fpJoin(basePath, "index.js"),
    ];

    for (const candidate of candidates) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
            return candidate;
        }
    }

    throw new Error(
        `Library module not found: "library/${modulePath}"\n` +
        `Searched in: ${basePath} (.ts, .js, /index.ts, /index.js)`
    );
}
