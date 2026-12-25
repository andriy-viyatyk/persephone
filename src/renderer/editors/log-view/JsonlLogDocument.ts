import { errMessage } from "../../../shared/utils";
import { isDialogEntry } from "./log-entry-types";
import type { LogEntry } from "./logTypes";

export type LogSync =
    | { readonly kind: "same" }
    | { readonly kind: "full"; readonly error?: string }
    | { readonly kind: "appended"; readonly from: number; readonly error?: string };

/** An entry that is only in memory: the text could not take it. */
const NOT_IN_TEXT = -1;

/**
 * Owns the JSONL text that the entries stand for, the line position of each entry,
 * and the entries that are changed but not written yet.
 */
export class JsonlLogDocument {
    private text = "";
    private entries: LogEntry[] = [];
    /** Start of the line of each entry in `text`. */
    private offsets: number[] = [];
    private readonly dirty = new Set<number>();
    private error: string | undefined;
    /** Number of `\n` in `text`. */
    private lineCount = 0;
    private endsWithNewline = false;
    private eol: "\n" | "\r\n" = "\n";
    private nextId = 1;

    get entryCount(): number {
        return this.entries.length;
    }

    get hasDirty(): boolean {
        return this.dirty.size > 0;
    }

    getEntries(): readonly LogEntry[] {
        return this.entries;
    }

    getEntryAt(index: number): LogEntry | undefined {
        return this.entries[index];
    }

    /** The last entry with the id wins: a program that starts again repeats its ids. */
    getEntryIndexById(id: string): number {
        return this.findLastIndex((entry) => entry.id === id);
    }

    getEntryById(id: string): LogEntry | undefined {
        return this.entries[this.getEntryIndexById(id)];
    }

    /** The last unanswered dialog with the id, else the last entry with the id. */
    findDialogIndex(id: string): number {
        const pending = this.findLastIndex((entry) =>
            entry.id === id && isDialogEntry(entry) && entry.button === undefined);
        return pending >= 0 ? pending : this.getEntryIndexById(id);
    }

    findByType(id: string, type: string): LogEntry | undefined {
        return this.entries[this.findLastIndex((entry) => entry.id === id && entry.type === type)];
    }

    replaceEntry(index: number, entry: LogEntry): void {
        this.entries[index] = entry;
    }

    markDirty(index: number): void {
        this.dirty.add(index);
    }

    clearDirty(): void {
        this.dirty.clear();
    }

    reset(): void {
        this.text = "";
        this.entries = [];
        this.offsets = [];
        this.dirty.clear();
        this.error = undefined;
        this.lineCount = 0;
        this.endsWithNewline = false;
        this.eol = "\n";
        this.nextId = 1;
    }

    /** Take the new text. Only the added lines are parsed when the old text is unchanged. */
    sync(content: string): LogSync {
        if (content === this.text) return { kind: "same" };

        const oldLength = this.text.length;
        const appended = oldLength > 0
            && content.length > oldLength
            && content.slice(0, oldLength) === this.text
            && (this.endsWithNewline || content[oldLength] === "\n" || content.startsWith("\r\n", oldLength));

        if (appended) {
            const from = this.entries.length;
            this.parse(content, oldLength);
            return { kind: "appended", from, error: this.error };
        }

        const waiting = [...this.dirty].map((index) => (
            { index, entry: this.entries[index], line: this.lineAt(index) }
        ));
        this.reset();
        this.parse(content, 0);
        // A changed entry stays only when its line is still the same. Else the text wins.
        for (const { index, entry, line } of waiting) {
            if (line === undefined || this.lineAt(index) !== line) continue;
            this.entries[index] = entry;
            this.dirty.add(index);
        }
        return { kind: "full", error: this.error };
    }

    /** Add the entry as a new last line. Returns the new text. */
    append(entry: LogEntry): string {
        // The stored flags are used: reading `text` here would flatten a large string.
        const line = JSON.stringify(entry);
        const previous = this.text;
        let start = previous.length;
        if (!previous) {
            this.text = line;
        } else if (this.endsWithNewline) {
            this.text = previous + line + this.eol;
            this.lineCount++;
        } else {
            start += this.eol.length;
            this.text = previous + this.eol + line;
            this.lineCount++;
        }
        this.entries.push(entry);
        this.offsets.push(start);
        return this.text;
    }

