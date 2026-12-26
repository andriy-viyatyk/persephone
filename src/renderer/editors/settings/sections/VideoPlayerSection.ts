import { t } from "../../../../shared/i18n/t";
import { externalExecutableSetting } from "../../../api/settings/external-executable-settings";
import { settings } from "../../../api/settings/settings";
import { settingRange } from "../../../api/settings/settings-schema";
import { appSettingsStore } from "../fields/settings-store";
import type { SettingsStore } from "../fields/settings-store";
import { createExecutablePathField } from "../fields/ExecutablePathField";
import { PortField } from "../fields/PortField";
import { VanillaView } from "../../../uikit/shared/vanilla-view";
import { createSectionRoot, panel, settingsFieldLabel } from "./settings-native";

export class VideoPlayerSectionView extends VanillaView<Record<string, never>> {
    public constructor(props: Record<string, never>) { super(props, createSectionRoot("settings-section")); }

    protected onMount(): void {
        const outer = panel({ direction: "column", rounded: "sm", background: "dark" });
        const pathRow = panel({ direction: "row", align: "center", gap: "md", paddingTop: "xs", paddingRight: "md", paddingBottom: "sm", paddingLeft: "xxl" });
        pathRow.append(settingsFieldLabel(t(externalExecutableSetting("vlc-path").fieldLabelKey)));
        const pathField = this.child(createExecutablePathField({ id: "vlc-path" }));
        pathRow.append(pathField.root);
        pathField.mount();
        const portRow = panel({ direction: "row", align: "center", gap: "md", paddingTop: "xs", paddingRight: "md", paddingBottom: "sm", paddingLeft: "xxl" });
        portRow.append(settingsFieldLabel(t("settings.streamPortLabel")));
        const portField = this.child(new PortField({
            store: appSettingsStore as SettingsStore<number>,
            id: "video-stream.port",
            range: settingRange("video-stream.port"),
            width: 56,
            fallback: settings.get("video-stream.port"),
        }));
        portRow.append(portField.root);
        portField.mount();
        outer.append(pathRow, portRow);
        this.root.append(outer);
    }
}
