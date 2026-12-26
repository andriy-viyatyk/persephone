import type { SerialQueue } from "../../shared/serial-queue";
import { errMessage } from "../../shared/utils";

/** The first wait before a locked list is read again; it doubles after every locked read. */
const FIRST_RETRY_MS = 1_000;
/** The longest wait between two reads. */
const MAX_RETRY_MS = 60_000;

interface LockedListOptions {
    /** The owner's queue: every read and every change of the list runs inside it. */
    queue: SerialQueue;
    /** Read the list into the owner; `false` when the file is locked. */
    read(): Promise<boolean>;
    /** Tell consumers about a list that was read after start-up. */
    published(): Promise<void>;
    /** Why a change is refused while the list is not read. */
    lockedMessage: string;
}

/**
 * The "not read yet" state of a list main must not replace with an empty one. A locked file does not fail
 * start-up: the owner answers with an empty list, this reads again by itself, and every change asks
 * `require()` first. All methods are called inside the owner's queue.
 */
export class LockedList {
    private timer: NodeJS.Timeout | undefined;
    private delay = FIRST_RETRY_MS;
    private done = false;

    constructor(private readonly options: LockedListOptions) {}

    get loaded(): boolean { return this.done; }

    /** The start-up read: nothing is published, the owner does that itself. */
    async ensure(): Promise<boolean> {
        if (this.done) return true;
        this.done = await this.options.read();
        if (!this.done) this.schedule();
        return this.done;
    }

    /** One more read when the list was not read, publishing it when that works. */
    async readNow(): Promise<boolean> {
        if (this.done) return true;
        if (!await this.ensure()) return false;
        await this.options.published();
        return true;
    }

    async require(): Promise<void> {
        if (!await this.readNow()) throw new Error(this.options.lockedMessage);
    }

    private schedule(): void {
        if (this.timer) return;
        this.timer = setTimeout(() => {
            this.timer = undefined;
            void this.options.queue.run(() => this.readNow()).catch((error: unknown) => {
                console.error(`Reading a locked list again failed: ${errMessage(error)}`);
                if (!this.done) this.schedule();
            });
        }, this.delay);
        this.timer.unref();
        this.delay = Math.min(this.delay * 2, MAX_RETRY_MS);
    }
}
