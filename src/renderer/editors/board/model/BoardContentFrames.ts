import { joinPulls, type RemoteEditPull } from "../../content-host/remote-edits";
import { mergeLines } from "../../../core/utils/merge-lines";

/** Frame writes looked at to find two views that keep rewriting each other's text. */
const CYCLE_WRITES = 6;

export interface BoardContentFrame { readonly pull: RemoteEditPull; send(content: string): void }
export interface BoardContentWrite { content: string; base?: string; flushed?: boolean }
export interface BoardContentLink {
    write(write: BoardContentWrite): void;
    /** A text the host sends to this frame on its own: the first content and every outside change. */
    push(content: string): void;
    detach(): void;
}
export interface BoardContentDocument {
    /** `undefined` while the document cannot be written (encrypted, unread, none). */
    read(): string | undefined;
    write(content: string): void;
    warn(message: string): void;
}

interface FrameRecord { readonly frame: BoardContentFrame; holds?: string; asking: boolean }

export class BoardContentFrames {
    private readonly records = new Set<FrameRecord>();
    private history: { by: FrameRecord; text: string }[] = [];
    private cycling = false;

    constructor(private readonly document: BoardContentDocument) {}

    attach(frame: BoardContentFrame): BoardContentLink {
        const record: FrameRecord = { frame, asking: false };
        this.records.add(record);
        return {
            write: (write) => this.receive(record, write),
            push: (content) => this.send(record, content),
            detach: () => { this.records.delete(record); this.history = []; },
        };
    }

    pull(): Promise<void> | undefined {
        return joinPulls([...this.records].map((record) => record.frame.pull()));
    }

    private receive(writer: FrameRecord, { content, base, flushed }: BoardContentWrite): void {
        // The write and a text sent to this frame passed each other: the frame now shows that text, not its own.
        const crossed = base !== undefined && writer.holds !== undefined && writer.holds !== base;
        writer.holds = crossed ? undefined : content;
        const current = this.document.read();
        if (current === undefined) return;
        let next = content;
        if (base !== undefined && base !== current) {
            const merged = mergeLines(base, current, content);
            if (merged !== undefined) next = merged;
            else if (flushed) {
                next = current;
                this.document.warn("The text changed while the board still held an edit of the same lines. That waiting edit was dropped.");
            } else {
                this.document.warn("The text changed since the board read it, in the same lines. The board's later write replaced that change.");
            }
        }
        const changed = next !== current;
        if (changed || content === current) this.document.write(next);
        if (changed && this.isCycle(writer, next)) return;
        if (next !== content || crossed) this.sync(writer);
        if (!changed) return;
        for (const record of this.records) if (record !== writer) this.sync(record);
    }

    private sync(record: FrameRecord): void {
        if (record.asking) return;
        const pull = record.frame.pull();
        if (!pull) return this.deliver(record);
        record.asking = true;
        void pull.then(() => {
            record.asking = false;
            this.deliver(record);
        });
    }

    private deliver(record: FrameRecord): void {
        if (!this.records.has(record)) return;
        const text = this.document.read();
        if (text !== undefined && text !== record.holds) this.send(record, text);
    }

    private send(record: FrameRecord, content: string): void {
        record.holds = content;
        record.frame.send(content);
    }

    /** X Y X Y X Y from two alternating frames: each only rewrites what the other wrote. */
    private isCycle(by: FrameRecord, text: string): boolean {
        this.history = [...this.history, { by, text }].slice(-CYCLE_WRITES);
        const h = this.history;
        const cycle = h.length === CYCLE_WRITES && h.every((entry, i) =>
            (i < 1 || (entry.by !== h[i - 1].by && entry.text !== h[i - 1].text))
            && (i < 2 || (entry.by === h[i - 2].by && entry.text === h[i - 2].text)));
        if (cycle && !this.cycling) {
            this.document.warn("Two views of the board keep rewriting each other's text. The change was not passed on.");
        }
        this.cycling = cycle;
        return cycle;
    }
}
