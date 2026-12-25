import type { ISettings } from "./settings";
import type { IEditorRegistry } from "./editors";
import type { IRecentFiles } from "./recent";
import type { IFileSystem } from "./fs";
import type { IWindow } from "./window";
import type { IShell } from "./shell";
import type { IUserInterface } from "./ui";
import type { IDownloads } from "./downloads";
import type { IMenuFolders } from "./menu-folders";
import type { IProc } from "./proc";
import type { IBoards } from "./boards";
import type { IBoardVars } from "./board-vars";
import type { ICapabilities } from "./capabilities";
import type { ISiteExtensions } from "./site-extensions";
import type { IPageCollection } from "./pages";
import type { IAppEvents } from "./events";
import type { IThemes } from "./themes";
import type { ILanguages } from "./languages";

/**
 * Root application object. Entry point to all app functionality.
 *
 * Available in scripts as the global `app` variable.
 *
 * @example
 * console.log(app.version);
 * app.settings.set("theme", "monokai");
 * const draft = app.themes.fork("persephone");
 * app.themes.preview(draft);
 * app.pages.all.forEach(p => console.log(p.title));
 */
export interface IApp {
    /** Application version string (e.g. "1.0.17"). */
    readonly version: string;

    /** Application configuration. */
    readonly settings: ISettings;

    /** Inspect, derive, preview, and manage built-in and custom themes. */
    readonly themes: IThemes;

    /** Read available language packs, English source messages, and validation reports. */
    readonly languages: ILanguages;

    /** Read-only registry of all editors. */
    readonly editors: IEditorRegistry;

    /** Recently opened files. Call `load()` before reading `files`. */
    readonly recent: IRecentFiles;

    /** File system operations, dialogs, and OS integration. */
    readonly fs: IFileSystem;

    /** Window management: minimize, maximize, zoom, multi-window. */
    readonly window: IWindow;

    /** OS integration: open URLs, encryption, version info. */
    readonly shell: IShell;

    /** Dialogs and notifications. */
    readonly ui: IUserInterface;

    /** Global download tracking. */
    readonly downloads: IDownloads;

    /** User-configured sidebar folders. */
    readonly menuFolders: IMenuFolders;

    /** Spawn external programs and stream their output. */
    readonly proc: IProc;

    /** Create Persephone Boards (sandboxed mini web-apps you build for the user). */
    readonly boards: IBoards;

    /** Board environment variables / secrets — administration across all namespaces. */
    readonly boardVars: IBoardVars;

    /** Built-in capability handoffs for opening and editing in-app content. */
    readonly capabilities: ICapabilities;

    /** Inspect, scaffold, reload, and remove site extensions; trust remains user-only. */
    readonly siteExtensions: ISiteExtensions;

    /** Open pages (tabs) in the current window. */
    readonly pages: IPageCollection;

    /** Application event channels for scripting integration. */
    readonly events: IAppEvents;

    /**
     * Resolve a path in Persephone's live AiVision object model.
     *
     * The call uses the page associated with the current script context, always
     * suppresses navigation hints, and returns only the plain bounded value.
     * Resolver failures reject with an Error. Pass either `args` to invoke the
     * final member or `value` to assign a writable property; they are mutually
     * exclusive. `maxLength` bounds shaped string and structured results; truncated structured
     * results report how many entries were shown and how many were available.
     *
     * @param path - AiVision path such as `page.grouped.content`.
     * @param options - Optional invocation, assignment, and result-size options.
     */
    call(path: string, options?: IAppCallOptions): Promise<unknown>;

    /**
     * Make an HTTP request using Node.js (bypasses Chromium headers).
     * Full header control — no automatic Origin, User-Agent, Sec-Fetch-*, etc.
     * Returns a standard web Response object.
     *
     * @example
     * const res = await app.fetch("https://api.example.com/users");
     * const data = await res.json();
     *
     * @example
     * const res = await app.fetch("https://api.example.com/users", {
     *     method: "POST",
     *     headers: {
     *         "Content-Type": "application/json",
     *         "Authorization": "Bearer token123",
     *     },
     *     body: JSON.stringify({ name: "John" }),
     * });
     */
    fetch(url: string, options?: IFetchOptions): Promise<Response>;

    /**
     * Open any link through Persephone's navigation pipeline — a local file path, a
     * URL (opens in the built-in browser), or an in-app scheme
     * (`persephone-board://`, …). Opens a new tab (or reuses a
     * matching one) and makes it the active page.
     *
     * To open a board by its root path, prefer `app.boards.openBoard(root)` — it
     * builds the `persephone-board://` link for you rather than hand-encoding it.
     *
     * Pass `options.editor` to request a specific registered editor (e.g. open a
     * Markdown file in the rendered `"md-view"` instead of the raw text editor). It
     * falls back to the default editor when omitted or when the requested editor does
     * not accept the file.
     *
     * @example
     * await app.openRawLink("C:/data/report.json");   // open a file
     * await app.openRawLink("https://example.com");    // open a URL in the browser
     * await app.openRawLink("C:/notes/README.md", { editor: "md-view" }); // rendered Markdown
     */
    openRawLink(href: string, options?: { editor?: string }): Promise<void>;

