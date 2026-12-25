import { platform as rawPlatform, supportedPlatform } from "./platform";
import { englishMessage, t } from "./i18n/t";

export type PlatformFeatureId =
    | "terminal.launch"
    | "desktop.defaultBrowser"
    | "desktop.boardShortcut"
    | "screen.snip"
    | "memory.mnemeSidecar"
    | "desktop.virtualPlacement"
    | "browser.windowsSso"
    | "browser.fileSystemAccess"
    | "media.vlcAutoDetect"
    | "desktop.executableLookup"
    | "desktop.tray"
    | "clipboard.files"
    | "clipboard.history"
    | "desktop.fileDragOut"
    | "audio.computerCapture"
    | "audio.computerCancellation"
    | "files.trash"
    | "process.tree"
    | "process.openFiles";
export type PlatformReasonMessage =
    | { key: "common.notAvailableOnPlatform"; params: { platform: string } }
    | { key: "settings.cancellationUnverifiedLinux"; params?: undefined };
export type FeatureAvailability =
    | { available: true }
    | { available: false; reason: string; reasonMessage: PlatformReasonMessage };
type PlatformSlot = "win32" | "linux" | "darwin" | "unsupported";
export type PlatformFeatureSupport = "yes" | "probed" | "no";

const featureAvailability: Record<PlatformFeatureId, Record<PlatformSlot, boolean | "probed">> = {
    "terminal.launch": { win32: true, linux: true, darwin: false, unsupported: false },
    "desktop.defaultBrowser": { win32: true, linux: true, darwin: false, unsupported: false },
    "desktop.boardShortcut": { win32: true, linux: true, darwin: false, unsupported: false },
    "screen.snip": { win32: true, linux: true, darwin: false, unsupported: false },
    "memory.mnemeSidecar": { win32: true, linux: true, darwin: false, unsupported: false },
    "desktop.virtualPlacement": { win32: true, linux: false, darwin: false, unsupported: false },
    "browser.windowsSso": { win32: true, linux: false, darwin: false, unsupported: false },
    "browser.fileSystemAccess": { win32: true, linux: true, darwin: false, unsupported: false },
    "media.vlcAutoDetect": { win32: true, linux: true, darwin: false, unsupported: false },
    "desktop.executableLookup": { win32: true, linux: true, darwin: false, unsupported: false },
    "desktop.tray": { win32: true, linux: "probed", darwin: false, unsupported: false },
    "clipboard.files": { win32: true, linux: true, darwin: false, unsupported: false },
    "clipboard.history": { win32: true, linux: false, darwin: false, unsupported: false },
    "desktop.fileDragOut": { win32: true, linux: true, darwin: false, unsupported: false },
    "audio.computerCapture": { win32: true, linux: true, darwin: false, unsupported: false },
    "audio.computerCancellation": { win32: true, linux: false, darwin: false, unsupported: false },
    "files.trash": { win32: true, linux: true, darwin: true, unsupported: false },
    "process.tree": { win32: true, linux: true, darwin: false, unsupported: false },
    "process.openFiles": { win32: true, linux: true, darwin: false, unsupported: false },
};

const platformNames: Record<Exclude<PlatformSlot, "unsupported">, string> = {
    win32: "Windows",
    linux: "Linux",
    darwin: "macOS",
};

function unavailable(reasonMessage: PlatformReasonMessage): FeatureAvailability {
    return { available: false, reason: englishReason(reasonMessage), reasonMessage };
}

function englishReason(message: PlatformReasonMessage): string {
    return message.key === "common.notAvailableOnPlatform"
        ? englishMessage(message.key, message.params)
        : englishMessage(message.key);
}

/** The reason as UI copy in the active language; `reason` stays English for agents and logs. */
function translatedUnavailableReason(feature: { reasonMessage: PlatformReasonMessage }): string {
    const message = feature.reasonMessage;
    return message.key === "common.notAvailableOnPlatform" ? t(message.key, message.params) : t(message.key);
}

function unavailableReason(platform: PlatformSlot): FeatureAvailability {
    const name = platform === "unsupported" ? rawPlatform : platformNames[platform];
    return unavailable({ key: "common.notAvailableOnPlatform", params: { platform: name } });
}

/** Whether this platform has a backend for the feature: "probed" means the backend decides at run time. */
export function platformFeatureSupport(id: PlatformFeatureId): PlatformFeatureSupport {
    const slot = featureAvailability[id][supportedPlatform ?? "unsupported"];
    return slot === "probed" ? "probed" : slot ? "yes" : "no";
}

/** Static platform availability. A "probed" feature reads as unavailable here; its backend decides at run time. */
export function getPlatformFeature(id: PlatformFeatureId): FeatureAvailability {
    const currentPlatform: PlatformSlot = supportedPlatform ?? "unsupported";
    if (platformFeatureSupport(id) === "yes") return { available: true };
    if (id === "audio.computerCancellation" && currentPlatform === "linux") {
        return unavailable({ key: "settings.cancellationUnverifiedLinux" });
    }
    return unavailableReason(currentPlatform);
}

/** English reason a feature is unavailable on this platform, or undefined when it is available.
 *  For MCP, agents, logs and thrown errors. UI surfaces use `translatedFeatureUnavailableReason`. */
export function featureUnavailableReason(id: PlatformFeatureId): string | undefined {
    const feature = getPlatformFeature(id);
    return feature.available === false ? feature.reason : undefined;
}

/** The same reason in the active UI language, or undefined when the feature is available. */
export function translatedFeatureUnavailableReason(id: PlatformFeatureId): string | undefined {
    const feature = getPlatformFeature(id);
    return feature.available === false ? translatedUnavailableReason(feature) : undefined;
}

/** True when an entry declares no required feature or the declared one is available here.
 *  The one filter behind `requiresFeature` on settings sections, quick-settings entries and creatable items. */
export function isFeatureRequirementMet(id: PlatformFeatureId | undefined): boolean {
    return id === undefined || getPlatformFeature(id).available;
}
