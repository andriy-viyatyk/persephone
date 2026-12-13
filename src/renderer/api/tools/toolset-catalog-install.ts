import { api } from "../../../ipc/renderer/api";
import { isGitObjectId } from "../../../shared/git-object-id";
import { isValidCatalogBranch } from "../../../shared/board/catalog-source";
import { validateCatalogEntryPath } from "../../../shared/catalog/catalog-format";
import { toolsetCatalogKind } from "../../../shared/catalog/catalog-kinds";
import { summarizeCatalogManifest } from "../../../shared/catalog/catalog-summary";
import type { OnDemandCatalogEntry, OnDemandCatalogRelease } from "../../../shared/catalog/catalog-result";
import { t } from "../../../shared/i18n/t";
import { resolvedPathCompareKey } from "../../../shared/path-containment";
import { fpDirname, fpJoin, fpNormalizeForCompare } from "../../core/utils/file-path";
import { TGlobalState } from "../../core/state/state";
import { fs } from "../fs";
import { CatalogInstallRegistry } from "../catalog/catalog-install-registry";
import { catalogInstallConflict } from "../catalog/catalog-install-rules";
import { installCatalogItem, rollbackCatalogInstall, selectCatalogInstall } from "../catalog/catalog-install-coordinator";
import { registerCatalogInstallKind, resolveToolsetCatalogInstallTarget, registerToolsetCatalogRoot } from "../catalog/catalog-install-kinds";
import { toolsetOnDemandCatalog } from "../catalog/on-demand-catalog";
import { registeredTools, findRegisteredToolsetNameConflict } from "./registered-tools";
import { toolsTrust } from "./tools-trust";
import { readToolsManifest, validateToolsManifest } from "./tools-manifest";
import { showConfirmationDialog } from "../dialogs/ConfirmationDialog";
import { DialogButton, dialogButton } from "../dialogs/dialog-buttons";
import type { CatalogInstallRef } from "../../../shared/catalog/catalog-checkout";
import type { CatalogKindPublishRequest, CatalogKindPublishResult } from "../../../shared/catalog/catalog-publish";

export interface InstalledToolsetCatalogRecord {
    kind: "toolset"; id: string; sourceKey: string; root: string; path: string;
    version: string; ref: CatalogInstallRef; commit: string; treeHash: string;
}

export type CatalogInstallResult = { installed: true; id: string; version: string } | { installed: false; reason: "cancelled" };
const catalogRegistry = new CatalogInstallRegistry<InstalledToolsetCatalogRecord>({
    fileName: "installedToolsets.json", isValidRecord: isInstalledRecord, migrateRecord: migrateInstalledRecord, kindOf: (record) => record.kind,
    idOf: (record) => record.id, sourceKeyOf: (record) => record.sourceKey,
    isLive: async (record) => (await fs.stat(record.root)).isDirectory,
    sameRecord: (left, right) => !!left && JSON.stringify(left) === JSON.stringify(right),
    onStale: async (record) => api.dropCatalogItemIndex({ kind: record.kind, sourceKey: record.sourceKey,
        id: record.id, parent: fpDirname(record.root), root: record.root, path: record.path }),
});
const installState = new TGlobalState({ records: [] as InstalledToolsetCatalogRecord[] });

function isInstalledRecord(value: unknown): value is InstalledToolsetCatalogRecord {
    if (!value || typeof value !== "object") return false;
    const record = value as Record<string, unknown>;
    if (record.kind !== "toolset" || typeof record.id !== "string" || !toolsetCatalogKind.isValidId(record.id)
        || typeof record.sourceKey !== "string" || !/^[a-f0-9]{16}$/.test(record.sourceKey)
        || typeof record.root !== "string" || typeof record.path !== "string" || typeof record.version !== "string"
        || !isCatalogInstallRef(record.ref) || typeof record.commit !== "string" || !isGitObjectId(record.commit)
        || typeof record.treeHash !== "string" || !isGitObjectId(record.treeHash)) return false;
    try { return validateCatalogEntryPath(record.id, record.path, "toolset") === record.path; } catch { return false; }
}

