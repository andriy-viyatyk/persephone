import { api } from "../../ipc/renderer/api";
import { isGitObjectId } from "../../shared/git-object-id";
import { isValidCatalogBranch } from "../../shared/board/catalog-source";
import { resolvedPathCompareKey } from "../../shared/path-containment";
import { validateCatalogEntryPath } from "../../shared/catalog/catalog-format";
import { siteExtensionCatalogKind } from "../../shared/catalog/catalog-kinds";
import type { OnDemandCatalogEntry, OnDemandCatalogRelease } from "../../shared/catalog/catalog-result";
import { installCatalogItem, rollbackCatalogInstall, selectCatalogInstall, sourceFor } from "./catalog/catalog-install-coordinator";
import { t } from "../../shared/i18n/t";
import { errMessage } from "../../shared/utils";
import { TGlobalState } from "../core/state/state";
import { fs } from "./fs";
import { fpDirname } from "../core/utils/file-path";
import { CatalogInstallRegistry } from "./catalog/catalog-install-registry";
import { catalogInstallConflict } from "./catalog/catalog-install-rules";
import { resolveSiteExtensionCatalogInstallTarget, registerSiteExtensionCatalogPermissions, registerCatalogInstallKind } from "./catalog/catalog-install-kinds";
import { siteExtensionOnDemandCatalog } from "./catalog/on-demand-catalog";
import { siteExtensionStore, type SiteExtensionRecord } from "./site-extensions";
import { sameSiteExtensionHostSet, siteExtensionTrust } from "./site-extension-trust";
import { sameSiteExtensionRequestRules } from "../../shared/site-extension-request-rules";
import { showConfirmationDialog } from "./dialogs/ConfirmationDialog";
import { DialogButton, dialogButton } from "./dialogs/dialog-buttons";
import type { CatalogInstallRef } from "../../shared/catalog/catalog-checkout";
import type { CatalogKindPublishRequest, CatalogKindPublishResult } from "../../shared/catalog/catalog-publish";

export interface InstalledSiteExtensionCatalogRecord {
    kind: "siteExtension";
    id: string;
    sourceKey: string;
    root: string;
    path: string;
    version: string;
    ref: CatalogInstallRef;
    commit: string;
    treeHash: string;
}

export type CatalogInstallResult = { installed: true; id: string; version: string } | { installed: false; reason: "cancelled" };

const REGISTRY_FILE = "installedSiteExtensions.json";
const siteExtensionCatalogState = new TGlobalState({ records: [] as InstalledSiteExtensionCatalogRecord[] });

function isInstalledRecord(value: unknown): value is InstalledSiteExtensionCatalogRecord {
    if (!value || typeof value !== "object") return false;
    const record = value as Record<string, unknown>;
    if (!(record.kind === "siteExtension" && typeof record.id === "string" && siteExtensionCatalogKind.isValidId(record.id)
        && typeof record.sourceKey === "string" && /^[a-f0-9]{16}$/.test(record.sourceKey)
        && typeof record.root === "string" && typeof record.path === "string"
        && typeof record.version === "string" && isCatalogInstallRef(record.ref)
        && typeof record.commit === "string" && isGitObjectId(record.commit)
        && typeof record.treeHash === "string" && isGitObjectId(record.treeHash))) return false;
    try { return validateCatalogEntryPath(record.id, record.path, "site extension") === record.path; }
    catch { return false; }
}

function isCatalogInstallRef(value: unknown): value is CatalogInstallRef {
    return !!value && typeof value === "object" && ((value as Record<string, unknown>).kind === "branch"
        && typeof (value as Record<string, unknown>).branch === "string" && isValidCatalogBranch((value as Record<string, unknown>).branch as string)
        || (value as Record<string, unknown>).kind === "release" && typeof (value as Record<string, unknown>).tag === "string");
}

function migrateInstalledRecord(value: unknown): InstalledSiteExtensionCatalogRecord | undefined {
    if (!value || typeof value !== "object") return undefined;
    const record = value as Record<string, unknown>;
    if (record.kind !== "siteExtension" || typeof record.tag !== "string") return undefined;
    const migrated = { ...record, ref: { kind: "release", tag: record.tag } };
    delete (migrated as Record<string, unknown>).tag;
    return isInstalledRecord(migrated) ? migrated : undefined;
}

