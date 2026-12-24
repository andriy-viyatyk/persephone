import type { ServiceChannel } from "../shared/service-channel";
import type { WireError } from "../shared/wire-error";
import type { PtyFlow } from "./pty-flow";

const OUTPUT_CHUNK_BYTES = 4096;
/** One attach-screen message; far below the 1 MiB channel message cap. */
export const ATTACH_SCREEN_CHUNK_BYTES = 32 * 1024;
/** Latency of the output coalescing timer. */
const FLUSH_DELAY_MS = 8;

export function outputChunkEnd(data: string, maxBytes: number): number {
    let bytes = 0;
    let offset = 0;
    while (offset < data.length) {
        const codePoint = data.codePointAt(offset);
        if (codePoint === undefined) break;
        const width = codePoint > 0xffff ? 2 : 1;
        const byteWidth = codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : width === 2 ? 4 : 3;
        if (bytes + byteWidth > maxBytes) break;
        bytes += byteWidth;
        offset += width;
    }
    return offset;
}

export interface OutputPumpOptions {
    flow: PtyFlow;
    isClosed(): boolean;
    /** The pump cannot continue on its bound channel (a broken channel); the session closes. */
    onFatal(reason: WireError): void;
}

/** Output of one pty toward whichever channel is bound, with backpressure; unbound it drops data (the mirror keeps it). */
export class OutputPump {
    private channel: ServiceChannel | undefined;
    private pending = "";
    private timer: ReturnType<typeof setTimeout> | undefined;
    private running: { channel: ServiceChannel; done: Promise<void> } | undefined;
    private sentChunks = 0;
    private waitingForWritable = false;
    /** While true output accumulates in `pending` and is not sent (an attach is sending the screen first). */
    private holding = false;

    constructor(private readonly options: OutputPumpOptions) {}

    get bound(): boolean { return this.channel !== undefined; }

    /** True while an attach is sending the screen. */
    get holdingOutput(): boolean { return this.holding; }

    bind(channel: ServiceChannel, hold = false): void {
        this.channel = channel;
        this.holding = hold;
        if (hold) this.options.flow.hold("attach");
    }

    /** Without a channel the pump holds nothing back; only the mirror can still pause the pty. */
    unbind(): void {
        this.channel = undefined;
        this.pending = "";
        this.holding = false;
        this.waitingForWritable = false;
        this.clearTimer();
        this.options.flow.release("consumer");
        this.options.flow.release("channel");
        this.options.flow.release("attach");
    }

    clearTimer(): void {
        if (this.timer) clearTimeout(this.timer);
        this.timer = undefined;
    }

    /** The consumer's own `pause` / `resume` messages. */
    setConsumerPaused(paused: boolean): void {
        if (paused) { this.options.flow.hold("consumer"); return; }
        this.options.flow.release("consumer");
        this.resumeIfWritable();
    }

    push(data: string): void {
        if (!this.channel || !data) return;
        this.pending += data;
        if (this.holding) return;
        if (!this.channel.writable) this.options.flow.hold("channel");
        if (Buffer.byteLength(this.pending, "utf8") >= OUTPUT_CHUNK_BYTES) void this.flush();
        else if (!this.timer) this.timer = setTimeout(() => {
            this.timer = undefined; // a flush that already runs does not clear it
            void this.flush();
        }, FLUSH_DELAY_MS);
    }

    resumeIfWritable(): void {
        const channel = this.channel;
        if (!channel || this.options.isClosed()) return;
        if (!channel.writable) {
            this.options.flow.hold("channel");
            if (!this.waitingForWritable) {
                this.waitingForWritable = true;
                void channel.whenWritable().then(() => {
                    if (this.channel !== channel) return;
                    this.waitingForWritable = false;
                    this.resumeIfWritable();
                }, () => {
                    if (this.channel !== channel) return;
                    this.waitingForWritable = false;
                    this.options.onFatal({ code: "handler-closed", message: "Terminal output channel closed." });
                });
            }
        } else if (!this.pending) this.options.flow.release("channel");
    }

    /** Resolves when the pending output was sent, or cannot be; joins the flush that already runs for this channel. */
    flush(): Promise<void> {
        const channel = this.channel;
        if (!channel) return Promise.resolve();
        if (this.running?.channel === channel) return this.running.done;
        if (this.holding || this.options.isClosed() || !this.pending) return Promise.resolve();
        const running = { channel, done: Promise.resolve() };
        this.running = running;
        running.done = this.send(running);
        return running.done;
    }

    /** After the process ended: resolves when the channel took all output and can take one more message, or when the
     *  consumer took nothing for `stallMs`. */
    drain(stallMs: number): Promise<void> {
        const channel = this.channel;
        if (!channel) return Promise.resolve();
        return new Promise<void>((resolve) => {
            let seen = this.sentChunks;
            const done = (): void => { clearInterval(stall); resolve(); };
            const stall = setInterval(() => {
                if (this.sentChunks === seen) done();
                else seen = this.sentChunks;
            }, stallMs);
            // A closed or replaced channel rejects, which also ends the wait.
            void this.flush().then(() => channel.whenWritable()).then(done, done);
        });
    }

    private async send(running: { channel: ServiceChannel }): Promise<void> {
        const { channel } = running;
        this.clearTimer();
        try {
            while (this.pending && this.channel === channel && !this.options.isClosed()) {
                if (!channel.writable) {
                    this.options.flow.hold("channel");
                    await channel.whenWritable();
                    continue;
                }
                const end = outputChunkEnd(this.pending, OUTPUT_CHUNK_BYTES);
                if (!end) break;
                channel.send({ type: "output", data: this.pending.slice(0, end) });
                this.sentChunks++;
                this.pending = this.pending.slice(end);
                if (!channel.writable) {
                    this.options.flow.hold("channel");
                    await channel.whenWritable();
                }
            }
            this.resumeIfWritable();
        } catch {
            if (this.channel === channel && !this.options.isClosed()) this.options.onFatal({ code: "handler-closed", message: "Terminal output channel closed." });
        } finally { if (this.running === running) this.running = undefined; }
    }

    /** Sends the serialized screen as ordinary output chunks, then releases the output held meanwhile. */
    async sendScreen(screen: string): Promise<void> {
        const channel = this.channel;
        if (!channel) return;
        try {
            let offset = 0;
            while (offset < screen.length) {
                if (this.channel !== channel || this.options.isClosed()) return;
                if (!channel.writable) await channel.whenWritable();
                const end = outputChunkEnd(screen.slice(offset, offset + ATTACH_SCREEN_CHUNK_BYTES), ATTACH_SCREEN_CHUNK_BYTES);
                if (!end) break;
                channel.send({ type: "output", data: screen.slice(offset, offset + end) });
                offset += end;
            }
        } catch { return; /* The channel ended; its close listener decides the session's fate. */ }
        if (this.channel !== channel) return;
        this.holding = false;
        this.options.flow.release("attach");
        void this.flush();
    }
}
