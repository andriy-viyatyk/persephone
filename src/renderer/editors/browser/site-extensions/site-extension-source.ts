import { siteExtensionTrust } from "../../../api/site-extensions/site-extension-trust";
import type { SiteExtensionRecord } from "../../../api/site-extensions/site-extensions";
import { fs } from "../../../api/fs";
import { api } from "../../../../ipc/renderer/api";
import { matchTemporarySiteExtensionHost } from "../../../../shared/temporary-site-extension";
import { resolveTemporaryExtensionSources, type ResolvedTemporaryExtensionSources } from "./temporary-extension-sources";
import { savedSiteExtensionPredicate, temporarySiteExtensionPredicate } from "./site-runtime-calls";
import { extensionError, NOT_CURRENT, type InjectionResult } from "./site-extension-result";
import type { TemporarySiteExtensionEntry, TemporarySiteExtensions } from "./TemporarySiteExtensions";

export type LoadedSiteExtensionSource = ResolvedTemporaryExtensionSources;
export type SiteExtensionFailureMoment = "attach" | "teardown" | "unowned-teardown";

/** The one rule for "this URL is the https page of a saved extension's host". */
export function isSavedHostPage(url: URL, host: string): boolean {
    return url.protocol === "https:" && url.hostname === host;
}

/** Everything that differs between a saved and a temporary extension. The controller never asks which one it has. */
export interface SiteExtensionSource {
    readonly id: string;
    readonly name: string;
    readonly host: string;
    readonly hosts: string[];
    readonly fetchHosts: string[];
    readonly requestRules: SiteExtensionRecord["requestRules"];
    /** JSON text injected as `params`. */
    readonly params: string;
    /** Equal identity means "the same extension". */
    readonly identity: string;
    /** Sweep a page-side extension that no document owns before injecting. */
    readonly claimsUnownedPageExtension: boolean;
    /** Keep a cancelled document after a failed injection (the page-side marker may remain). */
    readonly retainsFailedDocument: boolean;
    /** Set: fetch requests are answered with this text. */
    readonly fetchUnavailableReason?: string;
    /** Page-side `location` check. */
    pagePredicate(): string;
    /** Host-side URL check. */
    matches(url: URL): boolean;
    /** Policy only: private session, trust, registry revision. */
    isAllowed(): boolean;
    loadSource(): Promise<LoadedSiteExtensionSource>;
    failureStatus(moment: SiteExtensionFailureMoment): InjectionResult;
    fetchText(fetchKey: string, url: string): Promise<{ text?: string; error?: string }>;
    cancelFetches(fetchKey: string): void;
}

export interface SavedSourceContext { isPrivateSession(): boolean }

export class SavedSiteExtensionSource implements SiteExtensionSource {
    readonly id: string;
    readonly name: string;
    readonly hosts: string[];
    readonly fetchHosts: string[];
    readonly requestRules: SiteExtensionRecord["requestRules"];
    readonly params = "{}";
    readonly claimsUnownedPageExtension = false;
    readonly retainsFailedDocument = false;

    constructor(
        private readonly extension: SiteExtensionRecord,
        readonly host: string,
        private readonly context: SavedSourceContext,
    ) {
        this.id = extension.id;
        this.name = extension.name;
        this.hosts = [...extension.hosts];
        this.fetchHosts = [...extension.fetchHosts];
        this.requestRules = extension.requestRules.map((rule) => ({ ...rule }));
    }

    get identity(): string { return `saved:${this.id}`; }
    pagePredicate(): string { return savedSiteExtensionPredicate(this.host); }
    matches(url: URL): boolean { return isSavedHostPage(url, this.host); }
    isAllowed(): boolean {
        return !this.context.isPrivateSession() && siteExtensionTrust.isGranted(this) && this.hosts.includes(this.host);
    }
    async loadSource(): Promise<LoadedSiteExtensionSource> {
        return { source: await fs.read(this.extension.scriptPath), files: [] };
    }
    failureStatus(): InjectionResult { return NOT_CURRENT; }
    fetchText(fetchKey: string, url: string): Promise<{ text?: string; error?: string }> {
        return api.fetchSiteExtensionText(fetchKey, this.id, url);
    }
    cancelFetches(fetchKey: string): void {
        void api.cancelSiteExtensionFetches(fetchKey).catch((): undefined => undefined);
    }
}

export class TemporarySiteExtensionSource implements SiteExtensionSource {
    readonly id: string;
    readonly name: string;
    readonly host: string;
    readonly hosts: string[];
    readonly fetchHosts: string[] = [];
    readonly requestRules: SiteExtensionRecord["requestRules"] = [];
    readonly params: string;
    readonly claimsUnownedPageExtension = true;
    readonly retainsFailedDocument = true;
    readonly fetchUnavailableReason = "Fetch is unavailable for temporary site extensions";

    static identityOf(entry: TemporarySiteExtensionEntry): string { return `temporary:${entry.revision}`; }

    constructor(readonly entry: TemporarySiteExtensionEntry, private readonly registry: TemporarySiteExtensions) {
        this.id = `temporary-${entry.revision}-${crypto.randomUUID()}`;
        this.name = entry.name ?? temporaryExtensionDisplayName(entry.scriptPath);
        this.host = entry.hostname;
        this.hosts = [entry.hostname];
        this.params = entry.serializedParams;
    }

    get identity(): string { return TemporarySiteExtensionSource.identityOf(this.entry); }
    pagePredicate(): string { return temporarySiteExtensionPredicate(this.entry.hostname, this.entry.explicitPort); }
    matches(url: URL): boolean { return matchTemporarySiteExtensionHost(url, [this.entry])?.entry === this.entry; }
    isAllowed(): boolean { return this.registry.isCurrent(this.entry); }

    async loadSource(): Promise<LoadedSiteExtensionSource> {
        const { entry } = this;
        if (entry.source !== undefined) return { source: entry.source, files: [] };
        if (entry.sourceProvider) return { source: await entry.sourceProvider(), files: [] };
        if (entry.scriptPath === undefined) throw new Error("Temporary extension has no scriptPath.");
        return resolveTemporaryExtensionSources(entry.scriptPath);
    }

    failureStatus(moment: SiteExtensionFailureMoment): InjectionResult {
        return extensionError(moment === "attach" ? "Browser target could not be attached for injection."
            : moment === "teardown" ? "The previous page extension could not be cleaned up."
                : "A previous page extension could not be cleaned up.");
    }
    fetchText(): Promise<{ error: string }> { return Promise.resolve({ error: this.fetchUnavailableReason }); }
    cancelFetches(): void { /* no main-process fetches exist for a temporary extension */ }
}

function temporaryExtensionDisplayName(scriptPath?: string | string[]): string {
    if (typeof scriptPath === "string") return scriptPath;
    if (scriptPath?.length) return `${scriptPath[0]} (+${scriptPath.length - 1} files)`;
    return "inline script";
}