function isCatalogInstallRef(value: unknown): value is CatalogInstallRef {
    return !!value && typeof value === "object" && ((value as Record<string, unknown>).kind === "branch"
        && typeof (value as Record<string, unknown>).branch === "string" && isValidCatalogBranch((value as Record<string, unknown>).branch as string)
        || (value as Record<string, unknown>).kind === "release" && typeof (value as Record<string, unknown>).tag === "string");
}

function migrateInstalledRecord(value: unknown): InstalledToolsetCatalogRecord | undefined {
    if (!value || typeof value !== "object") return undefined;
    const record = value as Record<string, unknown>;
    if (record.kind !== "toolset" || typeof record.tag !== "string") return undefined;
    const migrated = { ...record, ref: { kind: "release", tag: record.tag } };
    delete (migrated as Record<string, unknown>).tag;
    return isInstalledRecord(migrated) ? migrated : undefined;
}

registerCatalogInstallKind({ kind: "toolset", sourceDetachMessageKey: "tools.toolsetCatalogSourceDetach",
    listBySource: listToolsetCatalogIdsBySource, detachBySource: detachToolsetCatalogBySource });

export async function loadToolsetCatalogInstalls(): Promise<InstalledToolsetCatalogRecord[]> {
    await catalogRegistry.load();
    await registeredTools.ensureInitialized();
    const records = catalogRegistry.list("toolset");
    for (const record of records) {
        const listing = registeredTools.toolsets.find((item) => fpNormalizeForCompare(item.root) === fpNormalizeForCompare(record.root));
        if (listing?.valid && findRegisteredToolsetNameConflict(registeredTools.toolsets, listing.name, listing.root)) {
            throw new Error(t("tools.toolsetCatalogNameConflict", { name: listing.name }));
        }
    }
    // Publish only a real change: subscribers reload on change, and an unconditional set re-triggers them forever.
    if (JSON.stringify(installState.get().records) !== JSON.stringify(records)) installState.set({ records });
    return records;
}

/** Record a main-verified in-place publish after its remote branch and mapped index have been reconciled. */
export async function recordPublishedToolset(request: CatalogKindPublishRequest, result: CatalogKindPublishResult): Promise<InstalledToolsetCatalogRecord | undefined> {
    if (request.kind !== "toolset" || result.kind !== "done") return undefined;
    await loadToolsetCatalogInstalls();
    const existing = catalogRegistry.getById("toolset", request.id);
    if (existing) {
        if (existing.sourceKey === request.sourceKey && resolvedPathCompareKey(existing.root) === resolvedPathCompareKey(request.root)) return existing;
        throw new Error(`Toolset catalog record changed during publish: ${request.id}`);
    }
    await toolsTrust.load();
    if (!toolsTrust.isTrusted(request.root)) await registerToolsetCatalogRoot(request.root);
    const record: InstalledToolsetCatalogRecord = { kind: "toolset", id: request.id, sourceKey: request.sourceKey,
        root: request.root, path: request.path, version: result.version,
        ref: { kind: "branch", branch: result.branch }, commit: result.commit, treeHash: result.treeHash };
    await catalogRegistry.record(record);
    await registeredTools.refresh();
    await loadToolsetCatalogInstalls();
    return record;
}
export async function assertToolsetCatalogPublishAllowed(id: string, root: string, sourceKey: string): Promise<void> {
    await loadToolsetCatalogInstalls();
    const existing = catalogRegistry.getById("toolset", id);
    if (existing && (existing.sourceKey !== sourceKey || resolvedPathCompareKey(existing.root) !== resolvedPathCompareKey(root))) {
        throw new Error(`Toolset catalog item "${id}" is already installed from another source or folder.`);
    }
}
export function getInstalledToolsetCatalog(id: string): InstalledToolsetCatalogRecord | undefined { return catalogRegistry.getById("toolset", id); }
export async function recordToolsetCatalogUpdate(entry: InstalledToolsetCatalogRecord, expected: InstalledToolsetCatalogRecord): Promise<void> { await catalogRegistry.recordUpdate(entry, expected); }
export async function removeToolsetCatalogInstall(id: string, expected?: InstalledToolsetCatalogRecord): Promise<InstalledToolsetCatalogRecord | undefined> {
    await loadToolsetCatalogInstalls(); const record = catalogRegistry.getById("toolset", id); if (!record) return undefined;
    if (expected && JSON.stringify(record) !== JSON.stringify(expected)) throw new Error(`Toolset catalog record changed before removal: ${id}`);
    await catalogRegistry.remove("toolset", id); await loadToolsetCatalogInstalls(); return record;
}
export async function listToolsetCatalogIdsBySource(sourceKey: string): Promise<string[]> {
    await loadToolsetCatalogInstalls(); return catalogRegistry.list("toolset").filter((record) => record.sourceKey === sourceKey).map((record) => record.id).sort();
}
export async function detachToolsetCatalogBySource(sourceKey: string, expectedIds: readonly string[]): Promise<void> {
    await catalogRegistry.removeBySource("toolset", sourceKey, expectedIds); await loadToolsetCatalogInstalls();
}
export function subscribeToolsetCatalogInstalls(listener: () => void): () => void { return installState.subscribe(listener); }

