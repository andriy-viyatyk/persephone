import { pages } from "../../api/pages";
import { errMessage } from "../../../shared/utils";
import { t } from "../../../shared/i18n/t";
import { siteExtensionStore, type SiteExtensionListingWithTrust } from "../../api/site-extensions/site-extensions";
import { sameSiteExtensionPermissions, siteExtensionTrust } from "../../api/site-extensions/site-extension-trust";
import { confirmAndRemoveSiteExtension, confirmAndTrustSiteExtension, siteExtensionFolder } from "../../api/site-extensions/site-extension-management";
import { settings } from "../../api/settings/settings";
import type { CatalogItemSurface } from "../../api/catalog/catalog-item-lifecycle";
import { catalogLifecycles } from "../../api/catalog/catalog-lifecycles";
import { ui } from "../../api/ui";
import { ButtonView } from "../../uikit/Button/ButtonView";
import { IconButtonView, type IconButtonViewProps } from "../../uikit/IconButton/IconButtonView";
import { app } from "../../api/app";
import { createLinkData } from "../../../shared/link-data";
import { guideUrl } from "../../../shared/guides/guide-links";
import { SwitchView } from "../../uikit/Switch/SwitchView";
import { createPanelElement, type PanelStyleProps } from "../../uikit/Panel/panel-style";
import { cardDetail, cardDetailRow } from "./card-detail";
import { createTextElement } from "../../uikit/Text/text-style";
import { CatalogInstalledDetailsView } from "./CatalogInstalledDetailsView";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import "../../uikit/Button/Button.css";
import "../../uikit/IconButton/IconButton.css";
import "../../uikit/Panel/Panel.css";
import "../../uikit/Switch/Switch.css";
import "../../uikit/Text/Text.css";
import "./SiteExtensionsTab.css";
import type { ToolsHubStatus, ToolsHubStatusScope } from "./tools-hub-status";
import { CatalogPublishSurface } from "./CatalogPublishSurface";
import { fpJoin } from "../../core/utils/file-path";

type RowView = ButtonView | IconButtonView | SwitchView | CatalogInstalledDetailsView;

/**
 * Tools & Editors hub tab listing every installed site extension: trust state,
 * trust on/off, open folder, remove. Settings shows only a summary that links here.
 */
export class SiteExtensionsTabView extends VanillaView<{ status: ToolsHubStatus }> {
    private readonly list = createPanelElement({ direction: "column" });
    private statusScope?: ToolsHubStatusScope;
    private loadError = "";
    private readonly rowViews: RowView[] = [];
    private refreshAction?: IconButtonView;
    private openRootAction?: IconButtonView;
    private helpAction?: IconButtonView;
    private entries: SiteExtensionListingWithTrust[] = [];
    private catalogSurface: CatalogItemSurface = { records: [], updates: new Map(), unlisted: new Set(), sourceNames: new Map() };
    private readonly lifecycle = catalogLifecycles.siteExtension;
    private query = "";
    private reloadRequired = false;
    private alive = false;
    private refreshGeneration = 0;
    private readonly publishSurface = new CatalogPublishSurface(() => { if (this.alive) this.renderEntries(); });
    private extensionRoot = "";

    public constructor(props: { status: ToolsHubStatus }) {
        const root = createPanelElement({ name: "site-extensions-tab", direction: "column", flex: 1, minHeight: 0 });
        root.dataset.type = "site-extensions-tab";
        super(props, root);
    }

    protected onMount(): void {
        this.alive = true;
        this.refreshAction = this.child(new IconButtonView({
            name: "site-extensions-refresh",
            size: "sm",
            icon: "refresh",
            title: t("tools.refresh"),
            onClick: () => this.loadCatalog(),
        }));
        this.openRootAction = this.child(new IconButtonView(this.openRootProps()));
        this.helpAction = this.child(new IconButtonView({
            name: "site-extensions-help",
            size: "sm",
            icon: "help-circle",
            title: `${t("tools.siteExtensionsDescription")}\n\n${t("tools.openSiteExtensionsGuide")}`,
            onClick: () => void app.events.openRawLink.sendAsync(createLinkData(guideUrl("site-extensions"))),
        }));
        this.refreshAction.mount();
        this.openRootAction.mount();
        this.helpAction.mount();

        this.list.dataset.part = "list";
        const scope = this.props.status.createScope();
        this.statusScope = scope;
        this.own(() => scope.dispose());
        const content = createPanelElement({ direction: "column", flex: 1, minHeight: 0, overflowY: "auto", gap: "sm", paddingX: "lg", paddingY: "md" });
        content.append(this.list);
        this.root.append(content);

        // The mirror follows main's broadcasts, so this also covers changes made in other windows.
        this.own(siteExtensionTrust.subscribeSnapshot(this.refreshAfterChange));
        this.own(settings.watch("site-extensions.path", this.refreshAfterChange));
        this.own(this.lifecycle.subscribeInstalls(this.refreshAfterChange));
        this.loadCatalog();
    }