function sameRecord(left: InstalledSiteExtensionCatalogRecord | undefined, right: InstalledSiteExtensionCatalogRecord): boolean {
    return !!left && left.kind === right.kind && left.id === right.id && left.sourceKey === right.sourceKey
        && left.root === right.root && left.path === right.path && left.version === right.version
        && JSON.stringify(left.ref) === JSON.stringify(right.ref) && left.commit === right.commit && left.treeHash === right.treeHash;
}

const catalogRegistry = new CatalogInstallRegistry<InstalledSiteExtensionCatalogRecord>({
    fileName: REGISTRY_FILE,
    isValidRecord: isInstalledRecord,
    migrateRecord: migrateInstalledRecord,
    kindOf: (record) => record.kind,
    idOf: (record) => record.id,
    sourceKeyOf: (record) => record.sourceKey,
    isLive: async (record) => (await fs.stat(record.root)).isDirectory,
    sameRecord,
    onStale: async (record) => {
        try {
            const parent = fpDirname(record.root);
            await api.dropCatalogItemIndex({ kind: record.kind, sourceKey: record.sourceKey, id: record.id,
                parent, root: record.root, path: record.path });
        } catch (error) { console.warn("Failed to drop stale site-extension catalog pin", error); }
    },
});

registerCatalogInstallKind({
    kind: "siteExtension",
    sourceDetachMessageKey: "tools.siteExtensionCatalogSourceDetach",
    listBySource: listSiteExtensionCatalogIdsBySource,
    detachBySource: detachSiteExtensionCatalogBySource,
});

export async function loadSiteExtensionCatalogInstalls(): Promise<InstalledSiteExtensionCatalogRecord[]> {
    await catalogRegistry.load();
    const records = catalogRegistry.list("siteExtension");
    // Publish only a real change: subscribers reload on change, and an unconditional set re-triggers them forever.
    if (JSON.stringify(siteExtensionCatalogState.get().records) !== JSON.stringify(records)) siteExtensionCatalogState.set({ records });
    return records;
}

/** Record a main-verified in-place publish without changing an existing extension trust grant. */
export async function recordPublishedSiteExtension(request: CatalogKindPublishRequest, result: CatalogKindPublishResult): Promise<InstalledSiteExtensionCatalogRecord | undefined> {
    if (request.kind !== "siteExtension" || result.kind !== "done") return undefined;
    await loadSiteExtensionCatalogInstalls();
    const existing = catalogRegistry.getById("siteExtension", request.id);
    if (existing) {
        if (existing.sourceKey === request.sourceKey && resolvedPathCompareKey(existing.root) === resolvedPathCompareKey(request.root)) return existing;
        throw new Error(`Site-extension catalog record changed during publish: ${request.id}`);
    }
    // Publishing adopts the folder in place: its trust grant, or its absence, stays as the user left it.
    await siteExtensionStore.validateInstalled(request.id);
    const record: InstalledSiteExtensionCatalogRecord = { kind: "siteExtension", id: request.id, sourceKey: request.sourceKey,
        root: request.root, path: request.path, version: result.version,
        ref: { kind: "branch", branch: result.branch }, commit: result.commit, treeHash: result.treeHash };
    await catalogRegistry.record(record);
    await loadSiteExtensionCatalogInstalls();
    return record;
}
export async function assertSiteExtensionCatalogPublishAllowed(id: string, root: string, sourceKey: string): Promise<void> {
    await loadSiteExtensionCatalogInstalls();
    const existing = catalogRegistry.getById("siteExtension", id);
    if (existing && (existing.sourceKey !== sourceKey || resolvedPathCompareKey(existing.root) !== resolvedPathCompareKey(root))) {
        throw new Error(`Site extension catalog item "${id}" is already installed from another source or folder.`);
    }
}