    /** Add an entry to memory only, for a text that cannot be written. */
    appendDetached(entry: LogEntry): void {
        this.entries.push(entry);
        this.offsets.push(NOT_IN_TEXT);
    }

    /** Write the lines of these entries. Returns the new text, or `undefined` when nothing changed. */
    writeLines(indices: Iterable<number>): string | undefined {
        const pieces: string[] = [];
        const changes: { index: number; delta: number }[] = [];
        let copied = 0;
        const sorted = [...indices].sort((a, b) => a - b);
        for (const index of sorted) {
            const entry = this.entries[index];
            const start = this.offsets[index];
            if (!entry || start === NOT_IN_TEXT) continue;
            const end = this.lineEnd(start);
            const line = JSON.stringify(entry);
            if (this.text.slice(start, end) === line) continue;
            pieces.push(this.text.slice(copied, start), line);
            copied = end;
            changes.push({ index, delta: line.length - (end - start) });
        }
        for (const index of sorted) this.dirty.delete(index);
        if (changes.length === 0) return undefined;

        pieces.push(this.text.slice(copied));
        this.text = pieces.join("");

        let shift = 0;
        let passed = 0;
        for (let i = changes[0].index + 1; i < this.offsets.length; i++) {
            while (passed < changes.length && changes[passed].index < i) shift += changes[passed++].delta;
            if (this.offsets[i] !== NOT_IN_TEXT) this.offsets[i] += shift;
        }
        return this.text;
    }

    writeDirty(): string | undefined {
        return this.writeLines(this.dirty);
    }

    nextEntryId(): string {
        return String(this.nextId++);
    }

    observeEntryId(id: string): void {
        const numId = parseInt(id, 10);
        if (!isNaN(numId) && numId >= this.nextId) {
            this.nextId = numId + 1;
        }
    }

    /**
     * Parse `content` from `from`, which is the end of the current text. A line that cannot be read
     * is skipped; the first one gives the error.
     */
    private parse(content: string, from: number): void {
        let position = from;
        const lines = content.slice(from).split("\n");
        for (let i = 0; i < lines.length; i++) {
            const raw = lines[i];
            const start = position;
            position += raw.length + 1;
            const number = this.lineCount + i + 1;
            const line = raw.trim();
            if (!line) continue;
            try {
                const parsed = JSON.parse(line);
                if (typeof parsed === "object" && parsed !== null && parsed.type && parsed.id) {
                    this.entries.push(parsed as LogEntry);
                    this.offsets.push(start);
                    this.observeEntryId(parsed.id);
                } else {
                    this.error ??= `Line ${number}: not a valid log entry (missing type or id)`;
                }
            } catch (e) {
                this.error ??= `Line ${number}: ${errMessage(e)}`;
            }
        }

        const firstNewline = from + lines[0].length;
        if (this.lineCount === 0 && lines.length > 1) {
            this.eol = content[firstNewline - 1] === "\r" ? "\r\n" : "\n";
        }
        this.lineCount += lines.length - 1;
        this.endsWithNewline = content.endsWith("\n");
        this.text = content;
    }

    private lineEnd(start: number): number {
        const newline = this.text.indexOf("\n", start);
        const end = newline < 0 ? this.text.length : newline;
        return end > start && this.text[end - 1] === "\r" ? end - 1 : end;
    }

    private lineAt(index: number): string | undefined {
        const start = this.offsets[index];
        if (start === undefined || start === NOT_IN_TEXT) return undefined;
        return this.text.slice(start, this.lineEnd(start));
    }

    private findLastIndex(matches: (entry: LogEntry) => boolean): number {
        for (let i = this.entries.length - 1; i >= 0; i--) {
            if (matches(this.entries[i])) return i;
        }
        return -1;
    }
}
