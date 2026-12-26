import type { IElementHighlights } from "./element-highlights";
export type MnemeConnectionStatus = "connecting" | "connected" | "error" | "disconnected";

export interface IMnemeReindexProgress {
    readonly phase: string;
    readonly processed: number;
    readonly total: number;
    /** Count of problems of the pass. */
    readonly errors?: number;
    /** Last problem of the pass, in the service's English. */
    readonly error?: string;
}

export interface IMnemeRootStatus {
    readonly name: string;
    readonly folder: string;
    readonly docCount: number;
    readonly model: string;
    readonly precision: string;
    readonly schemaVer: number;
    readonly indexPath: string;
    readonly indexBytes: number;
    readonly reindex?: IMnemeReindexProgress;
    /** Counts and index fields mean nothing unless this is `ready`. `noIndex` serves the files but not search. */
    readonly state: "ready" | "opening" | "noIndex" | "unavailable";
    /** Why the root is not ready. */
    readonly error?: string;
}

export interface IMnemeModelFile {
    readonly filename: string;
    readonly present: boolean;
    readonly verified: boolean;
    readonly bytes: number;
}

export interface IMnemeModelDownload {
    readonly phase: string;
    readonly bytesDone: number;
    readonly bytesTotal: number;
    /** Why the download failed. */
    readonly error?: string;
}

export interface IMnemeModelStatus {
    readonly name: string;
    readonly precision: string;
    readonly version: number;
    readonly dir: string;
    readonly complete: boolean;
    readonly files: readonly IMnemeModelFile[];
    readonly download?: IMnemeModelDownload;
    /** State of the embedding engine; a downloaded model is `idle` until it is first used. */
    readonly engine?: "missing" | "idle" | "loading" | "loaded" | "failed";
    /** Why the engine failed. */
    readonly engineError?: string;
}

export interface IMnemeRootConfig {
    readonly name: string;
    readonly folder: string;
    readonly include: readonly string[];
    readonly ignore: readonly string[];
}

export interface IMnemeConfigEditor extends IElementHighlights {
    readonly id: "mneme-config";
    readonly name: string;
    readonly running: boolean;
    readonly url?: string;
    readonly connectionStatus: MnemeConnectionStatus;
    readonly errorMessage?: string;
    readonly roots?: readonly IMnemeRootStatus[];
    readonly model?: IMnemeModelStatus;
    /** The model is complete and its engine has not failed. */
    readonly modelReady?: boolean;
    readonly reindexProgress?: Readonly<Record<string, IMnemeReindexProgress>>;
    readonly rootConfigs?: Readonly<Record<string, IMnemeRootConfig>>;
    readonly refreshing: boolean;

    refresh(): Promise<void>;
    restart(): Promise<void>;
    removeRoot(root: string): Promise<void>;
    reindex(root?: string): Promise<void>;
    getRootConfig(root: string): Promise<void>;
    setRootConfig(root: string, include: string[], ignore: string[]): Promise<void>;
    updateModel(): Promise<void>;
}
