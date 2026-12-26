import type { IContentPipe } from "../api/types/io.pipe";
import type { IProvider, IProviderDescriptor } from "../api/types/io.provider";
import type { ITransformer, ITransformerDescriptor } from "../api/types/io.transformer";
import { fpNormalizeForCompare } from "../core/utils/file-path";
import { ArchiveEntryProvider } from "./providers/ArchiveEntryProvider";
import { FileProvider } from "./providers/FileProvider";
import { ArchiveTransformer } from "./transformers/ArchiveTransformer";

/** A file pipe whose first stage extracts from that same file is one source: the entry. */
export function toEntrySource(provider: IProvider, transformers: ITransformer[]): {
    provider: IProvider;
    transformers: ITransformer[];
} {
    const [first, ...rest] = transformers;
    if (!(provider instanceof FileProvider) || !(first instanceof ArchiveTransformer)
        || fpNormalizeForCompare(first.config.archivePath as string) !== fpNormalizeForCompare(provider.sourceUrl)) {
        return { provider, transformers };
    }
    return { provider: new ArchiveEntryProvider(provider.sourceUrl, first.config.entryPath as string), transformers: rest };
}

/** The stored form of a provider. An entry keeps the form of the released versions: `file` + `archive`. */
export function toStoredSource(provider: IProvider): {
    provider: IProviderDescriptor;
    transformers: ITransformerDescriptor[];
} {
    if (!(provider instanceof ArchiveEntryProvider)) return { provider: provider.toDescriptor(), transformers: [] };
    const { archivePath, entryPath } = provider;
    return {
        provider: { type: "file", config: { path: archivePath } },
        transformers: [{ type: "archive", config: { archivePath, entryPath } }],
    };
}

/** The pipe reads a local file: a plain file, or an entry inside an archive (`sourceUrl` is the file). */
export function isFileBackedPipe(pipe: IContentPipe): boolean {
    return pipe.provider.type === "file" || pipe.provider instanceof ArchiveEntryProvider;
}
