import { ui } from "../../../api/ui";
import { DialogButton } from "../../../api/dialogs/dialog-buttons";
import { app } from "../../../api/app";
import { isCustomTheme, themes as themesApi } from "../../../api/theme/themes";
import { isCapabilityErrorWithCode } from "../../../api/capability-feedback";
import { errMessage } from "../../../../shared/utils";
import { t } from "../../../../shared/i18n/t";
import type { ThemeDefinition } from "../../../api/types/themes";
import { themeState } from "../../../theme/theme-state";
import { applyPanelAttributes, resolvePanelAttributes } from "../../../uikit/Panel/panel-style";
import { VanillaView } from "../../../uikit/shared/vanilla-view";
import { IconButtonView } from "../../../uikit/IconButton/IconButtonView";
import "../../../uikit/IconButton/IconButton.css";
import { ThemePreviewView } from "../../../uikit/ThemePreview/ThemePreviewView";
import { ContextMenuEvent } from "../../../core/events/context-menu";
import { settings } from "../../../api/settings/settings";
import { DEFAULT_THEME_SLOTS, defaultThemeSettingKey, resolveDefaultThemeId, setDefaultTheme, type DefaultThemeSlot } from "../../../api/theme/default-themes";
import { themePreviewColors } from "../../../api/theme/theme-preview-colors";
import { createSectionRoot, panel, text } from "./settings-native";

interface ThemeOption {
    theme: ThemeDefinition;
    /** The clickable wrapper — the element placed in the grid. */
    element: HTMLDivElement;
    panel: HTMLDivElement;
    view: ThemePreviewView;
    name: HTMLSpanElement;
    /** The edit action on every theme tile. */
    editButton: IconButtonView;
    /** The × button on a custom theme's tile. */
    removeButton?: IconButtonView;
    /** Holds the default-dark / default-light badges. */
    badges: HTMLDivElement;
    disposeClick: () => void;
    disposeKeydown: () => void;
    disposeContextMenu: () => void;
}

export class ThemeSectionView extends VanillaView<Record<string, never>> {
    private readonly options = new Map<string, ThemeOption>();
    private readonly renderedBodyNodes: HTMLElement[] = [];
    private createThemeButton: IconButtonView | undefined;

    public constructor(props: Record<string, never>) {
        super(props, createSectionRoot("settings-section"));
    }

    protected onMount(): void {
        this.renderThemes();
        this.own(themeState.subscribe(
            () => this.renderThemes(),
            (state) => ({ id: state.id, revision: state.revision }),
        ));
        for (const slot of DEFAULT_THEME_SLOTS) {
            this.own(settings.watch(defaultThemeSettingKey(slot), () => this.renderThemes()));
        }
    }

    protected onDispose(): void {
        for (const option of this.options.values()) {
            option.view.dispose();
            option.editButton.dispose();
            option.removeButton?.dispose();
            option.disposeClick();
            option.disposeKeydown();
            option.disposeContextMenu();
        }
        this.createThemeButton?.dispose();
        this.createThemeButton = undefined;
        this.options.clear();
    }

