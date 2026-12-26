import type { AgentTipCollector } from "./agent-tip-collector";
import type { ScriptOrigin } from "../script-origin";
import "./namespaces";
import { DialogsNode } from "./dialogs";
import { MenusNode } from "./menus";
import { eventLog, isEventFor } from "./event-log";
import type { ModelReads } from "./model-reads";
import { isAgentCaller } from "../script-origin";
import { EventsNode } from "./namespaces/events";
import { toolsNode } from "./namespaces/tools";
import { ClipboardHistoryNode } from "./namespaces/clipboard";
import { getPlatformFeature } from "../../../shared/platform-features";
import { pendingScriptResult } from "../../../shared/ai-vision-script-result";
import { codedError } from "../../../shared/coded-error";
import { DEFAULT_PENDING_AFTER_MS } from "../../../shared/automation-timeouts";
import { payloadOf, pendingCalls, settleCall } from "./pending-calls";
import { PageDialogScope } from "../../automation/page-dialog-scope";
import { callUiView } from "./call-ui-view";
import type { PendingPayload } from "./pending-calls";
import { pages } from "../../api/pages";

import type { AppWrapper } from "../api-wrapper/AppWrapper";
import type { PageCollectionWrapper } from "../api-wrapper/PageCollectionWrapper";
import type { PageWrapper } from "../api-wrapper/PageWrapper";
import { scriptRunner } from "../ScriptRunner";
import { rendererRootMembers } from "../../../shared/ai-vision-main-roots";
import { resolveRendererScriptEditor } from "../renderer-script-target";
import { helpSearch as searchHelp, shapeResult, ICallResult, IAiChild, IAiMember, IAiVisible, IAiVisionDescriptor, IHelpSearchHit, numberRule, stringRule, validateCallArguments } from "ai-vision";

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
    /** Who runs the script. Set by ScriptContext; PageCollectionWrapper.withCallContext re-applies it, so per-call contexts omit it. */
    readonly origin?: ScriptOrigin;
    readonly timeoutMs?: number;
    readonly maxLength?: number;
    readonly allowNavigation?: boolean;
    readonly eventCursor?: number;
    readonly tipCollector?: AgentTipCollector;
    /** Collects the browser tabs the run drives, so their dialogs end its wait. Only agent `call`s have one. */
    readonly pageDialogs?: PageDialogScope;
    /** The page models the caller knows; events about other page models are not for it. Only agent `call`s have one. */
    readonly modelReads?: ModelReads;
    /** When a call of this request answers "pending"; absent (app.call, boards) means the default. */
    readonly pendingAfterMs?: number;
    /** Filled by script.result with another call's stored answer; only `aiCall` provides it. */
    readonly delivery?: ICallDelivery;
}

export interface ICallDelivery { envelope?: ICallResult; sourcePath?: string }

/** The context a script context mints: the origin is required (a compile error to forget it). */
export type IScriptCallContext = IAiCallContext & { readonly origin: ScriptOrigin };

/**
 * The root of the renderer's AiVision tree — what `call` with an empty path lands on.
 *
 * Delegates to the script API's `AppWrapper` member by member (same names, so every hint doubles
 * as a scripting tutorial) and adds two things scripts spell differently: `page` (the active page,
 * the script global of the same name) and `helpSearch`. It is its own class rather than members
 * bolted onto `AppWrapper` so the script-facing `app` object stays exactly the `.d.ts` surface.
 */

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
    // hint is complete (shared/ai-vision-main-roots.ts). `script` is this renderer's own node.
    ...rendererRootMembers(),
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
    { name: "result", kind: "method", signature: "result(runId, options?: { timeoutMs })", summary: "Read a pending call's result, or a cut script result, by runId; while it still runs, returns the same runId." },
];

