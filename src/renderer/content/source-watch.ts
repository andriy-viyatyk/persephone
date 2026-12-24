import type { IContentPipe } from "../api/types/io.pipe";
import type { StoredLinkData } from "../api/types/io.link-data";
import { fpBasename, parseArchivePath } from "../core/utils/file-path";
import { cleanForStorage, type ILinkData } from "../../shared/link-data";
import { ArchiveTransformer } from "./transformers/ArchiveTransformer";
import { ArchiveEntryProvider } from "./providers/ArchiveEntryProvider";
import { isFileBackedPipe } from "./archive-entry-form";

export interface PipeSourceWatchCallbacks {
    onChanged?: () => void;
    onRecovered?: () => void;
    onMoved?: (newPath: string) => void;
}

/** Watch a content pipe once and route each source event to its matching owner callback. */
export function watchPipeSource(
    pipe: IContentPipe | null | undefined,
    callbacks: PipeSourceWatchCallbacks,
    label?: string,
): () => void {
    if ((!callbacks.onChanged && !callbacks.onRecovered && !callbacks.onMoved) || !pipe?.watch) {
        return () => {};
    }

    return pipe.watch((event, details) => {
        if (event === "available") {
            callbacks.onRecovered?.();
        } else if (event === "moved") {
            if (details) callbacks.onMoved?.(details.newPath);
        } else {
            callbacks.onChanged?.();
        }
    }, label);
}

/** The link of a document whose source is now `pipe`. Origin fields stay; location fields follow the pipe. */
export function rebaseSourceLink(link: StoredLinkData, pipe: IContentPipe, moved: boolean): StoredLinkData {
    const path = pipe.logicalPath;
    const descriptor = { ...pipe.toDescriptor() };
    delete descriptor.encoding; // a reopen detects it; a remembered one goes stale after encrypt or "Save as UTF-8"
    return cleanForStorage({
        ...link,
        ...(moved ? { href: path, url: path, ...(link.filePath !== undefined ? { filePath: path } : {}) } : {}),
        // A non-file link that did not move keeps its own descriptor (HTTP options the pipe does not write back).
        ...(moved || isFileBackedPipe(pipe) ? { pipeDescriptor: descriptor } : {}),
    } as ILinkData);
}

/** `pipe` for the logical path a rename gave the document. An archive pipe keeps its file and changes the entry. */
export function renamedPipe(pipe: IContentPipe, logicalPath: string): IContentPipe {
    if (pipe.provider instanceof ArchiveEntryProvider) {
        // The file stays, the entry changes; a cipher stage and the encoding are kept.
        const { archivePath, innerPath } = parseArchivePath(logicalPath);
        return pipe.cloneWithProvider(new ArchiveEntryProvider(archivePath, innerPath));
    }
    if (!pipe.transformers.some((stage) => stage.type === "archive")) return pipe.cloneForMovedSource(logicalPath);
    const { archivePath, innerPath } = parseArchivePath(logicalPath);
    const next = pipe.clone(); // keeps decrypt (with its password) and the encoding
    next.removeTransformer("archive");
    next.addTransformer(new ArchiveTransformer(archivePath, innerPath), 0); // archive runs before decrypt
    return next;
}

/** Rebuild the logical path and pipe after its underlying source moves. */
export function movedSource(
    pipe: IContentPipe,
    newSourcePath: string,
    state: Readonly<{ filePath?: string; sourceLink?: StoredLinkData }>,
): { pipe: IContentPipe; filePath: string; title: string; sourceLink?: StoredLinkData } {
    const moved = pipe.cloneForMovedSource(newSourcePath);
    const filePath = moved.logicalPath;
    return {
        pipe: moved,
        filePath,
        title: fpBasename(filePath),
        sourceLink: state.sourceLink && rebaseSourceLink(state.sourceLink, moved, true),
    };
}
