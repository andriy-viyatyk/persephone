# Clipboard history

Clipboard history is an opt-in, off-by-default main-process service. When enabled, it starts the Rust
`clipboard-watch` sidecar, validates its JSON-lines change protocol, captures text, HTML, PNG, and Windows file-list
payloads, and stores an index plus payload files below the application data directory. File-list payloads are
written as one absolute path per line in `<id>.files.txt`; the copy/cut `dropEffect` is stored on the history item,
while `.json` file-list payloads from older builds remain readable. The capture hash includes the primary flavour so
text and file-list payloads with the same bytes do not collide. Captures are serialized through one mutation queue,
duplicate primary payloads are promoted rather than repeated, and the configured item cap evicts the oldest payload
files.

The renderer reaches the service through typed IPC. The always-listed and pinnable Clipboard item in Tools & Editors
opens a fixed-ID singleton page that attaches only the `ClipboardPanelEditor`, so it composes only the Clipboard
panel. The panel supports copy/open/remove/clear actions and listener-health monitoring; its disabled state offers
Settings while stored rows remain usable. Each row resolves a leading icon from its clipboard flavour, keeps the
preview text primary, and uses an outlined local-calendar time badge that shares the trailing slot with the
hover/focus Copy action. The selected row is persistent page-navigation state; Arrow Up/Down select and open from
that row through the normal host route, while the panel serializes those opens in FIFO order and restores list focus
after navigation. A successful copy follows the recaptured item to its new top row. The Settings page owns
`clipboard.enabled` and `clipboard.max-items`. The AiVision root exposes `.clipboard` only when history is enabled,
reads file-list payloads as `string[]`, and never reads the live OS clipboard. The service asynchronously reads MIME
payloads using Electron's main-process `ClipboardItem` API and restores available text, HTML and PNG flavours in one
write; file lists use the Windows helper. Renderer text and PNG writes cross typed IPC to the main-process clipboard
for focus independence and compatibility with other history tools. Chromium renderer writes that do reach the OS
clipboard carry `CanIncludeInClipboardHistory = 0` and are owned there by Electron's main process; the watcher is
given that process id as its sole trusted owner and ignores only that marker for that owner.
`ExcludeClipboardContentFromMonitorProcessing` remains an unconditional exclusion. Copies from Monaco, normal browser
tabs and other programs are captured.

A copy from a private or session-only page is not captured. `main/clipboard/private-copy.ts` owns the rule. A browser
page (tab or popup) answers for itself (`pageOwnerOf`); an app window answers for the page in front of it, which its
renderer reports (`CopySourcePrivacyService`: the pane that last had focus or the selection, else the focused page). It
applies in two places:

- A copy that Persephone writes (app IPC, board clipboard, voice typing) carries
  `ExcludeClipboardContentFromMonitorProcessing`, so Windows history and other tools leave it alone too. A caller that
  knows the source passes `sessionOnly`.
- A copy that Chromium writes has no such format. `clipboard-service.ts` skips a change that Persephone's process owns
  while the focused contents, else the window used last, is private.

Limits: the decision is made when the watcher reports the change, so a tab switch in between is judged by the new page;
a copy in DevTools of a private page counts as normal; a copy made elsewhere in the app while a private page is in front
is not recorded; other clipboard managers can read a Chromium copy.

The Clipboard panel owns no Explorer state. The panel behavior is in
[secondary-views.md](secondary-views/panels.md#clipboard-panel). The Clipboard panel view renders the
`ClipboardHistoryModel` state from `api/clipboard-history.ts`.
