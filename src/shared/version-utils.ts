/**
 * Shared semver-ish version parse + compare, usable from BOTH the main and renderer
 * bundles. Kept import-free on purpose: `version-service.ts` (main) must not leak its
 * electron / app-state-store / open-windows imports into the renderer, which needs the same
 * compare for the published-boards catalog (compatibility + update detection).
 */

export function parseVersion(version: string): number[] {
    const cleaned = version.replace(/^v/, "");
    return cleaned.split(".").map((part) => parseInt(part, 10) || 0);
}

export interface StrictSemVer {
    readonly major: string;
    readonly minor: string;
    readonly patch: string;
    readonly prerelease: readonly string[];
    readonly build: readonly string[];
}

const STRICT_SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

/** Parse the complete SemVer 2.0 form, returning undefined for anything else. */
export function parseStrictSemVer(version: string): StrictSemVer | undefined {
    const match = STRICT_SEMVER.exec(version);
    if (!match) return undefined;

    const prerelease = match[4]?.split(".") ?? [];
    if (prerelease.some((identifier) => /^\d+$/.test(identifier) && identifier.length > 1 && identifier[0] === "0")) {
        return undefined;
    }

    return {
        major: match[1],
        minor: match[2],
        patch: match[3],
        prerelease,
        build: match[5]?.split(".") ?? [],
    };
}

function compareNumericIdentifiers(left: string, right: string): number {
    if (left.length !== right.length) return left.length < right.length ? -1 : 1;
    return left === right ? 0 : left < right ? -1 : 1;
}

function compareSemVer(left: StrictSemVer, right: StrictSemVer): number {
    for (const component of ["major", "minor", "patch"] as const) {
        const comparison = compareNumericIdentifiers(left[component], right[component]);
        if (comparison !== 0) return comparison;
    }

    if (left.prerelease.length === 0 || right.prerelease.length === 0) {
        if (left.prerelease.length === right.prerelease.length) return 0;
        return left.prerelease.length === 0 ? 1 : -1;
    }

    const count = Math.min(left.prerelease.length, right.prerelease.length);
    for (let index = 0; index < count; index++) {
        const leftIdentifier = left.prerelease[index];
        const rightIdentifier = right.prerelease[index];
        const leftNumeric = /^\d+$/.test(leftIdentifier);
        const rightNumeric = /^\d+$/.test(rightIdentifier);
        let comparison: number;
        if (leftNumeric && rightNumeric) {
            comparison = compareNumericIdentifiers(leftIdentifier, rightIdentifier);
        } else if (leftNumeric !== rightNumeric) {
            comparison = leftNumeric ? -1 : 1;
        } else {
            comparison = leftIdentifier === rightIdentifier ? 0 : leftIdentifier < rightIdentifier ? -1 : 1;
        }
        if (comparison !== 0) return comparison;
    }

    return left.prerelease.length === right.prerelease.length
        ? 0
        : left.prerelease.length < right.prerelease.length ? -1 : 1;
}

/** Returns 1 if `latest` > `current`, -1 if `latest` < `current`, 0 if equal. */
export function compareVersions(current: string, latest: string): number {
    const currentSemVer = parseStrictSemVer(current);
    const latestSemVer = parseStrictSemVer(latest);
    if (currentSemVer && latestSemVer) return compareSemVer(latestSemVer, currentSemVer);

    const currentParts = parseVersion(current);
    const latestParts = parseVersion(latest);

    const maxLength = Math.max(currentParts.length, latestParts.length);

    for (let i = 0; i < maxLength; i++) {
        const currentPart = currentParts[i] || 0;
        const latestPart = latestParts[i] || 0;

        if (latestPart > currentPart) return 1;
        if (latestPart < currentPart) return -1;
    }

    return 0;
}

/** Return a usable semver-like version requirement, or undefined for malformed input. */
export function normalizeVersionRequirement(raw: unknown): string | undefined {
    if (typeof raw !== "string") return undefined;
    const version = raw.trim();
    return /^v?\d+(?:\.\d+)*$/.test(version) ? version : undefined;
}

export interface BoardCompatibilityRequirements {
    minAppVersion?: unknown;
    minBridgeVersion?: unknown;
    requiresMinBridgeVersion?: boolean;
}

export interface BoardCompatibilityVersions {
    appVersion?: string;
    bridgeVersion?: string;
}

export interface BoardCompatibilityResult {
    compatible: boolean;
    reason?: string;
}

/** First bridge that understands object-form enforced permissions. */
export const OBJECT_PERMISSION_BRIDGE_VERSION = "1.30.0";

/** Compare the independent app and bridge requirements of a board. */
export function getBoardCompatibility(
    requirements: BoardCompatibilityRequirements,
    versions: BoardCompatibilityVersions,
): BoardCompatibilityResult {
    const minAppVersion = normalizeVersionRequirement(requirements.minAppVersion);
    if (minAppVersion && versions.appVersion
        && compareVersions(versions.appVersion, minAppVersion) > 0) {
        return {
            compatible: false,
            reason: `Requires Persephone ${minAppVersion} or newer (current ${versions.appVersion}).`,
        };
    }

    const minBridgeVersion = normalizeVersionRequirement(requirements.minBridgeVersion);
    if (requirements.requiresMinBridgeVersion
        && (!minBridgeVersion || compareVersions(minBridgeVersion, OBJECT_PERMISSION_BRIDGE_VERSION) > 0)) {
        return {
            compatible: false,
            reason: `Object-form board permissions require minBridgeVersion ${OBJECT_PERMISSION_BRIDGE_VERSION} or newer.`,
        };
    }
    if (minBridgeVersion && versions.bridgeVersion
        && compareVersions(versions.bridgeVersion, minBridgeVersion) > 0) {
        return {
            compatible: false,
            reason: `Requires bridge ${minBridgeVersion} or newer (current ${versions.bridgeVersion}).`,
        };
    }

    return { compatible: true };
}
