export interface BoardNetworkAddress {
    address: string;
    family: number;
}

export interface PinnedLookupOptions {
    family?: number;
    all?: boolean;
}

type PinnedLookupCallback = (
    error: (Error & { code?: string }) | null,
    addressOrAddresses?: string | BoardNetworkAddress[],
    family?: number,
) => void;

/** Address ranges that are not globally routable internet destinations. */
export function isPrivateAddress(address: string, isIP: (address: string) => number): boolean {
    const value = address.toLowerCase().split("%", 1)[0];
    const family = isIP(value);
    if (family === 4) {
        const [first, second] = value.split(".").map(Number);
        return first === 0 || first === 10 || first === 127 || (first === 100 && second >= 64 && second <= 127)
            || (first === 169 && second === 254) || (first === 172 && second >= 16 && second <= 31)
            || (first === 192 && second === 168) || first >= 224;
    }
    if (family === 6) {
        if (value.startsWith("::ffff:")) return isPrivateAddress(value.slice(7), isIP);
        return value === "::" || value === "::1" || value.startsWith("fc") || value.startsWith("fd")
            || /^fe[89ab]/.test(value);
    }
    return true;
}

/** The address that a connection really reaches: IPv4 written as IPv6, and the unspecified IPv4 address. */
function reachedAddress(address: string): string {
    const value = address.toLowerCase();
    const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(value);
    if (hex) {
        const [high, low] = [parseInt(hex[1], 16), parseInt(hex[2], 16)];
        return reachedAddress(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`);
    }
    if (value.startsWith("::ffff:")) return reachedAddress(value.slice(7));
    return value === "0.0.0.0" ? "127.0.0.1" : value;
}

/** Create a DNS lookup callback that can return only addresses already checked by the caller. */
export function pinnedLookup(addresses: BoardNetworkAddress[]) {
    return (
        _hostname: string,
        options: PinnedLookupOptions | number,
        callback: PinnedLookupCallback,
    ): void => {
        const normalizedOptions = typeof options === "number" ? { family: options } : options;
        const matches = normalizedOptions.family === 4 || normalizedOptions.family === 6
            ? addresses.filter((entry) => entry.family === normalizedOptions.family)
            : addresses;
        if (matches.length === 0) {
            const error = Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" });
            callback(error);
            return;
        }
        if (normalizedOptions.all) {
            callback(null, matches);
            return;
        }
        callback(null, matches[0].address, matches[0].family);
    };
}

export async function assertBoardNetworkAllowed(
    url: URL,
    policy: BoardNetworkPolicy,
    dependencies: { lookup: (host: string, options: { all: true; verbatim: true }) => Promise<BoardNetworkAddress[]>; isIP: (address: string) => number },
    /** `resolveNames: false` for a routed request: the proxy resolves the name, so no local lookup may see it. */
    options: { resolveNames?: boolean } = {},
): Promise<BoardNetworkAddress[]> {
    if (policy.network === false) throw BoardGrant.deny("network");
    const port = Number(url.port || (url.protocol === "https:" ? 443 : 80));
    const mcp = new URL(policy.mcpUrl);
    const targetHost = url.hostname.replace(/^\[|\]$/g, "");
    const mcpHost = mcp.hostname.replace(/^\[|\]$/g, "");
    if (!policy.appScripting && targetHost.toLowerCase() === mcpHost.toLowerCase()
        && port === Number(mcp.port || (mcp.protocol === "https:" ? 443 : 80))) {
        throw BoardGrant.deny("appScripting");
    }
    const family = dependencies.isIP(targetHost);
    const unresolved = !family && options.resolveNames === false;
    const addresses = family ? [{ address: targetHost, family }]
        : unresolved ? (/(^|\.)localhost\.?$/i.test(targetHost) ? [{ address: "127.0.0.1", family: 4 }] : [])
            : await dependencies.lookup(targetHost, { all: true, verbatim: true });
    if (!addresses.length && !unresolved) throw new Error(`DNS resolution returned no addresses for ${targetHost}.`);
    const mcpFamily = dependencies.isIP(mcpHost);
    const mcpAddresses = mcpFamily ? [{ address: mcpHost, family: mcpFamily }]
        : await dependencies.lookup(mcpHost, { all: true, verbatim: true })
            .catch((): { address: string; family: number }[] => []);
    if (!policy.appScripting && port === Number(mcp.port || (mcp.protocol === "https:" ? 443 : 80))
        && addresses.some(({ address }) => mcpAddresses.some(
            (mcpAddress) => reachedAddress(address) === reachedAddress(mcpAddress.address)))) {
        throw BoardGrant.deny("appScripting");
    }
    if (policy.network === "internet" && addresses.some(({ address }) => isPrivateAddress(address, dependencies.isIP))) {
        throw BoardGrant.deny("network");
    }
    return addresses;
}
import { BoardGrant, type BoardNetworkPolicy } from "./board/board-grant";

export type { BoardNetworkPolicy } from "./board/board-grant";

/** A proxy that a board names is its destination: the rule of a target, and only the checked addresses are connected to. */
export async function assertBoardProxyAllowed(
    host: string,
    port: number,
    policy: BoardNetworkPolicy,
    dependencies: Parameters<typeof assertBoardNetworkAllowed>[2],
): Promise<{ host: string; addresses: BoardNetworkAddress[] }> {
    // An http: URL writes every IPv4 spelling (decimal, hex, short) as dotted numbers.
    const url = new URL(`http://${host.includes(":") && !host.startsWith("[") ? `[${host}]` : host}:${port}/`);
    const addresses = await assertBoardNetworkAllowed(url, policy, dependencies);
    return { host: url.hostname.replace(/^\[|\]$/g, ""), addresses };
}