export async function recordSiteExtensionCatalogUpdate(
    entry: InstalledSiteExtensionCatalogRecord, expected: InstalledSiteExtensionCatalogRecord,
): Promise<void> {
    await catalogRegistry.recordUpdate(entry, expected);
}

export function getInstalledSiteExtensionCatalog(id: string): InstalledSiteExtensionCatalogRecord | undefined {
    return catalogRegistry.getById("siteExtension", id);
}

export async function removeSiteExtensionCatalogInstall(id: string, expected?: InstalledSiteExtensionCatalogRecord): Promise<InstalledSiteExtensionCatalogRecord | undefined> {
    await loadSiteExtensionCatalogInstalls();
    const record = catalogRegistry.getById("siteExtension", id);
    if (!record) return undefined;
    if (expected && !sameRecord(record, expected)) throw new Error(`Site extension catalog record changed before removal: ${id}`);
    await catalogRegistry.remove("siteExtension", id);
    await loadSiteExtensionCatalogInstalls();
    return record;
}

export async function listSiteExtensionCatalogIdsBySource(sourceKey: string): Promise<string[]> {
    await loadSiteExtensionCatalogInstalls();
    return catalogRegistry.list("siteExtension").filter((entry) => entry.sourceKey === sourceKey).map((entry) => entry.id).sort();
}

export async function detachSiteExtensionCatalogBySource(sourceKey: string, expectedIds: readonly string[]): Promise<void> {
    await catalogRegistry.removeBySource("siteExtension", sourceKey, expectedIds);
    await loadSiteExtensionCatalogInstalls();
}

export function subscribeSiteExtensionCatalogInstalls(listener: () => void): () => void {
    return siteExtensionCatalogState.subscribe(listener);
}

function permissionSetsMatch(record: SiteExtensionRecord, release: OnDemandCatalogRelease): boolean {
    return release.summary.kind === "siteExtension"
        && sameSiteExtensionHostSet(record.hosts, release.summary.hosts)
        && sameSiteExtensionHostSet(record.fetchHosts, release.summary.fetchHosts)
        && sameSiteExtensionRequestRules(record.requestRules, release.summary.requestRules);
}

async function askToInstall(entry: OnDemandCatalogEntry, sourceName: string, release: OnDemandCatalogRelease): Promise<boolean> {
    if (release.summary.kind !== "siteExtension") throw new Error("The selected release is not a site extension.");
    const hosts = `${t("tools.hosts")} ${release.summary.hosts.join(", ")}`;
    const fetchHosts = `${t("tools.fetchHosts")} ${release.summary.fetchHosts.join(", ") || t("tools.noFetchHosts")}`;
    const requestRules = `${t("tools.requestRules")} ${release.summary.requestRules.map((rule) => `${rule.action}: ${rule.match}`).join("; ") || t("tools.noRequestRules")}`;
    const choice = await showConfirmationDialog({
        title: t("tools.siteExtensionCatalogInstallTitle"),
        message: `${t("tools.siteExtensionCatalogInstallConfirmation", { name: entry.name, version: release.version, source: sourceName })}\n${t("tools.catalogSource", { source: sourceName })}\n${hosts}\n${fetchHosts}\n${requestRules}`,
        buttons: [dialogButton(t("tools.install")), dialogButton(DialogButton.cancel)],
    });
    return choice === t("tools.install");
}

async function rollbackInstall(
    root: string,
    id: string,
    request: { kind: "siteExtension"; sourceKey: string; parent: string; path: string },
    priorGrant: ReturnType<typeof siteExtensionTrust.get>,
    trustAttempted: boolean,
    expectedRecord?: InstalledSiteExtensionCatalogRecord,
): Promise<void> {
    await rollbackCatalogInstall({
        dropIndex: () => api.dropCatalogItemIndex({ ...request, id, root }),
        removeCreatedFolder: () => fs.removeDir(root, true),
        removeExpectedRecord: () => expectedRecord ? catalogRegistry.remove("siteExtension", id, expectedRecord) : Promise.resolve(),
        restorePolicy: async () => {
            if (!trustAttempted) return;
            const currentParent = await siteExtensionStore.getRoot();
            if (resolvedPathCompareKey(currentParent) === resolvedPathCompareKey(request.parent)) {
                if (priorGrant) {
                    await siteExtensionTrust.trust(id, priorGrant.hosts, priorGrant.fetchHosts, priorGrant.requestRules);
                    if (!priorGrant.enabled) await siteExtensionTrust.setEnabled(id, false);
                } else await siteExtensionTrust.revoke(id);
            }
        },
    });
    siteExtensionStore.invalidate(id);
}

