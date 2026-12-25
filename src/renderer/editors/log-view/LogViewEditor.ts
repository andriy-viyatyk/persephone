import { EditorId } from "../../../shared/editor-ids";
import { TComponentState } from "../../core/state/state";
import type { EditorStateBase } from "../base/EditorModel";
import { TextHostEditorModel } from "../base/TextHostEditorModel";
import { TextFileModel } from "../content-host/TextFileModel";
import { debounce } from "../../../shared/utils";
import type { LogEntry, StyledText } from "./logTypes";
import { isDialogEntry, isDialogResolved } from "./log-entry-types";
import { JsonlLogDocument } from "./JsonlLogDocument";
import type { LogViewDialogAnswerReporter } from "./log-view-dialog-answer-reporter";

export type LogQueueEvent =
    | { type: "focus" }
    | { type: "scrollToBottom" };

export type LogQueueRequest = never;

export type LogRenderChange =
    | number[]
    | { from: number; to: number }
    | "all";

/**
 * HS1 host-slot shape — only the bounded `showTimestamps` flag rides here.
 * `itemsState` is intentionally NOT in this shape (see task doc Background HS1
 * amendment — per-entry aux state would write-storm openFiles0.json).
 */
interface LogViewSettings {
    showTimestamps?: boolean;
}

function copyLogValue(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(copyLogValue);
    if (value && typeof value === "object") {
        const copy: Record<string, unknown> = {};
        for (const [key, nestedValue] of Object.entries(value)) {
            copy[key] = copyLogValue(nestedValue);
        }
        return copy;
    }
    return value;
}

export interface LogViewEditorState extends EditorStateBase {
    // HS1 — rides host.editorSettings["log-view"]. Bounded boolean, safe to persist.
    showTimestamps: boolean;
    // Per-item — present on state for in-session reactivity but NOT persisted
    // (neither on descriptor nor host slot). Resets on restart and on
    // Monaco↔LogView switch. Size scales with entry count; persistence would
    // write-storm openFiles0.json.
    itemsState: Record<string, Record<string, unknown>>;
    // View-derived — present on state for reactive read; stripped from
    // getRestoreData per MO5 / GR8 pattern. Recomputed from host content on restore.
    entriesVersion: number;
    /** Exact rendered entry rows changed by the current entriesVersion update. */
    renderChange: LogRenderChange;
    entryCount: number;
    error: string | undefined;
}

export const defaultLogViewEditorState: LogViewEditorState = {
    id: "",
    title: "",
    modified: false,
    secondaryView: undefined,
    showTimestamps: false,
    itemsState: {},
    entriesVersion: 0,
    renderChange: "all",
    entryCount: 0,
    error: undefined,
};

export class LogViewEditor extends TextHostEditorModel<LogViewEditorState, LogQueueEvent, LogQueueRequest> {
    readonly editorId = EditorId.logView;
    protected readonly displayName = "Log View";

    // LogView-specific private fields (verbatim from today's LogViewModel):
    private pendingDialogs = new Map<string, { type: string; resolve: (result: LogEntry) => void }>();
    private readonly document = new JsonlLogDocument();
    private heightCache = new Map<string, number>();

    constructor(
        state: TComponentState<LogViewEditorState>,
        private readonly options: { readonly reportDialogAnswered: LogViewDialogAnswerReporter },
    ) {
        super(state);
    }

    focus(): void {
        this.queue.send({ type: "focus" });
    }

    // ── Three-phase lifecycle ──────────────────────────────────────────

    adoptHost(host: TextFileModel): void {
        super.adoptHost(host);

        // LV4 + LV6 — read external content changes; the base's echo guard
        // protects against the editor's own self-writes.
        this.subscribeHostContent((content) => this.applyText(content));

        // HS1 — seed `showTimestamps` from host slot (sync, no flicker) and
        // mirror changes back. `itemsState` is intentionally NOT seeded — it's
        // transient per the size carve-out. Slice-subscribe keeps the mirror
        // from firing on `itemsState` mutations (the dominant write source on
        // log pages) — only the bounded boolean actually triggers a host-slot write.
        this.mirrorHostSettings<LogViewSettings>(
            (saved) => {
                if (saved.showTimestamps !== undefined) {
                    this.state.update((s) => {
                        s.showTimestamps = saved.showTimestamps;
                    });
                }
            },
            (s) => ({ showTimestamps: s.showTimestamps }),
            (s) => s.showTimestamps,
        );
    }

    protected onHostAttached(host: TextFileModel): void {
        // Initial parse against the adopted host content (switch/restore/open paths).
        this.applyText(host.state.get().content ?? "");
    }

    // ── Text in ─────────────────────────────────────────────────────────

    /** The one place that reads a change of the text. */
    private applyText(content: string): void {
        const result = this.document.sync(content);
        if (result.kind === "same") return;
        const count = this.document.entryCount;
        this.state.update((s) => {
            if (result.kind === "full") {
                s.renderChange = "all";
                s.entriesVersion += 1;
            } else if (result.from < count) {
                s.renderChange = { from: result.from, to: count };
                s.entriesVersion += 1;
            }
            s.entryCount = count;
            s.error = result.error;
        });
        if (result.kind === "full") this.settlePendingDialogs(result.error);
    }

