import type { OnDemandCatalogKindDescription } from "./catalog-kind";
import type { OnDemandCatalogKind } from "./catalog-result";
import { isSafeCatalogSegment } from "./catalog-format";
import { readCatalogManifestVersion } from "./catalog-manifest";
import { isValidSiteExtensionId, validateSiteExtensionHosts } from "../site-extension-validation";
import { validateSiteExtensionFetchHosts } from "../site-extension-hosts";
import { validateSiteExtensionRequestRules } from "../site-extension-request-rules";
import { validateToolsManifest } from "../tools/tools-manifest";
import { parseStrictSemVer } from "../version-utils";

export const NON_BOARD_TAG_NAMESPACES = ["tools", "extensions"] as const;
export type NonBoardTagNamespace = typeof NON_BOARD_TAG_NAMESPACES[number];
export const onDemandCatalogNamespace = {
    toolset: NON_BOARD_TAG_NAMESPACES[0],
    siteExtension: NON_BOARD_TAG_NAMESPACES[1],
} as const satisfies Record<"toolset" | "siteExtension", NonBoardTagNamespace>;

export function isNonBoardTagRef(tag: string): boolean {
    const tagName = tag.startsWith("refs/tags/") ? tag.slice("refs/tags/".length) : tag;
    return NON_BOARD_TAG_NAMESPACES.some((namespace) => tagName.startsWith(`${namespace}/`));
}

export function formatToolsetCatalogTag(id: string, version: string): string {
    return `tools/${id}/v${version}`;
}

export function formatSiteExtensionCatalogTag(id: string, version: string): string {
    return `extensions/${id}/v${version}`;
}

function catalogDefaultPath(id: string, prefix: string, isValidId: (value: string) => boolean, kindLabel: string): string {
    if (!isValidId(id) || id.length > 255) throw new TypeError(`Invalid ${kindLabel} catalog id.`);
    return `${prefix}/${id}`;
}

function parsePublishManifest(kind: OnDemandCatalogKindDescription, text: string, id: string): Record<string, unknown> {
    if (!kind.isValidId(id)) throw new TypeError(`Invalid ${kind.kind} catalog id.`);
    let value: unknown;
    try { value = JSON.parse(text) as unknown; }
    catch { throw new TypeError(`${kind.manifestFile} must contain valid JSON.`); }
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new TypeError(`${kind.manifestFile} must be a JSON object.`);
    return value as Record<string, unknown>;
}

export const toolsetCatalogKind: OnDemandCatalogKindDescription = {
    kind: "toolset",
    // eslint-disable-next-line vanilla-view/no-hardcoded-ui-strings -- an identifier for error texts, not UI text
    label: "toolset",
    validateManifest: (text, id) => {
        const manifest = parsePublishManifest(toolsetCatalogKind, text, id);
        const validation = validateToolsManifest(manifest);
        if (!validation.ok) throw new TypeError(validation.errors.join(" "));
        if (manifest.name !== id) throw new TypeError(`The toolset name must match its folder name (${id}).`);
        if (manifest.version !== undefined && (typeof manifest.version !== "string" || !parseStrictSemVer(manifest.version))) {
            throw new TypeError("Toolset version must be strict SemVer.");
        }
        return typeof manifest.version === "string" ? { version: manifest.version } : {};
    },
    catalogFile: "tools-catalog.json",
    entriesKey: "toolsets",
    isValidId: isSafeCatalogSegment,
    defaultPath: (id) => catalogDefaultPath(id, "tools", isSafeCatalogSegment, "toolset"),
    formatTag: formatToolsetCatalogTag,
    manifestFile: "tools-manifest.json",
    readReleaseVersion: (text, id, tagVersion) => readCatalogManifestVersion(text, tagVersion, { requiredName: id }),
};

export const siteExtensionCatalogKind: OnDemandCatalogKindDescription = {
    kind: "siteExtension",
    // eslint-disable-next-line vanilla-view/no-hardcoded-ui-strings -- an identifier for error texts, not UI text
    label: "site extension",
    validateManifest: (text, id) => {
        const manifest = parsePublishManifest(siteExtensionCatalogKind, text, id);
        if (typeof manifest.name !== "string" || !manifest.name.trim() || typeof manifest.version !== "string" || !parseStrictSemVer(manifest.version)
            || typeof manifest.description !== "string" || !manifest.description.trim()
            || !validateSiteExtensionHosts(manifest.hosts)
            || !validateSiteExtensionFetchHosts(manifest.fetchHosts === undefined ? [] : manifest.fetchHosts)
            || !validateSiteExtensionRequestRules(manifest.requestRules === undefined ? [] : manifest.requestRules)) {
            throw new TypeError("Site extension manifest is invalid.");
        }
        if (manifest.script !== undefined && (typeof manifest.script !== "string" || !manifest.script.trim()
            || /^[a-z]:[\\/]|^[\\/]{1,2}/i.test(manifest.script) || manifest.script.split(/[\\/]/).includes(".."))) {
            throw new TypeError("Site extension script path must stay inside the extension folder.");
        }
        return { version: manifest.version };
    },
    catalogFile: "extensions-catalog.json",
    entriesKey: "siteExtensions",
    isValidId: isValidSiteExtensionId,
    defaultPath: (id) => catalogDefaultPath(id, "site-extensions", isValidSiteExtensionId, "site extension"),
    formatTag: formatSiteExtensionCatalogTag,
    manifestFile: "manifest.json",
    readReleaseVersion: (text, _id, tagVersion) => readCatalogManifestVersion(text, tagVersion),
};

export const onDemandCatalogKinds: Record<OnDemandCatalogKind, OnDemandCatalogKindDescription> = {
    toolset: toolsetCatalogKind,
    siteExtension: siteExtensionCatalogKind,
};
