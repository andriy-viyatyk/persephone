import type { SiteExtensionTrustSnapshot } from "../../ipc/api-types";
import { api } from "../../ipc/renderer/api";
import rendererEvents from "../../ipc/renderer/renderer-events";
import { MainSnapshotMirror } from "../core/state/MainSnapshotMirror";
import type { SiteExtensionRecord } from "./site-extensions";
import { validateSiteExtensionRequestRules, sameSiteExtensionRequestRules, type SiteExtensionRequestRule } from "../../shared/site-extension-request-rules";

function normalized(hosts: string[]): string[] { return [...new Set(hosts)].sort(); }
export function sameSiteExtensionHostSet(left: string[], right: string[]): boolean {
    return JSON.stringify(normalized(left)) === JSON.stringify(normalized(right));
}

class SiteExtensionTrust extends MainSnapshotMirror<SiteExtensionTrustSnapshot> {
    private boundFolder: string | undefined;
    private publishRules: (() => Promise<void>) | undefined;

    constructor() { super({}); }

    protected fetch(): Promise<SiteExtensionTrustSnapshot> { return api.getSiteExtensionTrust(); }
    protected subscribeToMain(): void {
        this.attach(rendererEvents["eSiteExtensionTrustChanged"], (snapshot) => this.apply(snapshot));
    }
    protected override normalize(snapshot: SiteExtensionTrustSnapshot): SiteExtensionTrustSnapshot {
        return Object.fromEntries(Object.entries(snapshot).map(([id, grant]) => [id, {
            hosts: [...grant.hosts],
            fetchHosts: [...grant.fetchHosts],
            requestRules: (validateSiteExtensionRequestRules(grant.requestRules ?? []) ?? []).map((rule) => ({ ...rule })),
            enabled: grant.enabled,
        }]));
    }
    get(id: string) { return this.snapshot[id]; }
    setRequestRulesPublisher(publish: () => Promise<void>): void { this.publishRules = publish; }

    isGranted(extension: SiteExtensionRecord): boolean;
    isGranted(extension: Pick<SiteExtensionRecord, "id" | "hosts" | "fetchHosts" | "requestRules">): boolean;
    isGranted(extension: Pick<SiteExtensionRecord, "id" | "hosts" | "fetchHosts" | "requestRules">): boolean {
        const grant = this.get(extension.id);
        return !!grant?.enabled && sameSiteExtensionHostSet(grant.hosts, extension.hosts)
            && sameSiteExtensionHostSet(grant.fetchHosts, extension.fetchHosts)
            && sameSiteExtensionRequestRules(grant.requestRules, extension.requestRules);
    }

    /** Tell main which folder extensions are read from; main drops every grant when it changes. */
    async bindFolder(folder: string): Promise<void> {
        this.apply(await api.bindSiteExtensionFolder(folder));
        this.boundFolder = folder;
    }
    async trust(id: string, hosts: string[], fetchHosts: string[], requestRules: SiteExtensionRequestRule[]): Promise<void> {
        if (!this.boundFolder) throw new Error("The site extensions folder is not known yet.");
        this.apply(await api.trustSiteExtension(id, hosts, fetchHosts, requestRules, this.boundFolder));
        await this.publishRules?.();
    }
    async revoke(id: string): Promise<void> { this.apply(await api.revokeSiteExtensionTrust(id)); await this.publishRules?.(); }
    async setEnabled(id: string, enabled: boolean): Promise<void> { this.apply(await api.setSiteExtensionEnabled(id, enabled)); await this.publishRules?.(); }
}

export const siteExtensionTrust = new SiteExtensionTrust();
