import { api } from "../../../../ipc/renderer/api";
import rendererEvents from "../../../../ipc/renderer/renderer-events";
import type { BoardCatalogSourceEntry } from "../../../../shared/board/board-checkout";
import type { CatalogErrorCode } from "../../../../shared/board/catalog-error";
import { parseCatalogSource } from "../../../../shared/board/catalog-source";
import { getActiveLocale } from "../../../../shared/i18n/active-locale";
import { t } from "../../../../shared/i18n/t";
import { errMessage } from "../../../../shared/utils";
import { boardInstallRegistry, BoardInstallRegistryChangedError } from "../../../api/boards/board-install-registry";
import { DialogButton, dialogButton } from "../../../api/dialogs/dialog-buttons";
import { showConfirmationDialog } from "../../../api/dialogs/ConfirmationDialog";
import { createComponentModelDriver, TComponentModel, type ComponentModelDriver } from "../../../core/state/model";
import { ButtonView } from "../../../uikit/Button/ButtonView";
import { CheckboxView } from "../../../uikit/Checkbox/CheckboxView";
import { InputView } from "../../../uikit/Input/InputView";
import { VanillaView } from "../../../uikit/shared/vanilla-view";
import { createSectionRoot, panel, settingsFieldLabel, text } from "./settings-native";

interface BoardCatalogsState {
    sources: BoardCatalogSourceEntry[];
    loading: boolean;
    loadError: boolean;
    busy: boolean;
    url: string;
    branch: string;
    name: string;
    status?: string;
}

type BoardCatalogsProps = Record<string, never>;

function catalogErrorMessage(code: CatalogErrorCode): string {
    switch (code) {
        case "sign-in-failed": return t("settings.boardCatalogErrorSignIn");
        case "repository-not-found": return t("settings.boardCatalogErrorRepository");
        case "branch-not-found": return t("settings.boardCatalogErrorBranch");
        case "invalid-catalog": return t("settings.boardCatalogErrorCatalog");
        case "network": return t("settings.boardCatalogErrorNetwork");
        case "other": return t("settings.boardCatalogErrorOther");
    }
}

function sameIds(left: readonly string[], right: readonly string[]): boolean {
    const a = [...left].sort();
    const b = [...right].sort();
    return a.length === b.length && a.every((id, index) => id === b[index]);
}

class BoardCatalogsModel extends TComponentModel<BoardCatalogsState, BoardCatalogsProps> {
    private generation = 0;

    init(): void {
        this.own(rendererEvents.eBoardCatalogSourcesChanged.subscribe(() => { void this.reload(); }));
        this.own(rendererEvents.eBoardCatalogRefreshed.subscribe(() => { void this.reload(); }));
        void this.reload();
    }

    dispose(): void {
        this.generation++;
        super.dispose();
    }

    setUrl = (url: string): void => this.state.update((state) => { state.url = url; state.status = undefined; });
    setBranch = (branch: string): void => this.state.update((state) => { state.branch = branch; state.status = undefined; });
    setName = (name: string): void => this.state.update((state) => { state.name = name; state.status = undefined; });

    async reload(): Promise<void> {
        const generation = ++this.generation;
        this.state.update((state) => { state.loading = true; state.loadError = false; });
        try {
            const sources = await api.listBoardCatalogSources();
            if (!this.isLive || generation !== this.generation) return;
            this.state.update((state) => { state.sources = sources; state.loading = false; state.loadError = false; });
        } catch {
            if (!this.isLive || generation !== this.generation) return;
            this.state.update((state) => { state.loading = false; state.loadError = true; });
        }
    }

    async add(): Promise<void> {
        const current = this.state.get();
        if (current.busy) return;
        const source = parseCatalogSource({ url: current.url, branch: current.branch });
        if (!source) {
            this.setStatus(t("settings.boardCatalogInvalidUrl"));
            return;
        }
        const name = current.name.trim();
        this.setBusy(true);
        this.setStatus(t("settings.boardCatalogAddProgress"));
        try {
            const choice = await showConfirmationDialog({
                title: t("settings.boardCatalogAddTitle"),
                message: t("settings.boardCatalogTrustConfirm", { url: source.url }),
                buttons: [dialogButton(DialogButton.add), dialogButton(DialogButton.cancel)],
            });
            if (choice !== DialogButton.add || !this.isLive) {
                if (this.isLive) this.setStatus(undefined);
                return;
            }
            const result = await api.addBoardCatalogSource({ ...source, ...(name ? { name } : {}) });
            if (!this.isLive) return;
            if (result.ok === true) {
                this.state.update((state) => { state.url = ""; state.branch = "main"; state.name = ""; });
                this.setStatus(t("settings.boardCatalogAdded", { name: result.source.displayName }));
            } else {
                this.setStatus(t("settings.boardCatalogErrorWithDetail", {
                    message: catalogErrorMessage(result.code),
                    detail: result.message,
                }));
            }
        } catch (error) {
            if (this.isLive) this.setStatus(t("settings.boardCatalogAddFailed", { error: errMessage(error) }));
        } finally {
            if (this.isLive) {
                this.setBusy(false);
                await this.reload();
            }
        }
    }

