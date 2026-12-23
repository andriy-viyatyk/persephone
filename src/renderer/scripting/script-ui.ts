import type { EditorModelInstance as EditorModel } from "../editors/base";
import { pages } from "../api/pages";
import { getOrCreateMcpLogViewEditor } from "../api/mcp/log-view-access";
import { UiFacade } from "./api-wrapper/UiFacade";
import type { ConsoleLogEntry, ScriptOutputFlags } from "./ScriptContext";

/** A script's `ui`: the facade's members, and `await ui()` to yield to the event loop. */
export type ScriptUiProxy = UiFacade & (() => Promise<void>);

export interface ScriptUiOptions {
    page: EditorModel | undefined;
    outputFlags: ScriptOutputFlags;
    isMcp: boolean;
    consoleLogs?: ConsoleLogEntry[];
    /** Called with the forwarding console once a facade exists. */
    setConsole: (console: Record<string, unknown>) => void;
}

export function serializeArg(arg: unknown): string {
    if (arg === undefined) return "undefined";
    if (arg === null) return "null";
    if (typeof arg === "string") return arg;
    if (typeof arg === "number" || typeof arg === "boolean" || typeof arg === "bigint") return String(arg);
    if (arg instanceof Error) return `${arg.name}: ${arg.message}`;
    try {
        return JSON.stringify(arg);
    } catch {
        return String(arg);
    }
}

/** One context's `ui`. Nothing opens until a member is read or written. */
export class ScriptUi {
    readonly proxy: ScriptUiProxy;
    private facade: UiFacade | undefined;
    private logPageId: string | undefined;

    constructor(private readonly options: ScriptUiOptions) {
        const yieldFn = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
        this.proxy = new Proxy(yieldFn, {
            get: (_target, prop, receiver) => Reflect.get(this.ensureFacade(), prop, receiver),
            set: (_target, prop, value, receiver) => Reflect.set(this.ensureFacade(), prop, value, receiver),
        }) as unknown as ScriptUiProxy;
    }

    private ensureFacade(): UiFacade {
        // Re-create the facade if the user closed the Log View page.
        if (this.facade && this.logPageId && !pages.query.findPage(this.logPageId)) this.facade = undefined;
        if (!this.facade) {
            this.facade = this.openFacade();
            this.options.setConsole(forwardingConsole(this.facade, this.options.consoleLogs));
        }
        return this.facade;
    }

    /** Open (or reuse) the Log View, group it with the script's page and announce the run. */
    private openFacade(): UiFacade {
        const { page, isMcp } = this.options;
        const wasPresent = !!pages.query.findPage("mcp-ui-log");
        const logEditor = getOrCreateMcpLogViewEditor();
        const logPageId = logEditor.page?.id ?? "mcp-ui-log";

        if (page && !wasPresent) {
            pages.layout.groupTabs(page.page?.id ?? page.id, logPageId, false);
        }

        this.options.outputFlags.groupedContentWritten = true;

        if (wasPresent) {
            logEditor.addEntry("log.info", "");
        }

        if (isMcp) {
            logEditor.addEntry("log.info", "Agent started script");
        } else {
            const title = page?.title ?? "untitled";
            logEditor.addEntry("log.info", `Script ${title} started`);
        }

        this.logPageId = logPageId;
        return new UiFacade(logEditor);
    }
}

/** The console a script gets once it has a facade: native, captured (MCP) and mirrored to the Log View. */
function forwardingConsole(
    facade: UiFacade,
    consoleLogs?: ConsoleLogEntry[],
): Record<string, unknown> {
    const formatArgs = (args: unknown[]) => args.map(serializeArg).join(" ");
    const nativeConsole = globalThis.console;

    const capture = consoleLogs
        ? (level: ConsoleLogEntry["level"], args: unknown[]) => {
            consoleLogs.push({ level, args: args.map(serializeArg), timestamp: Date.now() });
        }
        : undefined;

    return {
        log: (...args: unknown[]) => {
            nativeConsole.log(...args);
            capture?.("log", args);
            if (!facade.consoleLogPrevented) facade.addConsoleEntry("log.log", formatArgs(args));
        },
        info: (...args: unknown[]) => {
            nativeConsole.info(...args);
            capture?.("info", args);
            if (!facade.consoleLogPrevented) facade.addConsoleEntry("log.info", formatArgs(args));
        },
        warn: (...args: unknown[]) => {
            nativeConsole.warn(...args);
            capture?.("warn", args);
            if (!facade.consoleWarnPrevented) facade.addConsoleEntry("log.warn", formatArgs(args));
        },
        error: (...args: unknown[]) => {
            nativeConsole.error(...args);
            capture?.("error", args);
            if (!facade.consoleErrorPrevented) facade.addConsoleEntry("log.error", formatArgs(args));
        },
        // Pass-through for non-forwarded methods
        debug: nativeConsole.debug.bind(nativeConsole),
        trace: nativeConsole.trace.bind(nativeConsole),
        dir: nativeConsole.dir.bind(nativeConsole),
        table: nativeConsole.table.bind(nativeConsole),
        clear: nativeConsole.clear.bind(nativeConsole),
        assert: nativeConsole.assert.bind(nativeConsole),
        count: nativeConsole.count.bind(nativeConsole),
        countReset: nativeConsole.countReset.bind(nativeConsole),
        group: nativeConsole.group.bind(nativeConsole),
        groupCollapsed: nativeConsole.groupCollapsed.bind(nativeConsole),
        groupEnd: nativeConsole.groupEnd.bind(nativeConsole),
        time: nativeConsole.time.bind(nativeConsole),
        timeEnd: nativeConsole.timeEnd.bind(nativeConsole),
        timeLog: nativeConsole.timeLog.bind(nativeConsole),
    };
}
