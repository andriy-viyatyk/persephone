import { matchTemporarySiteExtensionHost } from "../temporary-site-extension";

/** One rule for "declared hosts": the same host[:port] matching the site-extension injection uses. */
export function isUrlWithinSessionHosts(url: string, hosts: readonly string[]): boolean {
    let parsed: URL;
    try { parsed = new URL(url); } catch { return false; }
    return matchTemporarySiteExtensionHost(parsed, hosts.map((host) => ({ host }))) !== undefined;
}

export function isNeutralSessionUrl(url: string): boolean { return url === "about:blank"; }
