import { loadAudioWorklet } from "./audio-worklet-loader";

const FULL_SAMPLE_RATE = 48_000;
const CHUNK_FRAMES = 9_600;
/** Chunks (200 ms each) the worklet may have in flight before it drops audio: rides out a 5 s stall of this window. */
const MAX_PENDING_CHUNKS = 25;
// The worklet builds whole s16le stereo chunks, so a busy main thread never has to keep up with single render quanta.
const WORKLET_SOURCE = `class PersephoneFullProcessor extends AudioWorkletProcessor {
    constructor() {
        super(); this.flushRequested = false; this.pending = 0; this.next = -1; this.reset();
        this.port.onmessage = ({ data }) => { if (data?.type === "flush") this.flushRequested = true; else if (data?.type === "ack") this.pending = Math.max(0, this.pending - 1); };
    }
    reset() { this.chunk = new Int16Array(${CHUNK_FRAMES * 2}); this.filled = 0; this.frame = 0; }
    emit() {
        if (this.filled && this.pending < ${MAX_PENDING_CHUNKS}) {
            const data = this.filled * 2 === this.chunk.length ? this.chunk : this.chunk.slice(0, this.filled * 2);
            this.pending++; this.port.postMessage({ type: "chunk", data: data.buffer, frame: this.frame }, [data.buffer]);
        }
        this.reset();
    }
    write(left, right, frame) {
        if (!this.filled) this.frame = frame;
        this.chunk[this.filled * 2] = left; this.chunk[this.filled * 2 + 1] = right;
        if (++this.filled === ${CHUNK_FRAMES}) this.emit();
    }
    process(inputs) {
        const left = inputs[0]?.[0], right = inputs[0]?.[1] ?? left;
        const pcm = (value) => { const v = Math.max(-1, Math.min(1, value)); return v < 0 ? v * 0x8000 : v * 0x7fff; };
        // Chromium can skip a few quanta right after the node starts (512 frames in about a quarter of starts). Short skips
        // become silence, so every sample keeps its place; a longer one ends the chunk and shows as a gap in time.
        const skipped = this.next < 0 ? 0 : currentFrame - this.next;
        if (skipped > 0 && skipped < ${CHUNK_FRAMES}) for (let i = 0; i < skipped; i++) this.write(0, 0, this.next + i);
        else if (skipped) this.emit();
        // No connected input means silence; it is still written so the timeline keeps running.
        for (let i = 0; i < 128; i++) this.write(left ? pcm(left[i]) : 0, left ? pcm(right[i]) : 0, currentFrame + i);
        this.next = currentFrame + 128;
        if (this.flushRequested) { this.emit(); this.port.postMessage({ type: "flushed" }); return false; }
        return true;
    }
}
registerProcessor("persephone-full-capture", PersephoneFullProcessor);`;

type WorkletMessage = { type: "chunk"; data: ArrayBuffer; frame: number } | { type: "flushed" };

/**
 * The 48 kHz context all full-quality sources share, and its mapping to the window's clock. The mapping is fixed once,
 * so sources stay sample-aligned with each other however long they run; dropped audio is a jump in frame numbers.
 */
export class StereoCaptureClock {
    public readonly context = new AudioContext({ sampleRate: FULL_SAMPLE_RATE });
    private originMs: number | undefined;

    public timeOf(frame: number): number {
        this.originMs ??= this.measureOrigin();
        return this.originMs + frame * 1000 / FULL_SAMPLE_RATE;
    }

    public async close(): Promise<void> {
        await this.context.close().catch(() => {});
    }

    private measureOrigin(): number {
        const timestamp = this.context.getOutputTimestamp();
        const performanceTime = Number(timestamp.performanceTime), contextTime = Number(timestamp.contextTime);
        // Both are zero until the output has started.
        return performanceTime > 0 && contextTime > 0
            ? performanceTime - contextTime * 1000
            : performance.now() - this.context.currentTime * 1000;
    }
}

/** Captures one stream as unfiltered 48 kHz stereo s16le chunks. Owns the stream: `stop()` ends its tracks. */
export class StereoPcmCapture {
    private stream: MediaStream | undefined;
    private source: MediaStreamAudioSourceNode | undefined;
    private node: AudioWorkletNode | undefined;
    private stopped = false;
    private flushResolve: (() => void) | undefined;

    public constructor(private readonly clock: StereoCaptureClock) {}

    public async start(stream: MediaStream, onChunk: (data: ArrayBuffer, captureTimeMs: number) => void): Promise<void> {
        const { context } = this.clock;
        this.stream = stream;
        try {
            if (!this.stopped) {
                await loadAudioWorklet(context, WORKLET_SOURCE);
                await context.resume();
            }
        } catch (error) {
            // `stop()` may already have run, without this stream; nobody else would end it.
            stream.getTracks().forEach((track) => track.stop());
            throw error;
        }
        if (this.stopped) {
            stream.getTracks().forEach((track) => track.stop());
            return;
        }
        this.source = context.createMediaStreamSource(stream);
        // The node never writes its output, so connecting it to the destination only keeps it running, silently.
        this.node = new AudioWorkletNode(context, "persephone-full-capture", { numberOfInputs: 1, numberOfOutputs: 1 });
        this.node.port.onmessage = ({ data }: MessageEvent<WorkletMessage>): void => {
            if (data.type === "flushed") { this.flushResolve?.(); return; }
            if (this.stopped) return;
            this.node?.port.postMessage({ type: "ack" });
            onChunk(data.data, this.clock.timeOf(data.frame));
        };
        this.source.connect(this.node);
        this.node.connect(context.destination);
    }

    public async flush(): Promise<void> {
        if (!this.node || this.stopped) return;
        await new Promise<void>((resolve) => {
            const finish = (): void => { clearTimeout(timer); this.flushResolve = undefined; resolve(); };
            const timer = setTimeout(finish, 150);
            this.flushResolve = finish;
            this.node?.port.postMessage({ type: "flush" });
        });
    }

    public async stop(): Promise<void> {
        if (this.stopped) return;
        this.stopped = true;
        this.node?.port.close();
        this.source?.disconnect();
        this.node?.disconnect();
        this.stream?.getTracks().forEach((track) => track.stop());
        this.source = undefined;
        this.node = undefined;
        this.stream = undefined;
    }
}
