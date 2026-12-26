import { app } from "../../api/app";
import { catalogSourceWebUrl } from "../../../shared/catalog/catalog-source";
import { createLinkData } from "../../../shared/link-data";
import { t } from "../../../shared/i18n/t";
import { getActiveLocale } from "../../../shared/i18n/active-locale";
import { ButtonView } from "../../uikit/Button/ButtonView";
import { createPanelElement } from "../../uikit/Panel/panel-style";
import { createTextElement } from "../../uikit/Text/text-style";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import type { RepositoriesModel } from "./RepositoriesModel";

export class RepositoryDetailsView extends VanillaView<{ model: RepositoriesModel; selected: string | null }> {
    private controls: ButtonView[] = [];
    protected onMount(): void {
        this.own(this.props.model.state.subscribe(() => this.render()));
        this.render();
    }
    protected onUpdate(): void {
        this.render();
    }
    private render(): void {
        for (const control of this.controls.splice(0)) this.releaseChild(control);
        const { model, selected } = this.props;
        const state = model.state.get();
        const source = state.sources.find((item) => item.key === selected);
        this.root.hidden = !source;
        this.root.dataset.part = "repository-details";
        this.root.replaceChildren();
        if (!source) return;
        const facts = model.facts(source);
        const line = createPanelElement({
            direction: "row",
            align: "center",
            wrap: true,
            gap: "sm",
        });
        const time = [facts.refreshedAt, facts.loadedAt].filter((value): value is string => Boolean(value)).sort().at(-1);
        const date = time ? new Date(time) : undefined;
        const details = [
            source.displayName + (source.isDefault ? t("settings.boardCatalogDefaultSuffix") : ""),
            t(source.enabled ? "settings.boardCatalogEnabled" : "tools.repositoryDisabled"),
            source.branch,
            facts.boardCount ? t("tools.repositoryBoardCount", { count: facts.boardCount }) : "",
            facts.toolsetCount ? t("tools.repositoryToolsetCount", { count: facts.toolsetCount }) : "",
            facts.extensionCount ? t("tools.repositoryExtensionCount", { count: facts.extensionCount }) : "",
            date && Number.isFinite(date.getTime())
                ? new Intl.DateTimeFormat(getActiveLocale(), { dateStyle: "medium", timeStyle: "short" }).format(date)
                : "",
        ].filter(Boolean);
        line.append(createTextElement(details.join(" · "), { size: "sm" }));
        const url = catalogSourceWebUrl(source);
        if (url) {
            const link = this.child(new ButtonView({
                variant: "link",
                size: "sm",
                children: t("tools.repositoryOpenPage"),
                onClick: () => {
                    void app.events.openRawLink.sendAsync(createLinkData(url));
                },
            }));
            this.controls.push(link);
            line.append(link.root);
            link.mount();
        }
        this.root.append(line);
        for (const message of facts.errors) {
            const error = createTextElement(message, {
                size: "sm",
                color: "error",
            });
            error.dataset.name = `repositories-source-${source.key}-error`;
            this.root.append(error);
        }
        if (facts.errors.length) {
            const retry = this.child(new ButtonView({
                name: `repositories-source-${source.key}-retry`,
                size: "sm",
                children: t("settings.boardCatalogRetry"),
                disabled: state.busy || !source.enabled,
                onClick: () => {
                    void model.refresh(source.key);
                },
            }));
            this.root.append(retry.root);
            retry.mount();
            this.controls.push(retry);
        }
    }
}