function sameSummary(left: unknown, right: unknown): boolean { return JSON.stringify(left) === JSON.stringify(right); }

async function confirmInstall(entry: OnDemandCatalogEntry, sourceName: string, release: OnDemandCatalogRelease): Promise<boolean> {
    if (release.summary.kind !== "toolset") throw new Error("Selected release is not a toolset.");
    const tools = release.summary.tools.map((tool) => `${tool.name}: ${tool.description}`).join("; ") || t("tools.noRequestRules");
    const envNames = release.summary.envNames.join(", ") || t("tools.noFetchHosts");
    const choice = await showConfirmationDialog({ title: t("tools.toolsetCatalogInstallTitle"),
        message: `${t("tools.toolsetCatalogInstallConfirmation", { name: entry.name, version: release.version, source: sourceName })}\n${t("tools.catalogSource", { source: sourceName })}\n${t("tools.toolsetCatalogTools", { tools })}\n${t("tools.toolsetCatalogEnvNames", { names: envNames })}`,
        buttons: [dialogButton(t("tools.install")), dialogButton(DialogButton.cancel)] });
    return choice === t("tools.install");
}

export async function installToolsetFromCatalog(id: string, options: { sourceKey?: string; version?: string } = {}, updateExisting?: (id: string) => Promise<CatalogInstallResult>): Promise<CatalogInstallResult> {
    if (!toolsetCatalogKind.isValidId(id)) throw new TypeError("Invalid toolset catalog id.");
    await toolsetOnDemandCatalog.load(); await loadToolsetCatalogInstalls();
    const sources = toolsetOnDemandCatalog.state.get().sources;
    const selected = selectCatalogInstall(sources, id, options);
    if (!selected) throw new Error("The selected toolset release is not available in a successful catalog source.");
    const { source, entry, release } = selected;
    const conflict = catalogInstallConflict(catalogRegistry.list("toolset"), id, source.sourceKey);
    if (conflict) throw new Error(t("tools.toolsetCatalogIdConflict", { id, source: sources.find((item) => item.sourceKey === conflict.sourceKey)?.sourceName ?? conflict.sourceKey }));
    const existing = catalogRegistry.getById("toolset", id);
    if (existing) { if (existing.sourceKey === source.sourceKey && updateExisting) return updateExisting(id); throw new Error("This toolset is already installed from another source."); }
    const target = await resolveToolsetCatalogInstallTarget(id);
    if (await fs.exists(target.root)) throw new Error(t("tools.catalogForeignFolder"));
    const registeredNameConflict = findRegisteredToolsetNameConflict(registeredTools.toolsets, entry.name, target.root);
    if (registeredNameConflict) throw new Error(t("tools.toolsetCatalogNameConflict", { name: entry.name }));
    if (!(await confirmInstall(entry, source.sourceName, release))) return { installed: false, reason: "cancelled" };
    await toolsTrust.load(); await registeredTools.refresh(); await loadToolsetCatalogInstalls();
    if (catalogRegistry.getById("toolset", id)) throw new Error(`Toolset catalog record changed during confirmation: ${id}`);
    const currentTarget = await resolveToolsetCatalogInstallTarget(id);
    if (resolvedPathCompareKey(target.root) !== resolvedPathCompareKey(currentTarget.root) || await fs.exists(currentTarget.root)
        || findRegisteredToolsetNameConflict(registeredTools.toolsets, entry.name, currentTarget.root)) throw new Error(t("tools.toolsetCatalogNameConflict", { name: entry.name }));
    const currentSource = toolsetOnDemandCatalog.state.get().sources.find((item) => item.sourceKey === source.sourceKey && !item.error);
    const currentEntry = currentSource?.entries.find((item) => item.id === id && item.path === entry.path);
    const currentRelease = currentEntry?.releases.find((item) => item.tag === release.tag);
    if (!currentRelease || currentRelease.commit.toLowerCase() !== release.commit.toLowerCase() || currentRelease.treeHash.toLowerCase() !== release.treeHash.toLowerCase()) throw new Error(t("tools.catalogTargetChanged"));
    const request = { kind: "toolset" as const, sourceKey: source.sourceKey, id, parent: target.parent, root: target.root, path: entry.path };
    let record: InstalledToolsetCatalogRecord | undefined;
    let trustAttempted = false;
    const result = await installCatalogItem({
        install: () => api.installCatalogItem({ ...request, ref: { kind: "release", tag: release.tag, version: release.version, expectedCommit: release.commit } }),
        validate: async (checkout) => {
            const text = (await fs.readFile(fpJoin(target.root, "tools-manifest.json"))).content;
            const manifest = await readToolsManifest(target.root);
            if (!manifest || !validateToolsManifest(manifest).ok) throw new Error(t("tools.catalogTargetChanged"));
            const actual = summarizeCatalogManifest(toolsetCatalogKind, text, id, release.version);
            if (!sameSummary(actual, release.summary) || checkout.version !== release.version || checkout.commit.toLowerCase() !== release.commit.toLowerCase()) throw new Error(t("tools.catalogTargetChanged"));
        },
        record: async (checkout) => {
            record = { ...request, version: checkout.version, ref: { kind: "release", tag: release.tag }, commit: checkout.commit, treeHash: checkout.treeHash };
            await catalogRegistry.record(record);
        },
        register: async () => {
            await toolsTrust.load(); await registeredTools.refresh();
            if (catalogRegistry.getById("toolset", id)?.sourceKey !== source.sourceKey
                || findRegisteredToolsetNameConflict(registeredTools.toolsets, entry.name, target.root)
                || toolsTrust.isTrusted(target.root)) throw new Error(t("tools.toolsetCatalogNameConflict", { name: entry.name }));
            trustAttempted = true; await registerToolsetCatalogRoot(target.root);
        },
        refresh: async () => { await registeredTools.refresh(); await loadToolsetCatalogInstalls(); },
        rollback: async () => {
            await rollbackCatalogInstall({
                restorePolicy: async () => { if (trustAttempted) await toolsTrust.untrust(target.root); },
                dropIndex: () => api.dropCatalogItemIndex({ ...request }),
                removeCreatedFolder: () => fs.removeDir(target.root, true),
                removeExpectedRecord: () => record ? catalogRegistry.remove("toolset", id, record) : Promise.resolve(),
            });
        },
    });
    return { installed: true, id, version: result.version };
}
