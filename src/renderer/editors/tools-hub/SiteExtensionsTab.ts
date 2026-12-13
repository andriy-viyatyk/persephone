import { pages } from "../../api/pages";
import { errMessage } from "../../../shared/utils";
import { t } from "../../../shared/i18n/t";
import { siteExtensionStore, type SiteExtensionListingWithTrust } from "../../api/site-extensions";
import { sameSiteExtensionPermissions, siteExtensionTrust } from "../../api/site-extension-trust";
import { confirmAndRemoveSiteExtension, siteExtensionFolder } from "../../api/site-extension-management";
import { settings } from "../../api/settings";
import { loadSiteExtensionCatalogSurface, type SiteExtensionCatalogSurface, updateSiteExtensionFromCatalog } from "../../api/site-extension-catalog-updates";
import { ui } from "../../api/ui";
import { ButtonView } from "../../uikit/Button/ButtonView";
import { IconButtonView } from "../../uikit/IconButton/IconButtonView";
import { InputView } from "../../uikit/Input/InputView";
import { SwitchView } from "../../uikit/Switch/SwitchView";
import { createPanelElement, type PanelStyleProps } from "../../uikit/Panel/panel-style";
import { createTextElement } from "../../uikit/Text/text-style";
import { CatalogInstalledDetailsView } from "./CatalogInstalledDetailsView";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import "../../uikit/Button/Button.css";
import "../../uikit/IconButton/IconButton.css";
import "../../uikit/Input/Input.css";
import "../../uikit/Panel/Panel.css";
import "../../uikit/Switch/Switch.css";
import "../../uikit/Text/Text.css";
import "./SiteExtensionsTab.css";
import { CatalogPublishSurface } from "./CatalogPublishSurface";
import { siteExtensionCatalogKind } from "../../../shared/catalog/catalog-kinds";
import { fpJoin } from "../../core/utils/file-path";

type RowView = ButtonView | IconButtonView | SwitchView | CatalogInstalledDetailsView;

/**
 * Tools & Editors hub tab listing every installed site extension: trust state,
 * enable/disable, revoke, open folder, remove. Settings shows only a summary that links here.
 */
export class SiteExtensionsTabView extends VanillaView<Record<string, never>> {
    private readonly list = createPanelElement({ direction: "column" });
    private readonly reloadNotice = createTextElement("", { color: "warning", size: "xs" });
    private readonly status = createTextElement("", { color: "error", size: "xs" });
    private readonly folder = createTextElement("", { color: "light", size: "xs" });
    private readonly rowViews: RowView[] = [];
    private input: InputView | undefined;
    private entries: SiteExtensionListingWithTrust[] = [];
    private catalogSurface: SiteExtensionCatalogSurface = { records: [], updates: new Map(), sourceNames: new Map() };
    private query = "";
    private reloadRequired = false;
    private alive = false;
    private readonly publishSurface = new CatalogPublishSurface(() => this.renderEntries());
    private extensionRoot = "";

    public constructor(props: Record<string, never>) {
        const root = createPanelElement({ name: "site-extensions-tab", direction: "column", flex: 1, minHeight: 0 });
        root.dataset.type = "site-extensions-tab";
        super(props, root);
    }

    protected onMount(): void {
        this.alive = true;
        const toolbar = createPanelElement({ direction: "row", align: "center", gap: "sm", paddingX: "lg", paddingBottom: "md", shrink: false });
        this.input = this.child(new InputView(this.inputProps()));
        const refresh = this.child(new IconButtonView({
            name: "site-extensions-refresh", size: "sm", icon: "refresh", title: t("tools.refresh"), onClick: () => void this.refresh(),
        }));
        const openRoot = this.child(new IconButtonView({
            name: "site-extensions-open-root", size: "sm", icon: "folder-open", title: t("tools.openSiteExtensionsFolder"),
            onClick: () => void this.perform(async () => { await pages.lifecycle.addEmptyPageWithNavPanel(await siteExtensionStore.getRoot()); }),
        }));
        const description = createPanelElement({ flex: 1, paddingLeft: "md" }, [createTextElement(
            t("tools.siteExtensionsDescription"),
            { color: "light", size: "xs" },
        )]);
        toolbar.append(this.input.root, refresh.root, openRoot.root, description);

        this.list.dataset.part = "list";
        this.reloadNotice.dataset.name = "site-extension-reload-notice";
        this.reloadNotice.hidden = true;
        const content = createPanelElement({ direction: "column", flex: 1, minHeight: 0, overflowY: "auto", gap: "sm", paddingX: "lg", paddingBottom: "lg" });
        this.folder.dataset.name = "site-extensions-tab-folder";
        content.append(this.folder, this.status, this.reloadNotice, this.list);
        this.root.append(toolbar, content);
        this.input.mount();
        refresh.mount();
        openRoot.mount();

        // The mirror follows main's broadcasts, so this also covers changes made in other windows.
        this.own(siteExtensionTrust.subscribeSnapshot(() => { void this.refresh(); }));
        this.own(settings.watch("site-extensions.path", () => { void this.refresh(); }));
        void this.refresh();
    }

