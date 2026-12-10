import { fpBasename, fpDirname, fpIsAbsolute, fpNormalizeForCompare, fpResolve } from "../../core/utils/file-path";

/** How a tree provider's hrefs and paths behave: parent, basename, equality and identity. */
export interface TreePathSemantics {
    readonly kind: "local" | "posix";
    parent(path: string): string;
    basename(path: string): string;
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
    same: (left, right) => left === right,
    key: href => href,
    inputToHref: () => undefined,
};
