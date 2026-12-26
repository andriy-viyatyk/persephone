import type { IAiMember, IAiVisionDescriptor } from "ai-vision";

const FILE_SYSTEM_MEMBERS: readonly IAiMember[] = [
    { name: "watch", kind: "method", signature: "watch(path, callback: (batch) => void, options?: { recursive, debounceMs })", summary: "Watch a path; script.execute only (call cannot pass a callback).", help: "batch is { changes: [{ path, type: 'created' | 'changed' | 'deleted' | 'moved', to? }], rescan?, ended?: 'removed' | 'error' | 'revoked' }." },
    { name: "read", kind: "method", signature: "read(filePath, encoding?)", summary: "A FILE's text (encoding auto-detected); a directory fails with EISDIR, use listDir." },
    { name: "readFile", kind: "method", signature: "readFile(filePath, encoding?)", summary: "Text plus the detected encoding." },
    { name: "readBinary", kind: "method", signature: "readBinary(filePath)", summary: "A file's bytes." },
    { name: "write", kind: "method", signature: "write(filePath, content, encoding?)", summary: "Write text; creates parent folders.", caution: "may overwrite a file" },
    { name: "append", kind: "method", signature: "append(filePath, text)", summary: "Append UTF-8 text; creates the file if needed.", caution: "modifies a file" },
    { name: "writeBinary", kind: "method", signature: "writeBinary(filePath, data: Buffer)", summary: "Write bytes; creates parent folders.", help: "data is a Node Buffer, which `call` cannot pass: use script.execute.", caution: "may overwrite a file" },
    { name: "exists", kind: "method", signature: "exists(filePath)", summary: "Whether a file or folder exists." },
    { name: "delete", kind: "method", signature: "delete(filePath)", summary: "Delete a file; no-op when absent, rejects on failure.", caution: "deletes a file" },
    { name: "rename", kind: "method", signature: "rename(oldPath, newPath)", summary: "Rename or move a file or folder.", caution: "may overwrite the target" },
    { name: "stat", kind: "method", signature: "stat(filePath)", summary: "File or folder metadata." },
    { name: "copyFile", kind: "method", signature: "copyFile(srcPath, destPath)", summary: "Copy a file; creates parent folders.", caution: "may overwrite the destination" },
    { name: "listDir", kind: "method", signature: "listDir(dirPath, pattern?: string | RegExp)", summary: "Entry NAMES in a folder, optionally filtered." },
    { name: "mkdir", kind: "method", signature: "mkdir(dirPath)", summary: "Create a folder and its parents; rejects on failure." },
    { name: "listDirWithTypes", kind: "method", signature: "listDirWithTypes(dirPath)", summary: "Like listDir with an isDirectory flag per entry; no filter." },
    { name: "removeDir", kind: "method", signature: "removeDir(dirPath, recursive?)", summary: "Remove a folder.", caution: "recursive deletes its contents" },
    { name: "resolveDataPath", kind: "method", signature: "resolveDataPath(relativePath)", summary: "A path in the per-window app-data folder." },
    { name: "resolveCachePath", kind: "method", signature: "resolveCachePath(relativePath)", summary: "A path in the per-window cache folder." },
    { name: "commonFolder", kind: "method", signature: "commonFolder(name)", summary: "A standard OS folder." },
    { name: "showOpenDialog", kind: "method", signature: "showOpenDialog(options?: { title, defaultPath, filters, multiSelect })", summary: "Native Open File dialog.", help: "filters: [{ name, extensions }], extensions without dots.", caution: "blocks on the user" },
    { name: "showSaveDialog", kind: "method", signature: "showSaveDialog(options?: { title, defaultPath, filters })", summary: "Native Save File dialog.", help: "filters: [{ name, extensions }], extensions without dots.", caution: "blocks on the user" },
    { name: "showFolderDialog", kind: "method", signature: "showFolderDialog(options?: { title, defaultPath })", summary: "Native Select Folder dialog.", caution: "blocks on the user" },
    { name: "showInExplorer", kind: "method", signature: "showInExplorer(filePath)", summary: "Select a path in the OS file explorer." },
    { name: "showFolder", kind: "method", signature: "showFolder(folderPath)", summary: "Open a folder in the OS file explorer." },
];

export function describeFileSystem(_instance: unknown): IAiVisionDescriptor {
    return {
        kind: "FileSystem",
        summary: "Local files and folders, native file dialogs.",
        members: FILE_SYSTEM_MEMBERS,
        help: "To show a folder to the user inside Persephone, pages.openFile(folderPath) opens a page with the Explorer panel rooted there.",
        summarize: () => ({ kind: "FileSystem" }),
    };
}
