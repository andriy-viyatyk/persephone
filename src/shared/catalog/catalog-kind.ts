import type { OnDemandCatalogKind } from "./catalog-result";

export type CatalogKindId = CatalogKindDescription["kind"];

export interface CatalogKindDescription {
    readonly kind: "board" | "toolset" | "siteExtension";
    readonly catalogFile: string;
    readonly entriesKey: "boards" | "toolsets" | "siteExtensions";
    readonly isValidId: (id: string) => boolean;
    readonly defaultPath: (id: string) => string;
    readonly formatTag: (id: string, version: string) => string;
    readonly manifestFile: string;
    readonly readReleaseVersion: (text: string, id: string, tagVersion: string) => { version: string } | { error: string };
}

/** The kinds that are installed on demand (every catalog kind but boards). */
export interface OnDemandCatalogKindDescription extends CatalogKindDescription {
    readonly kind: OnDemandCatalogKind;
    readonly label: "toolset" | "site extension";
    readonly validateManifest: (text: string, id: string) => { version?: string };
}
