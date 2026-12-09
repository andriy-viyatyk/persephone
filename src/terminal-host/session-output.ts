import type { ServiceChannel } from "../shared/service-channel";
import type { WireError } from "../shared/wire-error";
import type { IPty } from "./session-types";

const MAX_PENDING_BYTES = 1024 * 1024;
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
    pty(): IPty | undefined;
    isClosed(): boolean;
    /** The pump cannot continue on its bound channel (backpressure overflow or a broken channel); the session closes. */
    onFatal(reason: WireError): void;
}

/** Output of one pty toward whichever channel is bound, with backpressure; unbound it drops data (the mirror keeps it). */
export class OutputPump {
    private channel: ServiceChannel | undefined;
    private pending = "";
    private timer: ReturnType<typeof setTimeout> | undefined;
    private flushing = false;
    private consumerPaused = false;
    private waitingForWritable = false;
    /** While true output accumulates in `pending` and is not sent (an attach is sending the screen first). */
    private holding = false;

    constructor(private readonly options: OutputPumpOptions) {}

    get bound(): boolean { return this.channel !== undefined; }

    bind(channel: ServiceChannel, hold = false): void {
        this.channel = channel;
        this.holding = hold;
    }

    /** The pty keeps flowing while unbound. */
    unbind(): void {
        this.channel = undefined;
        this.pending = "";
        this.holding = false;
        this.consumerPaused = false;
        this.waitingForWritable = false;
        this.clearTimer();
        this.options.pty()?.resume();
    }

    clearTimer(): void {
        if (this.timer) clearTimeout(this.timer);
        this.timer = undefined;
    }

    setConsumerPaused(paused: boolean): void { this.consumerPaused = paused; }

    push(data: string): void {
        if (!this.channel || !data) return;
        this.pending += data;
        const bytes = Buffer.byteLength(this.pending, "utf8");
        if (bytes > MAX_PENDING_BYTES) { this.overflow(); return; }
        if (this.holding) return;
        if (!this.channel.writable) this.options.pty()?.pause();
        if (bytes >= OUTPUT_CHUNK_BYTES) void this.flush();
        else if (!this.timer) this.timer = setTimeout(() => void this.flush(), FLUSH_DELAY_MS);
    }

    resumeIfWritable(): void {
        const channel = this.channel;
        if (!channel || this.consumerPaused || this.options.isClosed()) return;
        if (!channel.writable) {
            this.options.pty()?.pause();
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
        } else if (!this.pending) this.options.pty()?.resume();
    }

    async flush(): Promise<void> {
        const channel = this.channel;
        if (!channel || this.flushing || this.holding || this.options.isClosed() || !this.pending) return;
        this.flushing = true;
        this.clearTimer();
        try {
            while (this.pending && this.channel === channel && !this.options.isClosed()) {
                if (!channel.writable) {
                    this.options.pty()?.pause();
                    if (Buffer.byteLength(this.pending, "utf8") > MAX_PENDING_BYTES) throw new Error("channel-backpressure");
                    await channel.whenWritable();
                    continue;
                }
                const end = outputChunkEnd(this.pending, OUTPUT_CHUNK_BYTES);
                if (!end) break;
                channel.send({ type: "output", data: this.pending.slice(0, end) });
                this.pending = this.pending.slice(end);
                if (!channel.writable) {
                    this.options.pty()?.pause();
                    await channel.whenWritable();
                }
            }
            this.resumeIfWritable();
        } catch (error) {
            if (this.channel === channel && !this.options.isClosed()) {
                if (error instanceof Error && error.message.includes("channel-backpressure")) this.overflow();
                else this.options.onFatal({ code: "handler-closed", message: "Terminal output channel closed." });
            }
        } finally { this.flushing = false; }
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
        void this.flush();
    }

    private overflow(): void {
        this.options.onFatal({ code: "channel-backpressure", message: "Terminal output exceeded the channel buffer." });
    }
}
