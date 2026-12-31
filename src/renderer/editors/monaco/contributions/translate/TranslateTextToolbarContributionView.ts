import { IconButtonView } from "../../../../uikit/IconButton/IconButtonView";
import { MenuView } from "../../../../uikit/Menu/MenuView";
import type { MenuItem } from "../../../../core/events/context-menu";
import { VanillaView } from "../../../../uikit/shared/vanilla-view";
import { t } from "../../../../../shared/i18n/t";
import type { TranslateTextPageController } from "./TranslateTextPageController";
import type { MonacoEditor } from "../../MonacoEditor";
import { boardRegistry } from "../../../../api/boards/board-registry";

interface Props { controller: TranslateTextPageController; model: MonacoEditor; language: string }

export class TranslateTextToolbarContributionView extends VanillaView<Props> {
    private readonly button: IconButtonView;
    private readonly menu: MenuView;
    private providerAvailable = false;
    private language: string;
    private readonly items: MenuItem[];

    public constructor(props: Props) {
        super(props, document.createElement("span"));
        this.root.dataset.type = "translate-text-toolbar-contribution";
        this.root.dataset.name = "translate-text-toolbar";
        this.root.hidden = true;
        this.language = props.language;
        this.items = [
            { id: "translate-selection", label: t("translation.selection"), onClick: () => { void this.props.controller.start("selection"); } },
            { id: "translate-page", label: t("translation.page"), onClick: () => { void this.props.controller.start("page"); } },
        ];
        this.button = this.child(new IconButtonView({ name: "translate-text-button", size: "small", icon: "translate", title: t("translation.button"), "aria-label": t("translation.button"), disabled: true }));
        this.menu = this.child(new MenuView({ name: "translate-text-menu", button: this.button.root, placement: "bottom-end", items: () => this.items }));
    }

    protected onMount(): void {
        this.root.append(this.button.root);
        this.button.mount();
        void this.props.controller.refreshProviders();
        this.own(boardRegistry.subscribe(() => { void this.props.controller.refreshProviders(); }));
        const host = this.props.model.host;
        if (host) this.own(host.state.subscribe<string>((language) => { this.language = language; this.sync(); }, (state) => (state as { language?: string }).language ?? "plaintext"));
    }

    protected onUpdate(props: Props): void {
        this.language = props.language;
        this.sync();
    }

    protected onDispose(): void { this.props.controller.dispose(); }

    public setProviderAvailable(value: boolean): void {
        this.providerAvailable = value;
        this.sync();
    }

    public setLanguage(language: string): void { this.language = language; this.sync(); }

    private sync(): void {
        const supported = this.language === "plaintext" || this.language === "markdown";
        const visible = supported && this.providerAvailable;
        this.root.hidden = !visible;
        this.button.update({ name: "translate-text-button", size: "small", icon: "translate", title: t("translation.button"), "aria-label": t("translation.button"), disabled: !visible });
        if (!visible) this.menu.close();
    }
}