    protected onDispose(): void {
        this.alive = false;
        this.disposeRows();
    }

    private inputProps() {
        return {
            name: "site-extensions-filter",
            size: "sm" as const,
            value: this.query,
            onChange: (value: string) => this.setQuery(value),
            placeholder: t("tools.filterExtensions"),
            tone: this.query ? "accent" as const : "default" as const,
            maxWidth: 360,
        };
    }

    private setQuery(query: string): void {
        this.query = query;
        this.input?.update(this.inputProps());
        this.renderEntries();
    }

    private async refresh(): Promise<void> {
        try {
            const [entries, catalogSurface, extensionRoot] = await Promise.all([
                siteExtensionStore.listWithTrust(), loadSiteExtensionCatalogSurface(), siteExtensionStore.getRoot(),
            ]);
            if (!this.alive) return;
            this.entries = entries;
            this.catalogSurface = catalogSurface;
            this.extensionRoot = extensionRoot;
            this.folder.textContent = t("tools.folderPath", { path: extensionRoot });
            this.status.textContent = "";
            this.renderEntries();
        } catch (error) {
            if (this.alive) this.status.textContent = errMessage(error, t("tools.siteExtensionsLoadFailed"));
        }
    }

    private renderEntries(): void {
        this.disposeRows();
        this.list.replaceChildren();
        this.reloadNotice.textContent = this.reloadRequired
            ? t("tools.extensionReloadRequired")
            : "";
        this.reloadNotice.hidden = !this.reloadRequired;
        if (this.entries.length === 0) {
            this.list.append(createTextElement(t("tools.noSiteExtensions"), { color: "light", size: "sm" }));
            return;
        }
        const query = this.query.trim().toLowerCase();
        const visible = query ? this.entries.filter((entry) => matches(entry, query)) : this.entries;
        if (visible.length === 0) {
            this.list.append(createTextElement(t("tools.noExtensionsMatch"), { color: "light", size: "sm" }));
            return;
        }
        for (const entry of visible) this.list.append(this.createEntry(entry));
    }

