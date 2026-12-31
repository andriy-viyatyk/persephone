import { settings } from "../../../api/settings/settings";
import { applyLanguageAndReload, loadLanguageSettings } from "../../../api/languages";
import { ui } from "../../../api/ui";
import { errMessage } from "../../../../shared/utils";
import { getActiveLocale } from "../../../../shared/i18n/active-locale";
import { t } from "../../../../shared/i18n/t";
import type { LanguageSummary } from "../../../api/types/languages";
import { Select, type ListItem, type SelectProps } from "@persephone-ui/core";
import { nameElement } from "../../../view/name-element";
import { VanillaView } from "../../../view/vanilla-view";
import { createSectionRoot, panel, text } from "./settings-native";

export class LanguageSectionView extends VanillaView<Record<string, never>> {
    private select: Select | undefined;
    private status: HTMLSpanElement | undefined;
    private options: (Omit<ListItem, "label"> & { readonly nativeName: string; readonly englishName: string; readonly completeness: number })[] = [];
    private effectiveLanguage: ((requested: string) => { code: string; name: string }) | undefined;
    private busy = false;

    public constructor(props: Record<string, never>) {
        super(props, createSectionRoot("settings-section"));
    }

    protected onMount(): void {
        this.select = nameElement(this.child(new Select(this.selectProps())), "select", "settings-language");
        this.root.append(panel({ maxWidth: 420, paddingBottom: "sm" }, this.select.root));
        this.select.mount();
        this.status = text("", { color: "light", size: "xs" });
        this.root.append(panel({ paddingBottom: "md" }, this.status));
        this.own(settings.watch("language", () => {
            this.sync();
        }));
        void this.refreshPacks();
    }

    protected onDispose(): void {
        this.select = undefined;
        this.status = undefined;
    }

    private selectProps(): SelectProps<ListItem> {
        const selectedValue = settings.get<string>("language");
        const items = this.options.map((option) => ({
            ...option,
            label: option.value === "auto"
                ? t("settings.languageAutomatic", { name: option.nativeName })
                : t("settings.languageOption", {
                    name: option.nativeName,
                    englishName: option.englishName,
                    percent: option.completeness,
                }),
        }));
        return {
            label: t("settings.groupTitleLanguage"),
            items,
            value: (items.find((option) => option.value === selectedValue) ?? items[0])?.value ?? null,
            onChange: (value) => { void this.handleLanguageChange(value); },
        };
    }

    private async refreshPacks(): Promise<void> {
        try {
            const { summaries, effective } = await loadLanguageSettings();
            if (this.isDisposed) return;
            this.effectiveLanguage = effective;
            const automatic = effective("auto");
            this.options = [
                { value: "auto", nativeName: automatic.name, englishName: "", completeness: 0 },
                ...summaries.map((summary: LanguageSummary) => ({
                    value: summary.code,
                    nativeName: summary.name,
                    englishName: summary.englishName,
                    completeness: summary.completeness,
                })),
            ];
            this.sync();
        } catch (error: unknown) {
            if (!this.isDisposed) ui.notify(errMessage(error, t("settings.languageLoadFailed")), "warning");
        }
    }

    private sync(): void {
        this.select?.update(this.selectProps());
        if (!this.status) return;
        const effective = this.effectiveLanguage?.(settings.get<string>("language"));
        this.status.textContent = !effective || effective.code === getActiveLocale() ? "" : t("settings.languageReloadStatus");
    }

    private async handleLanguageChange(value: ListItem["value"] | null): Promise<void> {
        if (this.busy || typeof value !== "string" || value === settings.get<string>("language")) return;
        this.busy = true;
        try {
            await applyLanguageAndReload(value);
            // Reload at once: each window saves its pages first (saveWindowStateForShutdown),
            // the main process keeps running, and the pages are restored after the reload.
        } catch (error: unknown) {
            ui.notify(errMessage(error, t("settings.languageApplyFailed")), "error");
        } finally {
            this.busy = false;
            if (!this.isDisposed) this.sync(); // the select shows the user's choice, also when it could not be applied
        }
    }
}
