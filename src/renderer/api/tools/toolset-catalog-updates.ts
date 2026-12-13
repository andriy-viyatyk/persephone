import { api } from "../../../ipc/renderer/api";
import { catalogUpdateSurface, updateCandidate as sharedUpdateCandidate, sameRelease, updateCatalogItem } from "../catalog/catalog-update-coordinator";
import type { OnDemandCatalogRelease, OnDemandCatalogSourceResult } from "../../../shared/catalog/catalog-result";
import { hasTrackedCatalogChanges } from "../../../shared/catalog/catalog-checkout";
import { t } from "../../../shared/i18n/t";
import { errMessage } from "../../../shared/utils";
import { fpDirname, fpJoin } from "../../core/utils/file-path";
import { toolsetCatalogKind } from "../../../shared/catalog/catalog-kinds";
import { summarizeCatalogManifest } from "../../../shared/catalog/catalog-summary";
import { showConfirmationDialog } from "../dialogs/ConfirmationDialog";
import { DialogButton, dialogButton } from "../dialogs/dialog-buttons";
import { toolsetOnDemandCatalog } from "../catalog/on-demand-catalog";
import { registeredTools } from "./registered-tools";
import { fs } from "../fs";
import { readToolsManifest, validateToolsManifest } from "./tools-manifest";
import { loadToolsetCatalogInstalls, recordToolsetCatalogUpdate, type CatalogInstallResult, type InstalledToolsetCatalogRecord } from "./toolset-catalog-install";

