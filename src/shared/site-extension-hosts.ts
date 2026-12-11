/** DNS syntax shared by domain-anchored request rules and fetch grants. */
export function isSiteExtensionDnsHostname(host: unknown): host is string {
    if (typeof host !== "string" || host.length > 253 || host !== host.toLowerCase() || host.endsWith(".")) return false;
    if (!/^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/.test(host)
        || host.split(".").some(label => label.length > 63)) return false;
    return true;
}

function isNumericIpLiteral(host: string): boolean {
    return /^\d+(?:\.\d+)*$/.test(host);
}

/** Host strings the URL parser interprets as an IP address rather than a DNS name. */
export function isSiteExtensionIpLiteral(host: string): boolean {
    try {
        const parsed = new URL(`https://${host}`);
        return parsed.hostname !== host || /^\d+\.\d+\.\d+\.\d+$/.test(host);
    } catch { return false; }
}

/** Exact public-looking DNS names accepted for privileged extension fetch grants. */
export function isSiteExtensionFetchHost(host: unknown): host is string {
    if (!isSiteExtensionDnsHostname(host) || host === "localhost" || host.endsWith(".localhost")
        || isSiteExtensionIpLiteral(host) || isNumericIpLiteral(host)) return false;
    try {
        const url = new URL(`https://${host}`);
        return url.hostname === host;
    } catch { return false; }
}

export function validateSiteExtensionFetchHosts(value: unknown): string[] | undefined {
    if (!Array.isArray(value) || value.length > 32 || !value.every(isSiteExtensionFetchHost)) return undefined;
    return [...new Set(value)];
}
