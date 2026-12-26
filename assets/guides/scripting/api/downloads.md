---
title: "app.downloads"
audience: user
summary: "Global download tracking synchronized from the main process."
---

# app.downloads

Global download tracking. Manages download state synchronized from the main process. Used primarily by the Browser editor.

## Properties

| Property | Type | Description |
|----------|------|-------------|
| `downloads` | `DownloadEntry[]` | All tracked downloads, except those from Incognito and Tor pages (listed only in their own page's Downloads popup). |
| `hasActiveDownloads` | `boolean` | True if any download is in progress. |
| `aggregateProgress` | `number` | Combined progress of all active downloads (0–1). |

## Methods

| Method | Description |
|--------|-------------|
| `cancelDownload(id)` | Cancel an active download. |
| `openDownload(id)` | Open a completed download file. |
| `showInFolder(id)` | Show a download in the OS file explorer. |
| `saveAgain(id)` | For a failed entry with `canSaveAgain`: opens the Save dialog. Cancelling it changes nothing. |
| `discardDownload(id)` | Delete a failed entry with `canSaveAgain`, and its unsaved file. |
| `clearCompleted()` | Remove completed, failed and cancelled downloads from the list, except unsaved ones (Incognito and Tor downloads are cleared from their own page's popup). |

When a finished download cannot be saved, its entry is `failed`, `error` says why, and
`canSaveAgain` is `true`: the file is still held until Persephone quits. A failed save leaves a file
that was to be replaced unchanged.

## Example

```javascript
// List all downloads
app.downloads.downloads.forEach(d =>
    console.log(d.filename, d.state)
);

// Clear completed downloads
app.downloads.clearCompleted();
```
