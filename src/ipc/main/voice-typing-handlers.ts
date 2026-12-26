import type { IpcMainEvent } from "electron";
import { openWindows } from "../../main/windows/open-windows";
import { isPrivateCopySource } from "../../main/clipboard/private-copy";
import {
    clearTranscriptLoopbackGrant,
    clearVoiceTypingMediaGrant,
    armTranscriptLoopbackGrant,
    armVoiceTypingMediaGrant,
} from "../../main/media/media-grants";
import { requireAppWindow } from "../../main/ipc/ipc-sender-policies";
import { getPlatformFeature } from "../../shared/platform-features";
import type { VoiceTypingApi } from "../contracts/voice-typing";
import { bindDomain } from "./endpoint-registry";

export function initVoiceTypingHandlers(): void {
    bindDomain<VoiceTypingApi>({
        setVoiceTypingConfig: async (event: IpcMainEvent, request: { shortcut: string; translateShortcut: string }) => {
            if (!request || typeof request.shortcut !== "string" || !request.shortcut
                || typeof request.translateShortcut !== "string" || !request.translateShortcut) {
                throw new TypeError("Normalized voice typing shortcuts are required.");
            }
            openWindows.requireOpenWindow(event.sender).setVoiceTypingShortcuts(request.shortcut, request.translateShortcut);
        },
        setVoiceTypingState: async (event: IpcMainEvent, request: { state: "idle" | "recording" | "transcribing" }) => {
            if (!request || !["idle", "recording", "transcribing"].includes(request.state)) {
                throw new TypeError("Invalid voice typing state.");
            }
            openWindows.requireOpenWindow(event.sender).setVoiceTypingState(request.state);
        },
        armVoiceTypingMicrophone: async (event: IpcMainEvent) => armVoiceTypingMediaGrant(event.sender.id),
        clearVoiceTypingMicrophone: async (event: IpcMainEvent) => clearVoiceTypingMediaGrant(event.sender.id),
        armTranscriptLoopback: async (event: IpcMainEvent) => {
            if (!getPlatformFeature("audio.computerCapture").available) throw new Error("permission-denied");
            armTranscriptLoopbackGrant(event.sender.id);
        },
        clearTranscriptLoopback: async (event: IpcMainEvent) => clearTranscriptLoopbackGrant(event.sender.id),
        insertVoiceTypingText: async (
            event: IpcMainEvent,
            request: { sessionId: string; text: string; deferClipboard?: boolean },
        ): Promise<{ copied: boolean }> => {
            if (!request || typeof request.sessionId !== "string" || typeof request.text !== "string") {
                throw new TypeError("Invalid voice typing result.");
            }
            return openWindows.requireOpenWindow(event.sender)
                .insertVoiceTypingText(request.sessionId, request.text, !!request.deferClipboard, isPrivateCopySource);
        }
    }, {
        setVoiceTypingConfig: { policy: requireAppWindow, deny: () => new Error("permission-denied") },
        setVoiceTypingState: { policy: requireAppWindow, deny: () => new Error("permission-denied") },
        armTranscriptLoopback: { policy: requireAppWindow, deny: () => new Error("permission-denied") }
    });
}

