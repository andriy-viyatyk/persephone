import { validateSiteExtensionFetchHosts } from "../site-extension-hosts";
import { validateSiteExtensionHosts } from "../site-extension-validation";
import { validateSiteExtensionRequestRules } from "../site-extension-request-rules";
import { validateToolsManifest } from "../tools/tools-manifest";
import type { ToolsManifest } from "../tools/tools-manifest";
import type { OnDemandCatalogKindDescription } from "./catalog-kind";
import type { CatalogManifestSummary, OnDemandCatalogKind } from "./catalog-result";

/** Validate a selected release manifest and project only bounded, non-secret metadata. */
export function summarizeCatalogManifest(
    kind: OnDemandCatalogKindDescription,
    text: string,
    id: string,
    tagVersion: string,
): CatalogManifestSummary {
    const release = kind.readReleaseVersion(text, id, tagVersion);
    if ("error" in release) throw new TypeError(release.error);
    return summarizers[kind.kind](parseManifest(text));
}

const summarizers: Record<OnDemandCatalogKind, (manifest: Record<string, unknown>) => CatalogManifestSummary> = {
    toolset: (manifest) => {
        const validation = validateToolsManifest(manifest);
        if (!validation.ok) throw new TypeError(validation.errors.join(" "));
        const toolset = manifest as unknown as ToolsManifest;
        const tools = toolset.tools;
        if (tools.some((tool) => tool.env !== undefined && (!Array.isArray(tool.env) || !tool.env.every((name) => typeof name === "string")))) {
            throw new TypeError("Tool env must be an array of strings when present.");
        }
        return {
            kind: "toolset",
            name: toolset.name,
            description: typeof toolset.description === "string" ? toolset.description : "",
            tools: tools.map((tool) => ({ name: tool.name, description: tool.description })),
            envNames: [...new Set(tools.flatMap((tool) => tool.env ?? []))],
        };
    },
    siteExtension: (manifest) => {
        const name = nonEmptyString(manifest.name, "name");
        const description = nonEmptyString(manifest.description, "description");
        const hosts = validateSiteExtensionHosts(manifest.hosts);
        const fetchHosts = validateSiteExtensionFetchHosts(manifest.fetchHosts === undefined ? [] : manifest.fetchHosts);
        const requestRules = validateSiteExtensionRequestRules(manifest.requestRules === undefined ? [] : manifest.requestRules);
        if (!hosts) throw new TypeError("hosts must contain exact lower-case hostnames.");
        if (!fetchHosts) throw new TypeError("fetchHosts must contain at most 32 exact lower-case DNS hostnames.");
        if (!requestRules) throw new TypeError("requestRules must contain valid blocking rules.");
        return { kind: "siteExtension", name, description, hosts, fetchHosts, requestRules };
    },
};

function parseManifest(text: string): Record<string, unknown> {
    let value: unknown;
    try { value = JSON.parse(text) as unknown; }
    catch { throw new TypeError("Manifest does not contain valid JSON."); }
    if (typeof value !== "object" || value === null || Array.isArray(value)) throw new TypeError("Manifest must be an object.");
    return value as Record<string, unknown>;
}

function nonEmptyString(value: unknown, field: string): string {
    if (typeof value !== "string" || !value.trim()) throw new TypeError(`${field} must be a non-empty string.`);
    return value;
}
