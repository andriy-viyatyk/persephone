import { parseBrowserPartition } from "../../shared/browser-partition";

/** Persistent browser profile partitions are the only saved-extension sessions. */
export function isPersistentBrowserProfilePartition(partition: unknown): partition is string {
    return typeof partition === "string"
        && parseBrowserPartition(partition)?.kind === "profile"
        && partition.length <= 256;
}

/** Partitions a profile proxy may be set on: a saved profile without a line terminator, or Incognito. */
export function isProxyablePartition(partition: string): boolean {
    const parsed = parseBrowserPartition(partition);
    if (parsed?.kind === "incognito") return true;
    return parsed?.kind === "profile" && !/[\n\r\u2028\u2029]/.test(parsed.profileName);
}