export async function installSiteExtensionFromCatalog(
    id: string, options: { sourceKey?: string; version?: string } = {},
    updateExisting?: (id: string) => Promise<CatalogInstallResult>,
): Promise<CatalogInstallResult> {
    if (!siteExtensionCatalogKind.isValidId(id)) throw new TypeError("Invalid site extension catalog id.");
    await siteExtensionOnDemandCatalog.load();
    await loadSiteExtensionCatalogInstalls();
    const state = siteExtensionOnDemandCatalog.state.get().sources;
    const selected = selectCatalogInstall(state, id, options);
    if (!selected) throw new Error("The selected site-extension release is not available in a successful catalog source.");
    const { source, entry, release } = selected;
    const conflict = catalogInstallConflict(catalogRegistry.list("siteExtension"), id, source.sourceKey);
    if (conflict) {
        const conflictSource = sourceFor(state, conflict.sourceKey)?.sourceName ?? conflict.sourceKey;
        throw new Error(t("tools.siteExtensionCatalogIdConflict", { id, source: conflictSource }));
    }
    const existing = catalogRegistry.getById("siteExtension", id);
    if (existing) {
        if (updateExisting) return updateExisting(id);
        throw new Error("This site extension is already installed; use update instead.");
    }
    const target = await resolveSiteExtensionCatalogInstallTarget(id);
    if (await fs.exists(target.root)) throw new Error(t("tools.catalogForeignFolder"));
    if (!(await askToInstall(entry, source.sourceName, release))) return { installed: false, reason: "cancelled" };
    const currentTarget = await resolveSiteExtensionCatalogInstallTarget(id);
    if (resolvedPathCompareKey(currentTarget.parent) !== resolvedPathCompareKey(target.parent)
        || resolvedPathCompareKey(currentTarget.root) !== resolvedPathCompareKey(target.root)) {
        throw new Error("The site extensions folder changed while confirming the installation.");
    }
    const request = { kind: "siteExtension" as const, sourceKey: source.sourceKey, id, parent: target.parent, root: target.root, path: entry.path };
    const priorGrant = siteExtensionTrust.get(id);
    let trustAttempted = false;
    let record: InstalledSiteExtensionCatalogRecord | undefined;
    let installed: SiteExtensionRecord | undefined;
    const result = await installCatalogItem({
        install: () => api.installCatalogItem({ ...request, ref: { kind: "release", tag: release.tag, version: release.version, expectedCommit: release.commit } }),
        validate: async (checkout) => {
            installed = await siteExtensionStore.validateInstalled(id);
            if (installed.version !== release.version || checkout.version !== release.version || checkout.commit.toLowerCase() !== release.commit.toLowerCase()
                || !permissionSetsMatch(installed, release)) throw new Error(t("tools.catalogTargetChanged"));
        },
        record: async (checkout) => {
            record = { ...request, kind: "siteExtension", version: checkout.version, ref: { kind: "release", tag: release.tag }, commit: checkout.commit, treeHash: checkout.treeHash };
            await catalogRegistry.record(record);
        },
        register: async () => {
            if (!installed) throw new Error("Validated site extension is missing.");
            trustAttempted = true;
            await registerSiteExtensionCatalogPermissions(id, installed.hosts, installed.fetchHosts, installed.requestRules);
        },
        refresh: async () => { await siteExtensionStore.list(); await loadSiteExtensionCatalogInstalls(); },
        rollback: async () => {
            try { await rollbackInstall(target.root, id, request, priorGrant, trustAttempted, record); }
            catch (rollbackError) { throw new Error(`${errMessage(rollbackError)}`, { cause: rollbackError }); }
        },
    });
    return { installed: true, id, version: result.version };
}
