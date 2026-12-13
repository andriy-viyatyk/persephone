import { app } from "../../api/app";
import { catalogSourceWebUrl } from "../../../shared/board/catalog-source";
import { createLinkData } from "../../../shared/link-data";
import { t } from "../../../shared/i18n/t";
import { getActiveLocale } from "../../../shared/i18n/active-locale";
import type { RepositoryFacts } from "./RepositoriesModel";
import { ButtonView } from "../../uikit/Button/ButtonView";
import { CheckboxView } from "../../uikit/Checkbox/CheckboxView";
import { IconButtonView } from "../../uikit/IconButton/IconButtonView";
import { createPanelElement } from "../../uikit/Panel/panel-style";
import { createTextElement } from "../../uikit/Text/text-style";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import "../../uikit/Panel/Panel.css";
import "../../uikit/IconButton/IconButton.css";
import "../../uikit/Text/Text.css";

export interface RepositoryRowProps {
    facts: RepositoryFacts;
    index: number;
    count: number;
    busy: boolean;
    refreshError?: string;
    onEnabled(key: string, enabled: boolean): void;
    onMove(key: string, direction: "up" | "down"): void;
    onRefresh(key: string): void;
    onRemove(key: string): void;
}

/** Row buttons sit on the row's light background; "light" keeps their hover visible there. */
const ROW_BUTTON = { size: "sm", variant: "link", background: "light" } as const;

