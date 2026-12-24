import { ARM_CHANNEL, AUDIO_SETTINGS_GET, AUDIO_STATUS, CLEAR_CHANNEL } from "../../ipc/audio-channels";
import type { AudioProcessingMode } from "../../ipc/audio-channels";
import { SerialQueue } from "../../shared/serial-queue";
import type { ServiceChannel } from "../../shared/service-channel";
import { errMessage } from "../../shared/utils";
import type { CapabilityErrorCode } from "../../shared/capability-constants";
import { ComputerAudioGate } from "./dsp/ComputerAudioGate";
import { PcmAudioCapture } from "./dsp/PcmAudioCapture";
import { StereoCaptureClock, StereoPcmCapture } from "./dsp/StereoPcmCapture";
import { microphoneDeviceId, resolveMicrophoneDevice } from "./dsp/microphone-device";
import type { LoopbackLease } from "./dsp/LoopbackReference";
import { MICROPHONE_TUNING, type MicrophoneCleaningOptions, type MicrophoneNotch } from "../../shared/microphone-cleaning-types";
import { featureUnavailableReason } from "../../shared/platform-features";

export interface CaptureOptions {
    source: "microphone" | "computer";
    quality?: "speech" | "full";
    deviceId?: string;
    echoCancel?: boolean;
    processing?: "default" | "raw";
    cancelComputerAudio?: boolean;
}

export interface SettingsSnapshot { enabled: boolean; attenuationDb: number; notches: Record<string, MicrophoneNotch> }
export interface CaptureConsumer {
    channelId: string;
    channel: ServiceChannel;
    closed: boolean;
    queue: unknown[];
    draining: boolean;
    isClosed(): boolean;
}
interface SharedSource {
    key: string;
    source: CaptureOptions["source"];
    capture: PcmAudioCapture | StereoPcmCapture;
    subscribers: Set<CaptureConsumer>;
    referenceLeases: Set<symbol>;
    gate?: ComputerAudioGate;
    starting: Promise<void>;
    active: boolean;
    options: CaptureOptions;
    restarting?: Promise<void>;
    cleaning?: MicrophoneCleaningOptions;
    stream?: MediaStream;
    restartPending?: boolean;
    unwatchTrack?: () => void;
}
interface CaptureSourcePoolOptions {
    invoke(channel: string, ...args: unknown[]): Promise<unknown>;
    send(channel: string, value: unknown): void;
    mediaDevices: MediaDevices;
    sharedContext: AudioContext;
    epoch: number;
    publishCaptureCount(count: number): void;
}
const DEVICE_CHANGE_DEBOUNCE_MS = 300;
const CAPTURE_QUEUE_LIMIT = 32;
const CAPTURE_SAMPLE_RATE = 16_000;

/** What a failure to open a source means for the consumer (capability error codes). */
function openFailure(error: unknown, source: CaptureOptions["source"]): { code: CapabilityErrorCode; message: string } {
    const { name, code } = (error ?? {}) as { name?: unknown; code?: unknown };
    if (name === "NotAllowedError" || name === "SecurityError" || code === "permission-denied" || errMessage(error, "").includes("permission-denied")) {
        return { code: "permission-denied", message: errMessage(error, "Audio access was denied.") };
    }
    if (name === "OverconstrainedError") return { code: "no-handler", message: "The selected microphone is not available." };
    if (name === "NotFoundError") {
        return { code: "no-handler", message: source === "microphone" ? "No microphone was found." : "No computer audio source was found." };
    }
    return { code: "handler-closed", message: errMessage(error, "Audio capture failed.") };
}