    /** Opening the tab and its Refresh button load the catalog, also after a failed load. */
    private loadCatalog(): void {
        void this.lifecycle.onDemand.load().catch((): undefined => undefined).then(() => this.refresh());
    }

    private readonly refreshAfterChange = (): void => {
        void this.lifecycle.onDemand.loadAfterReset().then(() => this.refresh());
    };

    protected onDispose(): void {
        this.alive = false;
        this.disposeRows();
    }

    setFilter(query: string): void {
        this.query = query;
        this.renderEntries();
    }

    toolbarActions(): HTMLElement[] {
        return [this.refreshAction?.root, this.openRootAction?.root, this.helpAction?.root].filter((root): root is HTMLElement => Boolean(root));
    }

    private openRootProps(): IconButtonViewProps {
        const label = t("tools.openSiteExtensionsFolder");
        return {
            name: "site-extensions-open-root",
            size: "sm",
            icon: "folder-open",
            // The folder path is the tooltip's second line once it is known.
            title: this.extensionRoot ? `${label}\n${this.extensionRoot}` : label,
            onClick: this.openRoot,
        };
    }

    private readonly openRoot = (): void => void this.perform(async () => {
        await pages.lifecycle.addEmptyPageWithNavPanel(await siteExtensionStore.getRoot());
    });

    private async refresh(): Promise<void> {
        if (!this.alive) return;
        const generation = ++this.refreshGeneration;
        try {
            const [entries, catalogSurface, extensionRoot] = await Promise.all([
                siteExtensionStore.listWithTrust(), this.lifecycle.surface(), siteExtensionStore.getRoot(),
            ]);
            if (!this.alive || generation !== this.refreshGeneration) return;
            this.entries = entries;
            this.catalogSurface = catalogSurface;
            this.extensionRoot = extensionRoot;
            this.openRootAction?.update(this.openRootProps());
            this.loadError = "";
            this.renderEntries();
        } catch (error) {
            if (this.alive && generation === this.refreshGeneration) {
                this.loadError = errMessage(error, t("tools.siteExtensionsLoadFailed"));
                this.updateStatus();
            }
        }
    }

