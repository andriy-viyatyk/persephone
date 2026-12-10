/** Board tree paths are opaque POSIX-style paths, independent of the host OS. This file also holds the board tree
 *  entry-name, path-join and credential-free href rules shared by the renderer and the module-service host. */
export const MAX_BOARD_TREE_PATH_LENGTH = 4096;

export function isValidBoardTreePath(value: unknown): value is string {
    if (typeof value !== "string" || value.length === 0 || value.length > MAX_BOARD_TREE_PATH_LENGTH
        || !value.startsWith("/") || value.includes("\\") || value.includes("\0")) return false;
    if (value === "/") return true;
    const segments = value.slice(1).split("/");
    return segments.every((segment) => segment.length > 0 && segment !== "." && segment !== "..");
}

/** A tree entry name: non-empty, not "." or "..", none of `\`, `/`, NUL. Hosts add their own limits on top. */
export function isValidTreeEntryName(name: unknown): name is string {
    return typeof name === "string" && name.length > 0 && name !== "." && name !== ".." && !/[\\/\0]/.test(name);
}

/** Append `name` to a board tree folder path with exactly one "/" separator (`"/"` and `"/a"` are both valid folders). */
export function joinBoardTreePath(folder: string, name: string): string {
    return folder.endsWith("/") ? `${folder}${name}` : `${folder}/${name}`;
}

/** Whether board tree path `child` equals or lies under `parent`. `undefined` = cannot tell: the paths match only
 *  when case is ignored, and the backing store may be case-insensitive. Invalid paths are also unknown. */
export function boardTreePathContains(parent: string, child: string): boolean | undefined {
    if (!isValidBoardTreePath(parent) || !isValidBoardTreePath(child)) return undefined;
    const prefix = parent.endsWith("/") ? parent : `${parent}/`;
    if (child === parent || child.startsWith(prefix)) return true;
    if (child.toLowerCase() === parent.toLowerCase()
        || child.toLowerCase().startsWith(prefix.toLowerCase())) return undefined;
    return false;
}

const HREF_SCHEME = /^[a-z][a-z\d+.-]*:/i;
const HREF_AUTHORITY = /^[a-z][a-z\d+.-]*:\/\/([^/?#]*)/i;

/** The parsed href when it has a scheme and carries no credentials (no username, password or "@" in the authority). */
export function parseCredentialFreeHref(href: string): URL | undefined {
    if (!HREF_SCHEME.test(href)) return undefined;
    let parsed: URL;
    try { parsed = new URL(href); } catch { return undefined; }
    if (parsed.username || parsed.password || HREF_AUTHORITY.exec(href)?.[1]?.includes("@")) return undefined;
    return parsed;
}

export function isCredentialFreeHref(href: string): boolean {
    return parseCredentialFreeHref(href) !== undefined;
}
