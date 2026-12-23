import { isValidSiteExtensionId, isExactSiteExtensionHost } from "../../shared/site-extension-validation";
import { validateSiteExtensionFetchHosts } from "../../shared/site-extension-hosts";
import { validateSiteExtensionRequestRules } from "../../shared/site-extension-request-rules";
import path from "node:path";
import type { SiteExtensionTrustSnapshot } from "../../ipc/api-types";
import { openWindows } from "../windows/open-windows";
import { SerialQueue } from "../../shared/serial-queue";
import { JsonFileStore } from "../storage/json-file-store";
import { LockedList } from "../storage/locked-list";
import { errMessage } from "../../shared/utils";
import { pathsAreCaseInsensitive } from "../../shared/platform";

interface SiteExtensionTrustFile { version: 1; folder?: string; extensions: SiteExtensionTrustSnapshot }

/** Folder identity for comparison: Windows paths are case-insensitive. */
function folderKey(folder: string): string {
    const resolved = path.resolve(folder);
    return pathsAreCaseInsensitive ? resolved.toLowerCase() : resolved;
}

function parseTrustFile(parsed: unknown): SiteExtensionTrustFile {
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid site extension trust file.");
    const root = parsed as { version?: unknown; folder?: unknown; extensions?: unknown };
    if (root.version !== 1 || !root.extensions || typeof root.extensions !== "object" || Array.isArray(root.extensions)
        || (root.folder !== undefined && (typeof root.folder !== "string" || !path.isAbsolute(root.folder)))) {
        throw new Error("Invalid site extension trust file.");
    }
    const snapshot: SiteExtensionTrustSnapshot = {};
    for (const [id, raw] of Object.entries(root.extensions)) {
        if (!isValidSiteExtensionId(id) || !raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid site extension trust record.");
        const record = raw as { hosts?: unknown; fetchHosts?: unknown; requestRules?: unknown; enabled?: unknown };
        if (!Array.isArray(record.hosts) || record.hosts.length === 0 || !record.hosts.every(isExactSiteExtensionHost)
            || typeof record.enabled !== "boolean") throw new Error("Invalid site extension trust record.");
        const fetchHosts = validateSiteExtensionFetchHosts(record.fetchHosts === undefined ? [] : record.fetchHosts);
        if (!fetchHosts) throw new Error("Invalid site extension trust record.");
        const requestRules = validateSiteExtensionRequestRules(record.requestRules === undefined ? [] : record.requestRules);
        if (!requestRules) throw new Error("Invalid site extension request rules in trust record.");
        snapshot[id] = { hosts: [...new Set(record.hosts)].sort(), fetchHosts: fetchHosts.sort(), requestRules, enabled: record.enabled };
    }
    return { version: 1, folder: root.folder as string | undefined, extensions: snapshot };
}

const trustStore = new JsonFileStore<SiteExtensionTrustFile>("trustedSiteExtensions.json", {
    validate: parseTrustFile,
    defaultValue: () => ({ version: 1, extensions: {} }),
    notice: "main.dataResetSiteExtensionTrust",
});

class SiteExtensionTrustService {
    private snapshot: SiteExtensionTrustSnapshot = {};
    private readonly listeners = new Set<() => void>();
    onChange(listener: () => void): void { this.listeners.add(listener); }
    /** The site extensions folder the grants were made in. Grants never carry over to another folder. */
    private folder: string | undefined;
    private initialization: Promise<void> | undefined;
    private readonly queue = new SerialQueue();
    /** A folder bound while the list was locked; it is applied to the list before anyone sees its grants. */
    private pendingFolder: string | undefined;
    private readonly list = new LockedList({
        queue: this.queue,
        read: () => this.readList(),
        published: async () => this.broadcast(),
        lockedMessage: "The list of trusted site extensions is locked by another program, so nothing was changed. Close that program and try again.",
    });

    init(): Promise<void> {
        this.initialization ??= this.queue.run(async () => {
            // A locked list answers as empty and is read again later.
            await this.list.ensure();
        }).catch((error: unknown) => {
            this.initialization = undefined; // the next call reads again
            throw error;
        });
        return this.initialization;
    }

    async getSnapshot(): Promise<SiteExtensionTrustSnapshot> { await this.init(); return this.copy(); }
    async getBoundFolder(): Promise<string | undefined> { await this.init(); return this.folder; }
    /**
     * Records the folder the renderer reads extensions from. A different folder drops every grant,
     * so an extension there is trusted again. A file written before folders were recorded
     *  adopts the first folder it is bound to.
     */
    async bindFolder(folder: string): Promise<SiteExtensionTrustSnapshot> {
        await this.init();
        if (typeof folder !== "string" || !path.isAbsolute(folder)) throw new Error("Invalid site extensions folder.");
        const waiting = await this.queue.run(async () => {
            if (this.list.loaded) return false;
            this.pendingFolder = folder;
            return !await this.list.readNow();
        });
        if (waiting) return this.copy();
        return this.mutate((next) => {
            if (this.folder !== undefined && folderKey(this.folder) === folderKey(folder)) return false;
            if (this.folder !== undefined) for (const id of Object.keys(next)) delete next[id];
            return true;
        }, folder);
    }
    async trust(id: string, hosts: string[], fetchHosts: string[], requestRules: unknown, folder: string): Promise<SiteExtensionTrustSnapshot> {
        await this.init();
        return this.mutate((next) => {
            this.validateInput(id, hosts);
            const validatedFetchHosts = validateSiteExtensionFetchHosts(fetchHosts);
            if (!validatedFetchHosts) throw new Error("Invalid site extension fetch host list.");
            const validatedRequestRules = validateSiteExtensionRequestRules(requestRules);
            if (!validatedRequestRules) throw new Error("Invalid site extension request rules.");
            if (this.folder === undefined || typeof folder !== "string" || folderKey(folder) !== folderKey(this.folder)) {
                throw new Error("The site extensions folder changed. Reload the page and trust the extension again.");
            }
            next[id] = { hosts: [...new Set(hosts)].sort(), fetchHosts: validatedFetchHosts.sort(), requestRules: validatedRequestRules, enabled: true };
        });
    }
    async revoke(id: string): Promise<SiteExtensionTrustSnapshot> {
        await this.init();
        return this.mutate((next) => { delete next[id]; });
    }
    async setEnabled(id: string, enabled: boolean): Promise<SiteExtensionTrustSnapshot> {
        await this.init();
        return this.mutate((next) => {
            if (typeof enabled !== "boolean") throw new Error("Enabled must be a boolean.");
            const grant = next[id];
            if (grant) grant.enabled = enabled;
        });
    }

    /** `change` returns false when nothing changed; then nothing is written or broadcast. */
    private async mutate(change: (next: SiteExtensionTrustSnapshot) => boolean | void, folder?: string): Promise<SiteExtensionTrustSnapshot> {
        return this.queue.run(async () => {
            await this.list.require();
            const next = this.copy();
            if (change(next) === false) return this.copy();
            // Read the folder inside the queue: a bind queued earlier may have changed it.
            const nextFolder = folder ?? this.folder;
            await trustStore.save({ version: 1, folder: nextFolder, extensions: next });
            this.snapshot = next;
            this.folder = nextFolder;
            this.broadcast();
            return this.copy();
        });
    }

    private broadcast(): void {
        for (const listener of this.listeners) listener();
        openWindows.send("eSiteExtensionTrustChanged", this.copy());
    }

    private async readList(): Promise<boolean> {
        const { status, value } = await trustStore.load();
        if (status === "locked") return false;
        let { folder, extensions } = value;
        const pending = this.pendingFolder;
        // Grants never carry over to another folder, also when the folder was bound while the list was locked.
        if (pending !== undefined && (folder === undefined || folderKey(folder) !== folderKey(pending))) {
            if (folder !== undefined) extensions = {};
            folder = pending;
            try {
                await trustStore.save({ version: 1, folder, extensions });
            } catch (error) {
                console.warn(`The site extensions folder was not saved: ${errMessage(error)}`);
            }
        }
        this.pendingFolder = undefined;
        this.folder = folder;
        this.snapshot = extensions;
        return true;
    }

    private validateInput(id: string, hosts: string[]): void {
        if (typeof id !== "string" || !isValidSiteExtensionId(id)) throw new Error("Invalid site extension id.");
        if (!Array.isArray(hosts) || hosts.length === 0 || !hosts.every(isExactSiteExtensionHost)) throw new Error("Invalid site extension host list.");
    }
    private copy(): SiteExtensionTrustSnapshot {
        return Object.fromEntries(Object.entries(this.snapshot).map(([id, grant]) => [id, {
            hosts: [...grant.hosts], fetchHosts: [...grant.fetchHosts],
            requestRules: grant.requestRules.map((rule) => ({ ...rule })), enabled: grant.enabled,
        }]));
    }
}

export const siteExtensionTrustService = new SiteExtensionTrustService();