    async setEnabled(key: string, enabled: boolean): Promise<void> {
        await this.perform(key, async () => {
            await api.setBoardCatalogSourceEnabled(key, enabled);
        });
    }

    async move(key: string, direction: "up" | "down"): Promise<void> {
        await this.perform(key, async () => {
            const sources = await api.listBoardCatalogSources();
            const index = sources.findIndex((source) => source.key === key);
            const target = index + (direction === "up" ? -1 : 1);
            if (index < 0 || target < 0 || target >= sources.length) return;
            await api.moveBoardCatalogSource(key, direction);
        });
    }

    async refresh(key: string): Promise<void> {
        await this.perform(key, async () => { await api.refreshBoardCatalog(key); });
    }

    async remove(sourceKey: string): Promise<void> {
        if (this.state.get().busy) return;
        this.setBusy(true);
        this.setStatus(t("settings.boardCatalogRemoveProgress"));
        try {
            await boardInstallRegistry.load();
            let confirmedIds = boardInstallRegistry.listInstalled()
                .filter((entry) => entry.source === sourceKey).map((entry) => entry.id);
            let confirmed = await this.confirmRemoval(sourceKey, confirmedIds);
            if (!confirmed) {
                this.setStatus(undefined);
                return;
            }
            while (confirmed && this.isLive) {
                const sources = await api.listBoardCatalogSources();
                const source = sources.find((entry) => entry.key === sourceKey && !entry.isDefault);
                if (!source) {
                    this.setStatus(t("settings.boardCatalogRemoveSourceMissing"));
                    return;
                }
                await boardInstallRegistry.load();
                const currentIds = boardInstallRegistry.listInstalled()
                    .filter((entry) => entry.source === sourceKey).map((entry) => entry.id);
                if (!sameIds(confirmedIds, currentIds)) {
                    confirmedIds = currentIds;
                    confirmed = await this.confirmRemoval(sourceKey, confirmedIds);
                    if (!confirmed) this.setStatus(undefined);
                    continue;
                }
                try {
                    await boardInstallRegistry.removeBySource(sourceKey, confirmedIds);
                } catch (error) {
                    if (error instanceof BoardInstallRegistryChangedError) {
                        confirmedIds = error.currentIds;
                        confirmed = await this.confirmRemoval(sourceKey, confirmedIds);
                        if (!confirmed) this.setStatus(undefined);
                        continue;
                    }
                    throw error;
                }
                try {
                    await api.removeBoardCatalogSource(sourceKey);
                    this.setStatus(t("settings.boardCatalogRemoved", { name: source.displayName }));
                } catch (error) {
                    this.setStatus(t("settings.boardCatalogRemoveEngineFailed", { error: errMessage(error) }));
                }
                return;
            }
        } catch (error) {
            if (this.isLive) this.setStatus(t("settings.boardCatalogOperationFailed", { error: errMessage(error) }));
        } finally {
            if (this.isLive) {
                this.setBusy(false);
                await this.reload();
            }
        }
    }

    private async confirmRemoval(sourceKey: string, ids: string[]): Promise<boolean> {
        const sources = await api.listBoardCatalogSources();
        const source = sources.find((entry) => entry.key === sourceKey && !entry.isDefault);
        if (!source) return false;
        const choice = await showConfirmationDialog({
            title: t("settings.boardCatalogRemoveTitle", { name: source.displayName }),
            message: ids.length
                ? t("settings.boardCatalogRemoveConfirm", { name: source.displayName, boards: ids.join("\n") })
                : t("settings.boardCatalogRemoveConfirmEmpty", { name: source.displayName }),
            buttons: [dialogButton(DialogButton.remove), dialogButton(DialogButton.cancel)],
        });
        return choice === DialogButton.remove;
    }

