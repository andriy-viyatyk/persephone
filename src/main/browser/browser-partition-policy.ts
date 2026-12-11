/** Persistent browser profile partitions are the only saved-extension sessions. */
export function isPersistentBrowserProfilePartition(partition: unknown): partition is string {
    return typeof partition === "string"
        && partition.startsWith("persist:browser-")
        && partition.length > "persist:browser-".length
        && partition.length <= 256;
}