const SCRIPT_HELP = `
The code gets app, page, and io as globals; page is the active work page, or the page pageId names. language is "javascript" (default) or
"typescript", transpiled without type checking. A completed run returns
{ text, language, isError, consoleLogs }: text is the last expression, consoleLogs the console output.
A syntax or runtime error in the code is not a tool error: the call succeeds with isError: true, the
error text and the logs so far. Side effects before an error or timeout stay done.
No sandbox: full Node.js (require), files, processes and network.
Browser pages the user opened in Incognito or Tor mode refuse the script API (private-page), as on
the call tree; pages the script opens itself stay readable.
execute waits at most 25 s. A long run, or one blocked on a dialog, returns
{ pending: true, runId, pendingReason } (a dialog adds attention); answer the dialog, then call
script.result(runId), which also waits at most 25 s. Any other call that runs too long or is blocked by a
dialog answers pending with a runId too: read it with script.result(runId), never repeat the call. Results are
kept five minutes after the call ends (at most 32; toast answers are counted apart), only in the window that ran it. Long text is cut at call's
maxLength (20,000); a cut script result carries runId, so read the rest with script.result(runId) and a larger
maxLength instead of running the script again.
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
    board's own model is pages[i].editor.app. No browser page open yet: read its members in
    editors["browser-view"].$help (the same text as on a page).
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
        this.scriptNode = new ScriptNode(this.options.callContext);
        // A user's own script reads private dialogs and menus; agents and boards do not.
        const hidePrivate = isAgentCaller(this.options.callContext?.origin ?? "agent");
        this.dialogsNode = new DialogsNode(hidePrivate);
        this.menusNode = new MenusNode(hidePrivate);
    }

    private readonly dialogsNode: DialogsNode;
    private readonly menusNode: MenusNode;
    private readonly eventsNode = new EventsNode(
        eventLog,
        () => this.options.callContext?.eventCursor ?? 0,
        (entry) => isEventFor(entry, this.options.callContext?.modelReads),
    );
    private readonly scriptNode: ScriptNode;
    private callUi?: AppWrapper["ui"];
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
    get ui() {
        // Only `aiCall` provides `delivery`: an agent's own call, not app.call, a script or a board.
        if (!this.options.callContext?.delivery) return this.app.ui;
        return this.callUi ??= callUiView(this.app.ui);
    }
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
            const address = active.listAddress;
            const summary = active.sessionRefused ? "active work page: \"Private page\""
                : `active work page: ${JSON.stringify(active.title)} (${active.editor.id})${address ? ` address=${address}` : ""}`;
            children.push({ segment: ".page", kind: "Page", summary, ...(restricted ? { restricted } : {}) });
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

class ScriptNode implements IAiVisible {
    constructor(private readonly callContext?: IAiCallContext) {}

    private get waitMs(): number {
        return this.callContext?.pendingAfterMs ?? DEFAULT_PENDING_AFTER_MS;
    }

    async execute(code: string, pageId?: string, language?: string) {
        if (typeof code !== "string" || !code) {
            throw new Error("Missing or invalid 'script' parameter");
        }
        await pages.startupRestore.waitForSettled();
        const editor = resolveRendererScriptEditor(pageId);
        const tipCollector = this.callContext?.tipCollector;
        // A board's script stays a board's: its pages are not marked "opened by agent" (script-origin.ts).
        const origin = this.callContext?.origin === "board" ? "board" : "agent";
        const pageDialogs = (this.callContext?.origin ?? "agent") === "agent" ? new PageDialogScope() : undefined;
        const modelReads = this.callContext?.modelReads;
        const { raced, work } = await pendingCalls.race(() => settleCall(async () => ({
            kind: "script",
            result: await scriptRunner.runWithCapture(code, editor, language,
                { tipCollector, pageDialogs, modelReads, origin, pageId: editor ? undefined : pageId }),
        })), this.waitMs, pageDialogs);
        if (raced.kind === "settled") return this.deliver(payloadOf(raced.outcome));
        tipCollector?.discard();
        const runId = pendingCalls.keep("script", work, { pageDialogs, modelReads });
        return raced.kind === "dialog"
            ? pendingScriptResult(runId, "dialog", raced.attention, raced.fromPage)
            : pendingScriptResult(runId, "running");
    }

    async result(runId: string, options?: { timeoutMs?: number }) {
        const entry = pendingCalls.get(runId);
        if (!entry) {
            throw new Error(`No pending result exists for ${JSON.stringify(runId)}. Results are kept for five minutes after the call ends, only in the window that ran it.`);
        }
        const waitMs = Math.min(this.waitMs, Math.max(0, options?.timeoutMs ?? this.waitMs));
        const { raced } = await pendingCalls.race(() => entry.outcome, waitMs, entry.pageDialogs);
        // What the run has read so far is known to the one who reads its result.
        if (entry.modelReads) this.callContext?.modelReads?.merge(entry.modelReads);
        if (raced.kind === "settled") return this.deliver(payloadOf(raced.outcome), runId);
        return raced.kind === "dialog"
            ? pendingScriptResult(runId, "dialog", raced.attention, raced.fromPage)
            : pendingScriptResult(runId, "running", entry.subject);
    }

    private deliver(payload: PendingPayload, runId?: string): unknown {
        if (payload.kind === "script") {
            const maxLength = this.callContext?.maxLength;
            if (maxLength === undefined || !shapeResult(payload.result, maxLength).truncated) return payload.result;
            // Keep the raw result so the rest can be read without running the script again.
            const keptId = runId ?? pendingCalls.keep("script", Promise.resolve({ ok: true, value: payload }));
            return { ...payload.result, runId: keptId };
        }
        const slot = this.callContext?.delivery;
        if (slot) {
            slot.envelope = payload.envelope;
            slot.sourcePath = payload.path;
            return null;
        }
        // app.call() and persephone.call() are plain-value APIs.
        const { error, code, result } = payload.envelope;
        if (error !== undefined) throw code ? codedError(code, error) : new Error(error);
        return result;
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
