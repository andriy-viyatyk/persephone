// `EditorView` lives in the public script-API types because that file is the
// one copied verbatim into `assets/editor-types/` for Monaco IntelliSense in
// user scripts — it must stay self-contained. Re-export here so main + renderer
// internal code can read it from `shared/types` without crossing folder layers.
import type { EditorView } from "../renderer/api/types/common";
export type { EditorView };

import type { StoredLinkData } from "../renderer/api/types/io.link-data";

export interface IEditorState {
    id: string,
    title: string,
    modified: boolean,
    language?: string,
    filePath?: string,
    /** Serialized content pipe descriptor (provider + persistent transformers). */
    pipe?: { provider: { type: string; config: Record<string, unknown> }; transformers: { type: string; config: Record<string, unknown> }[]; encoding?: string },
    editor?: EditorView,
    /** The link that opened this page — persistence-safe link data. Stored across restarts. */
    sourceLink?: StoredLinkData,
    /** Active secondary view panel IDs (e.g., ["archive-tree"]). Array supports multi-panel models. */
    secondaryView?: string[],
}

export type {
    PageDescriptor,
    WindowState,
    EditorDescriptor,
    HostDescriptor,
    PipeDescriptor,
} from "./persistence";

import type { PageDescriptor } from "./persistence";

export interface WindowPages {
    pages: PageDescriptor[];
    windowIndex: number;
}

/** Tab transfer between windows. Main takes every window index from the IPC sender. */
export type TabDragRequest =
    | { kind: "start"; dragId: string; page: PageDescriptor }
    | { kind: "drop"; dragId: string; targetPageId?: string }
    | { kind: "end"; dragId: string; dropPosition?: { x: number; y: number } }
    | { kind: "detach"; page: PageDescriptor };

export interface FileStats {
    size: number;
    mtime: number;
    exists: boolean;
}
