import { EditorFacadeBase } from "./EditorFacadeBase";
import type {
    ILogDialogResult,
    ILogEntrySnapshot,
    ILogPushEntry,
    ILogPushResult,
} from "../../api/types/log-view-editor";
import type { LogViewEditor } from "../../editors/log-view/LogViewEditor";
import type { IAiElementDeclaration, IAiMember, IAiVisible, IAiVisionDescriptor } from "ai-vision";
import { invalidUiPushEntryError, normalizeUiPushEntry } from "../../api/mcp/ui-push-validation";
import type { NormalizedUiPushEntry } from "../../api/mcp/ui-push-validation";

const LOG_VIEW_ELEMENTS: readonly IAiElementDeclaration[] = [
    { name: "log-clear", purpose: "Clear all entries." },
    { name: "log-toggle-timestamps", purpose: "Toggle timestamps." },
    { name: "log-grid-open-in-editor", purpose: "Open a grid output in an editor." },
    { name: "log-markdown-open-in-editor", purpose: "Open a Markdown output in an editor." },
    { name: "log-mermaid-open-in-editor", purpose: "Open a Mermaid output in an editor." },
    { name: "log-mermaid-copy", purpose: "Copy a Mermaid output." },
    { name: "log-text-open-in-editor", purpose: "Open a text output in an editor." },
    { name: "log-radio-group", purpose: "Every radio question group." },
    { name: "log-select", purpose: "Every select question." },
    { name: "log-text-input", purpose: "Every text-input question." },
    { name: "log-dialog-button", purpose: "Every question answer button." , selector: '[data-name^="log-button-"]' },
    { name: "log-dialog-checkbox", purpose: "Every question checkbox." , selector: '[data-name^="log-checkbox-"]' },
];

const LOG_VIEW_MEMBERS: readonly IAiMember[] = [
    { name: "entries", kind: "property", summary: "Copied entry snapshots." },
    { name: "entryCount", kind: "property", summary: "Number of entries." },
    { name: "error", kind: "property", summary: "JSONL parse error, or undefined." },
    { name: "showTimestamps", kind: "property", summary: "Whether timestamps are shown." },
    {
        name: "push", kind: "method", signature: "push(entries): { entryIds, dialogIds }",
        summary: "Show the user text, Markdown, a grid or progress, or ask a question; returns ids at once. Grid content is a string.",
        help: `Accepts a string (one log.info line), one flat entry object, or an array of either; returns { entryIds, dialogIds } immediately ([] for empty input).
Types: log.log, log.text, log.info, log.warn, log.error, log.success; output.text, output.markdown, output.mermaid, output.grid, output.progress; questions input.confirm, input.text, input.buttons, input.checkboxes, input.radioboxes, input.select. Unknown types are rejected.
An output.grid's content is always a STRING: a JSON array by default, or CSV text with contentType: "csv" beside it — without it CSV text is parsed as JSON and rejected.
Exact entry shapes and examples: guides["formats/ui-push"].`,
    },
    { name: "dialogResult", kind: "method", signature: "dialogResult(id): ILogDialogResult | undefined", summary: "Poll a question's answer by its dialog id." },
    { name: "clear", kind: "method", signature: "clear()", summary: "Remove all entries.", caution: "deletes all entries" },
    { name: "toggleTimestamps", kind: "method", signature: "toggleTimestamps()", summary: "Toggle timestamps.", caution: "persists a setting" },
];

const LOG_VIEW_HELP = `pages.logView is the agent's Log View (created on first push); a log-view page's editor is the same facade. The page's content is the raw JSONL.
push never blocks. Its input.* entries are inline questions, not dialogs: they never appear in dialogs, you cannot answer them, and there is no timeout — the user answers in the Log View. Poll dialogResult(id) with the returned dialogIds: { id, status: "unresolved" } until answered, then { id, status: "resolved", entry }; undefined means the entry is gone. An unanswered question raises call attention.
CSV in a grid: content is the CSV string plus contentType: "csv" (see push.$help).
log-dialog-button and log-dialog-checkbox match every mounted control of that family. Open/copy controls are locations only; read data through entries.`;

