import { EditorId } from "../../shared/editor-ids";
import { fpDirname } from "../core/utils/file-path";
import { parseBoardEditorId } from "../../shared/board/board-editor-id";
import { encodeCategoryLink } from "./tree-providers/tree-provider-link";
import { encodeGitTreeLink } from "./git-tree-link";
import { encodeMnemeFolderLink } from "./mneme-folder-link";
import { decodeLinkPayload, encodeUtf8Payload } from "./link-payload";

export const FOLDER_EDITOR_PREFIX = "folder-editor://";

export interface FolderEditorLinkPayload {
    editorId: string;
    anchorFolder: string;
}

function isFolderEditorLinkPayload(value: unknown): value is FolderEditorLinkPayload {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const payload = value as Partial<FolderEditorLinkPayload>;
    return typeof payload.editorId === "string"
        && payload.editorId.length > 0
        && typeof payload.anchorFolder === "string"
        && payload.anchorFolder.length > 0;
}

/** Encode a generic folder-editor link with UTF-8-safe base64 JSON. */
export function encodeFolderEditorLink(
    editorId: string,
    anchorFolder: string,
): string {
    return FOLDER_EDITOR_PREFIX + encodeUtf8Payload({ editorId, anchorFolder });
}

/** Decode a generic folder-editor link, or return null when its payload is invalid. */
export function decodeFolderEditorLink(raw: string): FolderEditorLinkPayload | null {
    if (!raw.startsWith(FOLDER_EDITOR_PREFIX)) return null;
    try {
        const payload = decodeLinkPayload(raw.slice(FOLDER_EDITOR_PREFIX.length), "utf8");
        return isFolderEditorLinkPayload(payload) ? payload : null;
    } catch {
        return null;
    }
}

/** Build the existing link scheme for a resolved folder editor. */
export function folderEditorLinkFor(
    editorId: string,
    anchorFolder: string,
    sourceUrl: string,
): string {
    if (editorId === EditorId.gitTree) return encodeGitTreeLink(fpDirname(anchorFolder));
    if (editorId === EditorId.mnemeRoot) return encodeMnemeFolderLink(fpDirname(anchorFolder));
    if (parseBoardEditorId(editorId) !== null) {
        return encodeFolderEditorLink(editorId, anchorFolder);
    }
    return encodeCategoryLink({ type: "file", url: sourceUrl, category: anchorFolder });
}
