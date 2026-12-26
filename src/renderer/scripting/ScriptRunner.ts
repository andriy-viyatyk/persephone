import type { AgentTipCollector } from "./ai-vision/agent-tip-collector";
import type { PageDialogScope } from "../automation/page-dialog-scope";
import type { ModelReads } from "./ai-vision/model-reads";
import type { ScriptOrigin } from "./script-origin";
import type { EditorModelInstance as EditorModel } from "../editors/base";
import { pages } from "../api/pages";
import { pageSourceSession } from "../api/pages/page-source-session";
import { EditorId } from "../../shared/editor-ids";
import type { ConsoleLogEntry, ScriptOutputFlags } from "./ScriptContext";
import { settings } from "../api/settings/settings";
import { convertToText, toScriptError } from "./script-utils";
import { scriptEngine } from "./script-engine";
import { scriptLibrary } from "./ScriptLibrary";
import { t } from "../../shared/i18n/t";
import { ui } from "../api/ui";
import { editorRaiser } from "../api/dialogs/agent-visibility";

const SCRIPT_REJECTION_GRACE_MS = 1000;

export interface McpScriptResult {
    text: string;
    language: string;
    consoleLogs: ConsoleLogEntry[];
    isError: boolean;
}

/**
 * Script execution orchestrator. Provides multiple entry points for different
 * execution modes (simple, MCP capture, UI result). Each creates a ScriptContext,
 * executes the script, handles the result, and disposes the context.
 */
class ScriptRunner {
    private activeRunCount = 0;

    /** True while a run is in progress and for `SCRIPT_REJECTION_GRACE_MS` after each run ends. */
    get inRejectionWindow(): boolean {
        return this.activeRunCount > 0;
    }

    /**
     * MCP mode — creates context, captures console, cleans up, returns structured result.
     */
    runWithCapture = async (
        script: string,
        page?: EditorModel,
        language?: string,
        options: { tipCollector?: AgentTipCollector; pageDialogs?: PageDialogScope; modelReads?: ModelReads; origin?: ScriptOrigin; pageId?: string } = {},
    ): Promise<McpScriptResult> => {
        await pages.startupRestore.waitForSettled();
        page = this.resolveCurrentEditor(page);
        const consoleLogs: ConsoleLogEntry[] = [];
        const result = await this.executeWithContext(script, options.origin ?? "agent", page, consoleLogs, language, options.tipCollector, options.pageId, options.pageDialogs, options.modelReads);
        const isError = result instanceof Error;
        const textAndLang = convertToText(result);
        return {
            text: textAndLang.text,
            language: textAndLang.language,
            consoleLogs,
            isError,
        };
    };

    /**
     * UI mode — creates context, writes output to grouped page, cleans up.
     */
    runWithResult = async (
        script: string,
        page: EditorModel,
        language?: string,
        origin: ScriptOrigin = "user",
    ): Promise<string> => {
        await pages.startupRestore.waitForSettled();
        const currentPage = this.resolveCurrentEditor(page);
        if (!currentPage) throw new Error("The script editor is no longer attached to its page.");
        page = currentPage;
        // The page's id survives a navigation; the editor and its id do not.
        const pageId = page.page?.id ?? page.id;
        // Read before the run: the script may close its page.
        const atStart = pageSourceSession(page.page);
        const raiser = editorRaiser(page);
        const { result, outputFlags } = await this.executeWithContextAndFlags(script, origin, page, undefined, language);
        const isError = result instanceof Error;
        const outputSuppressed = outputFlags.outputPrevented || outputFlags.groupedContentWritten;
        const textAndLang = convertToText(result);

        if (outputSuppressed && isError) {
            void ui.textDialog({
                title: t("api.scriptErrorTitle"),
                text: textAndLang.text,
            }, raiser);
        } else if (!outputSuppressed && atStart && !pages.query.findPage(pageId)) {
            // Grouping with a closed page would give a loose page that carries nothing.
            pages.lifecycle.addEditorPage(EditorId.monaco, textAndLang.language || "plaintext", "Result",
                textAndLang.text, undefined, { sourceSession: atStart });
        } else if (!outputSuppressed && pageId) {
            const groupedModel = pages.layout.requireGroupedText(pageId, textAndLang.language);
            groupedModel.contentHost?.changeContent(textAndLang.text);
        }

        return textAndLang.text;
    };

    private resolveCurrentEditor(editor: EditorModel | undefined): EditorModel | undefined {
        if (!editor?.page) return editor;
        const page = pages.query.findPage(editor.page.id);
        const current = page?.editors.find((candidate) => candidate.id === editor.id);
        if (!current) throw new Error("The script editor is no longer attached to its page.");
        return current;
    }

    // -------------------------------------------------------------------------
    // Internal: context lifecycle management
    // -------------------------------------------------------------------------

    /**
     * Execute script with auto-created context. Disposes context on completion.
     * Returns the raw result.
     */
    private async executeWithContext(
        script: string,
        origin: ScriptOrigin,
        page?: EditorModel,
        consoleLogs?: ConsoleLogEntry[],
        language?: string,
        tipCollector?: AgentTipCollector,
        pageId?: string,
        pageDialogs?: PageDialogScope,
        modelReads?: ModelReads,
    ): Promise<unknown> {
        const { result } = await this.executeWithContextAndFlags(script, origin, page, consoleLogs, language, tipCollector, pageId, pageDialogs, modelReads);
        return result;
    }

    /**
     * Execute script with auto-created context. Disposes context on completion.
     * Returns result + outputFlags (needed by runWithResult).
     */
    private async executeWithContextAndFlags(
        script: string,
        origin: ScriptOrigin,
        page?: EditorModel,
        consoleLogs?: ConsoleLogEntry[],
        language?: string,
        tipCollector?: AgentTipCollector,
        pageId?: string,
        pageDialogs?: PageDialogScope,
        modelReads?: ModelReads,
    ): Promise<{ result: unknown; outputFlags: ScriptOutputFlags }> {
        this.activeRunCount += 1;
        let scriptContext: import("./ScriptContext").ScriptContext | undefined;
        try {
            // Keep this dynamic: ScriptContext -> AppWrapper -> ai-vision/root -> ScriptRunner.
            const contextModule = await import("./ScriptContext");
            const libraryPath = settings.get("script-library.path") as string | undefined;
            scriptContext = new contextModule.ScriptContext({ page, pageId, origin, consoleLogs, libraryPath, tipCollector, pageDialogs, modelReads });

            const prepared = await scriptLibrary.transpileIfNeeded(script, language);
            await scriptLibrary.prepare();
            const result = await scriptEngine.execute(prepared, scriptContext);
            return { result, outputFlags: scriptContext.outputFlags };
        } catch (error) {
            return {
                result: toScriptError(error),
                outputFlags: scriptContext?.outputFlags ?? { outputPrevented: false, groupedContentWritten: false },
            };
        } finally {
            scriptContext?.dispose();
            setTimeout(() => {
                this.activeRunCount -= 1;
            }, SCRIPT_REJECTION_GRACE_MS);
        }
    }
}

export const scriptRunner = new ScriptRunner();
