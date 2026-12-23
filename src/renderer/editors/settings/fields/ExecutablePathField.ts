import { api } from "../../../../ipc/renderer/api";
import { t } from "../../../../shared/i18n/t";
import { externalExecutableSetting } from "../../../api/settings/external-executable-settings";
import { settings } from "../../../api/settings/settings";
import { PathField, type PathFieldProps } from "./PathField";
import { appSettingsStore, type SettingsStore } from "./settings-store";

/** Browse + clear path field for a user-configurable external executable; the text comes from the descriptor. */
export function createExecutablePathField(config: {
    id: "tor.exe-path" | "vlc-path";
    host?: HTMLDivElement;
    onError?: PathFieldProps["onError"];
}): PathField {
    const text = externalExecutableSetting(config.id);
    return new PathField({
        store: appSettingsStore as SettingsStore<string>,
        variant: "link-or-placeholder",
        id: config.id,
        title: t(text.fieldLabelKey),
        emptyText: t(text.emptyTextKey),
        browse: async () => {
            const { titleKey } = text.dialog;
            const filter = "filter" in text.dialog ? text.dialog.filter : undefined;
            const result = await api.showOpenFileDialog({
                title: t(titleKey),
                ...(filter ? { filters: [{ name: t(filter.nameKey), extensions: [...filter.extensions] }] } : {}),
            });
            if (result?.[0]) settings.set(config.id, result[0]);
        },
        clear: () => settings.set(config.id, ""),
        clearLabel: t(text.removeLabelKey),
        clearTitle: t(text.removeLabelKey),
        showPathTitle: true,
        host: config.host,
        fallback: "",
        onError: config.onError,
    });
}
