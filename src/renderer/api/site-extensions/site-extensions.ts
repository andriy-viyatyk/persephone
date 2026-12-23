import { isValidSiteExtensionId, validateSiteExtensionHosts } from "../../../shared/site-extension-validation";
export { isValidSiteExtensionId, isExactSiteExtensionHost } from "../../../shared/site-extension-validation";
export { validateSiteExtensionHosts } from "../../../shared/site-extension-validation";
import type { SiteExtensionTrustGrant } from "../../../ipc/api-types";
import { validateSiteExtensionFetchHosts } from "../../../shared/site-extension-hosts";
import { validateSiteExtensionRequestRules, type SiteExtensionRequestRule } from "../../../shared/site-extension-request-rules";
import { fpIsInside, fpJoin, fpResolve } from "../../core/utils/file-path";
import { fs } from "../fs";
import { settings } from "../settings/settings";
import { siteExtensionTrust } from "./site-extension-trust";

const MANIFEST_NAME = "manifest.json";

interface SiteExtensionManifest {
    name: string;
    version: string;
    description: string;
    hosts: string[];
    fetchHosts: string[];
    requestRules: SiteExtensionRequestRule[];
    scriptPath: string;
}

interface CachedManifest {
    mtime: number;
    manifest?: SiteExtensionManifest;
    reason?: string;
}

export interface SiteExtensionRecord {
    id: string;
    name: string;
    version: string;
    description: string;
    hosts: string[];
    fetchHosts: string[];
    requestRules: SiteExtensionRequestRule[];
    scriptPath: string;
}

export type SiteExtensionListing =
    | { id: string; status: "invalid"; reason: string }
    | (SiteExtensionRecord & { status: "valid" })
    | (SiteExtensionRecord & { status: "conflict"; conflictingHosts: string[] });

export interface SiteExtensionListingWithTrust {
    id: string;
    listing?: SiteExtensionListing;
    grant?: SiteExtensionTrustGrant;
}

export interface SiteExtensionSummary {
    count: number;
    trusted: number;
    broken: number;
}

function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): value is string {
    return typeof value === "string" && value.trim().length > 0;
}

function isAbsolutePath(value: string): boolean {
    return /^(?:[a-z]:[\\/]|[\\/]{1,2})/i.test(value);
}

function validateManifest(raw: unknown, extensionDir: string): SiteExtensionManifest | string {
    if (!isObject(raw)) return "manifest must be an object";
    if (!nonEmptyString(raw.name)) return "name must be a non-empty string";
    if (!nonEmptyString(raw.version)) return "version must be a non-empty string";
    if (!nonEmptyString(raw.description)) return "description must be a non-empty string";
    const hosts = validateSiteExtensionHosts(raw.hosts);
    if (!hosts) return "hosts must contain exact lower-case hostnames";
    const fetchHosts = validateSiteExtensionFetchHosts(raw.fetchHosts === undefined ? [] : raw.fetchHosts);
    if (!fetchHosts) return "fetchHosts must contain at most 32 exact lower-case DNS hostnames";
    const requestRules = validateSiteExtensionRequestRules(raw.requestRules === undefined ? [] : raw.requestRules);
    if (!requestRules) return "requestRules must contain at most 32 rules with a non-empty match and action \"block\"; use ||hostname^ or an http(s) URL prefix with * wildcards";

    const script = raw.script === undefined ? "extension.js" : raw.script;
    if (!nonEmptyString(script)) return "script must be a non-empty relative path";
    if (isAbsolutePath(script)) return "script path must be relative";
    const scriptPath = fpResolve(extensionDir, script);
    if (!fpIsInside(extensionDir, scriptPath)) {
        return "script path must stay inside the extension folder";
    }

    return {
        name: raw.name,
        version: raw.version,
        description: raw.description,
        hosts,
        fetchHosts,
        requestRules,
        scriptPath,
    };
}

class SiteExtensionStore {
    private readonly manifestCache = new Map<string, CachedManifest>();
    private defaultRootPromise: Promise<string> | undefined;
    private cachedRoot: string | undefined;
    private folderBinding: Promise<void> | undefined;
    private publishRules: ((snapshot: Record<string, SiteExtensionRequestRule[]>) => Promise<void>) | undefined;

    setRequestRulesPublisher(publish: (snapshot: Record<string, SiteExtensionRequestRule[]>) => Promise<void>): void { this.publishRules = publish; }

    invalidate(id: string): void { this.manifestCache.delete(id); }

