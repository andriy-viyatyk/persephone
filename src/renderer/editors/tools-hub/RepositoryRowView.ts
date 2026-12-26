import { app } from "../../api/app";
import { catalogSourceWebUrl } from "../../../shared/catalog/catalog-source";
import { createLinkData } from "../../../shared/link-data";
import { t } from "../../../shared/i18n/t";
import { ContextMenuEvent } from "../../core/events/context-menu";
import { SelectableRowView } from "../../uikit/SelectableRow/SelectableRowView";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import type { RepositoryFacts } from "./RepositoriesModel";

export interface RepositoryRowProps {
    facts: RepositoryFacts;
    index: number;
    count: number;
    busy: boolean;
    selected: boolean;
    onSelect(key: string): void;
    onEnabled(key: string, value: boolean): void;
    onMove(key: string, direction: "up" | "down"): void;
    onRefresh(key: string): void;
    onRemove(key: string): void;
}
export class RepositoryRowView extends VanillaView<RepositoryRowProps> {
    private readonly row: SelectableRowView;
    constructor(props: RepositoryRowProps) {
        const row = new SelectableRowView({ children: "" });
        super(props, row.root);
        this.row = this.child(row);
    }
    protected onMount(): void {
        this.row.mount();
        this.root.tabIndex = 0;
        this.root.setAttribute("role", "option");
        this.listen(this.root, "click", () => this.props.onSelect(this.props.facts.source.key));
        this.listen(this.root, "keydown", (event) => {
            if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                this.props.onSelect(this.props.facts.source.key);
            }
            else if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
                event.preventDefault();
                const bounds = this.root.getBoundingClientRect();
                this.root.dispatchEvent(new MouseEvent("contextmenu", {
                    bubbles: true,
                    cancelable: true,
                    clientX: bounds.left,
                    clientY: bounds.bottom,
                }));
            }
        });
        this.listen(this.root, "contextmenu", (event) => this.contextMenu(event));
        this.apply();
    }
    protected onUpdate(): void {
        this.apply();
    }
    private apply(): void {
        const { source, errors } = this.props.facts;
        const text = document.createElement("span");
        text.textContent = `${source.displayName}${source.isDefault ? t("settings.boardCatalogDefaultSuffix") : ""}${source.enabled ? "" : ` · ${t("tools.repositoryDisabled")}`}${errors.length ? " ⚠" : ""}`;
        this.row.update({
            name: `repositories-source-${source.key}`,
            selected: this.props.selected,
            children: text,
        });
        this.root.dataset.part = "repository-row";
        this.root.dataset.sourceKey = source.key;
        this.root.dataset.disabled = String(!source.enabled);
        this.root.title = `${source.url} · ${source.branch}`;
        this.root.setAttribute("aria-selected", String(this.props.selected));
        this.root.setAttribute("aria-label", `${text.textContent}${errors.length ? `: ${t("tools.repositoryErrors")}` : ""}`);
    }
    private contextMenu(event: MouseEvent): void {
        const { source } = this.props.facts;
        const { busy, index, count } = this.props;
        const menu = ContextMenuEvent.fromNativeEvent(event, "generic");
        menu.items.push({
            label: t(source.enabled ? "tools.repositoryDisable" : "tools.repositoryEnable"),
            disabled: busy,
            onClick: () => this.props.onEnabled(source.key, !source.enabled),
        });
        menu.items.push({
            label: t("settings.boardCatalogRefresh"),
            startGroup: true,
            disabled: busy || !source.enabled,
            onClick: () => this.props.onRefresh(source.key),
        });
        const url = catalogSourceWebUrl(source);
        if (url) menu.items.push({
            label: t("tools.repositoryOpenPage"),
            disabled: busy,
            onClick: () => {
                void app.events.openRawLink.sendAsync(createLinkData(url));
            },
        });
        menu.items.push({
            label: t("settings.boardCatalogMoveUp"),
            startGroup: true,
            disabled: busy || index === 0,
            onClick: () => this.props.onMove(source.key, "up"),
        });
        menu.items.push({
            label: t("settings.boardCatalogMoveDown"),
            disabled: busy || index === count - 1,
            onClick: () => this.props.onMove(source.key, "down"),
        });
        if (!source.isDefault) menu.items.push({
            label: t("settings.boardCatalogRemove"),
            startGroup: true,
            disabled: busy,
            onClick: () => this.props.onRemove(source.key),
        });
    }
}
