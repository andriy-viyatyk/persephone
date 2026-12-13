export type DeferredCatalogInstallSlot = { readonly kind: "not-implemented" };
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
    readonly installParent: DeferredCatalogInstallSlot | { readonly kind: "siteExtensionsSetting" | "userDataTools" };
    readonly registration: DeferredCatalogInstallSlot | { readonly kind: "siteExtensionTrust" | "toolsTrust" };
}
