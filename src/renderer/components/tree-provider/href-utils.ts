import { hrefCompareKey } from "../../../shared/path-containment";
import type { ITreeProvider } from "../../api/types/io.tree";
import { boardSchemeOwner, schemeOf } from "../../content/scheme-registry";
import { treePathSemantics } from "../../content/tree-providers/tree-provider-capabilities";

/**
 * Identity of an opaque href when no provider is at hand (selection, expansion, loading, row ids, root checks).
 * Windows: case- and separator-insensitive (`C:/a` equals `C:\a`); board hrefs are compared as written.
 * Compare, never store: persisted hrefs stay as written.
 */
export function hrefKey(href: string): string {
    const scheme = schemeOf(href);
    return scheme && boardSchemeOwner(scheme) ? href : hrefCompareKey(href);
}

/** Identity of an item href inside one tree, for paths that arrive from outside its listing (watch events,
 *  selection after a refresh): the provider's own path semantics (local: resolved, no trailing separator). */
export function treeItemKey(provider: ITreeProvider, href: string): string {
    return treePathSemantics(provider).key(href);
}

export function sameHref(a: string, b: string): boolean {
    return hrefKey(a) === hrefKey(b);
}

/** Order-sensitive href-list equality. The final href is the primary selection. */
export function sameHrefs(a: string[], b: string[]): boolean {
    return a.length === b.length && a.every((href, index) => sameHref(href, b[index]));
}

/** `hrefKey` without trailing separators: self/descendant guards. */
export function normalizeHref(href: string): string {
    return hrefKey(href).replace(/\/+$/, "");
}
