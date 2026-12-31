import { searchWords } from "@persephone-ui/core";
import { ButtonView } from "../../../controls/ButtonView";
import { Suggestions } from "../../../controls/kit-advanced";
import { createPanelElement } from "../../../controls/panel-style";
import { createTextElement } from "../../../controls/text-style";
import { nameElement } from "../../../view/name-element";
import { t } from "../../../../shared/i18n/t";
import type { BrowserUrlBarModel } from "../BrowserUrlBarModel";

const MAX_ROWS = 16;

/** Below the address: the pages of this tab, or, when the user types, the earlier searches. The model says what and when. */
export class UrlSuggestions extends Suggestions {
    private readonly title = createTextElement("", { size: "xs", color: "light" });
    private readonly clear: ButtonView;

    public constructor(private readonly model: BrowserUrlBarModel, input: HTMLInputElement, field: HTMLElement) {
        super({
            input,
            field,
            maxRows: MAX_ROWS,
            // The model has filtered them already; the words are only marked.
            words: () => (model.suggestionsMode === "search" ? searchWords(model.state.get().urlInput) : []),
            onPick: ({ label }) => model.handleSuggestionSelect(label),
            onClose: (reason) => {
                if (reason === "user" || reason === "anchor") model.closeSuggestions();
            },
        });
        nameElement(this, "popover", "url-suggestions");
        this.clear = new ButtonView({ name: "url-suggestions-clear", size: "small", variant: "quiet", children: t("menus.clear"), onClick: model.handleClearVisible });
        this.clear.mount();
        this.own(() => this.clear.dispose());
        const header = createPanelElement({ name: "url-suggestions-header", direction: "row", align: "center", paddingY: "sm", paddingX: "md" });
        header.append(this.title, createPanelElement({ flex: true }), this.clear.root);
        this.update({ header });
    }

    /** After each change of the model. */
    public show(): void {
        const { model } = this;
        if (!model.state.get().suggestionsOpen) {
            this.close();
            return;
        }
        const isSearch = model.suggestionsMode === "search";
        this.title.textContent = isSearch ? t("browser.searchHistory") : t("browser.navigationHistory");
        this.clear.root.hidden = !isSearch;
        // The history of a tab may have the same address twice.
        this.update({ items: model.suggestionsItems.map((label, value) => ({ value, label, name: "url-suggestion" })) });
        this.open();
    }
}
