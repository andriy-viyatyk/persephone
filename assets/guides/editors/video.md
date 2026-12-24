---
title: "Video Player"
audience: both
summary: "Video and audio playback with streams, native controls, and VLC fallback."
editorId: "video-view"
---

# Video Player

Video Player handles local media, URLs, HLS streams, and audio. HLS streams and audio files use the
browser's native HTML media controls, like video, for play/pause, seeking, and volume.

## How to Open

Open `.mp4`, `.webm`, `.avi`, `.mkv`, `.mov`, `.m3u8`, `.m3u`, `.mp3`, `.wav`, `.aac`, `.flac`,
`.m4a`, `.wma`, `.ogg`, or `.opus`. Media entries inside supported archives play too when opened
from the Archive panel. It is also available from the **+** menu, where a path, HTTPS URL, HLS
stream, or cURL/fetch command can be submitted. A command that needs a local file is not opened: nothing
is sent, and a message names the file. Agents open a file with `app.pages.openFile(path)`.

The URL field stays one line, ending in an ellipsis for a long link such as a `torrent://` address.
Click into it and it expands downward over the player to show the whole value (scrolling when very
long); it collapses again when it loses focus. Press **Enter** to play.

## Layout

```
+---------------------------------------------------------------------+
| [Video URL]                                   [Save as...] [Discard]  |  Save and discard appear only for an unsaved recording
+---------------------------------------------------------------------+
| [Player]                                                            |  native video/audio controls
| [Open in VLC]                                                       |  fallback action below the player when available
+---------------------------------------------------------------------+
```

### User-facing label → `elements` name

- Video URL → `video-url-input`
- Save as... / Discard map to `video-recording-save` and `video-recording-discard` (temporary recordings only)
- Open in VLC → `video-open-vlc`
- Native media controls → no entry: media-internal controls

### When VLC fallback is available

```
+---------------------------------------------------------------------+
| [Video player] [Open in VLC]                                        |  player with VLC fallback below it when available
+---------------------------------------------------------------------+
```

## Playback

Audio plays in the dark media area through the browser's native controls for play/pause, seek, and
volume. Video and HLS playback use those same native controls; `.m3u8` sources use HLS playback when
supported.
Local and archive-hosted media use the streaming server where needed, so seeking does not require
loading the entire source first. If Chromium cannot play a source, **Open in VLC** appears below the
player. It uses the VLC path from Settings, or a standard VLC install when the path is empty; if
neither exists, it says where to set the path. The path must be a name found on `PATH`
or a full path; a relative path is refused.

Recordings opened in Video Player are temporary until saved. Use **Save as...** to choose a permanent
location, or **Discard** to delete the recording and close its page. Closing an unsaved recording's
player page also deletes it. Closing Persephone, closing its window, or moving the page to another
window keeps it available when the page is restored; unsaved recordings are removed automatically
after seven days.

If writing a recording fails, it stops at once and a message names the kept file. What was recorded is
kept for seven days and the player does not open for it. A file that could not be renamed keeps its
`.partial` name: rename it to `.mp4` or `.webm` to play it (a cut-off file may not play to the end).
A window that reloads or crashes keeps its recording too. Only **Cancel** deletes a running recording.

## Agent API

After narrowing `page.editor.id` to `video-view`, the `VideoEditor` facade exposes source and
playback state, live media values, and `submitUrl`, `play`, `pause`, `seek`, `toggleMute`, and
`openInVlc`. Its curated elements are `video-url-input` and `video-open-vlc`; native media controls
are managed by the media element.

## Errors and limits

Unsupported codecs may require VLC. Network streams can fail independently of the editor, and custom
headers should be supplied through a cURL/fetch command when the source requires them. If media from
an archive or content provider fails to open, reopen its source link to retry playback in the same
page. A video backed by a board content provider also retries automatically if that provider becomes
available while the page is open.
