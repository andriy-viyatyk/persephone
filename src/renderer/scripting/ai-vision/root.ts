import type { AgentTipCollector } from "./agent-tip-collector";
import "./namespaces";
import { DialogsNode } from "./dialogs";
import { MenusNode } from "./menus";
import { eventLog } from "./event-log";
import { EventsNode } from "./namespaces/events";
import { toolsNode } from "./namespaces/tools";
import { ClipboardHistoryNode } from "./namespaces/clipboard";
import { getPlatformFeature } from "../../../shared/platform-features";
import type { IPendingScriptResult } from "../../../shared/ai-vision-script-result";

import type { AppWrapper } from "../api-wrapper/AppWrapper";
import type { PageCollectionWrapper } from "../api-wrapper/PageCollectionWrapper";
import type { PageWrapper } from "../api-wrapper/PageWrapper";
import { scriptRunner } from "../ScriptRunner";
import { watchForPendingDialog } from "./attention";
import { resolveRendererScriptEditor } from "../renderer-script-target";
import { helpSearch as searchHelp, IAiChild, IAiMember, IAiVisible, IAiVisionDescriptor, IHelpSearchHit, numberRule, stringRule, validateCallArguments } from "ai-vision";

interface IHelpSearchEmptyResult {
    kind: "HelpSearch";
    query: string;
    hits: 0;
    message: string;
    hint: string;
}

type HelpSearchResult = IHelpSearchHit[] | IHelpSearchEmptyResult;

export interface AiRootOptions {
    /** Page supplied by a live script or by a Board owner lookup. */
    page?: PageWrapper;
    /** Additional root gate evaluated by the shared resolver for each call. */
    restricted?: () => string | undefined;
    /** Renderer-only context carried to per-call board facade transports. */
    callContext?: IAiCallContext;
}

export interface IAiCallContext {
    readonly timeoutMs?: number;
    readonly maxLength?: number;
    readonly allowNavigation?: boolean;
    readonly eventCursor?: number;
    readonly tipCollector?: AgentTipCollector;
}

/**
 * The root of the renderer's AiVision tree — what `call` with an empty path lands on.
 *
 * Delegates to the script API's `AppWrapper` member by member (same names, so every hint doubles
 * as a scripting tutorial) and adds two things scripts spell differently: `page` (the active page,
 * the script global of the same name) and `helpSearch`. It is its own class rather than members
 * bolted onto `AppWrapper` so the script-facing `app` object stays exactly the `.d.ts` surface.
 */

/**
 * Names still reserved at the root: served by the main process (`windows`, `main`) or owned by
 * later tasks (`guides`, `pipe`). Kept here for declaration consumers; the main-side
 * handler routes the first two before forwarding.
 */
export const RESERVED_ROOT_NAMES: readonly string[] = ["windows", "main", "guides", "script", "pipe"];