export interface ToolsetUpdateCandidate { record: InstalledToolsetCatalogRecord; release: OnDemandCatalogRelease; sourceName: string; }
export interface ToolsetCatalogSurface { records: InstalledToolsetCatalogRecord[]; updates: Map<string, ToolsetUpdateCandidate>; sourceNames: Map<string, string>; }
export function toolsetUpdateCandidate(record: InstalledToolsetCatalogRecord, sources: readonly OnDemandCatalogSourceResult[]): ToolsetUpdateCandidate | undefined {
    return sharedUpdateCandidate(record, sources);
}
export async function loadToolsetCatalogSurface(): Promise<ToolsetCatalogSurface> {
    const records = await loadToolsetCatalogInstalls();
    try { await toolsetOnDemandCatalog.load(); } catch { return { records, updates: new Map(), sourceNames: new Map() }; }
    const sources = toolsetOnDemandCatalog.state.get().sources;
    const { updates, sourceNames } = catalogUpdateSurface(records, sources);
    return { records, updates, sourceNames };
}
async function statusFor(record: InstalledToolsetCatalogRecord) {
    return api.getCatalogItemStatus({ kind: record.kind, sourceKey: record.sourceKey, id: record.id, parent: fpDirname(record.root), root: record.root, path: record.path, commit: record.commit, treeHash: record.treeHash });
}
async function rollback(record: InstalledToolsetCatalogRecord): Promise<void> {
    await api.switchCatalogItem({ kind: record.kind, sourceKey: record.sourceKey, id: record.id, parent: fpDirname(record.root), root: record.root, path: record.path,
        commit: record.commit, treeHash: record.treeHash, ref: record.ref.kind === "branch"
            ? { kind: "branch" as const, branch: record.ref.branch, expectedCommit: record.commit }
            : { kind: "release" as const, tag: record.ref.tag, version: record.version, expectedCommit: record.commit } });
}
export async function updateToolsetFromCatalog(id: string): Promise<CatalogInstallResult> {
    const record = (await loadToolsetCatalogInstalls()).find((item) => item.id === id);
    if (!record) throw new Error(`Toolset catalog install not found: ${id}`);
    const candidate = toolsetUpdateCandidate(record, (await toolsetOnDemandCatalog.load(), toolsetOnDemandCatalog.state.get().sources));
    if (!candidate) throw new Error("No newer stable release is available from the installed source.");
    const before = await statusFor(record); if (hasTrackedCatalogChanges(before)) throw new Error(t("tools.catalogLocalChanges"));
    const current = registeredTools.toolsets.find((item) => item.root === record.root);
    const previousNames = new Set(current?.manifest?.tools.map((tool) => tool.name) ?? []);
    const previousEnv = new Set(current?.manifest?.tools.flatMap((tool) => tool.env ?? []) ?? []);
    const nextTools = candidate.release.summary.kind === "toolset" ? candidate.release.summary.tools.filter((tool) => !previousNames.has(tool.name)).map((tool) => `${tool.name}: ${tool.description}`).join("; ") : "";
    const nextEnv = candidate.release.summary.kind === "toolset" ? candidate.release.summary.envNames.filter((name) => !previousEnv.has(name)).join(", ") : "";
    const choice = await showConfirmationDialog({ title: t("tools.toolsetCatalogUpdateTitle"),
        message: `${t("tools.toolsetCatalogUpdateConfirmation", { name: candidate.release.summary.name, installedVersion: record.version, version: candidate.release.version })}\n${t("tools.catalogSource", { source: candidate.sourceName })}\n${t("tools.toolsetCatalogNewTools", { tools: nextTools || t("tools.noRequestRules") })}\n${t("tools.toolsetCatalogNewEnvNames", { names: nextEnv || t("tools.noFetchHosts") })}`,
        buttons: [dialogButton(t("tools.update")), dialogButton(DialogButton.cancel)] });
    if (choice !== t("tools.update")) return { installed: false, reason: "cancelled" };
    const fresh = await toolsetOnDemandCatalog.refresh(); const refreshed = toolsetUpdateCandidate(record, fresh);
    if (!refreshed || !sameRelease(candidate.release, refreshed.release)) throw new Error(t("tools.catalogTargetChanged"));
    const after = await statusFor(record); if (hasTrackedCatalogChanges(after)) throw new Error(t("tools.catalogLocalChanges"));
    const request = { kind: record.kind, sourceKey: record.sourceKey, id, parent: fpDirname(record.root), root: record.root, path: record.path,
        commit: record.commit, treeHash: record.treeHash, ref: { kind: "release" as const, tag: refreshed.release.tag,
            version: refreshed.release.version, expectedCommit: refreshed.release.commit } };
    let recordUpdated = false; let next: InstalledToolsetCatalogRecord | undefined;
    const result = await updateCatalogItem({
        switch: () => api.switchCatalogItem(request),
        validate: async (checkout) => {
            const text = (await fs.readFile(fpJoin(record.root, "tools-manifest.json"))).content;
            const manifest = await readToolsManifest(record.root);
            if (!manifest || !validateToolsManifest(manifest).ok) throw new Error(t("tools.catalogTargetChanged"));
            const summary = summarizeCatalogManifest(toolsetCatalogKind, text, id, refreshed.release.version);
            if (JSON.stringify(summary) !== JSON.stringify(refreshed.release.summary) || checkout.version !== refreshed.release.version
                || checkout.commit.toLowerCase() !== refreshed.release.commit.toLowerCase()) throw new Error(t("tools.catalogTargetChanged"));
        },
        record: async (checkout) => {
            next = { ...record, version: checkout.version, ref: { kind: "release", tag: refreshed.release.tag }, commit: checkout.commit, treeHash: checkout.treeHash };
            await recordToolsetCatalogUpdate(next, record); recordUpdated = true;
        },
        refresh: async () => { await registeredTools.refresh(); await loadToolsetCatalogInstalls(); },
        rollback: async (_checkout, error) => {
        const failures: string[] = [];
        try { await rollback(record); } catch (failure) { failures.push(`checkout rollback: ${errMessage(failure)}`); }
        if (recordUpdated && next) try { await recordToolsetCatalogUpdate(record, next); } catch (failure) { failures.push(`record rollback: ${errMessage(failure)}`); }
        try { await registeredTools.refresh(); } catch (failure) { failures.push(`tools refresh: ${errMessage(failure)}`); }
        if (failures.length) throw new Error(`Rollback failed: ${failures.join("; ")}`, { cause: error });
        },
    });
    return { installed: true, id, version: result.version };
}
