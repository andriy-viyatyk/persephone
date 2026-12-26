import { formatPath } from "ai-vision";

/** A name that a call path can write after a dot (the identifier rule of the path grammar). */
const PATH_IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/** True when a path can write `name` after a dot, and so call it. */
export function isPathIdentifier(name: string): boolean {
    return PATH_IDENTIFIER.test(name);
}

/** The child segment for a name that a board, a user or a file chose: `.name`, else `["name"]`. */
export function childSegment(name: string): string {
    return isPathIdentifier(name) ? `.${name}` : formatPath([{ type: "index", key: name }]);
}