/** Owns shared microphone and computer audio captures for this audio window. */
export class CaptureSourcePool {
    private readonly sources = new Map<string, SharedSource>();
    private readonly streamQueue = new SerialQueue();
    private readonly settingsReady: Promise<void>;
    private microphoneSettings: SettingsSnapshot = { enabled: true, attenuationDb: MICROPHONE_TUNING.attenuationDb, notches: {} };
    private deviceChangeTimer: ReturnType<typeof setTimeout> | undefined;
    /** Shared by all full-quality sources; exists only while one of them does. */
    private fullClock: StereoCaptureClock | undefined;
    public constructor(private readonly options: CaptureSourcePoolOptions) {
        this.settingsReady = options.invoke(AUDIO_SETTINGS_GET).then((value: unknown) => {
            if (value) this.microphoneSettings = value as SettingsSnapshot;
        }).catch(() => {});
        options.mediaDevices.addEventListener("devicechange", this.handleDeviceChange);
    }
    public updateSettings(value: SettingsSnapshot): void {
        this.microphoneSettings = value;
        for (const source of this.sources.values()) {
            if (source.source !== "microphone" || source.options.quality === "full" || source.options.processing === "raw") continue;
            if (source.restarting) { source.restartPending = true; continue; }
            if (!source.stream || (!source.options.cancelComputerAudio && source.cleaning?.enabled !== value.enabled)) {
                void this.restartSource(source);
                continue;
            }
            source.cleaning = this.cleaningOptions(source.stream);
            if (source.capture instanceof PcmAudioCapture) source.capture.updateCleaning(source.cleaning);
        }
    }
    public retryMicrophones(): void {
        for (const source of this.sources.values()) {
            if (source.source === "microphone" && source.options.quality !== "full" && source.options.processing !== "raw") void this.restartSource(source);
        }
    }
    public async enumerateDevices(): Promise<MediaDeviceInfo[]> {
        return this.streamQueue.run(async () => {
            try {
                await this.options.invoke(ARM_CHANNEL, "microphone");
                return await this.options.mediaDevices.enumerateDevices();
            } finally {
                await this.options.invoke(CLEAR_CHANNEL).catch(() => {});
            }
        });
    }
    public async attach(consumer: CaptureConsumer, captureOptions: CaptureOptions): Promise<void> {
        // The lease holds the source while this consumer waits, so another consumer leaving cannot stop it.
        const lease = Symbol("capture consumer");
        let source: SharedSource;
        try {
            source = await this.acquireSource(captureOptions, lease);
            while (source.restarting) await source.restarting;
        }
        catch (error) {
            if (!consumer.isClosed()) {
                const { code, message } = openFailure(error, captureOptions.source);
                try { consumer.channel.send({ type: "error", epoch: this.options.epoch, code, message }); }
                catch { /* Caller may have closed while capture permission was pending. */ }
                consumer.channel.close({ code, message });
            }
            return;
        }
        source.referenceLeases.delete(lease);
        const disconnected = !source.active
            || (source.source === "microphone" && source.stream?.getAudioTracks()[0]?.readyState !== "live");
        if (disconnected && !consumer.isClosed()) {
            consumer.channel.close({ code: "handler-closed", message: source.source === "microphone" ? "Microphone disconnected." : "Computer audio capture stopped." });
        }
        if (disconnected || consumer.isClosed()) { await this.releaseSource(source); return; }
        source.subscribers.add(consumer);
    }
    public detach(channelId: string): void {
        for (const source of this.sources.values()) {
            const consumer = [...source.subscribers].find((entry) => entry.channelId === channelId);
            if (!consumer) continue;
            source.subscribers.delete(consumer);
            consumer.queue.length = 0;
            void this.releaseSource(source);
        }
    }
    public stopAll(): void {
        this.options.mediaDevices.removeEventListener("devicechange", this.handleDeviceChange);
        clearTimeout(this.deviceChangeTimer);
        const sources = [...this.sources.values()];
        this.sources.clear();
        for (const source of sources) {
            source.unwatchTrack?.();
            void source.capture.stop();
        }
        void this.closeFullClockIfUnused();
        this.options.publishCaptureCount(0);
    }
    private readonly handleDeviceChange = (): void => {
        clearTimeout(this.deviceChangeTimer);
        this.deviceChangeTimer = setTimeout(() => {
            for (const source of this.sources.values()) {
                if (source.source === "computer" || (source.source === "microphone" && !source.options.deviceId && source.options.processing !== "raw")) {
                    void this.restartSource(source);
                }
            }
        }, DEVICE_CHANGE_DEBOUNCE_MS);
    };
    private cleaningOptions(stream: MediaStream): MicrophoneCleaningOptions {
        const id = microphoneDeviceId(stream);
        return { enabled: this.microphoneSettings.enabled, attenuationDb: this.microphoneSettings.attenuationDb,
            notch: id ? this.microphoneSettings.notches[id] : undefined };
    }
    private sourceKey(options: CaptureOptions): string {
        if (options.quality === "full") return `full\u0000${options.source}\u0000${options.deviceId ?? "default"}`;
        return options.source === "computer"
            ? "computer\u0000default\u0000na"
            : `microphone\u0000${options.deviceId ?? "default"}\u0000${options.processing ?? "default"}\u0000${options.processing === "raw" ? false : options.echoCancel ?? true}\u0000${options.cancelComputerAudio ?? false}`;
    }
    private publishCaptureCount(): void {
        this.options.publishCaptureCount([...this.sources.values()].filter((source) => source.active).length);
    }
    private publishChunk(source: SharedSource, data: ArrayBuffer, timeMs: number): void {
        const full = source.options.quality === "full";
        const chunk = { type: "chunk", epoch: this.options.epoch, timeMs,
            sampleRate: full ? 48_000 : CAPTURE_SAMPLE_RATE, ...(full ? { channels: 2 } : {}), data };
        for (const consumer of source.subscribers) {
            if (consumer.isClosed()) continue;
            if (consumer.queue.length >= CAPTURE_QUEUE_LIMIT) {
                consumer.channel.close({ code: "channel-backpressure", message: "Audio consumer is too slow." });
                continue;
            }
            consumer.queue.push(chunk);
            void this.drain(consumer);
        }
    }
    private async drain(consumer: CaptureConsumer): Promise<void> {
        if (consumer.draining || consumer.isClosed()) return;
        consumer.draining = true;
        try {
            while (consumer.queue.length && !consumer.isClosed()) {
                if (!consumer.channel.writable) await consumer.channel.whenWritable();
                consumer.channel.send(consumer.queue.shift());
            }
        } catch (error) {
            consumer.channel.close({ code: "channel-backpressure", message: errMessage(error, "Audio consumer is too slow.") });
        } finally {
            consumer.draining = false;
            if (consumer.queue.length && !consumer.isClosed()) void this.drain(consumer);
        }
    }
    private onCaptureChunk(source: SharedSource, data: ArrayBuffer, timeMs: number): void {
        if (source.options.quality === "full") { this.publishChunk(source, data, timeMs); return; }
        if (source.source === "microphone") { this.publishChunk(source, data, timeMs); return; }
        for (const gated of source.gate?.push({ data, time: timeMs }) ?? []) this.publishChunk(source, gated.chunk.data, gated.chunk.time);
    }
    private reportSourceStatus(source: SharedSource, mode: AudioProcessingMode, reason: string): void {
        this.options.send(AUDIO_STATUS, { mode, reason });
        if (mode === "failed") for (const consumer of [...source.subscribers]) consumer.channel.close({ code: "handler-closed", message: reason });
    }
    private requestStream(options: CaptureOptions): Promise<MediaStream> {
        return this.streamQueue.run(() => this.requestStreamNow(options));
    }
    private async requestStreamNow(options: CaptureOptions): Promise<MediaStream> {
        try {
            await this.options.invoke(ARM_CHANNEL, options.source);
            if (options.source === "microphone") {
                if (options.quality === "full") {
                    return await this.options.mediaDevices.getUserMedia({ audio: {
                        channelCount: 2, noiseSuppression: false, autoGainControl: false, echoCancellation: false,
                        ...(options.deviceId ? { deviceId: { exact: options.deviceId } } : {}),
                    } });
                }
                return await this.options.mediaDevices.getUserMedia({ audio: {
                    channelCount: 1,
                    noiseSuppression: options.processing === "raw" ? false : !(this.microphoneSettings.enabled || options.cancelComputerAudio),
                    autoGainControl: options.processing !== "raw",
                    echoCancellation: options.processing === "raw" || options.cancelComputerAudio ? false : options.echoCancel ?? true,
                    ...(options.deviceId ? { deviceId: { exact: options.deviceId } } : {}),
                } });
            }
            const unavailableReason = featureUnavailableReason("audio.computerCapture");
            if (unavailableReason !== undefined) throw new Error(unavailableReason);
            const stream = await this.options.mediaDevices.getDisplayMedia(options.quality === "full"
                ? { audio: { channelCount: 2, noiseSuppression: false, autoGainControl: false, echoCancellation: false }, video: true }
                : { audio: true, video: true });
            stream.getVideoTracks().forEach((track) => track.stop());
            if (!stream.getAudioTracks().length) {
                stream.getTracks().forEach((track) => track.stop());
                throw new Error("Windows did not provide an audio track.");
            }
            return stream;
        } finally {
            await this.options.invoke(CLEAR_CHANNEL).catch(() => {});
        }
    }
    private async acquireSource(options: CaptureOptions, reservation?: symbol): Promise<SharedSource> {
        await this.settingsReady;
        const key = this.sourceKey(options);
        const existing = this.sources.get(key);
        if (existing) {
            if (reservation) existing.referenceLeases.add(reservation);
            try { await existing.starting; }
            catch (error) { if (reservation) existing.referenceLeases.delete(reservation); throw error; }
            return existing;
        }
        const source: SharedSource = {
            key, source: options.source, capture: this.createCapture(options), subscribers: new Set(), referenceLeases: new Set(),
            ...(options.source === "computer" && options.quality !== "full" ? { gate: new ComputerAudioGate() } : {}),
            starting: Promise.resolve(), active: false, options,
        };
        if (reservation) source.referenceLeases.add(reservation);
        this.sources.set(key, source);
        source.starting = (async () => {
            const stream = await this.requestStream(options);
            if (options.source === "microphone") await resolveMicrophoneDevice(stream, () => this.enumerateDevices());
            source.stream = stream;
            source.cleaning = options.quality !== "full" && options.source === "microphone" && options.processing !== "raw" ? this.cleaningOptions(stream) : undefined;
            try {
                await this.startCapture(source, stream);
                // Not when the microphone was lost while the capture started (dropLostSource).
                if (this.sources.get(key) === source) {
                    source.active = true;
                    this.publishCaptureCount();
                }
            } catch (error) {
                await source.capture.stop();
                stream.getTracks().forEach((track) => track.stop());
                throw error;
            }
        })();
        try { await source.starting; return source; }
        catch (error) {
            if (this.sources.get(key) === source) this.sources.delete(key);
            if (options.quality === "full") await this.closeFullClockIfUnused();
            this.publishCaptureCount();
            throw error;
        }
    }
    private async restartSource(source: SharedSource): Promise<void> {
        if (source.restarting) { source.restartPending = true; await source.restarting; return; }
        source.restarting = (async () => {
            await source.starting;
            if (this.sources.get(source.key) !== source) return;
            if (source.source === "microphone") this.options.send(AUDIO_STATUS, { mode: "restart", reason: "" });
            await source.capture.flush();
            await source.capture.stop();
            if (this.sources.get(source.key) !== source) return;
            const stream = await this.requestStream(source.options);
            if (this.sources.get(source.key) !== source) { stream.getTracks().forEach((track) => track.stop()); return; }
            source.capture = this.createCapture(source.options);
            if (source.source === "microphone") await resolveMicrophoneDevice(stream, () => this.enumerateDevices());
            source.stream = stream;
            source.cleaning = source.options.quality !== "full" && source.source === "microphone" ? this.cleaningOptions(stream) : undefined;
            if (source.gate) source.gate = new ComputerAudioGate();
            await this.startCapture(source, stream);
        })().catch(async (error: unknown) => {
            await source.capture.stop();
            source.active = false;
            this.publishCaptureCount();
            for (const consumer of source.subscribers) consumer.channel.close({ code: "handler-closed", message: errMessage(error, "Microphone restart failed.") });
        }).finally(() => {
            source.restarting = undefined;
            if (source.restartPending && this.sources.get(source.key) === source) { source.restartPending = false; void this.restartSource(source); }
        });
        await source.restarting;
    }
    /** The one watch of a source's track. A replaced stream drops its listener; our own track.stop() fires no `ended`. */
    private watchTrackEnd(source: SharedSource, stream: MediaStream): void {
        source.unwatchTrack?.();
        const track = stream.getAudioTracks()[0];
        if (!track) return;
        const ended = (): void => {
            if (this.sources.get(source.key) !== source || source.stream !== stream) return;
            // Computer audio reopens (Windows ends it when the default speakers change); a microphone source ends.
            if (source.source === "computer") void this.restartSource(source);
            else this.dropLostSource(source);
        };
        track.addEventListener("ended", ended, { once: true });
        source.unwatchTrack = () => track.removeEventListener("ended", ended);
        // Ended while the capture was starting: no event follows.
        if (source.source === "microphone" && track.readyState === "ended") ended();
    }
    /** A source whose microphone ended: its consumers are closed and a later consumer opens a new stream. */
    private dropLostSource(source: SharedSource): void {
        source.unwatchTrack?.();
        source.active = false;
        // Out of the map first: detach() of the closing consumers does not see this source.
        this.sources.delete(source.key);
        this.publishCaptureCount();
        for (const consumer of [...source.subscribers]) consumer.channel.close({ code: "handler-closed", message: "Microphone disconnected." });
        source.subscribers.clear();
        void source.capture.stop().then(() => source.options.quality === "full" ? this.closeFullClockIfUnused() : undefined);
    }
    private createCapture(options: CaptureOptions): PcmAudioCapture | StereoPcmCapture {
        if (options.quality !== "full") return new PcmAudioCapture();
        this.fullClock ??= new StereoCaptureClock();
        return new StereoPcmCapture(this.fullClock);
    }
    private async startCapture(source: SharedSource, stream: MediaStream): Promise<void> {
        const onChunk = (data: ArrayBuffer, timeMs: number): void => this.onCaptureChunk(source, data, timeMs);
        if (source.capture instanceof StereoPcmCapture) {
            await source.capture.start(stream, onChunk);
        } else {
            await source.capture.start({ stream, onChunk, onLevel: () => undefined,
                sharedContext: this.options.sharedContext, cleaning: source.cleaning,
                onStatus: (mode, reason) => this.reportSourceStatus(source, mode, reason),
                referenceAcquire: source.options.cancelComputerAudio ? () => this.acquireReference() : undefined, ownsStream: true });
        }
        this.watchTrackEnd(source, stream);
    }
    private async closeFullClockIfUnused(): Promise<void> {
        if ([...this.sources.values()].some((entry) => entry.options.quality === "full")) return;
        const clock = this.fullClock;
        this.fullClock = undefined;
        await clock?.close();
    }
    private async releaseSource(source: SharedSource): Promise<void> {
        if (source.subscribers.size || source.referenceLeases.size) return;
        if (this.sources.get(source.key) === source) this.sources.delete(source.key);
        await source.starting.catch(() => {});
        source.unwatchTrack?.();
        await source.capture.stop();
        source.active = false;
        this.publishCaptureCount();
        if (source.options.quality === "full") await this.closeFullClockIfUnused();
    }
    private async acquireReference(): Promise<LoopbackLease> {
        const token = Symbol("loopback reference");
        const source = await this.acquireSource({ source: "computer" }, token);
        if (source.stream?.getAudioTracks()[0]?.readyState !== "live") {
            source.referenceLeases.delete(token);
            void this.releaseSource(source);
            throw new Error("Computer audio is unavailable");
        }
        let released = false;
        return {
            context: this.options.sharedContext,
            subscribe: (callback, ended) => {
                const unsubscribe = source.capture instanceof PcmAudioCapture ? source.capture.subscribeRaw(callback) : () => {};
                const track = source.stream?.getAudioTracks()[0];
                track?.addEventListener("ended", ended);
                return () => { unsubscribe(); track?.removeEventListener("ended", ended); };
            },
            release: () => {
                if (released) return;
                released = true;
                source.referenceLeases.delete(token);
                void this.releaseSource(source);
            },
        };
    }
}