    /** Re-read and validate the installed manifest and script using the normal listing path. */
    async validateInstalled(id: string): Promise<SiteExtensionRecord & { status: "valid" }> {
        this.invalidate(id);
        const listing = (await this.list()).find((entry) => entry.id === id);
        if (!listing) throw new Error(`Site extension "${id}" is not installed.`);
        if (listing.status !== "valid") throw new Error(listing.status === "invalid" ? listing.reason : "Site extension hosts conflict with another extension.");
        return listing;
    }

    /** `<userData>/data/site-extensions`, used while the "site-extensions.path" setting is empty. */
    getDefaultRoot(): Promise<string> {
        this.defaultRootPromise ??= fs.dataFileName("site-extensions");
        return this.defaultRootPromise;
    }

    /**
     * The folder that holds the extensions: the "site-extensions.path" setting, or the default.
     * Resolves only after main has bound its trust grants to this folder, so no grant made in
     * another folder can be read against an extension from this one.
     */
    async getRoot(): Promise<string> {
        const configured = settings.get("site-extensions.path").trim();
        const root = configured ? fpResolve(configured) : await this.getDefaultRoot();
        if (root !== this.cachedRoot) {
            // Cached manifests hold absolute script paths, and a copied folder keeps its mtimes,
            // so a cache entry from the old root must never be reused under a new one.
            this.manifestCache.clear();
            this.cachedRoot = root;
            this.folderBinding = siteExtensionTrust.bindFolder(root).catch((error: unknown) => {
                if (this.cachedRoot === root) this.cachedRoot = undefined;
                throw error;
            });
        }
        await this.folderBinding;
        return root;
    }

    folderFor(id: string, root?: string): Promise<string> {
        if (!isValidSiteExtensionId(id)) return Promise.reject(new Error("Invalid site extension id."));
        return (async () => {
            const parent = root ?? await this.getRoot();
            const folder = fpResolve(parent, id);
            if (!fpIsInside(parent, folder, { allowSame: false })) throw new Error("Extension folder is outside the site extensions directory.");
            return folder;
        })();
    }

    private async refresh(publish = true): Promise<{ listings: SiteExtensionListing[]; hostMap: Map<string, SiteExtensionRecord> }> {
        const root = await this.getRoot();
        const entries = await fs.listDirWithTypes(root);
        const directories = entries.filter((entry) => entry.isDirectory);
        const currentIds = new Set(directories.map(({ name }) => name));
        for (const id of this.manifestCache.keys()) {
            if (!currentIds.has(id)) this.manifestCache.delete(id);
        }

        const records: SiteExtensionRecord[] = [];
        const listings: SiteExtensionListing[] = [];
        for (const { name: id } of directories) {
            if (!isValidSiteExtensionId(id)) {
                listings.push({ id, status: "invalid", reason: "extension id must use lower-case letters, digits, or hyphens" });
                continue;
            }

            const extensionDir = fpJoin(root, id);
            const manifestPath = fpJoin(extensionDir, MANIFEST_NAME);
            let stat;
            try {
                stat = await fs.stat(manifestPath);
            } catch {
                listings.push({ id, status: "invalid", reason: "manifest could not be checked" });
                this.manifestCache.delete(id);
                continue;
            }
            if (!stat.exists) {
                listings.push({ id, status: "invalid", reason: "manifest not found" });
                this.manifestCache.delete(id);
                continue;
            }
            if (stat.isDirectory) {
                listings.push({ id, status: "invalid", reason: "manifest is not a file" });
                this.manifestCache.delete(id);
                continue;
            }

            let cached = this.manifestCache.get(id);
            if (!cached || cached.mtime !== stat.mtime) {
                try {
                    const source = await fs.read(manifestPath);
                    let parsed: unknown;
                    try {
                        parsed = JSON.parse(source) as unknown;
                    } catch {
                        const reason = "manifest is not valid JSON";
                        cached = { mtime: stat.mtime, reason };
                        this.manifestCache.set(id, cached);
                        listings.push({ id, status: "invalid", reason });
                        continue;
                    }
                    const result = validateManifest(parsed, extensionDir);
                    cached = typeof result === "string"
                        ? { mtime: stat.mtime, reason: result }
                        : { mtime: stat.mtime, manifest: result };
                    this.manifestCache.set(id, cached);
                } catch {
                    cached = { mtime: stat.mtime, reason: "manifest could not be read" };
                    this.manifestCache.set(id, cached);
                }
            }

            if (!cached.manifest) {
                listings.push({ id, status: "invalid", reason: cached.reason ?? "manifest is invalid" });
                continue;
            }

            let scriptStat;
            try {
                scriptStat = await fs.stat(cached.manifest.scriptPath);
            } catch {
                listings.push({ id, status: "invalid", reason: "script could not be checked" });
                continue;
            }
            if (!scriptStat.exists) {
                listings.push({ id, status: "invalid", reason: "script not found" });
                continue;
            }
            if (scriptStat.isDirectory) {
                listings.push({ id, status: "invalid", reason: "script is not a file" });
                continue;
            }

            records.push({ id, ...cached.manifest });
        }

        const owners = new Map<string, SiteExtensionRecord[]>();
        for (const record of records) {
            for (const host of record.hosts) {
                const hostOwners = owners.get(host) ?? [];
                hostOwners.push(record);
                owners.set(host, hostOwners);
            }
        }
        const conflicts = new Map<string, Set<string>>();
        const hostMap = new Map<string, SiteExtensionRecord>();
        for (const [host, hostOwners] of owners) {
            if (hostOwners.length > 1) {
                for (const record of hostOwners) {
                    const hosts = conflicts.get(record.id) ?? new Set<string>();
                    hosts.add(host);
                    conflicts.set(record.id, hosts);
                }
            } else {
                hostMap.set(host, hostOwners[0]);
            }
        }

        for (const record of records) {
            const conflictingHosts = conflicts.get(record.id);
            listings.push(conflictingHosts
                ? { ...record, status: "conflict", conflictingHosts: [...conflictingHosts].sort() }
                : { ...record, status: "valid" });
        }
        const result = { listings, hostMap };
        if (publish && this.publishRules) await this.publishRules(await this.requestRulesSnapshotFrom(result));
        return result;
    }

