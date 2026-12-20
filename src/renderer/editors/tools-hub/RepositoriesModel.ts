import type { BoardCatalogSourceEntry } from "../../../shared/board/board-checkout";
import { parseCatalogSource } from "../../../shared/board/catalog-source";
import { t } from "../../../shared/i18n/t";
import { errMessage } from "../../../shared/utils";
import { addSource, catalogErrorText, moveSource, refreshSource, removeSource, setSourceEnabled } from "../../api/boards/board-catalog-sources";
import { boardGitCatalog } from "../../api/boards/board-git-catalog";
import { toolsetOnDemandCatalog, siteExtensionOnDemandCatalog } from "../../api/catalog/on-demand-catalog";
import { DialogButton, dialogButton } from "../../api/dialogs/dialog-buttons";
import { showConfirmationDialog } from "../../api/dialogs/ConfirmationDialog";
import { TComponentModel } from "../../core/state/model";

export interface RepositoryFacts {
    source: BoardCatalogSourceEntry;
    boardCount?: number;
    toolsetCount?: number;
    extensionCount?: number;
    refreshedAt?: string;
    loadedAt?: string;
    errors: string[];
}

export interface RepositoriesState {
    sources: BoardCatalogSourceEntry[];
    loading: boolean;
    busy: boolean;
    open: boolean;
    url: string;
    branch: string;
    name: string;
    status: string;
    /** How the footer shows `status`: errors are red. */
    statusTone: "info" | "error";
    error: string;
    cacheRevision: number;
    refreshErrors: Record<string, string[]>;
}

export class RepositoriesModel extends TComponentModel<RepositoriesState, Record<string, never>> {
    private generation = 0;
    init(): void {
        this.own(boardGitCatalog.subscribe(() => this.syncSources()));
        this.own(toolsetOnDemandCatalog.subscribe(() => this.state.update((s) => { s.cacheRevision += 1; })));
        this.own(siteExtensionOnDemandCatalog.subscribe(() => this.state.update((s) => { s.cacheRevision += 1; })));
        void this.load();
    }
    dispose(): void { this.generation += 1; super.dispose(); }
    setOpen = (open: boolean): void => this.state.update((s) => { s.open = open; });
    setUrl = (url: string): void => this.state.update((s) => { s.url = url; s.status = ""; });
    setBranch = (branch: string): void => this.state.update((s) => { s.branch = branch; s.status = ""; });
    setName = (name: string): void => this.state.update((s) => { s.name = name; s.status = ""; });

    /** Show a footer message; an error is shown in red. */
    private say(status: string, tone: RepositoriesState["statusTone"] = "info"): void {
        if (this.isLive) this.state.update((s) => { s.status = status; s.statusTone = tone; });
    }

    async load(): Promise<void> {
        const generation = ++this.generation;
        this.state.update((s) => { s.loading = true; s.error = ""; });
        try {
            await boardGitCatalog.sync();
            if (!this.isLive || generation !== this.generation) return;
            this.syncSources();
        } catch (error) {
            if (this.isLive && generation === this.generation) this.state.update((s) => { s.error = errMessage(error); });
        } finally {
            if (this.isLive && generation === this.generation) this.state.update((s) => { s.loading = false; });
        }
    }

    facts(source: BoardCatalogSourceEntry): RepositoryFacts {
        const board = boardGitCatalog.get(source.key);
        const tools = toolsetOnDemandCatalog.state.get().sources.find((item) => item.sourceKey === source.key);
        const extensions = siteExtensionOnDemandCatalog.state.get().sources.find((item) => item.sourceKey === source.key);
        const errors = [board?.lastError?.message, tools?.error?.message, extensions?.error?.message, ...(this.state.get().refreshErrors[source.key] ?? [])]
            .filter((value): value is string => Boolean(value));
        return {
            source,
            ...(board?.result ? { boardCount: board.result.boards.length } : {}),
            ...(tools && !tools.error ? { toolsetCount: tools.entries.length } : {}),
            ...(extensions && !extensions.error ? { extensionCount: extensions.entries.length } : {}),
            ...(board?.result?.refreshedAt ? { refreshedAt: board.result.refreshedAt } : {}),
            ...((tools && !tools.error ? tools.loadedAt : undefined) || (extensions && !extensions.error ? extensions.loadedAt : undefined)
                ? { loadedAt: [(tools && !tools.error ? tools.loadedAt : undefined), (extensions && !extensions.error ? extensions.loadedAt : undefined)].filter((value): value is string => Boolean(value)).sort().at(-1) }
                : {}),
            errors,
        };
    }

