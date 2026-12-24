import type { SourceSession } from "./source-session";

/** Serialized content pipe (provider + persistent transformers + encoding).
 *  Identical shape to today's `IEditorState.pipe`; relocated under
 *  `HostDescriptor` because the pipe is host-owned, not editor-owned. */
export type PipeDescriptor = {
    provider: { type: string; config: Record<string, unknown> };
    transformers: { type: string; config: Record<string, unknown> }[];
    encoding?: string;
};

/** Persisted state for a `TextFileModel` content host. Text-bearing editors carry one;
 *  no-host editors (PDF, Browser, …) do not. The `kind` field remains `"textFile"`. */
export interface HostDescriptor {
    kind: "textFile";
    state: Record<string, unknown>;
    pipe?: PipeDescriptor;
}

/** Persisted state for an `EditorModel`. One per editor in
 *  `PageDescriptor.editors[]`. `editorId` is the registry key
 *  (replaces today's `IEditorState.type` + `IEditorState.editor`);
 *  `id` is the editor instance UUID (cache-file prefix). */
export interface EditorDescriptor {
    editorId: string;
    id: string;
    state: Record<string, unknown>;
    host?: HostDescriptor;
}

/** One restorable entry in a page's Back or Forward history. */
export interface PageHistoryEntry {
    filePath: string;
    target: string;
    title: string;
    sourceLink?: PersistedPageSourceLink;
}

/** Storage-cleaned link metadata needed to rebuild a history entry. */
export interface PersistedPageSourceLink {
    [key: string]: unknown;
    href?: string;
    url?: string;
    title?: string;
    target?: string;
    pipeDescriptor?: PipeDescriptor;
}

export interface PageHistorySnapshot {
    readonly back: readonly PageHistoryEntry[];
    readonly forward: readonly PageHistoryEntry[];
}

/** Legacy Markdown history entry retained as migration input only. */
export interface LegacyNavEntry {
    href: string;
    title?: string;
}

/** Persisted state for a `PageModel`. `mainEditorId` references one
 *  `editor.id` in `editors[]`, or `null` for sidebar-only pages. */
export interface PageDescriptor {
    id: string;
    /** Legacy left-pin projection retained for older readers. */
    pinned: boolean;
    pinSide?: "left" | "right";
    /** Popover width and height the user chose, in CSS pixels (earlier builds stored fractions of 1 or less, which restore drops). */
    popoverSize?: { width: number; height: number; fullHeight?: boolean };
    modified: boolean;
    /**
     * What the page inherited from the page it was opened out of. A descriptor with `privacy` is never written to the
     * window-state file; a `route` alone is saved.
     */
    sourceSession?: SourceSession;
    /** Legacy, read only: the privacy of a descriptor made by an older build. */
    sessionOnly?: "user" | "agent";
    /** Index of the window this page is being moved to; see `window-state.ts`. */
    movingTo?: number;
    mainEditorId: string | null;
    editors: EditorDescriptor[];
    sidebar?: {
        open: boolean;
        width: number;
        /** Values: "explorer", "search", or a panel id from one of `editors[]`. */
        activePanel: string;
    };
    /** Page navigation history, oldest first. Empty stacks are omitted. */
    historyBack?: PageHistoryEntry[];
    historyForward?: PageHistoryEntry[];
    /** Legacy Markdown history, accepted only as dated migration input. */
    navBack?: LegacyNavEntry[];
}

/** Top-level shape persisted to `<userData>/openFiles.txt`.
 *
 *  `schemaVersion: 4` is the single discriminator at restore time. A mismatch
 *  triggers detect-and-skip (no migration shim — see concern C2). Shape-
 *  incompatible changes to any descriptor above bump the integer; additive
 *  optional fields don't. */
export interface WindowState {
    schemaVersion: 4;
    pages: PageDescriptor[];
    groupings?: [string, string][];
    activePageId?: string;
}
