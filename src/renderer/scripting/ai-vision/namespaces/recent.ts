import type { IRecentFiles } from "../../../api/types/recent";
import type { IAiMember, IAiVisionDescriptor } from "ai-vision";

const RECENT_FILES_MEMBERS: readonly IAiMember[] = [
    { name: "files", kind: "property", summary: "Recent paths, most recent first; empty until load() runs." },
    { name: "load", kind: "method", signature: "load()", summary: "Load recent paths from disk." },
    { name: "add", kind: "method", signature: "add(filePath)", summary: "Add a path to the top (deduplicated, capped at 100).", caution: "persists the change" },
    { name: "remove", kind: "method", signature: "remove(filePath)", summary: "Remove a path.", caution: "persists the change" },
    { name: "clear", kind: "method", signature: "clear()", summary: "Clear all recent paths.", caution: "deletes the persisted history" },
];

export function describeRecentFiles(instance: unknown): IAiVisionDescriptor {
    const recent = instance as IRecentFiles;
    return {
        kind: "RecentFiles",
        summary: "Recently opened file paths.",
        members: RECENT_FILES_MEMBERS,
        summarize: () => ({ kind: "RecentFiles", count: recent.files.length }),
    };
}
