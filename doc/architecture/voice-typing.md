# Voice Typing and host service channels

Persephone connects to board services itself for speech and translation. The provider side is described in
[board-services.md](board-services.md); the message contracts are in the [speech transcription
guide](../../assets/guides/agents/speech-transcribe.md).

## Host service channel

Persephone also has a narrowly scoped host-service channel for Voice Typing. It connects only to a trusted provider
declaring `speech.transcribe@1`, after checking the provider's current trust, service permission, and interface
declaration. Since the app is not a board consumer, this path does not require a board `uses` grant; it sends caller
`{ id: "persephone", name: "Persephone" }` and the exact interface metadata. The channel is owned and closed by the
module-service supervisor with the provider's normal lifecycle.

## Voice Typing

The renderer's app-level `VoiceTypingService` owns shortcut/settings synchronization and creates a
`VoiceTypingSession` for each dictation; the overlay binds to its state. `SpeechSessionClient` decodes the existing
provider channel, and `MicrophoneCapture` owns arm/clear IPC, microphone setup, PCM capture and microphone-setting
updates. The service claims renderer-targeted ports by their main-issued `channelId` through `serviceChannelPorts`;
board-frame ports remain with their owning board views. The wire target is `ServiceChannelTarget { kind: "renderer"
}`, while host-service `info.page.boardId` labels remain unchanged for providers. When the captured default input
disappears or Windows promotes a different default microphone, `MicrophoneCapture` reopens the current default
stream; `PcmAudioCapture` replaces the live stream without ending the Voice Typing or Transcript session. The same
restart path refreshes Transcript's loopback reference when the default speakers change.

When no other microphone opens, `MicrophoneCapture` calls `onFailed(reason, lost)`, where `lost` means the captured
track ended. All recorded audio has reached `onChunk` by then. Voice Typing shows one "microphone was
disconnected" message and transcribes what was recorded as after a stop; with nothing recorded it ends. A stop by the
user while the reopen is still running keeps the recording. Transcript shows the same message and stops, which keeps
the last utterance. In the audio window, `CaptureSourcePool` watches the end of every source's track: a lost
microphone closes its consumers and drops the source, computer audio reopens.

Main's per-window
`VoiceTypingController` keeps transcription and translation shortcuts and activity state so it can consume matching
keydowns before the focused editor or embedded browser handles them. The default shortcuts are `Alt+V` and
`Alt+Shift+V`; a configured right Ctrl tap or Shift+right Ctrl tap is recognized on key release only when no other
key was pressed during the tap. The selected shortcut sets the speech mode for that session. Translation is
requested through the optional `speech.transcribe@1` opening field, and the overlay identifies translation when the
provider advertises support. Voice Typing captures the exact app or browser guest `WebContents` at start. The
renderer opens microphone capture in parallel with provider channel setup and buffers audio until the provider
accepts the channel; the overlay reports startup until audio begins flowing. A short-lived, one-shot app-main-frame
audio grant authorizes capture. Voice Typing can stop after a configured period without new provider text. This
output-based inactivity stop applies only to live providers, which emit drafts or committed segments during
recording; the existing microphone-silence stop remains a separate option. On result, main checks the captured
target's focused frame and active editable element, then inserts into that same target. Main-frame targets use
`WebContents.insertText()`; focused child frames use their own document's `execCommand("insertText")`, since
`insertText()` can crash Chromium for cross-origin child-frame focus. Monaco's EditContext element is considered
editable. If the captured target or insertion check is unavailable, main copies the transcript to the clipboard
instead of redirecting it to a different target.
