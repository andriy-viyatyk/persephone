import type { IDownloads } from "../../../api/types/downloads";
import type { IAiMember, IAiVisionDescriptor } from "ai-vision";

const DOWNLOADS_MEMBERS: readonly IAiMember[] = [
    { name: "downloads", kind: "property", summary: "Current download entries." },
    { name: "hasActiveDownloads", kind: "property", summary: "Whether a transfer is active or one awaits a save location." },
    { name: "aggregateProgress", kind: "property", summary: "Combined progress of active and awaiting downloads." },
    { name: "cancelDownload", kind: "method", signature: "cancelDownload(id)", summary: "Cancel a download.", caution: "stops the user's download" },
    { name: "openDownload", kind: "method", signature: "openDownload(id)", summary: "Open a completed download with its default app.", caution: "launches the file" },
    { name: "showInFolder", kind: "method", signature: "showInFolder(id)", summary: "Reveal a download in its folder." },
    { name: "saveAgain", kind: "method", signature: "saveAgain(id)", summary: "Choose a path again for a failed download with canSaveAgain.", caution: "opens a Save dialog; writes the user's file" },
    { name: "discardDownload", kind: "method", signature: "discardDownload(id)", summary: "Remove a failed download with canSaveAgain.", caution: "deletes the unsaved download" },
    { name: "clearCompleted", kind: "method", signature: "clearCompleted()", summary: "Clear finished entries from the list (files stay; unsaved downloads stay listed)." },
];

export function describeDownloads(instance: unknown): IAiVisionDescriptor {
    const downloads = instance as IDownloads;
    return {
        kind: "Downloads",
        summary: "The download manager.",
        members: DOWNLOADS_MEMBERS,
        help: "Status awaitingPath: transferred, waiting for a save location; open and reveal work once the file is moved. A failed entry with canSaveAgain still holds the file.",
        summarize: () => ({ kind: "Downloads", count: downloads.downloads.length, active: downloads.hasActiveDownloads }),
    };
}
