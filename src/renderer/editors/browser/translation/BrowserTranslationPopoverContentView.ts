import { t } from "../../../../shared/i18n/t";
import { Select, type ListItem, type SelectProps } from "@persephone-ui/core";
import { nameElement } from "../../../uikit/shared/name-element";
import { languageDisplayName } from "../../../api/translation/TranslationWorkflow";
import { VanillaView } from "../../../uikit/shared/vanilla-view";
import type { BrowserTranslationTabState } from "./BrowserTranslationController";

interface BrowserTranslationPopoverProps {
    tabId: string;
    state: BrowserTranslationTabState;
    pageError?: string;
    onChange: (tabId: string, from: string) => Promise<void>;
}

export class BrowserTranslationPopoverContentView extends VanillaView<BrowserTranslationPopoverProps> {
    private readonly label = document.createElement("div");
    private readonly error = document.createElement("div");
    private readonly select: Select;

    public constructor(props: BrowserTranslationPopoverProps, host: HTMLElement) {
        super(props, host);
        this.label.dataset.translationLabel = "";
        this.error.dataset.translationError = "";
        this.select = nameElement(this.child(new Select(this.selectProps())), "select", "translation-source-language");
        this.root.append(this.label, this.select.root, this.error);
        this.root.dataset.translationPopoverContent = "";
    }

    protected onMount(): void { this.select.mount(); this.sync(); }
    protected onUpdate(props: BrowserTranslationPopoverProps): void { this.props = props; this.sync(); }

    private selectProps(): SelectProps<ListItem> {
        const options = this.props.state.candidates.map((code) => ({ value: code, label: `${languageDisplayName(code)} (${code})` }));
        return {
            size: "small",
            items: options,
            value: this.props.state.from || null,
            placeholder: t("translation.chooseSource"),
            label: t("translation.chooseSource"),
            onChange: (value) => { void this.props.onChange(this.props.tabId, String(value)); },
        };
    }

    private sync(): void {
        const language = this.props.state.from;
        const languageLabel = `${languageDisplayName(language)} (${language})`;
        this.label.textContent = !language ? t("translation.chooseSource")
            : this.props.state.active ? t("translation.translatedFrom", { language: languageLabel })
            : t("translation.pageLanguage", { language: languageLabel });
        this.select.update(this.selectProps());
        this.error.textContent = this.props.pageError || this.props.state.error || this.props.state.progress || "";
        this.error.hidden = !this.error.textContent;
    }
}
