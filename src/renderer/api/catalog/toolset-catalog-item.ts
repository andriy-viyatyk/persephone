import { sameCatalogInstall, type CatalogFolderRemoval, type CatalogInstallRecord } from "../../../shared/catalog/catalog-install";
import { toolsetCatalogKind } from "../../../shared/catalog/catalog-kinds";
import type { OnDemandCatalogEntry, OnDemandCatalogRelease } from "../../../shared/catalog/catalog-result";
import { summarizeCatalogManifest } from "../../../shared/catalog/catalog-summary";
import { t } from "../../../shared/i18n/t";
import { fpBasename, fpJoin, fpNormalizeForCompare } from "../../core/utils/file-path";
import { showConfirmationDialog } from "../dialogs/ConfirmationDialog";
import { DialogButton, dialogButton } from "../dialogs/dialog-buttons";
import { fs } from "../fs";
import { findRegisteredToolsetNameConflict, registeredTools } from "../tools/registered-tools";
import { readToolsManifest, validateToolsManifest } from "../tools/tools-manifest";
import { toolsTrust } from "../tools/tools-trust";
import { catalogInstalls } from "./catalog-installs";
import type { CatalogItemKind, CatalogUpdateCandidate } from "./catalog-item-kind";

function registeredAt(root: string) {
    const key = fpNormalizeForCompare(root);
    return registeredTools.toolsets.find((item) => fpNormalizeForCompare(item.root) === key);
}

function assertNameFree(name: string, root: string): void {
    if (findRegisteredToolsetNameConflict(registeredTools.toolsets, name, root)) {
        throw new Error(t("tools.toolsetCatalogNameConflict", { name }));
    }
}

async function assertInstallable(name: string, root: string): Promise<void> {
    await toolsTrust.load();
    await registeredTools.refresh();
    assertNameFree(name, root);
}

async function confirmInstall(entry: OnDemandCatalogEntry, sourceName: string, release: OnDemandCatalogRelease): Promise<boolean> {
    if (release.summary.kind !== "toolset") throw new Error("Selected release is not a toolset.");
    const tools = release.summary.tools.map((tool) => `${tool.name}: ${tool.description}`).join("; ") || t("tools.catalogNone");
    const envNames = release.summary.envNames.join(", ") || t("tools.catalogNone");
    const choice = await showConfirmationDialog({ title: t("tools.toolsetCatalogInstallTitle"),
        message: `${t("tools.toolsetCatalogInstallConfirmation", { name: entry.name, version: release.version, source: sourceName })}\n${t("tools.catalogSource", { source: sourceName })}\n${t("tools.toolsetCatalogTools", { tools })}\n${t("tools.toolsetCatalogEnvNames", { names: envNames })}`,
        buttons: [dialogButton(t("tools.install")), dialogButton(DialogButton.cancel)] });
    return choice === t("tools.install");
}

async function checkInstalled(record: CatalogInstallRecord, release: OnDemandCatalogRelease, action: "install" | "update"): Promise<void> {
    const text = (await fs.readFile(fpJoin(record.root, "tools-manifest.json"))).content;
    const manifest = await readToolsManifest(record.root);
    if (!manifest || !validateToolsManifest(manifest).ok) throw new Error(t("tools.catalogTargetChanged"));
    const summary = summarizeCatalogManifest(toolsetCatalogKind, text, record.id, release.version);
    if (JSON.stringify(summary) !== JSON.stringify(release.summary) || record.version !== release.version
        || record.commit.toLowerCase() !== release.commit.toLowerCase()) throw new Error(t("tools.catalogTargetChanged"));
    await toolsTrust.load();
    await registeredTools.refresh();
    if (action === "install") {
        assertNameFree(manifest.name, record.root);
        if (toolsTrust.isTrusted(record.root)) throw new Error(t("tools.toolsetCatalogNameConflict", { name: manifest.name }));
        return;
    }
    // Only this item: a conflict of another installed toolset does not block the update.
    const listing = registeredAt(record.root);
    if (listing?.valid) assertNameFree(listing.name, listing.root);
}