    /**
     * Run a function in a background worker thread.
     * The renderer stays responsive while the function executes.
     *
     * The function runs in an isolated worker thread with full Node.js access.
     * It cannot access outer scope variables (closures are lost during serialization).
     * Use `data` for input and `proxy` for renderer communication.
     *
     * @param fn - The function to run in the worker. Must be self-contained.
     *   Has full access to Node.js APIs via `require()` (fs, path, child_process, etc.).
     * @param data - Plain serializable data passed to the function (cloned via structured clone).
     *   Supports: primitives, plain objects, arrays, Map, Set, ArrayBuffer, Date, RegExp.
     *   Does NOT support: functions, DOM elements, class instances, circular references.
     * @param proxy - Optional object transparently proxied back to the renderer.
     *   Every access on `proxy` inside the worker is async (round-trips via postMessage).
     *   Property sets on proxy are fire-and-forget (sent but not awaited).
     *   Use callback methods when you need confirmation: `await proxy.onProgress(msg)`.
     *
     * @example
     * // Simple: offload heavy computation
     * const result = await app.runAsync(
     *     async (data) => {
     *         const fs = require("fs");
     *         return fs.readdirSync(data.dir, { recursive: true });
     *     },
     *     { dir: "C:/projects/my-app/src" }
     * );
     *
     * Inside the worker `proxy.a.b(x)` calls and `await proxy.a.b` reads. A value that is read is a copy (the methods
     * of an object are lost: keep the path and call `await proxy.fs.read(path)`); a function is called, not read.
     *
     * @example
     * // With proxy: progress updates from worker
     * const progress = await app.ui.createProgress("Processing...");
     * await progress.show(app.runAsync(
     *     async (data, proxy) => {
     *         const fs = require("fs");
     *         const files = fs.readdirSync(data.dir);
     *         for (let i = 0; i < files.length; i++) {
     *             await proxy.onProgress(`${i + 1}/${files.length}`);
     *         }
     *         return files;
     *     },
     *     { dir: "C:/my-project" },
     *     { onProgress: (msg: string) => { progress.label = msg; } }
     * ));
     *
     * @example
     * // With proxy: passing app API objects
     * const result = await app.runAsync(
     *     async (data, proxy) => {
     *         const content = await proxy.fs.read(data.path);
     *         return JSON.parse(content);
     *     },
     *     { path: "C:/data.json" },
     *     { fs: app.fs }
     * );
     */
    runAsync<TData = unknown, TProxy = unknown, TResult = unknown>(
        fn: (data: TData, proxy: TProxy) => Promise<TResult>,
        data: TData,
        proxy?: TProxy
    ): Promise<TResult>;
}

/** Options for `app.call()`. `args` and `value` cannot be used together. */
export interface IAppCallOptions {
    /** JSON-compatible arguments for the final method in `path`. */
    args?: unknown[];
    /** JSON-compatible value assigned to the final writable property in `path`. */
    value?: unknown;
    /** Maximum serialized length used when shaping string or structured results. */
    maxLength?: number;
    /** Host-side timeout in milliseconds for a remote board leaf call. */
    timeoutMs?: number;
}

/**
 * Options for `app.fetch()`.
 */
export interface IFetchOptions {
    /** HTTP method. Default: "GET". */
    method?: string;
    /** Request headers. Sent exactly as specified — no automatic headers added. */
    headers?: Record<string, string>;
    /** Request body — string or ReadableStream. */
    body?: string | ReadableStream | null;
    /** Request timeout in milliseconds. Default: 30000. */
    timeout?: number;
    /** Maximum number of redirects to follow. Default: 10. */
    maxRedirects?: number;
    /** Abort the request when the operation's owner is torn down. */
    signal?: AbortSignal;
    /** Set to false to skip SSL certificate validation (e.g. self-signed certs). Default: true. */
    rejectUnauthorized?: boolean;
    /**
     * Send through Persephone's Tor daemon, which is started on demand (requires `tor.exe-path`).
     * Host names are resolved by Tor, so `.onion` addresses work. Never falls back to direct.
     */
    tor?: boolean;
    /**
     * Send through a proxy. Never falls back to direct.
     * - `socks5://host:port` and `socks5h://host:port`: SOCKS5, with the target name resolved remotely.
     * - `http://host:port`: HTTP CONNECT for both HTTP and HTTPS targets.
     * - `host:port`: shorthand for `socks5://host:port`.
     * Credentials may be included in the URL and are used for this call only.
     */
    proxy?: string;
}
