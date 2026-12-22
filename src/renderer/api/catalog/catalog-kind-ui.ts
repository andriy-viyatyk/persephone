import { onDemandCatalogKinds } from "../../../shared/catalog/catalog-kinds";
import type { OnDemandCatalogKind } from "../../../shared/catalog/catalog-result";
import { ExtensionIcon, ToolsIcon } from "../../theme/icons";

/** The renderer's texts and icon of each on-demand catalog kind. */
export const catalogKindUi = {
    toolset: {
        descriptor: onDemandCatalogKinds.toolset,
        icon: ToolsIcon,
        kindLabel: "tools.catalogToolsetKind",
        publishTitle: "tools.catalogPublishToolset",
        releaseTitle: "tools.catalogReleaseToolset",
        publishVersionRequired: "tools.catalogPublishToolsetVersionRequired",
        noneInRepositories: "tools.noToolsetsInRepositories",
        repositoriesHelp: "tools.toolsetsInRepositoriesHelp",
        noneInCatalogs: "tools.noToolsetsInCatalogs",
        noMatch: "tools.noToolsetsMatch",
        actionFailed: "tools.catalogActionFailed",
    },
    siteExtension: {
        descriptor: onDemandCatalogKinds.siteExtension,
        icon: ExtensionIcon,
        kindLabel: "tools.catalogSiteExtensionKind",
        publishTitle: "tools.catalogPublishSiteExtension",
        releaseTitle: "tools.catalogReleaseSiteExtension",
        publishVersionRequired: "tools.catalogPublishStrictSemVer",
        noneInRepositories: "tools.noSiteExtensionsInRepositories",
        repositoriesHelp: "tools.siteExtensionsInRepositoriesHelp",
        noneInCatalogs: "tools.noSiteExtensionsInCatalogs",
        noMatch: "tools.noSiteExtensionsMatch",
        actionFailed: "tools.siteExtensionActionFailed",
    },
} as const satisfies Record<OnDemandCatalogKind, object>;