    /**
     * Read the host text before an entry changes, so a line that somebody else changed is never
     * written over. `false` when the text cannot be written: the change then stays in memory.
     */
    private takeHostText(): boolean {
        const host = this.documentHost;
        if (!host || host.encrypted || host.loadError) return false;
        this.applyText(host.state.get().content ?? "");
        return true;
    }

    /** End the dialog promises that a new text answered or removed. */
    private settlePendingDialogs(error: string | undefined): void {
        // Locked: the entries are not gone.
        if (this.documentHost?.encrypted) return;
        for (const [id, pending] of this.pendingDialogs) {
            const entry = this.document.findByType(id, pending.type);
            if (entry?.button !== undefined) pending.resolve(entry);
            // With a broken line the entry may only be unreadable for now.
            else if (!entry && !error) pending.resolve(this.cancelled(id));
            else continue;
            this.pendingDialogs.delete(id);
        }
    }

    /** The result of a canceled dialog: `button` is undefined. */
    private cancelled(id: string): LogEntry {
        return { type: "", id, timestamp: 0 };
    }

    private cancelPendingDialogs(): void {
        for (const [id, { resolve }] of this.pendingDialogs) resolve(this.cancelled(id));
        this.pendingDialogs.clear();
    }

    // ── Text out ────────────────────────────────────────────────────────

    /** Write the line of one entry. */
    private writeEntry(index: number, writable: boolean): void {
        if (!writable) return;
        const next = this.document.writeLines([index]);
        if (next !== undefined) this.writeToHost(next);
    }

    /** Debounced flush of dirty entries to JSONL content. */
    private flushDirtyDebounced = debounce(() => this.flushDirty(), 300);

    protected override flushPendingEdits(): void {
        this.flushDirty();
    }

    private flushDirty(): void {
        // A text that cannot be written keeps the entries dirty.
        if (!this.document.hasDirty || !this.takeHostText()) return;
        const next = this.document.writeDirty();
        if (next !== undefined) this.writeToHost(next);
    }

    // ── Entry mutators (public API preserved verbatim per LV9 / MI6) ────

    /** Add a log entry and append it to the host content.
     *  If `fields.id` matches an existing entry, updates it in-place (upsert). */
    addEntry(type: string, fields: StyledText | Record<string, unknown>): LogEntry {
        const writable = this.takeHostText();
        const fieldsObj = typeof fields === "object" && fields !== null && !Array.isArray(fields)
            ? (fields as Record<string, unknown>)
            : null;
        const id = fieldsObj?.id != null ? String(fieldsObj.id) : this.document.nextEntryId();
        this.document.observeEntryId(id);

        // Upsert: if entry with this ID already exists, update it in-place
        if (fieldsObj?.id != null) {
            const existingIndex = this.document.getEntryIndexById(id);
            if (existingIndex >= 0) {
                const existing = this.document.getEntryAt(existingIndex)!;
                const updatedEntry: LogEntry = { ...existing, ...fieldsObj, type, id };
                this.document.replaceEntry(existingIndex, updatedEntry);
                this.writeEntry(existingIndex, writable);
                this.heightCache.delete(id);
                this.state.update((s) => {
                    s.renderChange = [existingIndex];
                    s.entriesVersion += 1;
                });
                return updatedEntry;
            }
        }

        // For log entries, fields is StyledText → wrap as { text }
        // For dialog/output entries, fields is already an object → spread
        const entry: LogEntry = fieldsObj
            ? { type, id, ...fieldsObj, timestamp: Date.now() }
            : { type, id, text: fields as StyledText, timestamp: Date.now() };

        const firstNewEntry = this.document.entryCount;
        if (writable) this.writeToHost(this.document.append(entry));
        else this.document.appendDetached(entry);
        this.state.update((s) => {
            s.renderChange = { from: firstNewEntry, to: this.document.entryCount };
            s.entriesVersion += 1;
            s.entryCount = this.document.entryCount;
        });
        return entry;
    }

    /** Register a dialog entry and its resolver for the public dialog APIs. */
    private registerDialogEntry(type: string, fields: Record<string, unknown>): {
        entry: LogEntry;
        promise: Promise<LogEntry>;
    } {
        const entry = this.addEntry(type, fields);
        // LV5 — replaces today's forceScrollVersion bump.
        this.queue.send({ type: "scrollToBottom" });
        const promise = new Promise<LogEntry>((resolve) => {
            this.pendingDialogs.set(entry.id, { type, resolve });
        });
        return { entry, promise };
    }

    /** Add a dialog entry and return a Promise that resolves when the user responds. */
    addDialogEntry(type: string, fields: Record<string, unknown>): Promise<LogEntry> {
        return this.registerDialogEntry(type, fields).promise;
    }

