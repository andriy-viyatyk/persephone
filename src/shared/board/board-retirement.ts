import { compareVersions, normalizeVersionRequirement } from "../version-utils";

/** Whether an advertised catalog entry remains visible to discovery at this app version. */
export function isBoardCatalogDiscoverable(retiredInAppVersion: unknown, appVersion: string): boolean {
    const retirement = normalizeVersionRequirement(retiredInAppVersion);
    return !retirement || !appVersion || compareVersions(appVersion, retirement) > 0;
}
