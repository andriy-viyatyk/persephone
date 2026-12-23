import { fetchSiteExtensionText, cancelSiteExtensionFetches } from "../../main/site-extensions/site-extension-fetch-service";
import { siteExtensionTrustService } from "../../main/site-extensions/site-extension-trust-service";
import { siteExtensionRequestService } from "../../main/site-extensions/site-extension-request-service";
import type { SiteExtensionsApi } from "../contracts/site-extensions";
import { bindDomain } from "./endpoint-registry";



export function initSiteExtensionsHandlers(): void {
    bindDomain<SiteExtensionsApi>({
        fetchSiteExtensionText: (event, tab, id, url) => fetchSiteExtensionText(event.sender, tab, id, url),
        cancelSiteExtensionFetches: async (event, tab) => cancelSiteExtensionFetches(event.sender.id, tab),
        getSiteExtensionTrust: () => siteExtensionTrustService.getSnapshot(),
        bindSiteExtensionFolder: (_event, folder: string) => siteExtensionTrustService.bindFolder(folder),
        trustSiteExtension: (_event, id: string, hosts: string[], fetchHosts: string[], requestRules, folder: string) =>
            siteExtensionTrustService.trust(id, hosts, fetchHosts, requestRules, folder),
        publishSiteExtensionRequestRules: async (_event, snapshot) => siteExtensionRequestService.replaceSnapshot(snapshot),
        revokeSiteExtensionTrust: (_event, id: string) => siteExtensionTrustService.revoke(id),
        setSiteExtensionEnabled: (_event, id: string, enabled: boolean) =>
            siteExtensionTrustService.setEnabled(id, enabled),
    });
}