const ROOT_MEMBERS: IAiVisionDescriptor["members"] = [
    { name: "pages", kind: "property", summary: "Open pages (tabs) of this window, by position or id; output to the user: pages.logView." },
    { name: "page", kind: "property", summary: "The active work page (the `page` script global)." },
    { name: "helpSearch", kind: "method", signature: "helpSearch(query, limit = 20)", summary: "Search this live model for paths; guides.search searches documentation text." },
    { name: "version", kind: "property", summary: "Persephone version." },
    { name: "settings", kind: "property", node: true, summary: "Application settings." },
    { name: "themes", kind: "property", node: true, summary: "Inspect, derive, preview, and manage themes." },
    { name: "languages", kind: "property", node: true, summary: "Interface language packs." },
    { name: "fs", kind: "property", node: true, summary: "Files and folders.", caution: "writes the user's disk" },
    { name: "ui", kind: "property", node: true, summary: "Shell dialogs, notifications and named controls. Asked WHERE something is, point at it (ui.highlight) rather than changing it; ui.guide.step walks the user through a screen." },
    { name: "dialogs", kind: "property", node: true, summary: "Open renderer dialogs; dialogs[i] inspects and answers one." },
    { name: "menus", kind: "property", node: true, summary: "The open application popup menu (menus[0])." },
    { name: "shell", kind: "property", node: true, summary: "Open URLs, screen snippets, encryption, runtime and update versions.", caution: "runs processes" },
    { name: "window", kind: "property", node: true, summary: "This window: state, sidebar, zoom, window.screen automation, other windows." },
    { name: "proc", kind: "property", node: true, summary: "Child processes.", caution: "runs processes" },
    { name: "boards", kind: "property", node: true, summary: "Boards, sandboxed mini web-apps: create, open, trust, install, update, remove." },
    { name: "siteExtensions", kind: "property", node: true, summary: "HTTPS site extensions; only the user approves execution, in the browser Trust bar." },
    { name: "tools", kind: "property", node: true, summary: "Agent Tools: registered tool scripts and toolsets.", caution: "runs registered scripts; registration needs user consent" },
    { name: "boardVars", kind: "property", node: true, summary: "Board environment variables and secrets." },
    { name: "editors", kind: "property", node: true, summary: "Editor registry: editors and the languages they take." },
    { name: "capabilities", kind: "property", node: true, summary: "Read-only discovery of capability candidates and handlers." },
    { name: "recent", kind: "property", node: true, summary: "Recently opened files." },
    { name: "downloads", kind: "property", node: true, summary: "Download manager." },
    { name: "menuFolders", kind: "property", node: true, summary: "Folders configured in the sidebar." },
    { name: "events", kind: "property", node: true, summary: "What changed in this window; events.wait() waits for the next change." },
    // Answered by the main process before the path reaches this window — listed here so the root
    // hint is complete. See RESERVED_ROOT_NAMES. A board's persephone.call() also gets `guides`
    // from the main process, never `windows` or `main` (board-host/rpc/main-owned-call.ts).
    { name: "windows", kind: "property", summary: "All Persephone windows, open and closed (MCP only)." },
    { name: "main", kind: "property", summary: "Main-process diagnostics and settings-gated scripting (MCP only)." },
    { name: "guides", kind: "property", node: true, summary: "Documentation: tree and text search." },
    { name: "script", kind: "property", node: true, summary: "Run JavaScript or TypeScript in the renderer." },
];

const CLIPBOARD_ROOT_MEMBER: IAiMember = {
    name: "clipboard",
    kind: "property",
    node: true,
    summary: "Stored clipboard history; present only when clipboard.enabled is true.",
};

const SCRIPT_EXECUTION_CAUTION = "runs arbitrary code with the user's privileges";

const HELP_SEARCH_ARGUMENTS = [
    stringRule("query", 'helpSearch("grid")'),
    numberRule("limit", 'helpSearch("grid", 20)', { required: false }),
] as const;

const SCRIPT_MEMBERS: readonly IAiMember[] = [
    { name: "execute", kind: "method", signature: "execute(code, pageId?, language?)", summary: "Run JavaScript or TypeScript; a long run or a dialog returns a runId for script.result().", caution: SCRIPT_EXECUTION_CAUTION },
    { name: "result", kind: "method", signature: "result(runId, options?: { timeoutMs })", summary: "Wait for a pending run's result; a timeout returns the same pending runId." },
];

const SCRIPT_HELP = `
The code gets app, page, and io as globals; page is the active work page, or the page pageId names. language is "javascript" (default) or
"typescript", transpiled without type checking. A completed run returns
{ text, language, isError, consoleLogs }: text is the last expression, consoleLogs the console output.
A syntax or runtime error in the code is not a tool error: the call succeeds with isError: true, the
error text and the logs so far. Side effects before an error or timeout stay done.
No sandbox: full Node.js (require), files, processes and network.
execute waits at most 25 s. A long run, or one blocked on a dialog, returns
{ pending: true, runId, pendingReason } (a dialog adds attention); answer the dialog, then call
script.result(runId), which also waits at most 25 s. Long text is cut at call's maxLength (20,000).
io.registerProvider(type, factory) and io.registerScheme(scheme, hooks) last until the renderer
reloads; reusing a script-owned type or scheme replaces it, a platform-owned one cannot be replaced.
Inside a script, app.call(path, options?) resolves this renderer's tree only (no main.* or
windows[i].*), takes args or value, and returns a plain value without hints.
`.trim();

/**
 * The root hint's orientation block. Deliberately NOT a member list: the members block follows it
 * in the same hint, with the cautions and signatures, so enumerating them here said everything
 * twice. What this says instead is what the members cannot — what Persephone IS, and what an agent
 * can do with it.
 */
