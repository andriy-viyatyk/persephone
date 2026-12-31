import { settings } from "../../../api/settings/settings";
import { settingDefault, settingRange } from "../../../api/settings/settings-schema";
import { ButtonView } from "../../../controls/ButtonView";
import { CheckboxView } from "../../../controls/CheckboxView";
import type { CheckboxProps } from "../../../controls/CheckboxView";
import { InputView } from "../../../controls/InputView";
import type { InputProps } from "../../../controls/InputView";
import { Select, type ListItem, type SelectProps } from "@persephone-ui/core";
import { nameElement } from "../../../view/name-element";
import { VanillaView } from "../../../view/vanilla-view";
import { createSectionRoot, helpLabel, panel, settingsFieldLabel, text } from "./settings-native";
import { t } from "../../../../shared/i18n/t";
import type { AudioProcessingStatus } from "../../../../ipc/audio-channels";
import { MICROPHONE_TUNING, type MicrophoneNotch } from "../../../../shared/microphone-cleaning-types";
import { microphoneSettings } from "../../../api/speech/microphone-settings";
import { translatedFeatureUnavailableReason } from "../../../../shared/platform-features";
import { NumberField } from "../fields/NumberField";
import { appSettingsStore } from "../fields/settings-store";
import type { SettingsStore } from "../fields/settings-store";

type MicrophoneProfileView = CheckboxView | InputView;

export class MicrophoneAudioSectionView extends VanillaView<Record<string, never>> {
    private device = "";
    private devices: ListItem[] = [];
    private defaultDeviceId = "";
    private deviceSelect: Select | undefined;
    private cleanCheckbox: CheckboxView | undefined;
    private profileHost: HTMLElement | undefined;
    /** The device whose controls are shown. */
    private profileDevice = "";
    private profileViews: MicrophoneProfileView[] = [];
    private status: HTMLElement | undefined;
    private readonly statuses = new Map<string, string>();

    public constructor(props: Record<string, never>) { super(props, createSectionRoot("settings-section")); }

    protected onMount(): void {
        const cleanRow = panel({ direction: "row", align: "center", gap: "md", paddingBottom: "md" });
        cleanRow.dataset.name = "microphone.clean";
        this.cleanCheckbox = this.child(new CheckboxView(this.cleanProps()));
        cleanRow.append(this.cleanCheckbox.root);
        this.cleanCheckbox.mount();
        this.root.append(cleanRow);

        const cancellationReason = translatedFeatureUnavailableReason("audio.computerCancellation");
        if (cancellationReason !== undefined) {
            this.root.append(panel({ paddingBottom: "md" }, text(t("settings.microphoneCancellationUnavailable", { reason: cancellationReason }), { color: "light", size: "xs" })));
        }

        const attenuationRow = panel({ direction: "row", align: "center", gap: "md", paddingBottom: "md" });
        attenuationRow.dataset.name = "microphone.attenuation-db";
        const attenuationField = this.child(new NumberField({
            store: appSettingsStore as SettingsStore<number>,
            id: "microphone.attenuation-db",
            ...settingRange("microphone.attenuation-db"),
            width: 56,
            fallback: settingDefault("microphone.attenuation-db"),
        }));
        attenuationRow.append(settingsFieldLabel(t("settings.microphoneAttenuation")), attenuationField.root);
        attenuationField.mount();
        this.root.append(attenuationRow);

        const deviceRow = panel({ direction: "row", align: "center", gap: "md", paddingBottom: "md" });
        const deviceHost = panel({ maxWidth: 640, flex: 1 });
        this.deviceSelect = nameElement(this.child(new Select(this.deviceProps())), "select", "microphone-device");
        deviceHost.append(this.deviceSelect.root);
        this.deviceSelect.mount();
        deviceRow.append(helpLabel(t("settings.microphoneDevice"), t("settings.microphoneDeviceHelp"), (cleanup) => this.own(cleanup)), deviceHost);
        this.root.append(deviceRow);
        // Connecting or removing a headset changes the list and the system default.
        const onDeviceChange = (): void => { void this.loadDevices(); };
        navigator.mediaDevices.addEventListener("devicechange", onDeviceChange);
        this.own(() => navigator.mediaDevices.removeEventListener("devicechange", onDeviceChange));

        this.profileHost = panel({ direction: "column" });
        this.profileHost.dataset.name = "microphone.notches";
        this.root.append(this.profileHost);

        this.status = text("", { color: "light", size: "xs" });
        this.root.append(panel({ paddingTop: "md" }, this.status));
        this.root.append(panel({ paddingTop: "sm", paddingBottom: "md" }, text(t("settings.microphoneEnrollment"), { color: "light", size: "xs" })));

        this.own(microphoneSettings.onStatus(this.handleStatus));
        const retry = this.child(new ButtonView({ size: "small", children: t("settings.microphoneRetry"), onClick: () => microphoneSettings.retry() }));
        this.root.append(retry.root);
        retry.mount();

        this.own(settings.watch("microphone.clean", () => this.cleanCheckbox?.update(this.cleanProps())));
        void this.loadDevices();
    }

    protected onDispose(): void {
        this.deviceSelect = undefined;
        this.cleanCheckbox = undefined;
        this.profileHost = undefined;
        this.profileViews = [];
        this.status = undefined;
    }

    private cleanProps(): CheckboxProps {
        return { checked: settings.get("microphone.clean"), onChange: this.onCleanChange, children: t("settings.microphoneClean") };
    }

