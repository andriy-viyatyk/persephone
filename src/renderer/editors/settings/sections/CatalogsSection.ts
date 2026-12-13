import { app } from "../../../api/app";
import { ui } from "../../../api/ui";
import { errMessage } from "../../../../shared/utils";
import { t } from "../../../../shared/i18n/t";
import { ButtonView } from "../../../uikit/Button/ButtonView";
import { VanillaView } from "../../../uikit/shared/vanilla-view";
import { createSectionRoot } from "./settings-native";

export class CatalogsSectionView extends VanillaView<Record<string, never>> {
    private readonly button: ButtonView;
    constructor(props: Record<string, never>) {
        super(props, createSectionRoot("settings-section"));
        this.button = this.child(new ButtonView({ name: "settings-open-repositories", variant: "primary", children: t("settings.openRepositories"), onClick: () => { void this.openRepositories(); } }));
    }
    protected onMount(): void { this.root.append(this.button.root); this.button.mount(); }
    private async openRepositories(): Promise<void> {
        try { await app.pages.standalonePages.show("tools-hub-page", { tab: "repositories" }); }
        catch (error) { await ui.notify(errMessage(error, t("settings.openRepositoriesFailed")), "error"); }
    }
}