    private renderEntries(): void {
        this.disposeRows();
        this.list.replaceChildren();
        this.updateStatus();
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

    private updateStatus(): void {
        this.statusScope?.replace([
            ...(this.loadError ? [{ id: "site-extensions-error", text: this.loadError, tone: "error" as const }] : []),
            ...(this.reloadRequired ? [{
                id: "site-extensions-reload",
                name: "site-extension-reload-notice",
                text: t("tools.extensionReloadRequired"),
                tone: "warning" as const,
            }] : []),
        ]);
    }

    private createEntry(entry: SiteExtensionListingWithTrust): HTMLElement {
        const listing = entry.listing;
        const usable = listing && listing.status !== "invalid" ? listing : undefined;
        // A card: name, problem badge, Trusted switch and × on top; permissions in the middle; the
        // install source and the actions pinned to the bottom so they line up across a row.
        const card = panel({ direction: "column", gap: "xs", padding: "md", rounded: "xl", background: "light", border: true });
        card.dataset.tile = "site-extension";
        card.dataset.extensionId = entry.id;

        const header = panel({ direction: "row", align: "center", gap: "sm" });
        const title = createTextElement(usable ? usable.name : entry.id, { size: "sm" });
        title.dataset.part = "title";
        title.title = usable ? `${usable.name}\n${entry.id}` : entry.id;
        header.append(title);
        // The badge flags a problem only; a valid extension, the normal case, shows none.
        if (!listing) header.append(badge(t("tools.folderMissing"), "error"));
        else if (listing.status === "invalid") header.append(badge(t("tools.extensionInvalid"), "error"));
        else if (listing.status === "conflict") header.append(badge(t("tools.extensionConflictStatus"), "warning"));
        header.append(panel({ flex: true }));
        // One "Trusted" switch: off revokes the grant (the browser asks again on the next visit),
        // on asks for trust with the permissions the extension declares now. A grant whose
        // permissions changed shows off, because the browser no longer honors it.
        const trusted = !!entry.grant?.enabled && (!usable || sameSiteExtensionPermissions(entry.grant, usable));
        header.append(createTextElement(trusted ? t("tools.trusted") : t("tools.notTrusted"), { color: trusted ? "success" : "light", size: "xs" }));
        this.addRowView(header, new SwitchView({
            name: `site-extension-trusted-${entry.id}`, label: t("tools.trustExtension", { id: entry.id }), size: "sm", checked: trusted,
            disabled: !trusted && (!usable || usable.status !== "valid"),
            onChange: (value) => void this.perform(async () => {
                if (!value) { await siteExtensionTrust.revoke(entry.id); this.reloadRequired = true; }
                else if (usable && await confirmAndTrustSiteExtension(usable)) this.reloadRequired = true;
            }),
        }));
        // Every card, catalog-installed or local, removes through the same × in its top-right corner.
        if (listing || entry.grant) {
            this.addRowView(header, new IconButtonView({
                name: `site-extension-remove-${entry.id}`, size: "sm", icon: "close", title: t("tools.removeExtension"),
                onClick: () => void this.perform(async () => {
                    const displayName = listing && listing.status !== "invalid" ? listing.name : entry.id;
                    const result = await confirmAndRemoveSiteExtension(entry.id, displayName);
                    if (result.revokedTrust) this.reloadRequired = true;
                }),
            }));
        }
        card.append(header);

        if (usable) {
            card.append(hostsDetail(t("tools.hosts"), usable.hosts));
            card.append(cardDetail(t("tools.fetchHosts"), usable.fetchHosts.join(", ") || t("tools.noFetchHosts")));
            card.append(cardDetail(t("tools.requestRules"), usable.requestRules.map((rule) => rule.match).join(", ") || t("tools.noRequestRules")));
        }
        if (listing?.status === "invalid") card.append(cardDetail(t("tools.problem"), listing.reason, "error"));
        if (listing?.status === "conflict") card.append(cardDetail(t("tools.conflict"), t("tools.extensionConflict", { hosts: listing.conflictingHosts.join(", ") }), "warning"));
        if (!listing) card.append(cardDetail(t("tools.folder"), t("tools.deletedFolderTrust")));
        if (entry.grant && usable && !sameSiteExtensionPermissions(entry.grant, usable)) {
            card.append(cardDetail(t("tools.trust"), t("tools.trustChanged"), "warning"));
        }

        const bottom = panel({ direction: "column", gap: "xs" });
        bottom.dataset.part = "tile-actions";
        const catalogRecord = this.catalogSurface.records.find((record) => record.id === entry.id);
        if (catalogRecord) {
            const update = this.catalogSurface.updates.get(entry.id);
            const installed = this.child(new CatalogInstalledDetailsView({
                kind: "siteExtension", id: entry.id, background: "light", buttonVariant: "link",
                source: this.catalogSurface.sourceNames.get(catalogRecord.sourceKey) ?? catalogRecord.sourceKey,
                installedVersion: catalogRecord.version, updateVersion: update?.release.version,
                onUpdate: () => this.perform(async () => {
                    await this.lifecycle.update(entry.id);
                }),
                onRelease: () => this.publishSurface.open(catalogRecord.root,
                    () => this.lifecycle.openRelease(catalogRecord, async () => { await this.refresh(); })),
            }));
            this.rowViews.push(installed);
            const source = panel({}, installed.root);
            source.dataset.part = "installed-source";
            bottom.append(source);
            installed.mount();
        }
        const actions = panel({ direction: "row", align: "center", gap: "sm", wrap: true });
        if (listing) {
            this.addRowView(actions, new IconButtonView({
                name: `site-extension-open-folder-${entry.id}`, size: "sm", icon: "folder-open", title: t("tools.openFolder"),
                onClick: () => void this.perform(async () => { await pages.lifecycle.addEmptyPageWithNavPanel(await siteExtensionFolder(entry.id)); }),
            }));
        }
        if (!catalogRecord && listing?.status === "valid" && this.extensionRoot && !this.publishSurface.isBusy(fpJoin(this.extensionRoot, entry.id))) {
            const localRoot = fpJoin(this.extensionRoot, entry.id);
            this.addButton(actions, `catalog-publish-site-extension-${entry.id}`, t("tools.catalogPublishSiteExtension"), async () => {
                await this.publishSurface.open(localRoot,
                    () => this.lifecycle.openPublish({ id: entry.id, root: localRoot }, async () => { await this.refresh(); }));
            });
        }
        bottom.append(actions);
        card.append(bottom);
        return card;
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

function badge(value: string, tone: "error" | "warning"): HTMLSpanElement {
    const element = document.createElement("span");
    element.dataset.type = "site-extension-badge";
    element.dataset.tone = tone;
    element.textContent = value;
    return element;
}

/** Hosts are exact HTTPS hostnames (validated by the store), so each one opens as https://host/. */
function hostsDetail(label: string, hosts: readonly string[]): HTMLDivElement {
    const valueElement = createTextElement("", { size: "xs" });
    valueElement.title = hosts.join(", ");
    hosts.forEach((host, index) => {
        if (index > 0) valueElement.append(", ");
        const link = document.createElement("span");
        link.dataset.part = "host-link";
        link.setAttribute("role", "link");
        link.tabIndex = 0;
        link.textContent = host;
        link.title = t("tools.openHost", { url: `https://${host}/` });
        const open = (): void => void app.events.openRawLink.sendAsync(createLinkData(`https://${host}/`));
        link.addEventListener("click", open);
        link.addEventListener("keydown", (event) => { if (event.key === "Enter") { event.preventDefault(); open(); } });
        valueElement.append(link);
    });
    return cardDetailRow(label, valueElement);
}
