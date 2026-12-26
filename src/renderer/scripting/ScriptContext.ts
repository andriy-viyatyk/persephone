import type { IScriptCallContext } from "./ai-vision/root";
import type { ScriptOrigin } from "./script-origin";
import { isAgentCaller } from "./script-origin";
import type { AgentTipCollector } from "./ai-vision/agent-tip-collector";
import type { PageDialogScope } from "../automation/page-dialog-scope";
import type { ModelReads } from "./ai-vision/model-reads";
import type { EditorModelInstance as EditorModel } from "../editors/base";
import { ScriptUi } from "./script-ui";
import { createScriptConsole } from "./script-console";
import { AppWrapper } from "./api-wrapper/AppWrapper";
import { PageWrapper } from "./api-wrapper/PageWrapper";
import { styledText } from "./api-wrapper/StyledTextBuilder";
import { evictRequiredModule, resolveLibraryModule } from "./library-require";
import { fpIsInside, fpResolve } from "../core/utils/file-path";
import { createIoNamespace } from "./api-wrapper/IoNamespace";
import type { ScriptUiProxy } from "./script-ui";

export interface ConsoleLogEntry {
    level: "log" | "error" | "warn" | "info";
    args: string[];
    timestamp: number;
}

export interface ScriptOutputFlags {
    outputPrevented: boolean;
    groupedContentWritten: boolean;
}

const LIBRARY_PREFIX = "library/";
const nativeRequire = require;

export interface ScriptContextOptions {
    page?: EditorModel;
    origin: ScriptOrigin;
    consoleLogs?: ConsoleLogEntry[];
    libraryPath?: string;
    tipCollector?: AgentTipCollector;
    pageDialogs?: PageDialogScope;
    modelReads?: ModelReads;
    /** The target page when it has no editor. */
    pageId?: string;
}

/**
 * Script execution context. Owns all context state (app, page, customRequire,
 * console) and serves as the `this` object for script execution via
 * `fn.call(context)`.
 *
 * Each instance is independent — multiple contexts can coexist (e.g.,
 * long-lived autoload context + short-lived F5 context), and they may end in any
 * order: nothing per-context is written to `globalThis`.
 *
 * Usage:
 * - Regular scripts: create, fn.call(context), dispose in finally block.
 * - Autoload scripts: create, customRequire() each module, store instance,
 *   dispose on reload.
 */
export class ScriptContext {
    readonly releaseList: Array<() => void> = [];
    readonly outputFlags: ScriptOutputFlags = { outputPrevented: false, groupedContentWritten: false };
    readonly origin: ScriptOrigin;

    // Context properties — available in scripts via prefix (var app=this.app, io=this.io, ...)
    readonly app: AppWrapper;
    readonly page: PageWrapper | undefined;
    readonly io = createIoNamespace();
    readonly styledText = styledText;
    readonly preventOutput: () => void;
    readonly console: Console;
    readonly customRequire: NodeRequire;
    private readonly libraryPath: string | undefined;
    private readonly scriptUi: ScriptUi;

    /** A prototype getter, so enumerating or serializing the context never reads a member of `ui`. */
    get ui(): ScriptUiProxy { return this.scriptUi.proxy; }

    constructor(options: ScriptContextOptions) {
        const { page, pageId, origin, consoleLogs, libraryPath } = options;
        this.origin = origin;
        // Agent runs (MCP script.execute, `call`) mark browser pages they open as "opened by agent".
        // A board's script.execute logs the neutral header: the page title may be a private page's.
        const isMcp = isAgentCaller(origin);
        const callContext: IScriptCallContext = { origin, tipCollector: options.tipCollector, pageDialogs: options.pageDialogs, modelReads: options.modelReads };
        this.page = page?.page
            ? new PageWrapper(page.page.id, this.releaseList, this.outputFlags, callContext,
                page.isMain ? undefined : page.id)
            : pageId ? new PageWrapper(pageId, this.releaseList, this.outputFlags, callContext) : undefined;
        this.app = new AppWrapper(this.releaseList, this.page, callContext);
        this.preventOutput = () => { this.outputFlags.outputPrevented = true; };
        this.libraryPath = libraryPath;
        this.customRequire = this.createCustomRequire(libraryPath);

        this.scriptUi = new ScriptUi({ page, pageId, outputFlags: this.outputFlags, isMcp });
        this.console = createScriptConsole(consoleLogs, (level, args) => this.scriptUi.forwardConsole(level, args));
    }