    private readonly onCleanChange = (checked: boolean): void => settings.set("microphone.clean", checked);

    private deviceProps(): SelectProps<ListItem> {
        const items = this.devices.length ? this.devices : [{ value: "", label: t("settings.microphoneNoDevice") }];
        return { items, value: (items.find((item) => item.value === this.device) ?? items[0])?.value, onChange: this.onDeviceChange, label: t("settings.microphoneDevice") };
    }

    private readonly onDeviceChange = (value: ListItem["value"] | null): void => {
        this.device = String(value ?? "");
        this.deviceSelect?.update(this.deviceProps());
        this.renderProfile();
    };

    private async loadDevices(): Promise<void> {
        const devices = await microphoneSettings.listDevices();
        if (!this.deviceSelect) return;
        this.defaultDeviceId = devices.find((item) => item.isDefault)?.deviceId ?? "";
        this.devices = devices.map((item) => {
            const label = item.label || t("settings.microphoneNoDevice");
            return { value: item.deviceId, label: item.isDefault ? t("settings.microphoneDeviceDefault", { label }) : label };
        });
        if (!this.devices.some((item) => item.value === this.device)) this.device = this.defaultDeviceId || String(this.devices[0]?.value ?? "");
        this.deviceSelect.update(this.deviceProps());
        this.renderProfile();
    }

    private readonly handleStatus = (value: AudioProcessingStatus): void => {
        if (!this.status) return;
        const message = value.mode === "reference-ready" ? t("settings.microphoneReferenceReady") : value.mode === "reference-unavailable" ? t("settings.microphoneReferenceUnavailable", { reason: value.reason })
            : value.mode === "restart" ? t("settings.microphoneRestart") : value.mode === "failed" ? t("settings.microphoneFailed", { reason: value.reason })
            : value.mode === "load" ? t("settings.microphoneLoad", { ratio: value.reason }) : value.mode === "neural" ? t("settings.microphoneNeural")
            : t("settings.microphoneUnfiltered", { reason: value.reason });
        this.statuses.set(value.mode.startsWith("reference-") ? "reference" : "cleaning", message);
        this.status.textContent = [...this.statuses.values()].join(" · ");
    };

    /** Builds the notch controls of the device. A change in one of them only updates them, so the focus stays where it is. */
    private renderProfile(): void {
        const host = this.profileHost;
        if (!host || this.device === this.profileDevice) return;
        this.profileDevice = this.device;
        for (const view of this.profileViews) this.releaseChild(view);
        this.profileViews = [];
        host.replaceChildren();
        if (!this.device) return;
        const id = this.device;
        const notchStore = appSettingsStore as SettingsStore<Record<string, MicrophoneNotch>>;
        const notches = () => notchStore.get("microphone.notches") as Record<string, MicrophoneNotch>;
        const current = (): MicrophoneNotch => notches()[id]
            ?? { enabled: false, frequency: MICROPHONE_TUNING.notchFrequency, q: MICROPHONE_TUNING.notchQ, gainDb: MICROPHONE_TUNING.notchGainDb };
        const showCurrent: (() => void)[] = [];
        const update = (change: Partial<MicrophoneNotch>): void => {
            void notchStore.set("microphone.notches", { ...notches(), [id]: { ...current(), ...change } });
            for (const show of showCurrent) show();
        };

        const enabledRow = panel({ direction: "row", align: "center", gap: "md", paddingBottom: "sm" });
        const enabledProps = (): CheckboxProps => ({
            checked: current().enabled, onChange: (checked) => update({ enabled: checked }), children: t("settings.microphoneNotch"),
        });
        const enabled = this.child(new CheckboxView(enabledProps()));
        showCurrent.push(() => enabled.update(enabledProps()));
        enabledRow.append(enabled.root);
        enabled.mount();
        host.append(enabledRow);
        this.profileViews.push(enabled);

        const fields = panel({ direction: "row", align: "center", gap: "lg", paddingLeft: "xxl" });
        const notchRange = settingRange("microphone.notches");
        const frequencyRange = notchRange.frequency;
        const qRange = notchRange.q;
        const gainRange = notchRange.gainDb;
        for (const [key, title, min, max] of [
            ["frequency", t("settings.microphoneFrequency"), frequencyRange.min, frequencyRange.max],
            ["q", t("settings.microphoneQ"), qRange.min, qRange.max],
            ["gainDb", t("settings.microphoneGain"), gainRange.min, gainRange.max],
        ] as const) {
            let draft = String(current()[key]);
            const props = (): InputProps => ({
                size: "small", width: 64, type: "text", value: draft, disabled: !current().enabled,
                onChange: (value) => { draft = value; input.update(props()); },
                onBlur: () => {
                    const value = Number(draft);
                    const isValid = draft.trim() !== "" && Number.isFinite(value) && value >= min && value <= max;
                    if (isValid && value !== current()[key]) update({ [key]: value });
                    draft = String(current()[key]);
                    input.update(props());
                },
                onKeyDown: blurOnEnter,
            });
            const input: InputView = this.child(new InputView(props()));
            showCurrent.push(() => input.update(props()));
            const field = panel({ direction: "row", align: "center", gap: "sm" });
            field.append(settingsFieldLabel(title), input.root);
            input.mount();
            fields.append(field);
            this.profileViews.push(input);
        }
        host.append(fields);
    }
}

function blurOnEnter(event: KeyboardEvent): void {
    if (event.key === "Enter") (event.target as HTMLInputElement).blur();
}
