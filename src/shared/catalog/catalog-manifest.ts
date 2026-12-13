import { parseStrictSemVer } from "../version-utils";

export interface CatalogManifestVersionPolicy {
    readonly requiredName?: string;
}

/** Read a release manifest's version without applying its owner's full manifest or trust policy. */
export function readCatalogManifestVersion(
    text: string,
    tagVersion: string,
    policy: CatalogManifestVersionPolicy = {},
): { version: string } | { error: string } {
    let value: unknown;
    try { value = JSON.parse(text) as unknown; }
    catch { return { error: "Manifest does not contain valid JSON." }; }
    if (!isRecord(value)) return { error: "Manifest must be a JSON object." };
    if (policy.requiredName !== undefined && value.name !== policy.requiredName) {
        return { error: `Manifest name must match catalog id ${policy.requiredName}.` };
    }
    if (typeof value.version !== "string" || !parseStrictSemVer(value.version)) {
        return { error: "Manifest must contain a valid version." };
    }
    if (value.version !== tagVersion) return { error: `Manifest version must exactly match tag version ${tagVersion}.` };
    return { version: value.version };
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
