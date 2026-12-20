import type { OnDemandCatalogEntry, OnDemandCatalogKind, OnDemandCatalogSourceResult } from "../../../shared/catalog/catalog-result";
import { t } from "../../../shared/i18n/t";
import { errMessage } from "../../../shared/utils";
import { ui } from "../../api/ui";
import { app } from "../../api/app";
import { catalogSources } from "../../api/catalog/catalog-sources";
import { loadSiteExtensionCatalogSurface } from "../../api/site-extension-catalog-updates";
import { subscribeSiteExtensionCatalogInstalls } from "../../api/site-extension-catalog-install";
import { siteExtensionCatalog } from "../../api/site-extension-catalog";
import { siteExtensionOnDemandCatalog, toolsetOnDemandCatalog, type OnDemandCatalog } from "../../api/catalog/on-demand-catalog";
import { loadToolsetCatalogSurface } from "../../api/tools/toolset-catalog-updates";
import { subscribeToolsetCatalogInstalls } from "../../api/tools/toolset-catalog-install";
import { toolsetCatalog } from "../../api/tools/toolset-catalog";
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

interface InstalledRecord {
    id: string;
    sourceKey: string;
    version: string;
}
interface UpdateCandidate {
    record: InstalledRecord;
    release: { version: string };
    sourceName: string;
}
interface Surface {
    records: InstalledRecord[];
    updates: Map<string, UpdateCandidate>;
    sourceNames: Map<string, string>;
}

interface ProjectedEntry {
    entry: OnDemandCatalogEntry;
    source: OnDemandCatalogSourceResult;
}

interface CatalogSearchProjection {
    sources: OnDemandCatalogSourceResult[];
    entries: ProjectedEntry[];
}

export interface CatalogSearchAdapter {
    kind: OnDemandCatalogKind;
    cache: OnDemandCatalog;
    install(id: string, options: { sourceKey: string }): Promise<unknown>;
    update(id: string): Promise<unknown>;
    loadSurface(): Promise<Surface>;
    subscribeInstalls(listener: () => void): () => void;
}

const adapters: Record<OnDemandCatalogKind, CatalogSearchAdapter> = {
    toolset: {
        kind: "toolset",
        cache: toolsetOnDemandCatalog,
        install: (id, options) => toolsetCatalog.install(id, options),
        update: (id) => toolsetCatalog.update(id),
        loadSurface: async () => loadToolsetCatalogSurface() as Promise<Surface>,
        subscribeInstalls: subscribeToolsetCatalogInstalls,
    },
    siteExtension: {
        kind: "siteExtension",
        cache: siteExtensionOnDemandCatalog,
        install: (id, options) => siteExtensionCatalog.install(id, options),
        update: (id) => siteExtensionCatalog.update(id),
        loadSurface: async () => loadSiteExtensionCatalogSurface() as Promise<Surface>,
        subscribeInstalls: subscribeSiteExtensionCatalogInstalls,
    },
};

export function catalogSearchAdapter(kind: OnDemandCatalogKind): CatalogSearchAdapter {
    return adapters[kind];
}

export interface CatalogSearchViewProps {
    adapter: CatalogSearchAdapter;
    status: ToolsHubStatus;
    sourceKey: string | null;
    filter: string;
    openRepositoryForm: () => void;
}

