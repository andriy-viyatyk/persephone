import type { OnDemandCatalogEntry, OnDemandCatalogSourceResult } from "../../../shared/catalog/catalog-result";
import { t } from "../../../shared/i18n/t";
import { errMessage } from "../../../shared/utils";
import { ui } from "../../api/ui";
import { app } from "../../api/app";
import { catalogSources } from "../../api/catalog/catalog-sources";
import type { CatalogItemLifecycle, CatalogItemSurface } from "../../api/catalog/catalog-item-lifecycle";
import { catalogKindUi } from "../../api/catalog/catalog-kind-ui";
import { filterCatalogSources } from "../../api/catalog/on-demand-catalog";
import { ButtonView } from "../../uikit/Button/ButtonView";
import { IconButtonView } from "../../uikit/IconButton/IconButtonView";
import "../../uikit/IconButton/IconButton.css";
import { createPanelElement } from "../../uikit/Panel/panel-style";
import { SpinnerView } from "../../uikit/Spinner/SpinnerView";
import { createTextElement } from "../../uikit/Text/text-style";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import "../../uikit/Button/Button.css";
import "../../uikit/Panel/Panel.css";
import "../../uikit/Spinner/Spinner.css";
import "../../uikit/Text/Text.css";
import "./CatalogSearchView.css";
import type { ToolsHubStatus, ToolsHubStatusScope, ToolsHubStatusEntry } from "./tools-hub-status";
import { CatalogSearchCardView } from "./CatalogSearchCardView";

interface ProjectedEntry {
    entry: OnDemandCatalogEntry;
    source: OnDemandCatalogSourceResult;
}

interface CatalogSearchProjection {
    sources: OnDemandCatalogSourceResult[];
    entries: ProjectedEntry[];
}

export interface CatalogSearchViewProps {
    lifecycle: CatalogItemLifecycle;
    status: ToolsHubStatus;
    sourceKey: string | null;
    filter: string;
    openRepositoryForm: () => void;
}

export class CatalogSearchView extends VanillaView<CatalogSearchViewProps> {
    private readonly lifecycle: CatalogItemLifecycle;
    private alive = false;
    private refreshing = false;
    private surfaceGeneration = 0;
    private error = "";
    private allSources: OnDemandCatalogSourceResult[] = [];
    private entries: ProjectedEntry[] = [];
    private surface: CatalogItemSurface = {
        records: [],
        updates: new Map(),
        unlisted: new Set(),
        sourceNames: new Map(),
    };
    private readonly cards = new Map<string, CatalogSearchCardView>();
    /** Items whose install or update this view runs: not registered yet, so no Remove for them. */
    private readonly acting = new Set<string>();
    private toolbar: HTMLDivElement | undefined;
    private refreshButton: IconButtonView | undefined;
    private statusScope?: ToolsHubStatusScope;
    private emptyAddButton: ButtonView | undefined;
    private guideButton: ButtonView | undefined;
    private spinner: SpinnerView | undefined;
    private results: HTMLDivElement | undefined;

    public constructor(props: CatalogSearchViewProps) {
        const root = createPanelElement({
            direction: "column",
            flex: 1,
            minHeight: 0,
        });
        root.dataset.part = "catalog-search-view";
        super(props, root);
        this.lifecycle = props.lifecycle;
    }

    protected onMount(): void {
        this.alive = true;
        this.toolbar = createPanelElement({
            direction: "row",
            align: "center",
            gap: "sm",
            paddingX: "lg",
            paddingBottom: "md",
            shrink: false,
        });
        this.refreshButton = this.child(new IconButtonView(this.refreshButtonProps()));
        this.results = createPanelElement({
            direction: "column",
            flex: 1,
            minHeight: 0,
            overflowY: "auto",
            gap: "sm",
            paddingX: "lg",
            paddingBottom: "lg",
        });
        this.spinner = this.child(new SpinnerView({ size: 18 }));
        this.toolbar.append(this.spinner.root);
        this.root.append(this.toolbar, this.results);
        const scope = this.props.status.createScope();
        this.statusScope = scope;
        this.own(() => scope.dispose());
        this.refreshButton.mount();
        this.spinner.mount();
        this.own(this.lifecycle.onDemand.subscribe(this.onCatalogChange));
        this.own(this.lifecycle.subscribeInstalls(this.syncSurface));
        this.own(this.lifecycle.subscribeListing(this.syncSurface));
        this.sync();
        const show = (): void => { this.sync(); this.syncSurface(); };
        // A failure is kept in the catalog state, which `render` shows.
        void this.lifecycle.onDemand.load().then(show, show);
    }

    protected onUpdate(props: CatalogSearchViewProps): void {
        if (props.lifecycle !== this.lifecycle) return;
        this.sync();
    }

    protected onDispose(): void {
        this.alive = false;
        this.cards.clear();
    }

    private readonly onCatalogChange = (): void => {
        if (!this.alive) return;
        void this.lifecycle.onDemand.loadAfterReset();
        this.sync();
        const { loaded, loading } = this.lifecycle.onDemand.state.get();
        if (loaded && !loading) this.syncSurface();
    };