const ROOT_OVERVIEW = `
Areas:
  Content - pages (tabs; pages.logView for output to the user), page, editors, recent, menuFolders.
  Web and board pages - pages[i].editor: Playwright-like automation the user can watch; an open
    board's own model is pages[i].editor.app.
  Persephone's own UI - ui (named controls, highlight, walk-throughs), window and window.screen,
    dialogs, menus.
  Code and the machine - script, fs, proc, shell; main for the main process.
  Extending - boards, siteExtensions, tools, capabilities, boardVars, settings, themes, languages.
  Finding things - helpSearch searches this live model; guides holds the documentation.
`.trim();

const ROOT_HELP = `
In scripts the same paths hang off the app global: "pages[0].content" is app.pages.all[0].content.
Agent Tools (registered tool scripts and toolsets): see tools.$help.
`;

export class AiRoot implements IAiVisible {
    private readonly clipboardNode: ClipboardHistoryNode;

    constructor(
        private readonly app: AppWrapper,
        private readonly options: AiRootOptions = {},
    ) {
        this.clipboardNode = new ClipboardHistoryNode(this.app);
        this.scriptNode = new ScriptNode(this.options.callContext?.tipCollector);
    }

    private readonly dialogsNode = new DialogsNode();
    private readonly menusNode = new MenusNode();
    private readonly eventsNode = new EventsNode(
        eventLog,
        () => this.options.callContext?.eventCursor ?? 0,
    );
    private readonly scriptNode: ScriptNode;
    get pages(): PageCollectionWrapper {
        return this.app.pages.withCallContext(this.options.callContext);
    }

    get page(): PageWrapper | undefined {
        const page = this.options.page ?? this.app.pages.activePage;
        return page ? this.app.pages.withCallContext(this.options.callContext).findPage(page.id) : undefined;
    }

    async helpSearch(...args: unknown[]): Promise<HelpSearchResult> {
        const [query, limit] = validateCallArguments("helpSearch", args, HELP_SEARCH_ARGUMENTS, { maxArgs: 2 });
        const hits = await searchHelp(this, query, limit);
        if (hits.length > 0) return hits;
        return {
            kind: "HelpSearch",
            query,
            hits: 0,
            message: `No object-model path matched ${JSON.stringify(query)}.`,
            hint: `Search documentation text with guides.search(${JSON.stringify(query)}).`,
        };
    }

    get version() { return this.app.version; }
    get settings() { return this.app.settings; }
    get themes() { return this.app.themes; }
    get languages() { return this.app.languages; }
    get fs() { return this.app.fs; }
    get ui() { return this.app.ui; }
    get dialogs(): DialogsNode { return this.dialogsNode; }
    get menus(): MenusNode { return this.menusNode; }
    get events(): EventsNode { return this.eventsNode; }
    get shell() { return this.app.shell; }
    get window() { return this.app.window; }
    get proc() { return this.app.proc; }
    get boards() { return this.app.boards; }
    get siteExtensions() { return this.app.siteExtensions; }
    get tools() { return toolsNode; }
    get boardVars() { return this.app.boardVars; }
    get editors() { return this.app.editors; }
    get capabilities() { return this.app.capabilities; }
    get recent() { return this.app.recent; }
    get downloads() { return this.app.downloads; }
    get menuFolders() { return this.app.menuFolders; }
    get script(): ScriptNode { return this.scriptNode; }
    get clipboard(): ClipboardHistoryNode { return this.clipboardNode; }

    get aiVision(): IAiVisionDescriptor {
        const members = this.clipboardEnabled()
            ? [...ROOT_MEMBERS, CLIPBOARD_ROOT_MEMBER]
            : ROOT_MEMBERS;
        return {
            kind: "Persephone",
            summary: "the root of Persephone's object model.",
            members,
            overview: ROOT_OVERVIEW,
            help: ROOT_HELP,
            children: () => this.children(),
            ...(this.options.restricted ? { restricted: this.options.restricted } : {}),
            summarize: () => ({ kind: "Persephone", version: this.app.version, pageCount: this.app.pages.all.length, activePageId: this.page?.id ?? null }),
        };
    }

    private children(): IAiChild[] {
        const children: IAiChild[] = [
            { segment: ".pages", kind: "Pages", summary: `${this.app.pages.all.length} open page(s)` },
        ];
        const active = this.page;
        if (active) {
            const restricted = active.aiVision.restricted?.();
            children.push({ segment: ".page", kind: "Page", summary: `active work page: "${active.title}" (${active.editor.id})`, ...(restricted ? { restricted } : {}) });
        }
        if (this.clipboardEnabled()) {
            children.push({ segment: ".clipboard", kind: "ClipboardHistory", summary: "stored clipboard history" });
        }
        return children;
    }