export class RepositoryRowView extends VanillaView<RepositoryRowProps> {
    private readonly checkbox: CheckboxView;
    private readonly up: IconButtonView;
    private readonly down: IconButtonView;
    private readonly refresh: ButtonView;
    private readonly retry: ButtonView;
    private readonly remove?: ButtonView;
    private readonly details = document.createElement("div");
    private readonly errors = document.createElement("div");
    /** The source URL, shown as a link to the repository's web page when one can be derived. */
    private readonly urlLink = createTextElement("", { variant: "link" });
    private webUrl: string | undefined;
    constructor(props: RepositoryRowProps) {
        const root = createPanelElement({ name: `repositories-source-${props.facts.source.key}`, direction: "column", gap: "sm", padding: "lg", border: true, rounded: "xl", background: "light" });
        super(props, root);
        this.checkbox = this.child(new CheckboxView({ checked: props.facts.source.enabled, onChange: () => {}, children: "" }));
        this.up = this.child(new IconButtonView({ size: "sm", icon: "chevron-up", title: t("settings.boardCatalogMoveUp"), onClick: () => {} }));
        this.down = this.child(new IconButtonView({ size: "sm", icon: "chevron-down", title: t("settings.boardCatalogMoveDown"), onClick: () => {} }));
        this.refresh = this.child(new ButtonView({ ...ROW_BUTTON, children: t("settings.boardCatalogRefresh"), onClick: () => {} }));
        this.retry = this.child(new ButtonView({ ...ROW_BUTTON, children: t("settings.boardCatalogRetry"), onClick: () => {} }));
        if (!props.facts.source.isDefault) this.remove = this.child(new ButtonView({ ...ROW_BUTTON, variant: "danger", children: t("settings.boardCatalogRemove"), onClick: () => {} }));
    }
    protected onMount(): void {
        const title = document.createElement("strong"); title.dataset.part = "source-name";
        const header = createPanelElement({ direction: "row", align: "center", justify: "between", gap: "sm" });
        header.append(title, this.checkbox.root);
        const actions = createPanelElement({ direction: "row", align: "center", gap: "xs" });
        actions.append(this.up.root, this.down.root, this.refresh.root);
        if (this.remove) actions.append(this.remove.root);
        this.root.append(header, this.details, this.errors, actions);
        this.urlLink.dataset.part = "source-url";
        this.urlLink.setAttribute("role", "link");
        const openRepository = (): void => {
            if (this.webUrl) void app.events.openRawLink.sendAsync(createLinkData(this.webUrl));
        };
        this.listen(this.urlLink, "click", openRepository);
        this.listen(this.urlLink, "keydown", (event) => {
            if (event.key === "Enter") openRepository();
        });
        this.checkbox.mount(); this.up.mount(); this.down.mount(); this.refresh.mount(); this.retry.mount(); this.remove?.mount();
        this.apply(this.props);
    }
    protected onUpdate(props: RepositoryRowProps): void { this.apply(props); }
    private apply(props: RepositoryRowProps): void {
        const { facts, index, count, busy } = props; const source = facts.source;
        this.root.dataset.part = "repository-row";
        this.root.dataset.sourceKey = source.key;
        const title = this.root.querySelector<HTMLElement>("[data-part='source-name']");
        if (title) title.textContent = `${source.displayName}${source.isDefault ? t("settings.boardCatalogDefaultSuffix") : ""}`;
        this.checkbox.update({ name: `board-catalog-${source.key}-enabled`, checked: source.enabled, disabled: busy, children: t("settings.boardCatalogEnabled"), onChange: (value) => props.onEnabled(source.key, value) });
        this.up.update({ name: `board-catalog-${source.key}-move-up`, size: "sm", icon: "chevron-up", title: t("settings.boardCatalogMoveUpAria", { name: source.displayName }), disabled: busy || index === 0, onClick: () => props.onMove(source.key, "up") });
        this.down.update({ name: `board-catalog-${source.key}-move-down`, size: "sm", icon: "chevron-down", title: t("settings.boardCatalogMoveDownAria", { name: source.displayName }), disabled: busy || index === count - 1, onClick: () => props.onMove(source.key, "down") });
        this.refresh.update({ ...ROW_BUTTON, name: `board-catalog-${source.key}-refresh`, disabled: busy || !source.enabled, onClick: () => props.onRefresh(source.key), children: t("settings.boardCatalogRefresh") });
        this.remove?.update({ ...ROW_BUTTON, variant: "danger", name: `board-catalog-${source.key}-remove`, disabled: busy, onClick: () => props.onRemove(source.key), children: t("settings.boardCatalogRemove") });
        const counts = [facts.boardCount ? t("tools.repositoryBoardCount", { count: facts.boardCount }) : "",
            facts.toolsetCount ? t("tools.repositoryToolsetCount", { count: facts.toolsetCount }) : "",
            facts.extensionCount ? t("tools.repositoryExtensionCount", { count: facts.extensionCount }) : ""].filter(Boolean);
        const formatTime = (value: string | undefined): string | undefined => {
            const parsed = value ? new Date(value) : undefined;
            return parsed && Number.isFinite(parsed.getTime()) ? new Intl.DateTimeFormat(getActiveLocale(), { dateStyle: "medium", timeStyle: "short" }).format(parsed) : undefined;
        };
        const boardTime = formatTime(facts.refreshedAt);
        const kindTime = formatTime(facts.loadedAt);
        const latest = [
            ...(boardTime && facts.refreshedAt ? [{ at: facts.refreshedAt, label: t("settings.boardCatalogLastRefreshed", { time: boardTime }) }] : []),
            ...(kindTime && facts.loadedAt ? [{ at: facts.loadedAt, label: t("tools.repositoryLoadedAt", { time: kindTime }) }] : []),
        ].sort((left, right) => left.at.localeCompare(right.at)).at(-1)?.label;
        this.details.dataset.part = "source-details";
        this.webUrl = catalogSourceWebUrl(source);
        this.urlLink.textContent = source.url;
        this.urlLink.title = this.webUrl ?? "";
        this.urlLink.tabIndex = this.webUrl ? 0 : -1;
        if (this.webUrl) this.urlLink.dataset.variant = "link";
        else this.urlLink.dataset.variant = "default";
        const summary = [...counts, ...(latest ? [latest] : [])].join(" · ");
        this.details.replaceChildren(this.urlLink, ` · ${source.branch}`, ...(summary ? [`\n${summary}`] : []));
        const messages = [...facts.errors, ...(props.refreshError ? [props.refreshError] : [])];
        this.errors.replaceChildren(...messages.map((message) => { const line = createTextElement(`! ${message}`, { color: "error", size: "sm" }); line.dataset.name = `repositories-source-${source.key}-error`; return line; }));
        if (messages.length) {
            this.retry.update({ ...ROW_BUTTON, name: `repositories-source-${source.key}-retry`, children: t("settings.boardCatalogRetry"), disabled: busy, onClick: () => props.onRefresh(source.key) });
            this.errors.append(this.retry.root);
        }
    }
}