    private readonly sync = (): void => {
        if (!this.alive) return;
        const state = this.lifecycle.onDemand.state.get();
        if (state.loaded) this.error = "";
        this.allSources = state.sources;
        this.entries = projectCatalogSearch(filterCatalogSources(state.sources, this.props.filter), this.props.sourceKey).entries;
        this.render();
    };

    private readonly syncSurface = (): void => {
        if (this.alive) void this.loadSurface();
    };

    private async loadSurface(): Promise<void> {
        const generation = ++this.surfaceGeneration;
        try {
            const surface = await this.lifecycle.surface();
            if (this.alive && generation === this.surfaceGeneration) {
                this.surface = surface;
                this.render();
            }
        }
        catch (error) {
            if (this.alive && generation === this.surfaceGeneration) {
                this.error = errMessage(error, t("tools.siteExtensionsLoadFailed"));
                this.render();
            }
        }
    }

    toolbarActions(): HTMLElement[] {
        return this.refreshButton ? [this.refreshButton.root] : [];
    }

    private refreshButtonProps() {
        return {
            name: "tools-hub-search-refresh",
            size: "sm" as const,
            icon: "refresh" as const,
            title: t("tools.refresh"),
            disabled: this.refreshing,
            onClick: () => {
                void this.refresh();
            },
        };
    }

    private async refresh(): Promise<void> {
        if (this.refreshing) return;
        this.refreshing = true;
        this.error = "";
        this.render();
        try {
            await this.lifecycle.onDemand.refresh();
            await this.loadSurface();
        }
        catch (error) {
            this.error = errMessage(error, t("tools.siteExtensionsLoadFailed"));
        }
        finally {
            if (this.alive) {
                this.refreshing = false;
                this.render();
            }
        }
    }

    private async act(entry: OnDemandCatalogEntry, sourceKey: string): Promise<void> {
        const record = this.surface.records.find((item) => item.id === entry.id);
        this.acting.add(entry.id);
        try {
            if (record) await this.lifecycle.update(entry.id);
            else await this.lifecycle.install(entry.id, { sourceKey });
            await this.loadSurface();
        } catch (error) {
            await ui.notify(errMessage(error, t(catalogKindUi[this.lifecycle.kind].actionFailed)), "error");
        } finally {
            this.acting.delete(entry.id);
            if (this.alive) this.render();
        }
    }

    private async remove(id: string): Promise<void> {
        try {
            await this.lifecycle.uninstall(id);
            await this.loadSurface();
        } catch (error) {
            await ui.notify(errMessage(error, t(catalogKindUi[this.lifecycle.kind].actionFailed)), "error");
        }
    }

