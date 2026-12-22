/**
 * `persephone-board://` link scheme.
 *
 * Opens a SINGLE board by its own root path through the `openRawLink` pipeline,
 * routing to `target: "board-view"`. The link is a PURE board identifier: it
 * encodes the board root and nothing else. Any future per-open parameter (e.g. a
 * `filePath` to edit) rides as `ILinkData` metadata on the openRawLink call —
 * like `revealLine` / `highlightText` — never baked into this URL.
 *
 * The payload is base64 JSON so any path (drive letters, spaces, `#`, `?`, any script) round-trips;
 * `link-payload.ts` owns the encoding.
 *
 * Distinct from `board://` — that is the webview file-serving Electron protocol
 * (board-protocol-service.ts), NOT an in-app link scheme. This is never
 * registered with `protocol.handle`.
 */
import { decodeLinkPayload, encodePathPayload } from "./link-payload";

export const PERSEPHONE_BOARD_PREFIX = "persephone-board://";

export function encodePersephoneBoardLink(boardRoot: string): string {
    return PERSEPHONE_BOARD_PREFIX + encodePathPayload({ boardRoot });
}

export function decodePersephoneBoardLink(raw: string): { boardRoot: string } | null {
    if (!raw.startsWith(PERSEPHONE_BOARD_PREFIX)) return null;
    try {
        const obj = decodeLinkPayload(raw.slice(PERSEPHONE_BOARD_PREFIX.length), "latin1") as { boardRoot?: unknown } | null;
        return typeof obj?.boardRoot === "string" ? { boardRoot: obj.boardRoot } : null;
    } catch {
        return null;
    }
}
