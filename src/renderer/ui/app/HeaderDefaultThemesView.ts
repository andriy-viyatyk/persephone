import { t } from "../../../shared/i18n/t";
import { errMessage } from "../../../shared/utils";
import { settings } from "../../api/settings/settings";
import { themes } from "../../api/theme/themes";
import { ui } from "../../api/ui";
import {
    DEFAULT_THEME_SLOTS,
    defaultThemeSettingKey,
    resolveDefaultTheme,
    type DefaultThemeSlot,
} from "../../api/theme/default-themes";
import { themePreviewColors } from "../../api/theme/theme-preview-colors";
import { themeState } from "../../theme/theme-state";
import { ThemePreviewView } from "../../uikit/ThemePreview/ThemePreviewView";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import "./HeaderQuickSettingsPopover.css";

interface SlotTile {
    slot: DefaultThemeSlot;
    button: HTMLButtonElement;
    preview: ThemePreviewView;
}

/** Header quick-settings block: two buttons that apply the default dark / default light theme. */
export class HeaderDefaultThemesView extends VanillaView<Record<string, never>> {
    private readonly tiles: SlotTile[] = [];

    public constructor(props: Record<string, never>) {
        const root = document.createElement("div");
        root.dataset.type = "header-default-themes";
        root.dataset.name = "header-default-themes";
        super(props, root);
    }

    protected onMount(): void {
        const heading = document.createElement("div");
        heading.dataset.part = "heading";
        heading.textContent = t("settings.groupTitleTheme");
        const row = document.createElement("div");
        row.dataset.part = "row";
        this.root.append(heading, row);
        for (const slot of DEFAULT_THEME_SLOTS) {
            row.append(this.createTile(slot));
            this.own(settings.watch(defaultThemeSettingKey(slot), () => this.sync()));
        }
        this.own(themeState.subscribe(
            () => this.sync(),
            (state) => ({ id: state.id, revision: state.revision }),
        ));
        this.sync();
    }

    protected onDispose(): void {
        this.tiles.length = 0;
    }

    private createTile(slot: DefaultThemeSlot): HTMLButtonElement {
        const button = document.createElement("button");
        button.type = "button";
        button.dataset.part = "tile";
        button.dataset.name = `header-default-theme-${slot}`;
        const preview = this.child(new ThemePreviewView({
            size: "sm", bgDefault: "", bgDark: "", textDefault: "", accentColor: "",
        }));
        const label = document.createElement("span");
        label.dataset.part = "label";
        label.textContent = slot === "dark" ? t("settings.themeDark") : t("settings.themeLight");
        button.append(preview.root, label);
        preview.mount();
        this.listen(button, "click", () => this.handleClick(slot));
        this.tiles.push({ slot, button, preview });
        return button;
    }

    private sync(): void {
        const activeId = themeState.get().id;
        for (const { slot, button, preview } of this.tiles) {
            const theme = resolveDefaultTheme(slot);
            if (!theme) {
                button.disabled = true;
                continue;
            }
            button.disabled = false;
            preview.update({ size: "sm", ...themePreviewColors(theme) });
            const slotName = slot === "dark" ? t("settings.themeDark") : t("settings.themeLight");
            const description = t("settings.defaultThemeQuickAria", { slot: slotName, name: theme.name });
            button.title = description;
            button.setAttribute("aria-label", description);
            const selected = theme.id === activeId;
            button.toggleAttribute("data-selected", selected);
            button.setAttribute("aria-pressed", String(selected));
        }
    }

    private handleClick(slot: DefaultThemeSlot): void {
        const theme = resolveDefaultTheme(slot);
        if (!theme) return;
        themes.apply(theme.id).catch((error: unknown) => {
            ui.notify(errMessage(error, t("settings.defaultThemeApplyFailed")), "warning");
        });
    }
}
