/**
 * Session proxy primitives shared by Tor mode and proxied browser profiles.
 *
 * Both put an Electron session behind a single proxy with no direct fallback,
 * and both look up the egress address through that same session — a main-process
 * or renderer fetch would go out unproxied and report the user's real IP. The
 * caller chooses the bypass rule: Tor sends loopback to the proxy too
 * (`PROXY_LOOPBACK_TOO`); proxied profiles keep Chromium's loopback exception.
 */
import type { Session } from "electron";
import type { EgressIpInfo } from "../../ipc/browser-network-ipc";

/** Tighter cap per geo provider; they are tried in sequence, and location is optional. */
const GEO_TIMEOUT_MS = 8_000;

/** Geo providers, tried in order. Both are keyless and HTTPS-only. */
const GEO_URLS = [
    "https://ipinfo.io/json",
    "https://freeipapi.com/api/json",
];

/** Nothing can listen on port 0: every request fails, none goes direct. */
export const DEAD_PROXY_RULES = "socks5://127.0.0.1:0";

/**
 * Removes Chromium's implicit rule that sends loopback and link-local destinations direct, so a page cannot reach the
 * own machine around the proxy. Tor passes it. Proxied profiles and Incognito pass "" and keep the exception, which
 * local development needs.
 */
export const PROXY_LOOPBACK_TOO = "<-loopback>";

/**
 * Point `ses` at exactly one proxy, then drop pooled connections so nothing
 * keeps flowing over the previous route.
 *
 * `proxyBypassRules` is the caller's choice (`""` or `PROXY_LOOPBACK_TOO`). No
 * `direct://` fallback is ever appended, so an unreachable proxy fails closed
 * with ERR_PROXY/SOCKS_CONNECTION_FAILED.
 */
export async function applySessionProxy(ses: Session, proxyRules: string, proxyBypassRules: string): Promise<void> {
    await ses.setProxy({ mode: "fixed_servers", proxyRules, proxyBypassRules });
    await ses.closeAllConnections();
}

/** Return `ses` to a direct connection and drop connections made through the proxy. */
export async function setSessionDirect(ses: Session): Promise<void> {
    await ses.setProxy({ mode: "direct" });
    await ses.closeAllConnections();
}

/**
 * Ask the geo providers, through `ses`, where its traffic appears to come from.
 * Resolves with the first provider that reports a location, or `null`. Never
 * rejects — a dead provider is skipped.
 */
export async function lookupGeo(ses: Session): Promise<Partial<EgressIpInfo> | null> {
    for (const url of GEO_URLS) {
        try {
            const res = await ses.fetch(url, {
                cache: "no-store",
                signal: AbortSignal.timeout(GEO_TIMEOUT_MS),
            });
            if (!res.ok) continue;
            const data = await res.json() as Record<string, unknown>;
            const geo = normalizeGeo(data);
            if (!geo) continue;
            geo.geoSource = new URL(url).hostname;
            return geo;
        } catch {
            // Try the next provider.
        }
    }
    return null;
}

/** Read `key` from an untrusted JSON object, but only when it is a non-empty string. */
function str(data: Record<string, unknown>, key: string): string | undefined {
    const value = data[key];
    return typeof value === "string" && value ? value : undefined;
}

/**
 * Fold one geo provider's response into `EgressIpInfo` fields. Handles the two
 * shapes we call: ipinfo.io (`ip`/`city`/`region`/`country`/`org`, country as a
 * 2-letter code) and freeipapi.com (`ipAddress`/`cityName`/`regionName`/
 * `countryName`, country as a full name).
 *
 * Returns null when the payload carries no location at all, so the caller falls
 * through to the next provider instead of stopping on an empty answer.
 */
function normalizeGeo(data: Record<string, unknown>): Partial<EgressIpInfo> | null {
    const geo: Partial<EgressIpInfo> = {
        ip: str(data, "ip") ?? str(data, "ipAddress"),
        city: str(data, "city") ?? str(data, "cityName"),
        region: str(data, "region") ?? str(data, "regionName"),
        country: str(data, "country") ?? str(data, "countryName"),
        org: str(data, "org"),
    };
    if (!geo.city && !geo.region && !geo.country) return null;
    return geo;
}
