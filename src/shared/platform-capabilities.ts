import { EditorId } from "./editor-ids";
import { PLATFORM_AUDIO_CAPABILITY_ID, PLATFORM_CAPABILITY_IDS, PLATFORM_TERMINAL_CAPABILITY_ID } from "./capability-constants";
import type { CapabilityMethod } from "./capability-contract";
import { getPlatformFeature } from "./platform-features";
const computerCaptureFeature = getPlatformFeature("audio.computerCapture");
const computerCancellationFeature = getPlatformFeature("audio.computerCancellation");
const computerCaptureAvailability = computerCaptureFeature.available ? "Computer audio capture is available on this platform." : "reason" in computerCaptureFeature ? computerCaptureFeature.reason : "";
const computerCancellationAvailability = computerCancellationFeature.available ? "Computer-audio cancellation is available on this platform." : "reason" in computerCancellationFeature ? computerCancellationFeature.reason : "";
/** Built-in capability metadata in editor registration order. */
export const PLATFORM_CAPABILITIES = [
    { editorId: EditorId.monaco, id: PLATFORM_CAPABILITY_IDS.textOpen, version: 1, priority: 50 },
    { editorId: EditorId.gridJson, id: PLATFORM_CAPABILITY_IDS.contentView, representation: "grid", version: 1, priority: 50 },
    { editorId: EditorId.logView, id: PLATFORM_CAPABILITY_IDS.contentView, representation: "log", version: 1, priority: 50 },
    { editorId: EditorId.mdView, id: PLATFORM_CAPABILITY_IDS.contentView, representation: "markdown", version: 1, priority: 50 },
    { editorId: EditorId.svgView, id: PLATFORM_CAPABILITY_IDS.contentView, representation: "svg", version: 1, priority: 50 },
    { editorId: EditorId.htmlView, id: PLATFORM_CAPABILITY_IDS.contentView, representation: "html", version: 1, priority: 50 },
    { editorId: EditorId.mermaidView, id: PLATFORM_CAPABILITY_IDS.contentView, representation: "mermaid", version: 1, priority: 50 },
] as const;

/** The main-process component that runs a capability's `call` and `channel` methods. */
export type CapabilityBackendKind = "board-service" | "audio" | "terminal";

export interface PlatformBackendCapability {
    id: string;
    version: number;
    priority: number;
    handlerKey: string;
    title: string;
    backend: CapabilityBackendKind;
    methods: Record<string, CapabilityMethod>;
}

/** Moved verbatim from `capability-registry.ts`. */
export const PLATFORM_AUDIO_METHODS: Record<string, CapabilityMethod> = {
    muteApp: { kind: "channel", summary: "Mute app playback while a board listens.", args: [], returns: "MuteLease", timeoutMs: 15000, agent: false },
    devices: { kind: "call", summary: "List available microphone inputs.", args: [],
        returns: "{ deviceId: string; label: string; isDefault: boolean }[]", timeoutMs: 10000, agent: false },
    capture: { kind: "channel", summary: `Board-only streaming: capture shared PCM. ${computerCaptureAvailability} ${computerCancellationAvailability}`,
        args: [{ name: "open", type: '{ source: "microphone" | "computer"; deviceId?: string; echoCancel?: boolean; processing?: "default" | "raw"; cancelComputerAudio?: boolean }' }],
        returns: "CapabilityChannel", timeoutMs: 15000, agent: true },
    play: { kind: "channel", summary: "Board-only streaming: play mono PCM.",
        args: [{ name: "open", type: "{ sampleRate: number }" }],
        returns: "CapabilityChannel", timeoutMs: 15000, agent: true },
};

export const PLATFORM_TERMINAL_METHODS: Record<string, CapabilityMethod> = {
    open: { kind: "channel", summary: "Open a local pseudo-terminal.", args: [{ name: "open", type: "TerminalOpenOptions" }], returns: "CapabilityChannel", timeoutMs: 15000, agent: false, resumable: true },
    shells: { kind: "call", summary: "List available local shells.", args: [], returns: "{ shells: { id: string; label: string }[]; defaultId: string }", timeoutMs: 10000, agent: false },
    sessions: { kind: "call", summary: "List this page's terminal sessions that are still running or ended while the page was away.", args: [],
        returns: "{ sessions: TerminalSessionSummary[] }", timeoutMs: 10000, agent: false },
    attach: { kind: "channel", summary: "Re-attach a kept terminal session; the channel replays the screen, then streams like open.",
        args: [{ name: "options", type: "{ sessionId: string; cols: number; rows: number }" }], returns: "CapabilityChannel", timeoutMs: 15000, agent: false, resumable: true },
};

/** Platform capabilities served by a main-process backend rather than the renderer or a board. */
export const PLATFORM_BACKEND_CAPABILITIES: readonly PlatformBackendCapability[] = [
    { id: PLATFORM_AUDIO_CAPABILITY_ID, version: 1, priority: 50, handlerKey: "audio",
        // eslint-disable-next-line vanilla-view/no-hardcoded-ui-strings -- Protocol metadata requires the stable platform provider title.
        title: "Audio", backend: "audio", methods: PLATFORM_AUDIO_METHODS },
    { id: PLATFORM_TERMINAL_CAPABILITY_ID, version: 1, priority: 50, handlerKey: "terminal",
        // eslint-disable-next-line vanilla-view/no-hardcoded-ui-strings -- Protocol metadata requires the stable platform provider title.
        title: "Terminal", backend: "terminal", methods: PLATFORM_TERMINAL_METHODS },
];