    private renderThemes(): void {
        const themes = themesApi.list();
        const customThemes = themes.filter((theme) => isCustomTheme(theme.id)).sort((left, right) =>
            left.name.localeCompare(right.name, undefined, { sensitivity: "base" }) || left.id.localeCompare(right.id)
        );
        const groups: { key: "settings.themeDark" | "settings.themeLight" | "settings.themeCustom"; name: string; themes: ThemeDefinition[] }[] = [
            { key: "settings.themeDark", name: "Dark", themes: themes.filter((theme) => !isCustomTheme(theme.id) && theme.isDark) },
            { key: "settings.themeLight", name: "Light", themes: themes.filter((theme) => !isCustomTheme(theme.id) && !theme.isDark) },
            { key: "settings.themeCustom", name: "Custom", themes: customThemes },
        ];
        const activeIds = new Set(themes.map((theme) => theme.id));
        for (const [id, option] of this.options) {
            if (activeIds.has(id)) continue;
            option.view.dispose();
            option.editButton.dispose();
            option.removeButton?.dispose();
            option.disposeClick();
            option.disposeKeydown();
            option.disposeContextMenu();
            option.element.remove();
            this.options.delete(id);
        }
        this.renderedBodyNodes.splice(0).forEach((node) => node.remove());
        groups.forEach(({ key, name, themes: groupThemes }) => {
            this.renderedBodyNodes.push(this.root.appendChild(panel({ paddingBottom: "md" }, text(t(key), { variant: "uppercased", color: "light", bold: true, size: "xs" }))));
            const grid = panel({ direction: "row", wrap: true, gap: "lg", justify: "start", paddingBottom: "xl" });
            groupThemes.forEach((theme) => {
                let option = this.options.get(theme.id);
                if (!option) option = this.createOption(theme);
                option.theme = theme;
                option.view.update(themePreviewColors(theme));
                this.renderBadges(option);
                option.name.textContent = theme.name;
                option.element.setAttribute("aria-label", t("settings.themeOptionAria", { name: theme.name }));
                option.panel.setAttribute("aria-label", t("settings.themeApplyAria", { name: theme.name }));
                option.editButton.update({
                    size: "sm", icon: "edit", title: t("settings.themeEditAria", { name: theme.name }),
                    "aria-label": t("settings.themeEditAria", { name: theme.name }),
                    onClick: (event) => {
                        event.stopPropagation();
                        void this.handleThemeEdit(theme.id);
                    },
                });
                option.removeButton?.update({
                    size: "sm", icon: "close", title: t("settings.themeDeleteAria", { name: theme.name }),
                    "aria-label": t("settings.themeDeleteAria", { name: theme.name }),
                    onClick: (event) => {
                        event.stopPropagation();
                        void this.handleThemeDelete(theme.id);
                    },
                });
                this.applySelection(option);
                grid.append(option.element);
            });
            if (name === "Custom") {
                const createButton = this.getCreateThemeButton();
                grid.append(createButton.root);
            }
            this.renderedBodyNodes.push(this.root.appendChild(grid));
        });
    }

    private renderBadges({ theme, badges }: ThemeOption): void {
        const labels: Record<DefaultThemeSlot, string> = {
            dark: t("settings.defaultDarkBadge"),
            light: t("settings.defaultLightBadge"),
        };
        badges.replaceChildren(...DEFAULT_THEME_SLOTS
            .filter((slot) => resolveDefaultThemeId(slot) === theme.id)
            .map((slot) => {
                const badge = document.createElement("span");
                badge.dataset.part = "badge";
                badge.dataset.name = `theme-default-${slot}-badge`;
                badge.textContent = labels[slot];
                return badge;
            }));
    }

    private readonly handleContextMenu = (themeId: string, event: MouseEvent): void => {
        const menu = ContextMenuEvent.fromNativeEvent(event, "generic");
        const actions: { slot: DefaultThemeSlot; label: string }[] = [
            { slot: "dark", label: t("settings.markDefaultDarkTheme") },
            { slot: "light", label: t("settings.markDefaultLightTheme") },
        ];
        actions.forEach(({ slot, label }, index) => {
            menu.items.push({
                label,
                startGroup: index === 0,
                disabled: resolveDefaultThemeId(slot) === themeId,
                onClick: () => setDefaultTheme(slot, themeId),
            });
        });
    };

    private createOption(theme: ThemeDefinition): ThemeOption {
        const option = document.createElement("div");
        option.dataset.type = "settings-theme-option";
        option.dataset.name = "settings-theme-option";
        option.dataset.themeId = theme.id;
        option.setAttribute("role", "group");
        option.setAttribute("aria-label", t("settings.themeOptionAria", { name: theme.name }));
        const preview = this.child(new ThemePreviewView(themePreviewColors(theme)));
        const name = text(theme.name, { size: "sm", align: "center" });
        const themePanel = panel({
                direction: "column",
                align: "center",
                justify: "center",
                gap: "md",
                paddingY: "lg",
                paddingX: "md",
                width: 160,
                height: 100,
                background: "dark",
                border: true,
                borderColor: "default",
                rounded: "md",
            });
        themePanel.setAttribute("role", "button");
        themePanel.tabIndex = 0;
        themePanel.setAttribute("aria-label", t("settings.themeApplyAria", { name: theme.name }));
        const disposeClick = this.listen(themePanel, "click", () => this.handleThemeChange(theme.id));
        const disposeKeydown = this.listen(themePanel, "keydown", (event: KeyboardEvent) => {
            if (event.key !== "Enter" && event.key !== " ") return;
            event.preventDefault();
            this.handleThemeChange(theme.id);
        });
        const disposeContextMenu = this.listen(option, "contextmenu", (event: MouseEvent) => this.handleContextMenu(theme.id, event));
        option.append(themePanel);
        themePanel.append(preview.root, name);
        preview.mount();
        const actions = document.createElement("div");
        actions.dataset.part = "actions";
        const editButton = this.child(new IconButtonView({
            size: "sm",
            icon: "edit",
            title: t("settings.themeEditAria", { name: theme.name }),
            "aria-label": t("settings.themeEditAria", { name: theme.name }),
            onClick: (event) => {
                event.stopPropagation();
                void this.handleThemeEdit(theme.id);
            },
        }));
        actions.append(editButton.root);
        editButton.mount();

        let removeButton: IconButtonView | undefined;
        if (isCustomTheme(theme.id)) {
            removeButton = this.child(new IconButtonView({
                size: "sm", icon: "close", title: t("settings.themeDeleteAria", { name: theme.name }),
                "aria-label": t("settings.themeDeleteAria", { name: theme.name }),
                onClick: (event) => {
                    event.stopPropagation();
                    void this.handleThemeDelete(theme.id);
                },
            }));
            actions.append(removeButton.root);
            removeButton.mount();
        }
        option.append(actions);
        const badges = document.createElement("div");
        badges.dataset.part = "badges";
        option.append(badges);
        const result: ThemeOption = {
            theme, element: option, panel: themePanel, view: preview, name, editButton,
            removeButton, badges, disposeClick, disposeKeydown, disposeContextMenu,
        };
        this.options.set(theme.id, result);
        return result;
    }