export class CatalogSearchView extends VanillaView<CatalogSearchViewProps> {
    private readonly adapter: CatalogSearchAdapter;
    private alive = false;
    private generation = 0;
    private refreshing = false;
    private error = "";
    private sources: OnDemandCatalogSourceResult[] = [];
    private allSources: OnDemandCatalogSourceResult[] = [];
    private entries: ProjectedEntry[] = [];
    private surface: Surface = {
        records: [],
        updates: new Map(),
        sourceNames: new Map(),
    };
    private readonly cards = new Map<string, CatalogSearchCardView>();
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
        this.adapter = props.adapter;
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
        this.own(this.adapter.cache.subscribe(this.sync));
        this.own(this.adapter.subscribeInstalls(this.syncSurface));
        void this.adapter.cache.load().then(() => {
            if (this.alive) {
                this.error = "";
                this.sync();
                void this.loadSurface();
            }
        }, (error: unknown) => {
            if (this.alive) {
                this.error = errMessage(error, t("tools.siteExtensionsLoadFailed"));
                this.render();
            }
        });
    }

    protected onUpdate(props: CatalogSearchViewProps): void {
        if (props.adapter !== this.adapter) return;
        this.refreshResults();
    }

    protected onDispose(): void {
        this.alive = false;
        this.generation += 1;
        this.cards.clear();
    }

    private readonly sync = (): void => {
        if (!this.alive) return;
        const state = this.adapter.cache.state.get();
        this.allSources = state.sources;
        this.sources = state.sources;
        this.refreshResults();
    };

    private readonly syncSurface = (): void => {
        if (this.alive) void this.loadSurface();
    };

    private async loadSurface(): Promise<void> {
        try {
            const surface = await this.adapter.loadSurface();
            if (this.alive) {
                this.surface = surface;
                this.render();
            }
        }
        catch (error) {
            if (this.alive) {
                this.error = errMessage(error, t("tools.siteExtensionsLoadFailed"));
                this.render();
            }
        }
    }

    private refreshResults(): void {
        const generation = ++this.generation;
        this.entries = projectCatalogSearch(this.sources, this.props.sourceKey).entries;
        void this.adapter.cache.search(this.props.filter).then((sources) => {
            if (!this.alive || generation !== this.generation) return;
            this.error = "";
            this.sources = sources;
            this.allSources = this.adapter.cache.state.get().sources;
            this.entries = projectCatalogSearch(sources, this.props.sourceKey).entries;
            this.render();
        }, (error: unknown) => {
            if (this.alive && generation === this.generation) {
                this.error = errMessage(error, t("tools.siteExtensionsLoadFailed"));
                this.render();
            }
        });
        this.render();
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
            await this.adapter.cache.refresh();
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
        try {
            if (record) await this.adapter.update(entry.id);
            else await this.adapter.install(entry.id, { sourceKey });
            await this.loadSurface();
        } catch (error) {
            await ui.notify(errMessage(error, t("tools.siteExtensionActionFailed")), "error");
        }
    }

    private render(): void {
        if (!this.results || !this.spinner) return;
        const loading = this.adapter.cache.state.get().loading || this.refreshing;
        this.spinner.root.hidden = !loading;
        this.refreshButton?.update(this.refreshButtonProps());
        const projection = projectCatalogSearch(this.allSources, this.props.sourceKey);
        const statusEntries: ToolsHubStatusEntry[] = [];
        if (this.error) {
            statusEntries.push({ id: "catalog-error", text: this.error, tone: "error" });
        }
        for (const source of projection.sources) {
            if (!source.error) continue;
            statusEntries.push({
                id: `catalog-source-${source.sourceKey}`,
                text: `${source.sourceName}: ${source.error.message}`,
                tone: "error",
                action: {
                    name: `catalog-search-${this.adapter.kind}-${source.sourceKey}-retry`,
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
                kind: this.adapter.kind,
                entry,
                sourceName: source.sourceName,
                duplicateCount: this.props.sourceKey === null ? Math.max(0, entry.sourceCount - 1) : 0,
                action: {
                    label,
                    disabled,
                    detail,
                    onClick: () => this.act(entry, source.sourceKey),
                },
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
        if (!loading && this.entries.length === 0 && !this.error) {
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
                const kind = this.adapter.kind === "toolset" ? "toolsets" : "siteExtensions";
                empty.append(createTextElement(t(`tools.no${kind[0].toUpperCase()}${kind.slice(1)}InRepositories` as "tools.noToolsetsInRepositories" | "tools.noSiteExtensionsInRepositories"), { size: "md" }));
                empty.append(createTextElement(t(this.adapter.kind === "toolset" ? "tools.toolsetsInRepositoriesHelp" : "tools.siteExtensionsInRepositoriesHelp"), {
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
                    name: `catalog-search-${this.adapter.kind}-guide`,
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
                    name: `catalog-search-${this.adapter.kind}-guide`,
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
                empty.append(createTextElement(t(this.adapter.kind === "toolset" ? "tools.noToolsetsInCatalogs" : "tools.noSiteExtensionsInCatalogs"), {
                    color: "light",
                    size: "sm",
                }));
            } else if (kindPresent && unfilteredEntries.length > 0 && this.props.filter.trim()) {
                empty.append(createTextElement(t(this.adapter.kind === "toolset" ? "tools.noToolsetsMatch" : "tools.noSiteExtensionsMatch", { filter: this.props.filter }), {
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