    private render(): void {
        if (!this.results || !this.spinner) return;
        const state = this.lifecycle.onDemand.state.get();
        const loading = state.loading || this.refreshing;
        const error = this.error || state.error;
        const kindUi = catalogKindUi[this.lifecycle.kind];
        this.spinner.root.hidden = !loading;
        this.refreshButton?.update(this.refreshButtonProps());
        const projection = projectCatalogSearch(this.allSources, this.props.sourceKey);
        const statusEntries: ToolsHubStatusEntry[] = [];
        if (error) {
            statusEntries.push({ id: "catalog-error", text: error, tone: "error" });
        }
        for (const source of projection.sources) {
            if (!source.error) continue;
            statusEntries.push({
                id: `catalog-source-${source.sourceKey}`,
                text: `${source.sourceName}: ${source.error.message}`,
                tone: "error",
                action: {
                    name: `catalog-search-${this.lifecycle.kind}-${source.sourceKey}-retry`,
                    label: t("settings.boardCatalogRetry"),
                    disabled: this.refreshing,
                    run: () => { void this.retry(); },
                },
            });
        }
        this.statusScope?.replace(statusEntries);
        const desired = new Set(this.entries.map(({ entry }) => entry.id));
        for (const [id, card] of this.cards) if (!desired.has(id)) {
            this.releaseChild(card);
            this.cards.delete(id);
        }
        const nodes: Node[] = [];
        const tiles = createPanelElement({
            direction: "row",
            wrap: true,
            gap: "md",
            align: "stretch",
        });
        tiles.dataset.part = "catalog-tiles";
        if (this.entries.length) nodes.push(tiles);
        for (const { entry, source } of this.entries) {
            const record = this.surface.records.find((item) => item.id === entry.id);
            const update = this.surface.updates.get(entry.id);
            const stable = Boolean(entry.stable);
            let label = t("tools.install");
            let disabled = !stable;
            let detail: string | undefined;
            if (record && record.sourceKey !== source.sourceKey) {
                detail = t("tools.catalogInstalledFrom", {
                    source: this.surface.sourceNames.get(record.sourceKey) ?? record.sourceKey,
                    version: record.version,
                });
            }
            if (record && update) {
                label = t("tools.update");
                disabled = false;
            } else if (record) {
                label = t("board.installed");
                disabled = true;
            }
            const props = {
                kind: this.lifecycle.kind,
                entry,
                sourceName: source.sourceName,
                duplicateCount: this.props.sourceKey === null ? Math.max(0, entry.sourceCount - 1) : 0,
                action: {
                    label,
                    disabled,
                    detail,
                    onClick: () => this.act(entry, source.sourceKey),
                },
                onRemove: this.surface.unlisted.has(entry.id) && !this.acting.has(entry.id)
                    ? () => this.remove(entry.id) : undefined,
            };
            let card = this.cards.get(entry.id);
            if (!card) {
                card = this.child(new CatalogSearchCardView(props));
                this.cards.set(entry.id, card);
                card.mount();
            }
            else card.update(props);
            tiles.append(card.root);
        }
        if (!loading && this.entries.length === 0 && !error) {
            const selectedSource = catalogSources.getSources().find((source) => source.key === this.props.sourceKey);
            const enabledCount = catalogSources.getSources().filter((source) => source.enabled && (this.props.sourceKey === null || source.key === this.props.sourceKey)).length;
            const scopedSources = projection.sources;
            const kindPresent = scopedSources.some((source) => source.catalogPresent === true);
            const failed = scopedSources.some((source) => source.error || source.catalogPresent === null);
            const unfilteredEntries = projection.entries;
            const empty = createPanelElement({
                direction: "column",
                gap: "sm",
                padding: "lg",
            });
            if (selectedSource && !selectedSource.enabled) {
                empty.append(createTextElement(t("tools.repositoryDisabledResults"), {
                    color: "light",
                    size: "sm",
                }));
            } else if (!enabledCount || (scopedSources.length > 0 && !kindPresent && !failed)) {
                empty.append(createTextElement(t(kindUi.noneInRepositories), { size: "md" }));
                empty.append(createTextElement(t(kindUi.repositoriesHelp), {
                    color: "light",
                    size: "sm",
                }));
                const actions = createPanelElement({
                    direction: "row",
                    gap: "sm",
                });
                this.emptyAddButton ??= this.child(new ButtonView({
                    name: "repositories-add-open",
                    variant: "primary",
                    children: t("tools.addRepositoryCta"),
                    onClick: this.props.openRepositoryForm,
                }));
                this.guideButton ??= this.child(new ButtonView({
                    name: `catalog-search-${this.lifecycle.kind}-guide`,
                    children: t("tools.howToPublishYourOwn"),
                    onClick: () => {
                        void this.openPublishingGuide();
                    },
                }));
                this.emptyAddButton.update({
                    name: "repositories-add-open",
                    variant: "primary",
                    children: t("tools.addRepositoryCta"),
                    onClick: this.props.openRepositoryForm,
                });
                this.guideButton.update({
                    name: `catalog-search-${this.lifecycle.kind}-guide`,
                    children: t("tools.howToPublishYourOwn"),
                    onClick: () => {
                        void this.openPublishingGuide();
                    },
                });
                if (!this.emptyAddButton.root.isConnected) this.emptyAddButton.mount();
                if (!this.guideButton.root.isConnected) this.guideButton.mount();
                actions.append(this.emptyAddButton.root, this.guideButton.root);
                empty.append(actions);
            } else if (kindPresent && unfilteredEntries.length === 0) {
                empty.append(createTextElement(t(kindUi.noneInCatalogs), {
                    color: "light",
                    size: "sm",
                }));
            } else if (kindPresent && unfilteredEntries.length > 0 && this.props.filter.trim()) {
                empty.append(createTextElement(t(kindUi.noMatch, { filter: this.props.filter }), {
                    color: "light",
                    size: "sm",
                }));
            }
            nodes.push(empty);
        }
        this.results.replaceChildren(...nodes);
    }

    private async retry(): Promise<void> {
        await this.refresh();
    }

    private async openPublishingGuide(): Promise<void> {
        await app.pages.standalonePages.show("about-page").then((): undefined => undefined);
        const { AboutEditor } = await import("../about");
        const editor = app.pages.query.activePage?.mainEditor;
        if (!(editor instanceof AboutEditor)) throw new Error("About page did not expose an AboutEditor after opening.");
        editor.guideBrowser.openGuide({
            kind: "guide",
            path: "catalog-repositories",
        });
    }
}

function projectCatalogSearch(sources: OnDemandCatalogSourceResult[], sourceKey: string | null): CatalogSearchProjection {
    const enabled = new Set(catalogSources.getSources().filter((source) => source.enabled).map((source) => source.key));
    const scoped = sources.filter((source) => enabled.has(source.sourceKey) && (sourceKey === null || source.sourceKey === sourceKey));
    return {
        sources: scoped,
        entries: scoped.filter((source) => !source.error)
            .flatMap((source) => source.entries.filter((entry) => sourceKey !== null || entry.primarySourceKey === source.sourceKey).map((entry) => ({
                entry,
                source,
            }))),
    };
}