    private handleThemeChange(themeId: string): void {
        void themesApi.apply(themeId);
    }

    private async handleThemeEdit(themeId: string): Promise<void> {
        this.handleThemeChange(themeId);
        try {
            await app.capabilities.invoke("theme.edit", { mode: "edit", themeId }, {
                version: 1,
                deadlineMs: 30_000,
            });
        } catch (error) {
            await this.reportThemeEditFailure(error);
        }
    }

    private async handleThemeCreate(): Promise<void> {
        try {
            await app.capabilities.invoke("theme.edit", { mode: "new" }, {
                version: 1,
                deadlineMs: 30_000,
            });
        } catch (error) {
            await this.reportThemeEditFailure(error);
        }
    }

    private async reportThemeEditFailure(error: unknown): Promise<void> {
        if (isCapabilityErrorWithCode(error, "timeout")) {
            ui.notify(t("settings.themeEditorNoResponse"), "warning");
            return;
        }

        if (isCapabilityErrorWithCode(error, "no-handler")) {
            try {
                await app.pages.standalonePages.show("tools-hub-page", { tab: "search" }).then((): undefined => undefined);
            } catch (navigationError) {
                ui.notify(t("settings.themeToolsNavigationFailed", { error: errMessage(navigationError) }), "error");
            }
            ui.notify(t("settings.themeEditorMissing"), "warning");
            return;
        }

        ui.notify(t("settings.themeEditorOpenFailed", { error: errMessage(error) }), "error");
    }

    private getCreateThemeButton(): IconButtonView {
        if (this.createThemeButton) return this.createThemeButton;
        const button = this.child(new IconButtonView({
            size: "md",
            icon: "plus",
            title: t("settings.themeCreate"),
            "aria-label": t("settings.themeCreate"),
            onClick: (event) => {
                event.stopPropagation();
                void this.handleThemeCreate();
            },
        }));
        button.root.dataset.part = "create";
        button.mount();
        this.createThemeButton = button;
        return button;
    }

    private async handleThemeDelete(themeId: string): Promise<void> {
        const name = this.options.get(themeId)?.theme.name ?? themeId;
        const result = await ui.confirm(
            t("settings.themeDeleteConfirmation", { name }),
            { title: t("settings.themeDelete"), buttons: [DialogButton.delete, DialogButton.cancel] },
        );
        if (result !== DialogButton.delete) return;
        try {
            await themesApi.delete(themeId);
        } catch (error) {
            ui.notify(errMessage(error, t("settings.themeDeleteFailed", { name })), "warning");
        }
    }

    private applySelection({ theme, panel: themePanel }: ThemeOption): void {
            applyPanelAttributes(themePanel, resolvePanelAttributes({
                direction: "column",
                align: "center",
                justify: "center",
                gap: "md",
                paddingY: "lg",
                paddingX: "md",
                width: 160,
                height: 100,
                background: "dark",
                border: true,
                borderColor: theme.id === themeState.get().id ? "active" : "default",
                rounded: "md",
            }));
    }
}
