import type { EnglishCatalogEntry } from "./common";

export const voiceTypingCatalog = {
    starting: { message: "Starting microphone…", note: "Shown briefly after the shortcut until the microphone delivers audio; the user should wait for the Recording status before speaking." },
    recording: { message: "Recording — {binding} to stop, Esc to cancel", note: "Status shown while Persephone captures microphone audio. Keep `{binding}` unchanged; pressing that shortcut stops capture and starts transcription." },
    translatingRecording: { message: "Recording — translating to English — {binding} to stop, Esc to cancel", note: "Status shown during a translation session only when the speech provider advertises the translate feature. Keep `{binding}` unchanged." },
    recordingDuration: { message: "{seconds}s", note: "Elapsed recording time displayed beside the audio level meter. Keep `{seconds}` unchanged." },
    transcribing: { message: "Transcribing — Esc to cancel", note: "Status shown after capture ends while the speech provider returns a transcript." },
    translatingTranscribing: { message: "Transcribing in English — Esc to cancel", note: "Status shown after capture ends during a translation session whose speech provider advertises the translate feature." },
    copied: { message: "Transcribed text copied to the clipboard", note: "Shown when the originally focused input is no longer editable, so the transcript was preserved in the system clipboard." },
    cancelled: { message: "Voice typing cancelled.", note: "Voice capture or transcription was cancelled with Escape." },
    notReady: { message: "Open the Speech to Text board and finish its setup, then try again.", note: "The trusted transcription provider is installed but its speech runtime or model is not ready. Do not open the board automatically." },
    missingProvider: { message: "Install and trust the Speech to Text board from Tools & Editors to use voice typing.", note: "No trusted speech.transcribe v1 provider is available in the board catalog." },
    providerRefused: { message: "The Speech to Text board does not allow Persephone to connect. Change its caller approval policy to Accept granted.", note: "The provider refused the host caller, usually because its caller-approval-policy is same-board-only." },
    permissionDenied: { message: "Microphone access was denied. Allow microphone access for Persephone and try again.", note: "Voice typing requests one short-lived microphone grant for the Persephone window only." },
    tooLong: { message: "Recording stopped because it reached the five-minute limit.", note: "The speech provider's advertised maximum recording duration is five minutes." },
    failed: { message: "Voice typing could not complete.", note: "General voice typing failure. A more specific provider or microphone message may follow." },
    microphoneLost: { message: "The microphone was disconnected.", note: "Shown when the microphone is unplugged or stops during voice typing or a Transcript and no other microphone opens. The capture stops and what was recorded is still transcribed." },
    sessionConflict: { message: "Stop the other speech capture before starting Transcript or Voice Typing.", note: "Shown when Transcript and Voice Typing try to capture at the same time in one app window." },
} satisfies Record<string, EnglishCatalogEntry>;
