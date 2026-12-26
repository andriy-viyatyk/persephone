/**
 * What is taken out of a browser page, or out of a page derived from one, carries one record: the privacy of the page
 * it came from and the route (Tor, a proxy) its content must stay on. One record, so an opener cannot pass one fact
 * and forget the other. Unknown privacy or route is never read as "ordinary". Main validates it too.
 */
import type { SessionPrivacy } from "./browser-agent-access";

export type { SessionPrivacy };

/** `profile:` alone is the default profile. "unknown": routed, but nothing says how. */
export type SourceRoute = "tor" | "incognito" | `profile:${string}` | "unknown";

export interface SourceSession {
    privacy?: SessionPrivacy;
    /** Set only when the content came over a route, or when the route of its page is not known. */
    route?: SourceRoute;
}

/**
 * What an open asks for. A record marks the new page; `false` says "not derived from the focused page";
 * `undefined` leaves it to the safety net. No request ever clears a fact a page already has.
 */
export type SourceSessionRequest = SourceSession | false | undefined;

const isRoute = (value: unknown): value is SourceRoute => typeof value === "string"
    && (value === "tor" || value === "incognito" || value === "unknown" || value.startsWith("profile:"));

function record(privacy: SessionPrivacy | undefined, route: SourceRoute | undefined): SourceSession | undefined {
    if (!privacy && !route) return undefined;
    return { ...(privacy ? { privacy } : {}), ...(route ? { route } : {}) };
}

/** For values from a file or another process. */
export function parseSourceSession(value: unknown): SourceSession | undefined {
    if (value === undefined || value === null || value === false) return undefined;
    if (typeof value !== "object" || Array.isArray(value)) return { privacy: "user", route: "unknown" };
    const { privacy, route } = value as Record<string, unknown>;
    return record(
        privacy === undefined ? undefined : privacy === "agent" ? "agent" : "user",
        route === undefined ? undefined : isRoute(route) ? route : "unknown",
    );
}

/** Never loosens. */
export function mergeSourceSession(a?: SourceSession, b?: SourceSession): SourceSession | undefined {
    const privacy = a?.privacy === "user" || b?.privacy === "user" ? "user" : a?.privacy ?? b?.privacy;
    const route = a?.route && b?.route && a.route !== b.route ? "unknown" : a?.route ?? b?.route;
    return record(privacy, route);
}
