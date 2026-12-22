import { fpBasename, fpDirname, fpIsAbsolute, fpIsInside, fpNormalizeForCompare, fpResolve } from "../../core/utils/file-path";

/** How a tree provider's hrefs and paths behave: parent, basename, equality and identity. */
export interface TreePathSemantics {
    readonly kind: "local" | "posix";
    parent(path: string): string;
    basename(path: string): string;
    /** Parent of a path strictly inside `root`, spelled as `root` when it is the root; else undefined. */
    parentWithin(root: string, path: string): string | undefined;
    same(left: string, right: string): boolean;
    /** Identity of an item href inside one tree (selection, expansion, node lookup). */
    key(href: string): string;
    /** Absolute agent/script input path to the href form the tree keys items by; undefined = ask provider.resolveLink. */
    inputToHref(path: string): string | undefined;
}

/** Hrefs are absolute OS paths (the file provider). */
export const LOCAL_PATH_SEMANTICS: TreePathSemantics = {
    kind: "local",
    parent: path => fpDirname(path),
    basename: path => fpBasename(path),
    parentWithin(root, path) {
        if (!fpIsInside(root, path, { allowSame: false })) return undefined;
        const parent = fpDirname(path);
        return fpNormalizeForCompare(parent) === fpNormalizeForCompare(root) ? root : parent;
    },
    same: (left, right) => fpNormalizeForCompare(left) === fpNormalizeForCompare(right),
    key: href => fpNormalizeForCompare(href),
    /** Tree items are keyed by the provider's href, so an agent's "C:/a/b" must become "C:\a\b". */
    inputToHref: path => (fpIsAbsolute(path) ? fpResolve(path) : path),
};

/** Provider paths use `/` (board, archive, Mneme and other non-file trees); hrefs are opaque. */
export const POSIX_PATH_SEMANTICS: TreePathSemantics = {
    kind: "posix",
    parent(path) {
        if (path === "/") return path;
        if (/^[A-Za-z]:[\\/]*$/.test(path) || /^[\\/]{2}[^\\/]+[\\/][^\\/]+[\\/]*$/.test(path)) return path;
        const separator = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
        if (separator === 2 && /^[A-Za-z]:/.test(path)) return path.slice(0, 3);
        if (separator <= 0) return path.startsWith("\\") ? "\\" : "/";
        return path.slice(0, separator);
    },
    basename: path => path.split(/[\\/]/).filter(Boolean).pop() ?? "/",
    // Not `parent()`: it returns "/" for the relative paths of archive and link trees.
    parentWithin(root, path) {
        const trimmed = path.replace(/[\\/]+$/, "");
        const prefix = !root || /[\\/]$/.test(root) ? root : `${root}/`;
        if (!trimmed.startsWith(prefix) || trimmed.length <= prefix.length) return undefined;
        const rest = trimmed.slice(prefix.length);
        const cut = Math.max(rest.lastIndexOf("/"), rest.lastIndexOf("\\"));
        return cut < 0 ? root : prefix + rest.slice(0, cut);
    },
    same: (left, right) => left === right,
    key: href => href,
    inputToHref: () => undefined,
};
