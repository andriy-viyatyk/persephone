import type { CatalogKindDescription } from "./catalog-kind";
import { isSafeCatalogSegment, parseCatalogDocument } from "./catalog-format";
import type { CatalogEntry } from "./catalog-format";
import { readCatalogManifestVersion } from "./catalog-manifest";
import { isValidSiteExtensionId } from "../site-extension-validation";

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

export const toolsetCatalogKind: CatalogKindDescription = {
    kind: "toolset",
    catalogFile: "tools-catalog.json",
    entriesKey: "toolsets",
    isValidId: isSafeCatalogSegment,
    defaultPath: (id) => catalogDefaultPath(id, "tools", isSafeCatalogSegment, "toolset"),
    formatTag: formatToolsetCatalogTag,
    manifestFile: "tools-manifest.json",
    readReleaseVersion: (text, id, tagVersion) => readCatalogManifestVersion(text, tagVersion, { requiredName: id }),
    installParent: { kind: "userDataTools" },
    registration: { kind: "toolsTrust" },
};

export const siteExtensionCatalogKind: CatalogKindDescription = {
    kind: "siteExtension",
    catalogFile: "extensions-catalog.json",
    entriesKey: "siteExtensions",
    isValidId: isValidSiteExtensionId,
    defaultPath: (id) => catalogDefaultPath(id, "site-extensions", isValidSiteExtensionId, "site extension"),
    formatTag: formatSiteExtensionCatalogTag,
    manifestFile: "manifest.json",
    readReleaseVersion: (text, _id, tagVersion) => readCatalogManifestVersion(text, tagVersion),
    installParent: { kind: "siteExtensionsSetting" },
    registration: { kind: "siteExtensionTrust" },
};

export interface ToolsetCatalog {
    readonly schemaVersion: 1;
    readonly toolsets: readonly CatalogEntry[];
}

export interface SiteExtensionCatalog {
    readonly schemaVersion: 1;
    readonly siteExtensions: readonly CatalogEntry[];
}

/** Parse the bounded toolset catalog with toolset identity and path policy. */
export function parseToolsetCatalog(text: string): ToolsetCatalog {
    const parsed = parseCatalogDocument(text, {
        entriesKey: toolsetCatalogKind.entriesKey,
        entryLabel: "toolset",
        isValidId: toolsetCatalogKind.isValidId,
    });
    return { schemaVersion: parsed.schemaVersion, toolsets: parsed.entries };
}

/** Parse the bounded site-extension catalog with its shared ID policy. */
export function parseSiteExtensionCatalog(text: string): SiteExtensionCatalog {
    const parsed = parseCatalogDocument(text, {
        entriesKey: siteExtensionCatalogKind.entriesKey,
        entryLabel: "site extension",
        isValidId: siteExtensionCatalogKind.isValidId,
    });
    return { schemaVersion: parsed.schemaVersion, siteExtensions: parsed.entries };
}