    private createEntry(entry: SiteExtensionListingWithTrust): HTMLElement {
        const listing = entry.listing;
        const usable = listing && listing.status !== "invalid" ? listing : undefined;
        const row = panel({ direction: "column", rounded: "xl", background: "light", paddingY: "xs" });
        row.dataset.extensionId = entry.id;

        const header = panel({ direction: "row", align: "center", gap: "md", paddingX: "md", paddingY: "xs" });
        header.append(panel({ flex: true }, createTextElement(usable ? usable.name : entry.id, { size: "sm" })));
        header.append(badge(!listing ? t("tools.folderMissing") : listing.status === "valid" ? t("tools.extensionValid") : listing.status === "invalid" ? t("tools.extensionInvalid") : t("tools.extensionConflictStatus")));
        if (entry.grant) {
            header.append(createTextElement(entry.grant.enabled ? t("tools.trusted") : t("tools.trustedDisabled"), { color: entry.grant.enabled ? "success" : "warning", size: "xs" }));
            this.addRowView(header, new SwitchView({
                name: `site-extension-enabled-${entry.id}`, label: t("tools.enableExtension", { id: entry.id }), size: "sm", checked: entry.grant.enabled,
                onChange: (value) => void this.perform(async () => { await siteExtensionTrust.setEnabled(entry.id, value); this.reloadRequired = true; }),
            }));
            this.addButton(header, `site-extension-revoke-${entry.id}`, t("tools.revokeTrust"), async () => { await siteExtensionTrust.revoke(entry.id); this.reloadRequired = true; });
        } else {
            header.append(createTextElement(t("tools.notTrusted"), { color: "light", size: "xs" }));
        }
        if (listing) {
            this.addButton(header, `site-extension-open-folder-${entry.id}`, t("tools.openFolder"), async () => { await pages.lifecycle.addEmptyPageWithNavPanel(await siteExtensionFolder(entry.id)); });
        }
        const catalogRecord = this.catalogSurface.records.find((record) => record.id === entry.id);
        if (catalogRecord) {
            const update = this.catalogSurface.updates.get(entry.id);
            const installed = this.child(new CatalogInstalledDetailsView({
                kind: "siteExtension", id: entry.id, background: "light", buttonVariant: "link",
                source: this.catalogSurface.sourceNames.get(catalogRecord.sourceKey) ?? catalogRecord.sourceKey,
                installedVersion: catalogRecord.version, updateVersion: update?.release.version,
                onUpdate: () => this.perform(async () => {
                    const result = await updateSiteExtensionFromCatalog(entry.id);
                    if (result.installed) await siteExtensionStore.list();
                }),
                onRemove: () => this.perform(async () => {
                    const displayName = listing && listing.status !== "invalid" ? listing.name : entry.id;
                    const result = await confirmAndRemoveSiteExtension(entry.id, displayName);
                    if (result.revokedTrust) this.reloadRequired = true;
                }),
                onRelease: () => this.publishSurface.open({ kind: "siteExtension", id: entry.id, root: catalogRecord.root,
                    path: catalogRecord.path, action: "release", record: catalogRecord, onChanged: async () => { await this.refresh(); } }),
            }));
            this.rowViews.push(installed);
            row.append(installed.root);
            installed.mount();
        } else if (listing?.status === "valid" && this.extensionRoot && !this.publishSurface.isBusy(fpJoin(this.extensionRoot, entry.id))) {
            const localRoot = fpJoin(this.extensionRoot, entry.id);
            this.addButton(header, `catalog-publish-site-extension-${entry.id}`, t("tools.catalogPublishSiteExtension"), async () => {
                await this.publishSurface.open({ kind: "siteExtension", id: entry.id, root: localRoot,
                    path: siteExtensionCatalogKind.defaultPath(entry.id), action: "publish", onChanged: async () => { await this.refresh(); } });
            });
        }
        if ((listing || entry.grant) && !catalogRecord) {
            this.addRowView(header, new IconButtonView({
                name: `site-extension-remove-${entry.id}`, size: "sm", icon: "close", title: t("tools.removeExtension"),
                onClick: () => void this.perform(async () => {
                    const displayName = listing && listing.status !== "invalid" ? listing.name : entry.id;
                    const result = await confirmAndRemoveSiteExtension(entry.id, displayName);
                    if (result.revokedTrust) this.reloadRequired = true;
                }),
            }));
        }
        row.append(header);

        if (usable) {
            row.append(detail(t("tools.hosts"), usable.hosts.join(", ")));
            row.append(detail(t("tools.fetchHosts"), usable.fetchHosts.join(", ") || t("tools.noFetchHosts")));
            row.append(detail(t("tools.requestRules"), usable.requestRules.map((rule) => rule.match).join(", ") || t("tools.noRequestRules")));
        }
        if (listing?.status === "invalid") row.append(detail(t("tools.problem"), listing.reason, "error"));
        if (listing?.status === "conflict") row.append(detail(t("tools.conflict"), t("tools.extensionConflict", { hosts: listing.conflictingHosts.join(", ") }), "warning"));
        if (!listing) row.append(detail(t("tools.folder"), t("tools.deletedFolderTrust")));
        if (entry.grant && usable && !sameSiteExtensionPermissions(entry.grant, usable)) {
            row.append(detail(t("tools.trust"), t("tools.trustChanged"), "warning"));
        }
        return row;
    }

    private addButton(host: HTMLElement, name: string, label: string, action: () => Promise<void>): void {
        this.addRowView(host, new ButtonView({ name, variant: "link", size: "sm", background: "light", children: label, onClick: () => void this.perform(action) }));
    }

    private addRowView(host: HTMLElement, view: RowView): void {
        this.child(view);
        this.rowViews.push(view);
        host.append(view.root);
        view.mount();
    }

    private async perform(action: () => Promise<void>): Promise<void> {
        try { await action(); }
        catch (error) { ui.notify(errMessage(error, t("tools.siteExtensionActionFailed")), "error"); }
        await this.refresh();
    }

    private disposeRows(): void {
        for (const view of this.rowViews) this.releaseChild(view);
        this.rowViews.length = 0;
    }
}

function matches(entry: SiteExtensionListingWithTrust, query: string): boolean {
    const listing = entry.listing;
    const texts = [entry.id];
    if (listing && listing.status !== "invalid") texts.push(listing.name, ...listing.hosts, ...listing.fetchHosts, ...listing.requestRules.map((rule) => rule.match));
    if (entry.grant) texts.push(...entry.grant.hosts, ...entry.grant.fetchHosts, ...entry.grant.requestRules.map((rule) => rule.match));
    return texts.some((value) => value.toLowerCase().includes(query));
}

function panel(props: PanelStyleProps, ...children: Node[]): HTMLDivElement {
    return createPanelElement(props, children);
}

function badge(value: string): HTMLSpanElement {
    const element = document.createElement("span");
    element.dataset.type = "site-extension-badge";
    element.textContent = value;
    return element;
}

function detail(label: string, value: string, color?: "error" | "warning"): HTMLDivElement {
    const labelElement = document.createElement("span");
    labelElement.dataset.type = "site-extension-label";
    labelElement.textContent = label;
    return panel(
        { direction: "row", align: "center", gap: "sm", paddingX: "md", paddingBottom: "xs" },
        labelElement,
        createTextElement(value, { color, size: "xs" }),
    );
}
