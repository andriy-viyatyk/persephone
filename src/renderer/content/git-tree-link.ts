/**
 * `git-tree://` link scheme.
 *
 * Encodes the repo root for the Git Tree editor. Clicking a repo's `.git`
 * folder in the Explorer produces one of these URLs (via
 * `FileTreeProvider.getNavigationUrl`); the `git-tree://` parser forwards it
 * through the normal open pipeline, which navigates the current page to the
 * `git-tree` editor (mirrors `tree-category://` + `category-view`).
 *
 * The payload is base64 JSON so any path (drive letters, spaces, `#`, `?`, any
 * script) is safe inside a `://` URL; `link-payload.ts` owns the encoding.
 */

import { decodeLinkPayload, encodePathPayload } from "./link-payload";

/** Prefix for git-tree links. */
export const GIT_TREE_PREFIX = "git-tree://";

/** Encode a repo root as a git-tree:// URL. */
export function encodeGitTreeLink(repoRoot: string): string {
    return GIT_TREE_PREFIX + encodePathPayload({ repoRoot });
}

/** Decode a git-tree:// URL back to its repo root, or null if invalid. */
export function decodeGitTreeLink(raw: string): { repoRoot: string } | null {
    if (!raw.startsWith(GIT_TREE_PREFIX)) return null;
    try {
        return decodeLinkPayload(raw.slice(GIT_TREE_PREFIX.length), "latin1") as { repoRoot: string };
    } catch {
        return null;
    }
}