    private async perform(key: string, action: () => Promise<void>): Promise<void> {
        if (this.state.get().busy) return;
        this.setBusy(true);
        this.setStatus(t("settings.boardCatalogOperationProgress"));
        try {
            await action();
            if (this.isLive) this.setStatus(t("settings.boardCatalogOperationComplete"));
        } catch (error) {
            if (this.isLive) this.setStatus(t("settings.boardCatalogOperationFailed", { error: errMessage(error) }));
        } finally {
            if (this.isLive) {
                this.setBusy(false);
                await this.reload();
            }
        }
    }

    private setBusy(busy: boolean): void {
        this.state.update((state) => { state.busy = busy; });
    }

    private setStatus(status: string | undefined): void {
        this.state.update((state) => { state.status = status; });
    }
}

interface CatalogSourceRowProps {
    readonly source: BoardCatalogSourceEntry;
    readonly index: number;
    readonly count: number;
    readonly busy: boolean;
    readonly onEnabled: (key: string, enabled: boolean) => void;
    readonly onMove: (key: string, direction: "up" | "down") => void;
    readonly onRefresh: (key: string) => void;
    readonly onRemove: (key: string) => void;
}

class CatalogSourceRowView extends VanillaView<CatalogSourceRowProps> {
    private readonly nameText = text("");
    private readonly urlText = text("", { size: "sm", color: "light" });
    private readonly statusText = text("", { size: "sm", color: "light" });
    private readonly errorDetail = text("", { size: "sm", color: "light" });
    private readonly checkbox: CheckboxView;
    private readonly moveUp: ButtonView;
    private readonly moveDown: ButtonView;
    private readonly refreshButton: ButtonView;
    private readonly removeButton: ButtonView | undefined;

    public constructor(props: CatalogSourceRowProps) {
        const root = panel({ direction: "column", align: "stretch", gap: "sm", padding: "lg", paddingBottom: "lg" });
        super(props, root);
        this.checkbox = this.child(new CheckboxView({ checked: props.source.enabled, onChange: () => {}, children: "" }));
        this.moveUp = this.child(new ButtonView({ size: "sm", children: "", onClick: () => {} }));
        this.moveDown = this.child(new ButtonView({ size: "sm", children: "", onClick: () => {} }));
        this.refreshButton = this.child(new ButtonView({ size: "sm", children: "", onClick: () => {} }));
        this.removeButton = props.source.isDefault
            ? undefined
            : this.child(new ButtonView({ size: "sm", variant: "danger", children: "", onClick: () => {} }));
    }

    protected onMount(): void {
        const heading = panel({ direction: "column", align: "stretch", gap: "xs" }, this.nameText, this.urlText);
        const enabledRow = panel({ direction: "row", align: "center", gap: "sm" }, this.checkbox.root);
        const actions = panel({ direction: "row", align: "center", gap: "sm" },
            this.moveUp.root, this.moveDown.root, this.refreshButton.root,
            ...(this.removeButton ? [this.removeButton.root] : []));
        this.root.append(heading, enabledRow, this.statusText, this.errorDetail, actions);
        this.checkbox.mount();
        this.moveUp.mount();
        this.moveDown.mount();
        this.refreshButton.mount();
        this.removeButton?.mount();
        this.apply(this.props);
    }

    protected onUpdate(props: CatalogSourceRowProps): void { this.apply(props); }