    addDialogEntryNonBlocking(type: string, fields: Record<string, unknown>): string {
        const { entry, promise } = this.registerDialogEntry(type, fields);
        void promise;
        return entry.id;
    }

    /** Resolve a pending dialog with its stable id and displayed answer label. */
    resolveDialog(id: string, button: string, buttonLabel = button): void {
        const writable = this.takeHostText();
        const index = this.document.findDialogIndex(id);
        const entry = this.document.getEntryAt(index);
        if (entry) {
            entry.button = button;
            entry.buttonLabel = buttonLabel;
            this.options.reportDialogAnswered(this.page?.id, entry.id, button);
            this.writeEntry(index, writable);
            this.state.update((s) => {
                s.renderChange = [index];
                s.entriesVersion += 1;
            });
        }

        const pending = this.pendingDialogs.get(id);
        if (pending) {
            pending.resolve(entry ?? this.cancelled(id));
            this.pendingDialogs.delete(id);
        }
    }

    /** Update an entry's text by ID. Serializes immediately to prevent
     *  the host-subscription race that would overwrite in-memory styled data
     *  with stale JSONL content. */
    updateEntryText(id: string, text: StyledText): void {
        const writable = this.takeHostText();
        const index = this.document.getEntryIndexById(id);
        if (index < 0) return;

        this.document.replaceEntry(index, { ...this.document.getEntryAt(index)!, text });
        this.writeEntry(index, writable);
        this.state.update((s) => {
            s.renderChange = [index];
            s.entriesVersion += 1;
        });
    }

    /** Update entry at index via updater. Marks dirty for debounced JSONL serialization. */
    updateEntryAt(index: number, updater: (draft: LogEntry) => void): void {
        this.takeHostText();
        const entry = this.document.getEntryAt(index);
        if (!entry) return;
        updater(entry);
        this.document.markDirty(index);
        this.state.update((s) => {
            s.renderChange = [index];
            s.entriesVersion += 1;
        });
        this.flushDirtyDebounced();
    }

    /** Update an entry by ID. Finds the entry and delegates to updateEntryAt. */
    updateEntryById(id: string, updater: (draft: LogEntry) => void): void {
        this.takeHostText();
        const index = this.document.getEntryIndexById(id);
        if (index >= 0) {
            this.updateEntryAt(index, updater);
        }
    }

    /** Remove all entries. */
    clear = (): void => {
        this.cancelPendingDialogs();

        this.document.reset();

        this.state.update((s) => {
            s.renderChange = "all";
            s.entriesVersion += 1;
            s.entryCount = 0;
            s.error = undefined;
        });

        this.writeToHost("");
    };

    toggleTimestamps = (): void => {
        this.state.update((s) => {
            s.showTimestamps = !s.showTimestamps;
        });
    };

    // ── Queries ─────────────────────────────────────────────────────────

    isDialogPending(id: string): boolean {
        return this.pendingDialogs.has(id);
    }

    get entryCount(): number {
        return this.state.get().entryCount;
    }

    getEntryAt(index: number): LogEntry | undefined {
        return this.document.getEntryAt(index);
    }

    /** Return deep copies of the parsed entries; callers cannot mutate model state. */
    getEntriesSnapshot(): LogEntry[] {
        return this.document.getEntries().map((entry) => copyLogValue(entry) as LogEntry);
    }

    /** Return a deep copy of one parsed entry, if it still exists. */
    getEntrySnapshotById(id: string): LogEntry | undefined {
        const entry = this.document.getEntryById(id);
        return entry ? copyLogValue(entry) as LogEntry : undefined;
    }

    /** Whether parsed in-memory entries contain an unanswered inline dialog. */
    hasUnresolvedDialogs(): boolean {
        return this.document.getEntries().some((entry) => isDialogEntry(entry) && !isDialogResolved(entry));
    }

    // ── Height cache (view virtualization — preserves across remounts) ──

    getEntryHeight(id: string): number | undefined {
        return this.heightCache.get(id);
    }

    setEntryHeight(id: string, height: number): void {
        this.heightCache.set(id, height);
    }

    // ── Per-item auxiliary state ────────────────────────────────────────

    getItemState(id: string): Record<string, unknown> {
        return this.state.get().itemsState[id] ?? {};
    }

    setItemState(id: string, patch: Record<string, unknown>): void {
        this.state.update((s) => {
            s.itemsState[id] = { ...s.itemsState[id], ...patch };
        });
        // No persistence — itemsState is transient in-session reactive state
        // per the HS1 size carve-out. The HS1 mirror subscription is
        // slice-scoped to `showTimestamps`, so this mutation doesn't trigger
        // a host-slot write.
    }

    // ── Save / release / dispose ────────────────────────────────────────

    async dispose(): Promise<void> {
        // LV7 — cancel pending dialogs (sentinel resolve; preserved from
        // today's onDispose). Fires for BOTH page-close AND switch-out.
        this.cancelPendingDialogs();
        this.document.clearDirty();

        await super.dispose();
    }
}
