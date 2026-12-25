import { ElementEditorFacade } from "./ElementEditorFacade";
import type { IVideoEditor } from "../../api/types/video-editor";
import type { IAiMember, IAiVisible, IAiVisionDescriptor } from "ai-vision";
import type { VideoEditor } from "../../editors/video/VideoEditor";

const VIDEO_ELEMENTS = [
    { name: "video-url-input", purpose: "URL, local path or cURL input.", where: "Video toolbar, top" },
    { name: "video-open-vlc", purpose: "Open in VLC (when playback fails).", where: "below the player" },
] as const;

const VIDEO_EDITOR_MEMBERS: readonly IAiMember[] = [
    { name: "source", kind: "property", summary: "Submitted URL or path, or undefined." },
    { name: "format", kind: "property", summary: "\"mp4\" | \"m3u8\" | \"audio\"." },
    { name: "playerState", kind: "property", summary: "\"stopped\" | \"loading\" | \"playing\" | \"paused\" | \"unsupported format\" | \"error\"." },
    { name: "pageMuted", kind: "property", summary: "Session mute state (see toggleMute)." },
    { name: "mediaMounted", kind: "property", summary: "Whether a media element is mounted; the live properties below need it." },
    { name: "duration", kind: "property", summary: "Duration in seconds; undefined until finite metadata." },
    { name: "currentTime", kind: "property", summary: "Current time in seconds." },
    { name: "paused", kind: "property", summary: "Whether the media is paused." },
    { name: "volume", kind: "property", summary: "Volume 0..1." },
    { name: "muted", kind: "property", summary: "Whether the media element is muted." },
    { name: "playbackRate", kind: "property", summary: "Playback rate." },
    { name: "submitUrl", kind: "method", signature: "submitUrl(text)", summary: "Load a URL, local path or cURL request as the new source." },
    { name: "play", kind: "method", signature: "play()", summary: "Start playback, even on a page that is not on screen." },
    { name: "pause", kind: "method", signature: "pause()", summary: "Pause playback." },
    { name: "seek", kind: "method", signature: "seek(time)", summary: "Jump to time in seconds." },
    { name: "toggleMute", kind: "method", signature: "toggleMute()", summary: "Toggle the session-wide mute.", caution: "session-wide, not only this page" },
    { name: "openInVlc", kind: "method", signature: "openInVlc()", summary: "Open the source in the external VLC player.", caution: "launches VLC" },
];

const VIDEO_EDITOR_HELP = `Live properties (duration through playbackRate) are undefined while mediaMounted is false; play() rejects and
pause()/seek() throw then. Commands never switch pages.`;

/** Safe read-mostly facade around VideoEditor for script access. */
export class VideoEditorFacade extends ElementEditorFacade<VideoEditor> implements IAiVisible, IVideoEditor {
    constructor(private readonly editor: VideoEditor, readonly id: "video-view", readonly name: string) {
        super(id, name, VIDEO_ELEMENTS);
        this.setEditor(editor);
    }

    get aiVision(): IAiVisionDescriptor {
        return this.describeEditor({
            kind: "VideoEditor",
            summary: "Video and audio player: source, playback state and controls.",
            members: VIDEO_EDITOR_MEMBERS,
            identitySummaries: { id: "Editor id: video-view.", name: "Editor display name." },
            help: VIDEO_EDITOR_HELP,
            summarize: () => ({
                kind: "VideoEditor",
                id: this.id,
                name: this.name,
                source: this.source,
                format: this.format,
                playerState: this.playerState,
                mediaMounted: this.mediaMounted,
            }),
        });
    }

    get source(): string | undefined {
        return this.editor.state.get().url || undefined;
    }

    get format(): "mp4" | "m3u8" | "audio" {
        return this.editor.state.get().format;
    }

    get playerState(): "stopped" | "loading" | "playing" | "paused" | "unsupported format" | "error" {
        return this.editor.state.get().playerState;
    }

    get pageMuted(): boolean {
        return this.editor.state.get().pageMuted;
    }

    get mediaMounted(): boolean {
        return this.editor.activeMediaElement !== null;
    }

    get duration(): number | undefined {
        const media = this.editor.activeMediaElement;
        if (!media || !Number.isFinite(media.duration)) return undefined;
        return media.duration;
    }

    get currentTime(): number | undefined {
        return this.editor.activeMediaElement?.currentTime;
    }

    get paused(): boolean | undefined {
        return this.editor.activeMediaElement?.paused;
    }

    get volume(): number | undefined {
        return this.editor.activeMediaElement?.volume;
    }

    get muted(): boolean | undefined {
        return this.editor.activeMediaElement?.muted;
    }

    get playbackRate(): number | undefined {
        return this.editor.activeMediaElement?.playbackRate;
    }

    submitUrl(text: string): Promise<void> {
        if (!text.trim()) {
            throw new Error("Video editor action unavailable: submitUrl requires a non-empty URL, path, or cURL request.");
        }
        return this.editor.submitUrl(text);
    }

    play(): Promise<void> {
        return this.editor.play();
    }

    pause(): void {
        this.editor.pause();
    }

    seek(time: number): void {
        this.editor.seek(time);
    }

    toggleMute(): void {
        this.editor.toggleMuteAll();
    }

    openInVlc(): Promise<void> {
        if (!this.source) {
            throw new Error("Video editor action unavailable: openInVlc requires a submitted URL.");
        }
        return this.editor.openInVlc();
    }
}