async function confirmUpdate({ record, release, sourceName }: CatalogUpdateCandidate): Promise<boolean> {
    const current = registeredAt(record.root);
    const previousNames = new Set(current?.manifest?.tools.map((tool) => tool.name) ?? []);
    const previousEnv = new Set(current?.manifest?.tools.flatMap((tool) => tool.env ?? []) ?? []);
    const summary = release.summary;
    const nextTools = summary.kind === "toolset" ? summary.tools.filter((tool) => !previousNames.has(tool.name)).map((tool) => `${tool.name}: ${tool.description}`).join("; ") : "";
    const nextEnv = summary.kind === "toolset" ? summary.envNames.filter((name) => !previousEnv.has(name)).join(", ") : "";
    const choice = await showConfirmationDialog({ title: t("tools.toolsetCatalogUpdateTitle"),
        message: `${t("tools.toolsetCatalogUpdateConfirmation", { name: summary.name, installedVersion: record.version, version: release.version })}\n${t("tools.catalogSource", { source: sourceName })}\n${t("tools.toolsetCatalogNewTools", { tools: nextTools || t("tools.catalogNone") })}\n${t("tools.toolsetCatalogNewEnvNames", { names: nextEnv || t("tools.catalogNone") })}`,
        buttons: [dialogButton(t("tools.update")), dialogButton(DialogButton.cancel)] });
    return choice === t("tools.update");
}

async function confirmRemove(record: CatalogInstallRecord, removal: CatalogFolderRemoval): Promise<boolean> {
    const deletes = removal === "delete";
    const envFile = fpJoin(record.root, ".env");
    // A kept folder keeps its .env: it is not read and there is nothing to warn about.
    const envExists = async () => deletes && await fs.exists(envFile);
    const hasEnv = await envExists();
    const wasTrusted = toolsTrust.isTrusted(record.root);
    const name = registeredAt(record.root)?.name ?? record.id;
    const messageKey = deletes ? "tools.toolsetCatalogRemoveConfirmation"
        : removal === "keep-published" ? "tools.catalogRemoveKeepPublished" : "tools.catalogRemoveKeepUnknown";
    const confirm = deletes ? DialogButton.delete : DialogButton.remove;
    const ask = async (warn: boolean) => await showConfirmationDialog({
        title: t("tools.toolsetCatalogRemoveTitle"),
        message: `${t(messageKey, { name, path: record.root })}${warn ? `\n${t("tools.toolsetCatalogRemoveEnvWarning")}` : ""}`,
        buttons: [dialogButton(confirm), dialogButton(DialogButton.cancel)],
    }) === confirm;
    if (!await ask(hasEnv)) return false;
    await toolsTrust.load();
    await catalogInstalls.reload();
    const current = catalogInstalls.snapshot.records.find((item) => item.kind === record.kind && item.id === record.id);
    if (!sameCatalogInstall(current, record)) throw new Error(`Toolset catalog record changed during removal: ${record.id}`);
    const envNow = await envExists();
    if (envNow !== hasEnv) {
        if (!await ask(envNow)) return false;
        if ((await envExists()) !== envNow) throw new Error("The toolset .env state changed during confirmation.");
    }
    if (toolsTrust.isTrusted(record.root) !== wasTrusted) throw new Error("Toolset registration changed during removal.");
    return true;
}

export const toolsetCatalogItem: CatalogItemKind<void> = {
    kind: "toolset",
    descriptor: toolsetCatalogKind,
    messages: {
        invalidId: "Invalid toolset catalog id.",
        noRelease: "The selected toolset release is not available in a successful catalog source.",
        idConflict: "tools.toolsetCatalogIdConflict",
        sourceDetach: "tools.toolsetCatalogSourceDetach",
    },
    prepare: () => registeredTools.ensureInitialized(),
    targetRoot: async (id) => fpJoin(await fs.resolveDataPath("tools"), id),
    assertInstallable,
    confirmInstall,
    captureTrust: (_id, root) => () => toolsTrust.untrust(root),
    checkInstalled,
    grantTrust: (record) => toolsTrust.trust(record.root),
    confirmUpdate,
    confirmRemove,
    revokeTrust: async (record) => {
        await toolsTrust.load();
        const trusted = toolsTrust.isTrusted(record.root);
        await toolsTrust.untrust(record.root);
        return trusted;
    },
    refresh: () => registeredTools.refresh(),
    findLocal: async (id) => {
        await registeredTools.ensureInitialized();
        const toolset = registeredTools.toolsets.find((entry) => entry.name === id || fpBasename(entry.root) === id);
        if (!toolset?.valid || toolset.shadowed) throw new Error(`A valid registered toolset named "${id}" was not found.`);
        return { id: fpBasename(toolset.root), root: toolset.root };
    },
    registerPublished: async (record) => {
        await toolsTrust.load();
        if (!toolsTrust.isTrusted(record.root)) await toolsTrust.trust(record.root);
        await registeredTools.refresh();
    },
};
