/** Return the installed source name when an ID is already owned by a different source. */
export function catalogInstallConflict<T extends { id: string; sourceKey: string }>(
    installed: readonly T[], id: string, sourceKey: string,
): T | undefined {
    return installed.find((record) => record.id === id && record.sourceKey !== sourceKey);
}
