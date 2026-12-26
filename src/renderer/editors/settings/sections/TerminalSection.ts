import { t } from "../../../../shared/i18n/t";
import { externalExecutableSetting } from "../../../api/settings/external-executable-settings";
import { appSettingsStore } from "../fields/settings-store";
import type { SettingsStore } from "../fields/settings-store";
import { ChoiceField } from "../fields/ChoiceField";
import { CommandField } from "../fields/CommandField";
import { VanillaView } from "../../../uikit/shared/vanilla-view";
import { createSectionRoot, panel } from "./settings-native";

const TERMINAL_ITEMS: readonly { value: string; key: "settings.autoDetectTerminal" | "settings.powershell7" | "settings.windowsPowershell" | "settings.commandPrompt" | "settings.windowsTerminal" }[] = [
    { value: "", key: "settings.autoDetectTerminal" },
    { value: "pwsh", key: "settings.powershell7" },
    { value: "powershell", key: "settings.windowsPowershell" },
    { value: "cmd", key: "settings.commandPrompt" },
    { value: "wt", key: "settings.windowsTerminal" },
];

export class TerminalSectionView extends VanillaView<Record<string, never>> {
    public constructor(props: Record<string, never>) { super(props, createSectionRoot("settings-section")); }

    protected onMount(): void {
        const host = panel({ maxWidth: 360 });
        const target = new ChoiceField({
            store: appSettingsStore as SettingsStore<string>,
            id: "terminal.open-in",
            items: [
                { value: "persephone", label: t("settings.terminalTargetPersephone") },
                { value: "external", label: t("settings.terminalTargetExternal") },
            ],
            ariaLabel: t("settings.terminalTargetLabel"),
        });
        this.child(target);
        host.append(target.root);
        target.mount();
        const text = externalExecutableSetting("terminal.command");
        const field = text.entry === "command-text"
            ? new CommandField({
                store: appSettingsStore as SettingsStore<string>,
                id: "terminal.command",
                ariaLabel: t(text.fieldLabelKey),
                placeholder: t(text.emptyTextKey),
            })
            : new ChoiceField({
                store: appSettingsStore as SettingsStore<string>,
                id: "terminal.command",
                items: TERMINAL_ITEMS.map((item) => ({ value: item.value, label: t(item.key) })),
                ariaLabel: t(text.fieldLabelKey),
                keepUnknownValue: true,
            });
        this.child(field);
        host.append(field.root);
        field.mount();
        this.root.append(host);
    }
}
