import { settings } from "../../../api/settings/settings";
import { normalizeGitBinaryPreference, settingOptions } from "../../../api/settings/settings-schema";
import { git } from "../../../api/git";
import { createComponentModelDriver, TComponentModel, type ComponentModelDriver } from "../../../core/state/model";
import { DotView } from "../../../uikit/Dot/DotView";
import { SubtreeSwap } from "../../../uikit/shared/subtree-swap";
import { VanillaView } from "../../../uikit/shared/vanilla-view";
import { createDepsGate, type DepsGate } from "../../../uikit/shared/deps-gate";
import type { GitProbeReason, GitProbeResult } from "../../../../ipc/git-ipc";
import { t } from "../../../../shared/i18n/t";
import { CheckboxField } from "../fields/CheckboxField";
import { ChoiceField } from "../fields/ChoiceField";
import { appSettingsStore } from "../fields/settings-store";
import type { SettingsStore } from "../fields/settings-store";
import { createSectionRoot, panel, text } from "./settings-native";

interface GitIntegrationState { probe: GitProbeResult | null; }
interface GitIntegrationProps { gitEnabled: boolean; gitBinary: "auto" | "system" | "bundled"; }

class GitIntegrationModel extends TComponentModel<GitIntegrationState, GitIntegrationProps> {
    private initialized = false;
    private readonly dependencies: DepsGate = createDepsGate();
    private cancelProbe: (() => void) | undefined;

    setProbe = (probe: GitIntegrationState["probe"]): void => this.state.update((state) => { state.probe = probe; });

    init(): void {
        this.updateProbe(this.props);
        this.dependencies.prime([this.props.gitEnabled, this.props.gitBinary]);
        this.initialized = true;
    }

    setProps = (props: GitIntegrationProps): void => {
        if (!this.initialized) return;
        if (this.dependencies.changed([props.gitEnabled, props.gitBinary])) this.updateProbe(props);
    };

    private updateProbe({ gitEnabled }: GitIntegrationProps): void {
        this.cancelProbe?.();
        this.cancelProbe = undefined;
        if (!gitEnabled) {
            this.setProbe(null);
            return;
        }

        this.setProbe(null);
        let alive = true;
        this.cancelProbe = () => { alive = false; };
        void git.probe()
            .then((result) => { if (alive) this.setProbe(result); })
            .catch(() => { if (alive) this.setProbe({ installed: false }); });
    }

    dispose(): void {
        this.cancelProbe?.();
        this.cancelProbe = undefined;
    }
}

class GitStatusView extends VanillaView<{ probe: GitProbeResult }> {
    private dot: DotView | undefined;

    public constructor(props: { probe: GitProbeResult }) {
        super(props, panel({ direction: "row", align: "center", gap: "md", paddingBottom: "lg" }));
    }

    protected onMount(): void {
        const { probe } = this.props;
        this.dot = this.child(new DotView({ size: "sm", color: probe.installed ? "success" : "neutral" }));
        const messages = this.statusMessages(probe);
        const messageColumn = panel({ direction: "column", align: "start", gap: "xs" });
        for (const message of messages) messageColumn.append(text(message, { size: "sm", color: "light" }));
        this.root.append(this.dot.root, messageColumn);
        this.dot.mount();
    }

    private statusMessages(probe: GitProbeResult): string[] {
        if (probe.installed) {
            if (!probe.version || !probe.path || (probe.source !== "system" && probe.source !== "bundled")) {
                return [t("settings.gitNotFound")];
            }
            const key = probe.source === "system" ? "settings.gitInUseSystem" : "settings.gitInUseBundled";
            const messages = [t(key, { version: probe.version, path: probe.path })];
            if (probe.source === "bundled" && probe.fallbackReason) {
                messages.push(this.fallbackMessage(probe.fallbackReason, probe.systemVersion));
            }
            return messages;
        }

        if (probe.fallbackReason) {
            return [
                this.reasonMessage(probe.fallbackReason, probe.systemVersion),
                this.reasonMessage(probe.reason, undefined),
            ];
        }
        return [this.reasonMessage(probe.reason, probe.systemVersion)];
    }