    private apply(props: CatalogSourceRowProps): void {
        const { source, index, count, busy } = props;
        this.nameText.textContent = `${source.displayName}${source.isDefault ? t("settings.boardCatalogDefaultSuffix") : ""}`;
        this.urlText.textContent = `${source.url} · ${source.branch}`;
        this.checkbox.update({
            name: `board-catalog-${source.key}-enabled`,
            checked: source.enabled,
            disabled: busy,
            "aria-label": t("settings.boardCatalogEnabledAria", { name: source.displayName }),
            onChange: (enabled) => props.onEnabled(source.key, enabled),
            children: t("settings.boardCatalogEnabled"),
        });
        const date = source.lastRefreshedAt ? new Date(source.lastRefreshedAt) : undefined;
        const lastRefresh = date && Number.isFinite(date.getTime())
            ? t("settings.boardCatalogLastRefreshed", { time: new Intl.DateTimeFormat(getActiveLocale(), { dateStyle: "medium", timeStyle: "short" }).format(date) })
            : t("settings.boardCatalogNeverRefreshed");
        this.statusText.textContent = source.lastError
            ? catalogErrorMessage(source.lastError.code)
            : lastRefresh;
        this.statusText.setAttribute("aria-live", source.lastError ? "assertive" : "off");
        this.errorDetail.textContent = source.lastError?.message ?? "";
        this.moveUp.update({
            name: `board-catalog-${source.key}-move-up`,
            "aria-label": t("settings.boardCatalogMoveUpAria", { name: source.displayName }),
            disabled: busy || index === 0,
            onClick: () => props.onMove(source.key, "up"),
            children: t("settings.boardCatalogMoveUp"),
        });
        this.moveDown.update({
            name: `board-catalog-${source.key}-move-down`,
            "aria-label": t("settings.boardCatalogMoveDownAria", { name: source.displayName }),
            disabled: busy || index === count - 1,
            onClick: () => props.onMove(source.key, "down"),
            children: t("settings.boardCatalogMoveDown"),
        });
        this.refreshButton.update({
            name: `board-catalog-${source.key}-refresh`,
            "aria-label": t("settings.boardCatalogRefreshAria", { name: source.displayName }),
            disabled: busy || !source.enabled,
            onClick: () => props.onRefresh(source.key),
            children: t("settings.boardCatalogRefresh"),
        });
        this.removeButton?.update({
            name: `board-catalog-${source.key}-remove`,
            "aria-label": t("settings.boardCatalogRemoveAria", { name: source.displayName }),
            disabled: busy,
            onClick: () => props.onRemove(source.key),
            children: t("settings.boardCatalogRemove"),
        });
    }
}

export class BoardCatalogsSectionView extends VanillaView<BoardCatalogsProps> {
    private driver: ComponentModelDriver<BoardCatalogsState, BoardCatalogsProps, BoardCatalogsModel> | undefined;
    private model: BoardCatalogsModel | undefined;
    private readonly sourceRows = new Map<string, CatalogSourceRowView>();
    private readonly list = panel({ direction: "column", align: "stretch", gap: "md" });
    private readonly status = text("", { size: "sm", color: "light" });
    private readonly inputs: { url: InputView; branch: InputView; name: InputView };
    private readonly addButton: ButtonView;
    private readonly retryButton: ButtonView;
    /** The button's own display rule overrides its `hidden` attribute, so a plain holder is hidden instead. */
    private readonly retryHolder = document.createElement("div");

    public constructor(props: BoardCatalogsProps) {
        super(props, createSectionRoot("settings-section"));
        this.inputs = {
            url: this.child(new InputView({ name: "board-catalog-url", type: "text", value: "", onChange: () => {} })),
            branch: this.child(new InputView({ name: "board-catalog-branch", type: "text", value: "main", onChange: () => {} })),
            name: this.child(new InputView({ name: "board-catalog-name", type: "text", value: "", onChange: () => {} })),
        };
        this.addButton = this.child(new ButtonView({ name: "board-catalog-add", variant: "primary", children: "", onClick: () => {} }));
        this.retryButton = this.child(new ButtonView({ name: "board-catalog-retry", children: "", onClick: () => {} }));
    }