    async add(): Promise<boolean> {
        const state = this.state.get();
        if (state.busy) return false;
        const source = parseCatalogSource({ url: state.url, branch: state.branch });
        if (!source) { this.say(t("settings.boardCatalogInvalidUrl"), "error"); return false; }
        this.state.update((s) => { s.busy = true; });
        this.say(t("settings.boardCatalogAddProgress"));
        try {
            const outcome = await addSource(source, state.name.trim() || undefined, async (confirmed) =>
                (await showConfirmationDialog({ title: t("tools.addRepositoryTitle"), message: t("tools.repositoryTrustConfirm", { url: confirmed.url }), buttons: [dialogButton(DialogButton.add), dialogButton(DialogButton.cancel)] })) === DialogButton.add && this.isLive);
            if (!this.isLive) return false;
            if (outcome.kind === "added") {
                this.state.update((s) => { s.url = ""; s.branch = "main"; s.name = ""; s.open = false; });
                this.say(t("settings.boardCatalogAdded", { name: outcome.source.displayName }));
                await this.load();
                return true;
            } else if (outcome.kind === "rejected") {
                this.say(catalogErrorText(outcome.code, outcome.message), "error");
            } else this.say("");
        } catch (error) { this.say(errMessage(error), "error"); }
        finally { if (this.isLive) this.state.update((s) => { s.busy = false; }); }
        return false;
    }

    async refresh(key: string): Promise<void> {
        if (this.state.get().busy) return;
        this.state.update((s) => { s.busy = true; s.refreshErrors[key] = []; });
        this.say(t("settings.boardCatalogOperationProgress"));
        const errors: string[] = [];
        try { await refreshSource(key); } catch (error) { errors.push(errMessage(error)); }
        // Each cache refresh is kind-wide across enabled sources; keep running if another kind fails.
        for (const cache of [toolsetOnDemandCatalog, siteExtensionOnDemandCatalog]) {
            try { await cache.refresh(); } catch (error) { errors.push(errMessage(error)); }
        }
        if (this.isLive) this.state.update((s) => { s.refreshErrors[key] = errors; s.busy = false; });
        this.say(errors.join("\n") || t("settings.boardCatalogOperationComplete"), errors.length ? "error" : "info");
    }

    async remove(key: string): Promise<void> {
        if (this.state.get().busy) return;
        this.state.update((s) => { s.busy = true; });
        try {
            const outcome = await removeSource(key, async (installed, source) => (await showConfirmationDialog({
                title: t("settings.boardCatalogRemoveTitle", { name: source.displayName }),
                message: installed.length ? installed.map(({ ids, messageKey }) => t(messageKey, { ids: ids.join(", ") })).join("\n") : t("settings.boardCatalogRemoveConfirmEmpty", { name: source.displayName }),
                buttons: [dialogButton(DialogButton.remove), dialogButton(DialogButton.cancel)],
            })) === DialogButton.remove && this.isLive);
            if (outcome.kind === "removed") this.say(t("settings.boardCatalogRemoved", { name: outcome.name }));
            else if (outcome.kind === "detached-not-removed") this.say(outcome.error, "error");
            else this.say("");
        } catch (error) { this.say(errMessage(error), "error"); }
        finally { if (this.isLive) this.state.update((s) => { s.busy = false; }); }
    }
    async enabled(key: string, value: boolean): Promise<void> { await this.perform(() => setSourceEnabled(key, value)); }
    async move(key: string, direction: "up" | "down"): Promise<void> { await this.perform(() => moveSource(key, direction)); }
    private async perform(action: () => Promise<void>): Promise<void> {
        if (this.state.get().busy) return;
        this.state.update((s) => { s.busy = true; });
        try { await action(); this.say(t("settings.boardCatalogOperationComplete")); }
        catch (error) { this.say(errMessage(error), "error"); }
        finally { if (this.isLive) this.state.update((s) => { s.busy = false; }); }
    }
    private syncSources(): void { this.state.update((s) => { s.sources = boardGitCatalog.getSourceEntries(); }); }
}

