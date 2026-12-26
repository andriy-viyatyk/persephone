import type { EditorModelInstance as EditorModel } from "../editors/base";
import { pages } from "../api/pages";
import { isSessionOnlyPage } from "../api/pages/page-source-session";
import { getMcpLogViewEditor, getOrCreateMcpLogViewEditor } from "../api/mcp/log-view-access";
import { describeScriptArg } from "../../shared/script-values";
import type { LogViewEditor } from "../editors/log-view";
import { UiFacade } from "./api-wrapper/UiFacade";
import type { ConsoleLogEntry, ScriptOutputFlags } from "./ScriptContext";

/** A script's `ui`: the facade's members, and `await ui()` to yield to the event loop. */
export type ScriptUiProxy = UiFacade & (() => Promise<void>);

export interface ScriptUiOptions {
    page: EditorModel | undefined;
    /** The script's page when it has no editor. */
    pageId?: string;
    outputFlags: ScriptOutputFlags;
    isMcp: boolean;
}

/** One context's `ui`. Nothing opens until a member is read or written. */
export class ScriptUi {
    readonly proxy: ScriptUiProxy;
    private facade: UiFacade | undefined;
    private editor: LogViewEditor | undefined;
    /** The script's page can be closed during the run, so its privacy is also read at the start. */
    private readonly startedPrivate: boolean;

    constructor(private readonly options: ScriptUiOptions) {
        this.startedPrivate = isSessionOnlyPage(this.scriptPage());
        const yieldFn = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
        this.proxy = new Proxy(yieldFn, {
            // No receiver: with the proxy as receiver, a member a method writes (preventConsoleLog) would
            // land on the proxy's function and not on the facade.
            get: (_target, prop) => Reflect.get(this.ensureFacade(), prop),
            set: (_target, prop, value) => Reflect.set(this.ensureFacade(), prop, value),
        }) as unknown as ScriptUiProxy;
    }

    private ensureFacade(): UiFacade {
        // The user can close the Log View, and another run can open it again with a new editor.
        if (this.facade && getMcpLogViewEditor() !== this.editor) this.facade = undefined;
        this.facade ??= this.openFacade();
        return this.facade;
    }

    /** Mirror a console call into the open Log View. It never opens the page. */
    forwardConsole(level: ConsoleLogEntry["level"], args: unknown[]): void {
        const facade = this.facade;
        const editor = facade && getMcpLogViewEditor();
        if (!facade || !editor) return;
        const prevented = level === "warn" ? facade.consoleWarnPrevented
            : level === "error" ? facade.consoleErrorPrevented
                : facade.consoleLogPrevented;
        // Nothing of a private page reaches the Log View by itself.
        if (prevented || this.isPrivate()) return;
        editor.addEntry(`log.${level}`, args.map(describeScriptArg).join(" "));
    }

    private scriptPage() {
        const { page, pageId } = this.options;
        const id = page?.page?.id ?? pageId;
        return page?.page ?? (id ? pages.query.findPage(id) : undefined);
    }

    private isPrivate(): boolean {
        return this.startedPrivate || isSessionOnlyPage(this.scriptPage());
    }

    /** Open (or reuse) the Log View, group it with the script's page and announce the run. */
    private openFacade(): UiFacade {
        const { page, isMcp } = this.options;
        const wasPresent = !!pages.query.findPage("mcp-ui-log");
        const logEditor = getOrCreateMcpLogViewEditor();
        const logPageId = logEditor.page?.id ?? "mcp-ui-log";

        // Not beside a private page: what the script writes to page.grouped would land in the ordinary Log View.
        if (page && !wasPresent && !this.isPrivate()) {
            pages.layout.groupTabs(page.page?.id ?? page.id, logPageId, false);
        }

        this.options.outputFlags.groupedContentWritten = true;

        if (wasPresent) {
            logEditor.addEntry("log.info", "");
        }

        if (isMcp) {
            logEditor.addEntry("log.info", "Agent started script");
        } else {
            const subject = this.isPrivate() ? "on a private page" : page?.title ?? "untitled";
            logEditor.addEntry("log.info", `Script ${subject} started`);
        }

        this.editor = logEditor;
        return new UiFacade(logEditor);
    }
}