    protected onMount(): void {
        const form = document.createElement("form");
        form.dataset.type = "board-catalog-form";
        const fields = [
            [t("settings.boardCatalogUrlLabel"), this.inputs.url],
            [t("settings.boardCatalogBranchLabel"), this.inputs.branch],
            [t("settings.boardCatalogNameLabel"), this.inputs.name],
        ] as const;
        for (const [label, input] of fields) {
            const row = panel({ direction: "column", align: "stretch", gap: "xs", paddingBottom: "md" }, settingsFieldLabel(label), input.root);
            form.append(row);
            input.mount();
        }
        const controls = panel({ direction: "row", align: "center", gap: "sm", paddingBottom: "lg" }, this.addButton.root);
        form.append(controls);
        this.retryHolder.append(this.retryButton.root);
        this.root.append(this.list, this.status, this.retryHolder, form);
        this.addButton.mount();
        this.retryButton.mount();
        this.listen(form, "submit", (event) => { event.preventDefault(); void this.model?.add(); });
        this.addButton.update({
            name: "board-catalog-add",
            type: "submit",
            onClick: undefined,
            children: t("settings.boardCatalogAdd"),
        });
        this.retryButton.update({
            name: "board-catalog-retry",
            onClick: () => { void this.model?.reload(); },
            children: t("settings.boardCatalogRetry"),
        });
        const driver = createComponentModelDriver(this.props, BoardCatalogsModel, {
            sources: [], loading: true, loadError: false, busy: false,
            url: "", branch: "main", name: "",
        });
        this.driver = driver;
        this.model = driver.model;
        this.own(() => driver.dispose());
        this.inputs.url.update({
            name: "board-catalog-url", type: "text", value: "", placeholder: t("settings.boardCatalogUrlPlaceholder"),
            "aria-label": t("settings.boardCatalogUrlLabel"), onChange: driver.model.setUrl,
        });
        this.inputs.branch.update({
            name: "board-catalog-branch", type: "text", value: "main", placeholder: t("settings.boardCatalogBranchPlaceholder"),
            "aria-label": t("settings.boardCatalogBranchLabel"), onChange: driver.model.setBranch,
        });
        this.inputs.name.update({
            name: "board-catalog-name", type: "text", value: "", placeholder: t("settings.boardCatalogNamePlaceholder"),
            "aria-label": t("settings.boardCatalogNameLabel"), onChange: driver.model.setName,
        });
        driver.mount();
        this.bind(driver.model.state, (state) => state, (state) => this.sync(state));
    }

    protected onDispose(): void {
        for (const row of this.sourceRows.values()) this.releaseChild(row);
        this.sourceRows.clear();
        this.driver = undefined;
        this.model = undefined;
    }

    private sync(state: BoardCatalogsState): void {
        const model = this.model;
        if (!model) return;
        this.inputs.url.update({
            name: "board-catalog-url", type: "text", value: state.url,
            placeholder: t("settings.boardCatalogUrlPlaceholder"),
            "aria-label": t("settings.boardCatalogUrlLabel"), disabled: state.busy,
            onChange: model.setUrl,
        });
        this.inputs.branch.update({
            name: "board-catalog-branch", type: "text", value: state.branch,
            placeholder: t("settings.boardCatalogBranchPlaceholder"),
            "aria-label": t("settings.boardCatalogBranchLabel"), disabled: state.busy,
            onChange: model.setBranch,
        });
        this.inputs.name.update({
            name: "board-catalog-name", type: "text", value: state.name,
            placeholder: t("settings.boardCatalogNamePlaceholder"),
            "aria-label": t("settings.boardCatalogNameLabel"), disabled: state.busy,
            onChange: model.setName,
        });
        this.addButton.update({
            name: "board-catalog-add", type: "submit", disabled: state.busy,
            children: t("settings.boardCatalogAdd"),
        });
        this.status.textContent = state.loadError
            ? t("settings.boardCatalogLoadFailed")
            : state.status ?? (state.loading ? t("settings.boardCatalogLoading") : "");
        this.status.setAttribute("aria-live", state.loadError ? "assertive" : "polite");
        this.retryHolder.hidden = !state.loadError;
        this.retryButton.update({
            name: "board-catalog-retry", disabled: state.busy,
            onClick: () => { void model.reload(); }, children: t("settings.boardCatalogRetry"),
        });

        const currentKeys = new Set(state.sources.map((source) => source.key));
        for (const [key, row] of this.sourceRows) {
            if (currentKeys.has(key)) continue;
            this.sourceRows.delete(key);
            this.releaseChild(row);
        }
        const orderedRoots: HTMLElement[] = [];
        state.sources.forEach((source, index) => {
            const props: CatalogSourceRowProps = {
                source,
                index,
                count: state.sources.length,
                busy: state.busy,
                onEnabled: (key, enabled) => { void model.setEnabled(key, enabled); },
                onMove: (key, direction) => { void model.move(key, direction); },
                onRefresh: (key) => { void model.refresh(key); },
                onRemove: (key) => { void model.remove(key); },
            };
            let row = this.sourceRows.get(source.key);
            if (!row) {
                row = this.child(new CatalogSourceRowView(props));
                this.sourceRows.set(source.key, row);
                row.mount();
            } else row.update(props);
            orderedRoots.push(row.root);
        });
        if (!state.loading && !state.loadError && orderedRoots.length === 0) {
            this.list.replaceChildren(text(t("settings.boardCatalogNoSources")));
        } else this.list.replaceChildren(...orderedRoots);
    }
}