    /** Build the current trusted host snapshot without recursively publishing it. */
    async activeRequestRulesSnapshot(): Promise<Record<string, SiteExtensionRequestRule[]>> {
        const result = await this.refresh(false);
        return this.requestRulesSnapshotFrom(result);
    }

    private async requestRulesSnapshotFrom(
        result: { listings: SiteExtensionListing[]; hostMap: Map<string, SiteExtensionRecord> },
    ): Promise<Record<string, SiteExtensionRequestRule[]>> {
        await siteExtensionTrust.load();
        const snapshot = Object.create(null) as Record<string, SiteExtensionRequestRule[]>;
        for (const listing of result.listings) {
            if (listing.status !== "valid") continue;
            const record = listing;
            if (!siteExtensionTrust.isGranted(record)) continue;
            for (const host of record.hosts) {
                if (result.hostMap.get(host)?.id === record.id) {
                    snapshot[host] = record.requestRules.map((rule) => ({ ...rule }));
                }
            }
        }
        return snapshot;
    }

    /** Find a valid extension by exact HTTPS hostname, omitting conflicted hosts. */
    async findForHost(host: string): Promise<SiteExtensionRecord | undefined> {
        return (await this.refresh()).hostMap.get(host);
    }

    /** List every immediate extension directory and its current validation status. */
    async list(): Promise<SiteExtensionListing[]> {
        return (await this.refresh()).listings;
    }

    /** List every extension together with its trust grant, followed by orphaned grants. */
    async listWithTrust(): Promise<SiteExtensionListingWithTrust[]> {
        const [listings] = await Promise.all([this.list(), siteExtensionTrust.load()]);
        const grants = siteExtensionTrust.snapshot;
        const listed = new Set(listings.map((listing) => listing.id));
        const entries: SiteExtensionListingWithTrust[] = listings.map((listing) => ({ listing, id: listing.id, grant: grants[listing.id] }));
        for (const [id, grant] of Object.entries(grants)) if (!listed.has(id)) entries.push({ id, grant });
        return entries;
    }

    /** Summarize installed extensions, granted extensions, and invalid or orphaned entries. */
    async summary(): Promise<SiteExtensionSummary> {
        const entries = await this.listWithTrust();
        return {
            count: entries.filter((entry) => entry.listing).length,
            trusted: entries.filter((entry) => entry.listing && entry.grant).length,
            broken: entries.filter((entry) => entry.listing && entry.listing.status !== "valid").length
                + entries.filter((entry) => !entry.listing).length,
        };
    }
}

export const siteExtensionStore = new SiteExtensionStore();