    private clipboardEnabled(): boolean {
        return getPlatformFeature("clipboard.history").available && !!this.app.settings.get("clipboard.enabled");
    }
}

interface PendingScriptRun {
    createdAt: number;
    promise: ReturnType<typeof scriptRunner.runWithCapture>;
    result?: Awaited<ReturnType<typeof scriptRunner.runWithCapture>>;
}

const pendingScriptRuns = new Map<string, PendingScriptRun>();
const MAX_PENDING_SCRIPT_RUNS = 32;
const PENDING_SCRIPT_RUN_TTL_MS = 5 * 60_000;
const SCRIPT_RUN_WAIT_MS = 25_000;

class ScriptNode implements IAiVisible {
    constructor(private readonly tipCollector?: AgentTipCollector) {}

    async execute(code: string, pageId?: string, language?: string) {
        if (typeof code !== "string" || !code) {
            throw new Error("Missing or invalid 'script' parameter");
        }
        const { pages } = await import("../../api/pages");
        await pages.startupRestore.waitForSettled();
        const editor = resolveRendererScriptEditor(pageId);
        this.pruneRuns();
        const runId = globalThis.crypto.randomUUID();
        const watcher = watchForPendingDialog();
        const promise = scriptRunner.runWithCapture(code, editor, language, this.tipCollector);
        const entry: PendingScriptRun = { createdAt: Date.now(), promise };
        pendingScriptRuns.set(runId, entry);
        void promise.then(result => { entry.result = result; }, (): undefined => undefined);
        while (pendingScriptRuns.size > MAX_PENDING_SCRIPT_RUNS) {
            const oldestRunId = pendingScriptRuns.keys().next().value;
            if (!oldestRunId) break;
            pendingScriptRuns.delete(oldestRunId);
        }
        let timeout: ReturnType<typeof setTimeout> | undefined;
        try {
            const raced = await Promise.race([
                promise.then(result => ({ kind: "result" as const, result })),
                watcher.pending.then(signal => ({ kind: "dialog" as const, attention: signal.attention })),
                new Promise<{ kind: "running" }>(resolve => { timeout = setTimeout(() => resolve({ kind: "running" }), SCRIPT_RUN_WAIT_MS); }),
            ]);
            if (raced.kind === "result") { pendingScriptRuns.delete(runId); return raced.result; }
            this.tipCollector?.discard();
            if (raced.kind === "dialog") return { pending: true, runId, pendingReason: "dialog", attention: raced.attention } satisfies IPendingScriptResult;
            return { pending: true, runId, pendingReason: "running", message: `Script is still running; await script.result(${JSON.stringify(runId)}).` } satisfies IPendingScriptResult;
        } finally {
            watcher.dispose();
            if (timeout) clearTimeout(timeout);
        }
    }

    async result(runId: string, options?: { timeoutMs?: number }) {
        this.pruneRuns();
        const entry = pendingScriptRuns.get(runId);
        if (!entry) throw new Error(`No pending script run exists for ${JSON.stringify(runId)}.`);
        const timeoutMs = Math.min(SCRIPT_RUN_WAIT_MS, Math.max(0, options?.timeoutMs ?? SCRIPT_RUN_WAIT_MS));
        if (entry.result) { pendingScriptRuns.delete(runId); return entry.result; }
        let timeout: ReturnType<typeof setTimeout> | undefined;
        try {
            const result = await Promise.race([
                entry.promise,
                new Promise<undefined>(resolve => { timeout = setTimeout(() => resolve(undefined), timeoutMs); }),
            ]);
            if (result) { pendingScriptRuns.delete(runId); return result; }
            return { pending: true, runId, pendingReason: "running", message: `Script is still running; await script.result(${JSON.stringify(runId)}).` } satisfies IPendingScriptResult;
        } finally { if (timeout) clearTimeout(timeout); }
    }

    private pruneRuns(): void {
        const cutoff = Date.now() - PENDING_SCRIPT_RUN_TTL_MS;
        for (const [runId, entry] of pendingScriptRuns) if (entry.createdAt < cutoff) pendingScriptRuns.delete(runId);
    }

    get aiVision(): IAiVisionDescriptor {
        return {
            kind: "Script",
            summary: "Renderer script execution, with the app, page and io globals.",
            members: SCRIPT_MEMBERS,
            help: SCRIPT_HELP,
        };
    }
}