    /**
     * Create a context-bound require function. Resolves `library/...` paths
     * to the Script Library folder. Sets `globalThis.__activeScriptContext__`
     * before calling native require so the extension handler can inject the
     * correct context prefix.
     *
     * Always clears the specific module from require.cache before loading
     * to ensure fresh compilation with this context's bindings.
     */
    private createCustomRequire(libraryPath?: string): NodeRequire {
        const req = ((id: string) => {
            if (typeof id === "string" && id.startsWith(LIBRARY_PREFIX)) {
                if (!libraryPath) {
                    throw new Error(
                        `Script library is not linked. Set the library folder in Settings → Script Library.`
                    );
                }
                const modulePath = id.slice(LIBRARY_PREFIX.length);
                const resolvedPath = fpResolve(resolveLibraryModule(libraryPath, modulePath));
                evictRequiredModule(resolvedPath);
                globalThis.__activeScriptContext__ = this;
                try { return nativeRequire(resolvedPath); }
                finally { globalThis.__activeScriptContext__ = null; }
            }

            // Non-library require: clear cache if it's inside the library folder
            // (autoload scripts are loaded by absolute path, not library/ prefix)
            if (libraryPath) {
                try {
                    const resolved = fpResolve(nativeRequire.resolve(id));
                    if (fpIsInside(libraryPath, resolved, { allowSame: false })) {
                        evictRequiredModule(resolved);
                    }
                } catch { /* resolve failed — let native require handle the error */ }
            }
            globalThis.__activeScriptContext__ = this;
            try { return nativeRequire(id); }
            finally { globalThis.__activeScriptContext__ = null; }
        }) as NodeRequire;

        req.resolve = nativeRequire.resolve;
        req.cache = nativeRequire.cache;
        req.extensions = nativeRequire.extensions;
        req.main = nativeRequire.main;
        return req;
    }

    /**
     * The `require` a library module sees (bound by MODULE_CONTEXT_PREFIX): a relative id (`./x`, `../x`)
     * resolves against the requiring module, as Node would; any other id goes through `customRequire`.
     * A relative target inside the library folder is re-required fresh, like a `library/...` id, and loads
     * with this context active so it gets the same globals.
     */
    moduleRequire(ownRequire: NodeRequire): NodeRequire {
        const req = ((id: string) => {
            if (typeof id !== "string" || !(id.startsWith("./") || id.startsWith("../"))) {
                return this.customRequire(id);
            }
            const resolved = fpResolve(ownRequire.resolve(id));
            if (this.libraryPath && fpIsInside(this.libraryPath, resolved, { allowSame: false })) {
                evictRequiredModule(resolved);
            }
            const previous = globalThis.__activeScriptContext__;
            globalThis.__activeScriptContext__ = this;
            try { return ownRequire(resolved); }
            finally { globalThis.__activeScriptContext__ = previous; }
        }) as NodeRequire;
        req.resolve = ownRequire.resolve;
        req.cache = ownRequire.cache;
        req.extensions = ownRequire.extensions;
        req.main = ownRequire.main;
        return req;
    }

    /** Release all acquired resources (ViewModels, event subscriptions, etc.). */
    dispose() {
        for (const release of this.releaseList) {
            try { release(); } catch { /* don't block other releases */ }
        }
        this.releaseList.length = 0;
    }
}
