import type { IProvider, IProviderDescriptor, IProviderStat, IPipeStageStatus, ProviderWatchDetails } from "./io.provider";
import type { ITransformer, ITransformerDescriptor } from "./io.transformer";

/** Serializable pipe descriptor for persistence (stored in IEditorState). */
export interface IPipeDescriptor {
    /** Provider descriptor. */
    provider: IProviderDescriptor;
    /** Transformer descriptors (ordered). Only persistent transformers are included. */
    transformers: ITransformerDescriptor[];
    /** Detected content encoding (e.g., "utf-8", "utf-16le", "windows-1251"). Persisted for write-back. */
    encoding?: string;
}

/** One stage in a content pipe, in read order. */
export type IPipeStageRole = "provider" | "transformer";

export interface IPipeStage {
    readonly role: IPipeStageRole;
    readonly type: string;
    readonly displayName: string;
    readonly status?: IPipeStageStatus;
}

/**
 * IContentPipe — composed view of provider + transformers.
 *
 * The pipe is the primary abstraction editors work with.
 * It handles reading (provider → transformers → editor) and
 * writing (editor → reverse-transformers → provider).
 *
 * Pipes are immutable-by-convention: use clone() + addTransformer()
 * on the clone rather than mutating the active pipe (clone-and-try pattern).
 */
export interface IContentPipe {
    /** The root provider (data source). */
    readonly provider: IProvider;
    /** Full source path, including an archive entry when this pipe reads one. */
    readonly logicalPath: string;
    /** Return this pipe's logical path using another provider source path. */
    logicalPathFor(sourcePath: string): string;
    /** Ordered list of transformers applied after reading. */
    readonly transformers: ReadonlyArray<ITransformer>;
    /** Provider followed by transformers, each with a read-only status snapshot. */
    readonly stages: ReadonlyArray<IPipeStage>;
    /** Error status first, otherwise the most recently updated stage status. */
    readonly summary: IPipeStageStatus | undefined;
    /** Subscribe to aggregated stage changes. Returns a disposer. */
    onStatusChange(callback: () => void): () => void;
    /** Insert a transformer at a specific position (default: end).
     *  Typically used on a cloned pipe, not the active one (clone-and-try pattern). */
    addTransformer(transformer: ITransformer, index?: number): void;
    /** Remove a transformer by type. Returns the removed transformer or undefined.
     *  Typically used on a cloned pipe, not the active one (clone-and-try pattern). */
    removeTransformer(type: string): ITransformer | undefined;
    /** Serialize pipe to a descriptor (only includes persistent transformers). */
    toDescriptor(): IPipeDescriptor;
    /** Read binary content — provider.readBinary() piped through all transformers.
     *  `options.signal`, when present, is forwarded to the underlying provider where supported. */
    readBinary(options?: { signal?: AbortSignal }): Promise<Buffer>;
    /** Create a stream of logical pipe bytes for an inclusive range. `options.signal`, when
     *  present, is forwarded to the underlying provider where supported. */
    createReadStream(
        range?: { start: number; end: number },
        options?: { signal?: AbortSignal },
    ): NodeJS.ReadableStream;
    /** Read logical pipe metadata, including the post-transform size when known. */
    stat(options?: { signal?: AbortSignal }): Promise<IProviderStat>;
    /** Read as text — readBinary() then decode using detected encoding (auto-detected on first read, defaults to UTF-8). */
    readText(options?: { signal?: AbortSignal }): Promise<string>;
    /** `readText()` with the encoding used. `exact` is false when bytes that are not text in it show as U+FFFD.
     *  A legacy encoding remembered from an earlier read gives way to bytes that are UTF-8. */
    readDecoded(options?: { signal?: AbortSignal }): Promise<{ content: string; encoding: string; exact: boolean }>;
    /** Write binary content — reverse-piped through transformers back to provider.
     *  Throws if `!writable`. Check `writable` before calling. */
    writeBinary(data: Buffer): Promise<void>;
    /** Write text — encode using detected encoding, then writeBinary().
     *  Throws if `!writable`. Check `writable` before calling. */
    writeText(content: string): Promise<void>;
    /** Detected content encoding after first readText() (e.g., "utf-8", "utf-16le"). */
    readonly encoding: string | undefined;
    /** Whether the full pipe supports writing (provider writable + all transformers reversible). */
    readonly writable: boolean;
    /** Display name for UI (delegated to provider). */
    readonly displayName: string;
    /** Watch for external changes (delegated to provider). */
    watch?(
        callback: (event: string, details?: ProviderWatchDetails) => void,
        /** Diagnostic label shown in main.watchers; default 'content pipe'. */
        label?: string,
    ): () => void;
    /** Clone this pipe with a different provider, keeping all transformers. */
    cloneWithProvider(provider: IProvider): IContentPipe;
    /** Clone this pipe onto a moved file source, updating path-aware transformers. */
    cloneForMovedSource(newPath: string): IContentPipe;
    /** Clone this pipe with same provider and transformers (deep copy). `encoding` replaces the
     *  clone's text encoding and is obeyed by its reads.
     *  `remembered`: the encoding was read from the source, not chosen, so it gives way to UTF-8 as above. */
    clone(options?: { encoding?: string; remembered?: boolean }): IContentPipe;
    /** Dispose the provider. */
    dispose(): void;
}