    private reasonMessage(reason: GitProbeReason | undefined, systemVersion: string | undefined): string {
        switch (reason) {
            case "system-not-found": return t("settings.gitReasonSystemNotFound");
            case "system-too-old": return systemVersion ? t("settings.gitReasonSystemTooOld", { version: systemVersion }) : t("settings.gitNotFound");
            case "bundled-missing": return t("settings.gitReasonBundledMissing");
            case "probe-failed": return t("settings.gitReasonProbeFailed");
            default: return t("settings.gitNotFound");
        }
    }

    private fallbackMessage(reason: GitProbeReason, systemVersion: string | undefined): string {
        switch (reason) {
            case "system-not-found": return t("settings.gitFallbackSystemNotFound");
            case "system-too-old": return systemVersion ? t("settings.gitFallbackSystemTooOld", { version: systemVersion }) : t("settings.gitNotFound");
            case "probe-failed": return t("settings.gitFallbackProbeFailed");
            case "bundled-missing": return t("settings.gitNotFound");
        }
    }
}

const GIT_BINARY_LABELS = {
    auto: "settings.gitBinaryAuto",
    system: "settings.gitBinarySystem",
    bundled: "settings.gitBinaryBundled",
} as const;

export class GitIntegrationSectionView extends VanillaView<Record<string, never>> {
    private driver: ComponentModelDriver<GitIntegrationState, GitIntegrationProps, GitIntegrationModel> | undefined;
    private model: GitIntegrationModel | undefined;
    private statusSwap: SubtreeSwap<string> | undefined;

    public constructor(props: Record<string, never>) {
        super(props, createSectionRoot("settings-section"));
    }

    protected onMount(): void {
        const driver = createComponentModelDriver(this.currentProps(), GitIntegrationModel, { probe: null });
        this.driver = driver;
        const model = driver.model;
        this.model = model;
        this.own(() => driver.dispose());

        const checkboxRow = panel({ direction: "row", align: "center", gap: "md", paddingBottom: "lg" });
        const checkbox = this.child(new CheckboxField({
            store: appSettingsStore as SettingsStore<boolean>,
            id: "git.enabled",
            label: t("settings.enableGitIntegration"),
        }));
        checkboxRow.append(checkbox.root);
        checkbox.mount();

        const binaryField = this.child(new ChoiceField({
            store: appSettingsStore as SettingsStore<"auto" | "system" | "bundled">,
            id: "git.binary",
            items: settingOptions("git.binary").map((value) => ({ value, label: t(GIT_BINARY_LABELS[value]) })),
            ariaLabel: t("settings.gitBinaryLabel"),
            width: 300,
        }));
        const binaryRow = panel({ direction: "column", align: "start", gap: "xs", paddingBottom: "lg" });
        binaryRow.append(text(t("settings.gitBinaryLabel"), { size: "sm", color: "light" }), binaryField.root);
        binaryField.mount();
        this.root.append(checkboxRow, binaryRow);

        const host = document.createElement("div");
        host.style.display = "contents";
        this.root.append(host);
        this.statusSwap = new SubtreeSwap(host);
        this.own(() => this.statusSwap?.dispose());
        driver.mount();
        this.bind(model.state, (state) => state, (state) => this.sync(state));
        const update = (): void => {
            driver.update(this.currentProps());
            this.sync(model.state.get());
        };
        this.own(settings.watch("git.enabled", update));
        this.own(settings.watch("git.binary", update));
    }

    protected onDispose(): void {
        this.driver = undefined;
        this.model = undefined;
        this.statusSwap = undefined;
    }

    private currentProps(): GitIntegrationProps {
        return {
            gitEnabled: settings.get("git.enabled"),
            gitBinary: normalizeGitBinaryPreference(settings.get("git.binary")),
        };
    }

    private sync(state: GitIntegrationState): void {
        const model = this.model;
        if (!model || !model.props.gitEnabled || !state.probe) {
            this.statusSwap?.clear();
            return;
        }
        const probe = state.probe;
        this.statusSwap?.set(JSON.stringify([
            probe.installed, probe.source, probe.version, probe.path,
            probe.reason, probe.fallbackReason, probe.systemVersion,
        ]), () => {
            const view = new GitStatusView({ probe });
            view.mount();
            return view;
        });
    }
}
