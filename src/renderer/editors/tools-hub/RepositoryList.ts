import { icon, List, type ListItem } from "@persephone-ui/core";
import { catalogSourceWebUrl } from "../../../shared/catalog/catalog-source";
import { t } from "../../../shared/i18n/t";
import { createLinkData } from "../../../shared/link-data";
import { app } from "../../api/app";
import type { MenuItem } from "../../core/events/context-menu";
import type { RepositoriesModel, RepositoryFacts } from "./RepositoriesModel";

/** The row of all repositories. No repository has this key. */
const ALL = "";

export interface RepositoryRow extends ListItem {
    /** Without it, it is the row of all repositories. */
    facts?: RepositoryFacts;
}

/** The repositories below a row for all of them. One is always selected. */
export class RepositoryList extends List<RepositoryRow> {
    public constructor(onSelect: (key: string | null) => void) {
        super({ compact: true, label: t("tools.repositories"), onChange: (key) => onSelect(key === ALL ? null : String(key)) });
    }

    public show(repositories: RepositoryFacts[], selected: string | null): void {
        this.update({
            value: selected ?? ALL,
            items: [{ value: ALL, label: t("tools.repositoryAll") }, ...repositories.map(rowOf)],
        });
    }

    protected override showItem(element: HTMLElement, row: RepositoryRow): void {
        super.showItem(element, row);
        const source = row.facts?.source;
        element.dataset.name = source ? `repositories-source-${source.key}` : "repositories-all";
        // The engine uses an element again for another row.
        if (source) {
            element.dataset.part = "repository-row";
            element.dataset.sourceKey = source.key;
            element.dataset.disabled = String(!source.enabled);
        } else {
            delete element.dataset.part;
            delete element.dataset.sourceKey;
            delete element.dataset.disabled;
        }
    }
}

function rowOf(facts: RepositoryFacts): RepositoryRow {
    const { source, errors } = facts;
    const isDefault = source.isDefault ? t("settings.boardCatalogDefaultSuffix") : "";
    const isOff = source.enabled ? "" : ` · ${t("tools.repositoryDisabled")}`;
    return {
        value: source.key,
        label: `${source.displayName}${isDefault}${isOff}`,
        trailing: errors.length ? errorSign : undefined,
        tooltip: `${source.url} · ${source.branch}`,
        facts,
    };
}

function errorSign(): Element {
    const sign = icon("warning");
    sign.classList.add("repository-error");
    sign.setAttribute("role", "img");
    sign.setAttribute("aria-label", t("tools.repositoryErrors"));
    return sign;
}

export function repositoryMenu(model: RepositoriesModel, { source }: RepositoryFacts): MenuItem[] {
    const { busy, sources } = model.state.get();
    const index = sources.findIndex(({ key }) => key === source.key);
    const url = catalogSourceWebUrl(source);
    const items: MenuItem[] = [
        {
            label: t(source.enabled ? "tools.repositoryDisable" : "tools.repositoryEnable"),
            disabled: busy,
            onClick: () => { void model.enabled(source.key, !source.enabled); },
        },
        {
            label: t("settings.boardCatalogRefresh"),
            startGroup: true,
            disabled: busy || !source.enabled,
            onClick: () => { void model.refresh(source.key); },
        },
    ];
    if (url) {
        items.push({
            label: t("tools.repositoryOpenPage"),
            disabled: busy,
            onClick: () => { void app.events.openRawLink.sendAsync(createLinkData(url)); },
        });
    }
    items.push(
        {
            label: t("settings.boardCatalogMoveUp"),
            startGroup: true,
            disabled: busy || index === 0,
            onClick: () => { void model.move(source.key, "up"); },
        },
        {
            label: t("settings.boardCatalogMoveDown"),
            disabled: busy || index === sources.length - 1,
            onClick: () => { void model.move(source.key, "down"); },
        },
    );
    if (!source.isDefault) {
        items.push({
            label: t("settings.boardCatalogRemove"),
            startGroup: true,
            disabled: busy,
            onClick: () => { void model.remove(source.key); },
        });
    }
    return items;
}
