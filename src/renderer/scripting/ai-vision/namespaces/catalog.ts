import type { IAiMember, IAiVisionDescriptor } from "ai-vision";
import type { OnDemandCatalogKind } from "../../../../shared/catalog/catalog-result";

const CATALOG_MEMBERS: readonly IAiMember[] = [
    { name: "search", kind: "method", signature: "search(query?)", summary: "Search catalog releases and report errors by source.", help: "A first search fetches every enabled source; if the call times out, call search again. The session cache is reused; query filters id, name and description. Toolset envNames contains variable names only." },
    { name: "refresh", kind: "method", signature: "refresh()", summary: "Reload catalog releases from enabled sources.", help: "Returns source results and errors. If the call times out, call search again to get the ongoing load's result." },
];

const SITE_EXTENSION_CATALOG_MEMBERS: readonly IAiMember[] = [
    ...CATALOG_MEMBERS,
    { name: "install", kind: "method", signature: "install(id, options?: { sourceKey, version })", summary: "Install and trust a site extension after confirmation.", help: "The user must confirm the selected source and release. Installation grants exactly the displayed host, fetch-host, and request-rule permissions." },
    { name: "update", kind: "method", signature: "update(id)", summary: "Update an installed catalog extension after confirmation.", help: "The user must confirm. Changed permissions remain untrusted and the browser asks again." },
    { name: "review", kind: "method", signature: "review(id, sourceKey)", summary: "Review local extension files for a catalog publish without changing anything.", help: "Returns the current file and directory selection with default exclusions. It does not publish or write files." },
    { name: "publish", kind: "method", signature: "publish(id)", summary: "Open the confirmed publish dialog for a local extension.", help: "The user selects the catalog source, reviews files, and confirms the version and publish. The result resolves after the dialog closes." },
    { name: "release", kind: "method", signature: "release(id)", summary: "Open the confirmed release dialog for an installed extension.", help: "The user reviews local changes, confirms the version and release, and the result resolves after the dialog closes." },
];

const TOOLSET_CATALOG_MEMBERS: readonly IAiMember[] = [
    ...CATALOG_MEMBERS,
    { name: "install", kind: "method", signature: "install(id, options?: { sourceKey, version })", summary: "Install and register a toolset after confirmation.", help: "The user must confirm the source, version, tools, and environment variable names. Confirmation authorizes those tools to run.", caution: "runs user-selected scripts" },
    { name: "update", kind: "method", signature: "update(id)", summary: "Update an installed catalog toolset after confirmation.", help: "The user must confirm. New tools and environment variable names are listed before the update." },
    { name: "uninstall", kind: "method", signature: "uninstall(id)", summary: "Remove an installed catalog toolset after confirmation.", help: "The user must confirm. An installed toolset's folder is deleted permanently, with its .env. A folder published from this computer stays and only the registration goes; the result then has folderKept: true.", caution: "may permanently delete the toolset folder and local .env" },
    { name: "review", kind: "method", signature: "review(id, sourceKey)", summary: "Review local toolset files for a catalog publish without changing anything.", help: "Returns the current file and directory selection. .env files are always rejected, including nested files and tracked files." },
    { name: "publish", kind: "method", signature: "publish(id)", summary: "Open the confirmed publish dialog for a local toolset.", help: "The user selects the catalog source, reviews files, enters a missing version, and confirms the publish. The result resolves after the dialog closes.", caution: "publishes executable scripts" },
    { name: "release", kind: "method", signature: "release(id)", summary: "Open the confirmed release dialog for an installed toolset.", help: "The user reviews local changes, confirms the version and release, and the result resolves after the dialog closes.", caution: "publishes executable scripts" },
];

const CATALOG_DESCRIPTIONS: Record<OnDemandCatalogKind, { members: readonly IAiMember[]; summary: string }> = {
    toolset: { members: TOOLSET_CATALOG_MEMBERS, summary: "Toolset releases from enabled catalog sources." },
    siteExtension: { members: SITE_EXTENSION_CATALOG_MEMBERS, summary: "Site-extension releases from enabled catalog sources." },
};

export function describeCatalog(instance: unknown): IAiVisionDescriptor {
    const kind = (instance as { readonly kind: OnDemandCatalogKind }).kind;
    const { members, summary } = CATALOG_DESCRIPTIONS[kind];
    return {
        kind: "Catalog",
        summary,
        members,
        summarize: () => ({ kind: "Catalog", catalogKind: kind }),
    };
}