export class LogViewEditorFacade extends EditorFacadeBase<LogViewEditor> implements IAiVisible {
    private readonly resolveEditor: () => LogViewEditor | undefined;

    /**
     * `editor` is either the concrete host of a `log-view` page (`pages[i].editor`) or, for the
     * fixed MCP Log View reached as `pages.logView`, a resolver that finds the page WITHOUT
     * creating it plus an `ensure` that creates it. Reading must never open a page: `helpSearch`
     * walks every `node: true` property and declared child, and `logView` is both, so a
     * get-or-create getter here made every search open and focus the Log View.
     */
    constructor(
        editor: LogViewEditor | (() => LogViewEditor | undefined),
        readonly id: "log-view",
        readonly name: string,
        private readonly ensure?: () => LogViewEditor,
    ) {
        super(id, name);
        this.resolveEditor = typeof editor === "function" ? editor : () => editor;
        this.setEditor(this.resolveEditor, ensure);
    }

    private get editor(): LogViewEditor | undefined {
        return this.resolveEditor();
    }

    get aiVision(): IAiVisionDescriptor {
        return this.describeEditor({
            kind: "LogViewEditor",
            summary: "Log View: show the user output and ask questions.",
            members: LOG_VIEW_MEMBERS,
            identitySummaries: {
                id: "Always log-view.",
                name: "Editor display name.",
            },
            help: LOG_VIEW_HELP,
            elements: LOG_VIEW_ELEMENTS,
            highlightOptions: { all: true },
            summarize: () => ({
                kind: "LogViewEditor",
                id: this.id,
                name: this.name,
                entryCount: this.entryCount,
                error: this.error,
                hasUnresolvedDialogs: this.isAttached() ? this.editor!.hasUnresolvedDialogs() : undefined,
            }),
        });
    }

    get entries(): ILogEntrySnapshot[] | undefined {
        return this.isAttached() ? this.editor!.getEntriesSnapshot() : undefined;
    }

    get entryCount(): number | undefined {
        return this.isAttached() ? this.editor!.entryCount : undefined;
    }

    get error(): string | undefined {
        return this.isAttached() ? this.editor!.state.get().error : undefined;
    }

    get showTimestamps(): boolean | undefined {
        return this.isAttached() ? this.editor!.state.get().showTimestamps : undefined;
    }

    push(entries: ILogPushEntry | ILogPushEntry[]): ILogPushResult {
        this.requireAttached("push");
        // A missing editor still throws at the same property access, including after reentrant detachment.
        const entryIds: string[] = [];
        const dialogIds: string[] = [];

        const rawEntries = Array.isArray(entries) ? entries : [entries];
        const normalizedEntries: NormalizedUiPushEntry[] = [];
        for (const raw of rawEntries) {
            // The push source rejects guessed entry types instead of rendering a blank entry and
            // reporting success. Keep its existing strict validation and grid content parsing.
            const normalized = normalizeUiPushEntry(raw, { source: "push" });
            if (!normalized) throw invalidUiPushEntryError(raw);
            normalizedEntries.push(normalized);
        }

        for (const normalized of normalizedEntries) {
            if (normalized.isDialog) {
                const entryId = this.editor!.addDialogEntryNonBlocking(
                    normalized.type,
                    normalized.fields as Record<string, unknown>,
                );
                entryIds.push(entryId);
                dialogIds.push(entryId);
            } else {
                entryIds.push(this.editor!.addEntry(normalized.type, normalized.fields).id);
            }
        }

        return { entryIds: [...entryIds], dialogIds: [...dialogIds] };
    }

    dialogResult(id: string): ILogDialogResult | undefined {
        if (!this.isAttached()) return undefined;
        const entry = this.editor!.getEntrySnapshotById(id);
        if (!entry) return undefined;
        if (entry.button === undefined) return { id, status: "unresolved" };
        return { id, status: "resolved", entry };
    }

    clear(): void {
        this.requireAttached("clear");
        this.editor!.clear();
    }

    toggleTimestamps(): void {
        this.requireAttached("toggleTimestamps");
        this.editor!.toggleTimestamps();
    }

    private isAttached(): boolean {
        const editor = this.editor;
        return !!editor && editor.page !== null;
    }

}
